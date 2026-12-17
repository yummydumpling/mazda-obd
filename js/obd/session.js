// Talks to an ELM327 through any transport: one command at a time, buffered until the ">" prompt.
// A transport is { send(text): Promise, close(), onData, onClose }: see ble.js and simulator.js.
import { cleanLines, hex2, negativeResponse, parseProtocol, parseReply, parseVoltage, responsesFor, supportedFromMask } from './elm.js';
import { decodePid, isMode22, PIDS } from './pids.js';
import { decodeFreeze, FREEZE_PIDS, freezeTrigger, parseDtcs } from './dtc.js';

export class ElmError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind; // 'timeout' | 'closed' | 'vehicle' | 'refused' | 'reply'
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class ElmSession {
  #queue = [];
  #busy = false;
  #buffer = '';
  #waiter = null;
  #desync = false;
  #closed = false;

  constructor(transport, { log = () => {}, defaultTimeout = 3000 } = {}) {
    this.transport = transport;
    this.log = log;
    this.defaultTimeout = defaultTimeout;
    this.timeoutsInARow = 0;
    this.onClosed = null; // called once, when the adapter disconnects
    this.info = { version: null, protocol: parseProtocol(''), supported: new Set() };
    transport.onData = (text) => this.#onData(text);
    transport.onClose = () => this.close();
  }

  #onData(text) {
    this.#buffer += text;
    const end = this.#buffer.indexOf('>');
    if (end < 0 || !this.#waiter) return;
    const reply = this.#buffer.slice(0, end);
    this.#buffer = this.#buffer.slice(end + 1);
    // A lone prompt is left over from an interrupted command, not an answer to this one.
    if (reply.trim() || this.#waiter.acceptEmpty) this.#waiter.resolve(reply);
    else this.#onData('');
  }

  #waitForPrompt(ms, what, acceptEmpty = false) {
    return new Promise((resolve, reject) => {
      const done = (fn) => (v) => {
        clearTimeout(timer);
        this.#waiter = null;
        fn(v);
      };
      const timer = setTimeout(() => this.#waiter?.reject(new ElmError('timeout', `No reply to ${what}`)), ms);
      this.#waiter = { resolve: done(resolve), reject: done(reject), acceptEmpty };
    });
  }

  async #exchange(cmd, timeout) {
    if (this.#desync) {
      // The last command timed out and may still be running. Any character makes the adapter stop
      // and prompt again. A bare CR would repeat the last command, so a space is sent.
      const prompt = this.#waitForPrompt(400, 'resync', true).catch(() => {});
      await this.transport.send(' ').catch(() => {});
      await prompt;
      await sleep(60); // let the rest of a late reply arrive, so it can be thrown away
      this.#desync = false;
    }
    this.#buffer = '';
    const reply = this.#waitForPrompt(timeout, cmd);
    reply.catch(() => {}); // a send failure below must not leave this one unhandled
    try {
      await this.transport.send(`${cmd}\r`);
    } catch (e) {
      this.#waiter?.reject(e);
      throw new ElmError('closed', `Could not write to the adapter: ${e.message}`);
    }
    return reply;
  }

  async #pump() {
    if (this.#busy) return;
    this.#busy = true;
    while (this.#queue.length) {
      const job = this.#queue.shift();
      try {
        const reply = await this.#exchange(job.cmd, job.timeout);
        this.timeoutsInARow = 0;
        this.log(`${job.cmd} -> ${reply.replace(/[\r\n]+/g, ' | ').trim()}`);
        job.resolve(reply);
      } catch (e) {
        if (e.kind === 'timeout') {
          this.#desync = true;
          this.timeoutsInARow++;
        }
        this.log(`${job.cmd} -> ${e.message}`);
        job.reject(e);
      }
    }
    this.#busy = false;
  }

  /** Queue a command; resolves with the raw reply text. */
  command(cmd, { timeout = this.defaultTimeout } = {}) {
    if (this.#closed) return Promise.reject(new ElmError('closed', 'Adapter disconnected'));
    return new Promise((resolve, reject) => {
      this.#queue.push({ cmd, timeout, resolve, reject });
      this.#pump();
    });
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    const err = new ElmError('closed', 'Adapter disconnected');
    for (const job of this.#queue.splice(0)) job.reject(err);
    this.#waiter?.reject(err);
    this.onClosed?.();
  }

  /** Send an OBD request and parse it. Retries once if the adapter was interrupted or lost a frame. */
  async request(cmd, options) {
    let parsed = parseReply(await this.command(cmd, options), cmd);
    if (!parsed.messages.length && (parsed.error === 'STOPPED' || parsed.incomplete)) {
      parsed = parseReply(await this.command(cmd, options), cmd);
    }
    return parsed;
  }

  /** Reset and configure the adapter, then connect to the car and find out which PIDs it supports. */
  async init(onStep = () => {}) {
    onStep('Resetting adapter…');
    const id = cleanLines(await this.command('ATZ', { timeout: 5000 }), 'ATZ');
    this.info.version = id.find((l) => /ELM|OBD|STN/.test(l)) ?? id[0] ?? 'Unknown adapter';

    onStep('Configuring adapter…');
    // Cheap clones answer "?" to some of these. They still work, so it is only logged.
    for (const cmd of ['ATE0', 'ATL0', 'ATS0', 'ATH0', 'ATAT1', 'ATSP0']) await this.command(cmd);

    onStep('Searching for the car (up to 8 s)…');
    let first = null;
    for (let attempt = 0; attempt < 2 && !first; attempt++) {
      const reply = await this.request('0100', { timeout: 10000 });
      if (responsesFor(reply, 1, 0x00).length) first = reply;
      else if (attempt === 1) {
        throw new ElmError('vehicle', `The adapter works, but the car did not answer (${reply.error ?? 'no valid reply'}). Is the ignition on?`);
      } else await sleep(500);
    }

    this.info.protocol = parseProtocol(await this.command('ATDPN'));

    onStep('Reading supported values…');
    const supported = new Set();
    let reply = first;
    for (const base of [0x00, 0x20, 0x40]) {
      if (base > 0) {
        if (!supported.has(base)) break;
        reply = await this.request(`01${hex2(base)}`);
      }
      // With more than one ECU, a PID counts as supported if any of them has it.
      for (const mask of responsesFor(reply, 1, base)) supportedFromMask(base, mask).forEach((p) => supported.add(p));
    }
    // Cars have no support list for mode 22, so those are always tried. The poller backs off if they fail.
    for (const p of PIDS) if (isMode22(p.pid)) supported.add(p.pid);
    this.info.supported = supported;
    return this.info;
  }

  /** Read one value from the PID table (mode 01, or mode 22). Returns { value, error }. */
  async readPid(pid) {
    const mode = isMode22(pid) ? 0x22 : 1;
    const parsed = await this.request(mode === 1 ? `01${hex2(pid)}` : pid.toString(16).toUpperCase());
    const replies = mode === 1
      ? responsesFor(parsed, 1, pid)
      : responsesFor(parsed, 0x22).filter((m) => m[0] === ((pid >> 8) & 0xff) && m[1] === (pid & 0xff)).map((m) => m.slice(2));
    for (const data of replies) {
      const value = decodePid(pid, data);
      if (value !== null) return { value, error: null };
    }
    return { value: null, error: parsed.error ?? negativeResponse(parsed, mode) ?? 'bad reply' };
  }

  async readVoltage() {
    return parseVoltage(await this.command('ATRV'));
  }

  async #readCodeList(mode) {
    const parsed = await this.request(hex2(mode), { timeout: 6000 });
    const answered = parsed.messages.some((m) => m[0] === mode + 0x40);
    if (answered) return { status: 'ok', codes: parseDtcs(parsed.messages, mode, this.info.protocol.can) };
    const refusal = negativeResponse(parsed, mode);
    // NO DATA means the ECU does not answer this mode (permanent codes: normal on cars from before about 2010).
    if (parsed.error === 'NO DATA' || refusal) return { status: 'unsupported', codes: [] };
    throw new ElmError('reply', `Could not read codes (${parsed.error ?? 'incomplete reply'})`);
  }

  /** Read stored, pending and permanent codes, warning light status and the freeze frame. */
  async readCodes(onStep = () => {}) {
    onStep('Reading warning light status…');
    const status = await this.readPid(0x01);
    onStep('Reading stored codes…');
    const stored = await this.#readCodeList(0x03);
    onStep('Reading pending codes…');
    const pending = await this.#readCodeList(0x07);
    onStep('Reading permanent codes…');
    const permanent = await this.#readCodeList(0x0a);
    onStep('Reading freeze frame…');
    const freeze = await this.readFreezeFrame();
    return { mil: status.value?.mil ?? null, milCount: status.value?.count ?? null, stored, pending, permanent, freeze };
  }

  /** Freeze frame 00, or null if none is stored. */
  async readFreezeFrame() {
    const code = freezeTrigger((await this.request('020200')).messages);
    if (!code) return null;
    const values = [];
    for (const pid of FREEZE_PIDS) {
      const value = decodeFreeze((await this.request(`02${hex2(pid)}00`)).messages, pid);
      if (value !== null) values.push({ pid, value });
    }
    return { code, values };
  }

  async clearCodes() {
    const parsed = await this.request('04', { timeout: 8000 });
    if (parsed.messages.some((m) => m[0] === 0x44)) return;
    const refusal = negativeResponse(parsed, 4);
    throw new ElmError('refused', `The car did not clear the codes: ${refusal ?? parsed.error ?? 'no confirmation'}`);
  }
}
