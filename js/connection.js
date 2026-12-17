// The one connection of the app: real adapter or demo. Holds the latest values and recent history.
import { ElmSession } from './obd/session.js';
import { Poller } from './obd/poller.js';
import { SimulatedTransport } from './obd/simulator.js';
import { BleTransport, requestAdapter } from './ble.js';

const HISTORY_SECONDS = 150;
const HISTORY_KEYS = new Set(['rpm', 'tps', 'stft', 'ltft', 'spd', 'ect', 'fss', 'maf', 'volt']);
const RECONNECT_DELAYS = [1, 2, 4, 8, 15, 15, 30, 30]; // seconds
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Events: 'status' (connection state changed), 'reading' (detail: { key, value, t }). */
class Connection extends EventTarget {
  status = 'idle'; // 'idle' | 'connecting' | 'connected' | 'reconnecting'
  demo = false;
  message = '';
  error = null;
  problem = null; // connected, but the car does not answer
  session = null;
  log = [];
  #device = null;
  #poller = null;
  #attempt = 0; // raised by every connect or disconnect, so older async work can tell it is stale

  constructor() {
    super();
    this.#clearData();
  }

  #clearData() {
    this.latest = {}; // key -> { v, t (ms) }
    this.history = {}; // key -> [{ t (s), v }]
    this.cold = { ect: null, iat: null, rpm: null, runtime: null };
  }

  #set(changes) {
    Object.assign(this, changes);
    this.dispatchEvent(new Event('status'));
  }

  #log = (line) => {
    this.log.push(`${new Date().toLocaleTimeString('en-GB')} ${line}`);
    if (this.log.length > 400) this.log.splice(0, 100);
  };

  get canReconnect() {
    return this.#device !== null;
  }

  async connectBle({ chooseNew = false } = {}) {
    if (chooseNew || !this.#device) {
      try {
        this.#device = await requestAdapter();
      } catch (e) {
        if (e.name === 'NotFoundError') return; // chooser closed without a choice
        this.#set({ error: `Bluetooth is not available: ${e.message}` });
        return;
      }
    }
    this.disconnect();
    this.#clearData();
    await this.#connect(false, () => new BleTransport(this.#device, this.#log));
  }

  async connectDemo(speed = 1) {
    this.disconnect();
    this.#clearData();
    await this.#connect(true, () => new SimulatedTransport({ speed }));
  }

  async #connect(demo, makeTransport) {
    const attempt = ++this.#attempt;
    const stale = () => attempt !== this.#attempt;
    this.#set({ status: 'connecting', demo, message: 'Connecting…', error: null, problem: null });
    let transport;
    try {
      transport = makeTransport();
      this.transport = transport;
      const session = await this.#openSession(transport, stale);
      if (stale()) return transport.close();
      this.#run(session, demo, makeTransport);
    } catch (e) {
      transport?.close();
      if (!stale()) this.#set({ status: 'idle', message: '', error: e.message });
    }
  }

  async #openSession(transport, stale) {
    const step = (message) => stale() || this.#set({ message });
    await transport.open?.();
    const picks = transport.picks ?? [null];
    for (const [i, pick] of picks.entries()) {
      if (pick) await transport.use(pick);
      const session = new ElmSession(transport, { log: this.#log });
      try {
        await session.init(step);
        return session;
      } catch (e) {
        // Silence on the very first command means the wrong characteristics: try the next pair.
        const silent = e.kind === 'timeout' && session.info.version === null;
        if (!silent || i === picks.length - 1) {
          throw silent ? new Error('Connected over Bluetooth, but the adapter does not answer. Unplug it, plug it in again and retry.') : e;
        }
      }
    }
    throw new Error('No usable Bluetooth characteristics.');
  }

  #run(session, demo, makeTransport) {
    this.session = session;
    this.#poller = new Poller(session, {
      onReading: (key, value, t) => this.#onReading(key, value, t),
      onProblem: (problem) => problem !== this.problem && this.#set({ problem }),
      onLost: () => this.transport.close(),
    });
    const attempt = this.#attempt;
    session.onClosed = () => {
      this.#poller?.stop();
      if (attempt === this.#attempt) this.#reconnect(demo, makeTransport);
    };
    this.#set({ status: 'connected', message: '', error: null, problem: null });
    this.#poller.start().catch((e) => this.#set({ problem: e.message }));
  }

  /** Cranking can dip the battery enough to reset the adapter, so come back on our own. */
  async #reconnect(demo, makeTransport) {
    const attempt = ++this.#attempt;
    const stale = () => attempt !== this.#attempt;
    for (const [i, seconds] of RECONNECT_DELAYS.entries()) {
      this.#set({ status: 'reconnecting', message: `Connection lost. Reconnecting (${i + 1}/${RECONNECT_DELAYS.length})…`, problem: null });
      await sleep(seconds * 1000);
      if (stale()) return;
      const transport = makeTransport();
      this.transport = transport;
      try {
        const session = await this.#openSession(transport, () => true);
        if (stale()) return transport.close();
        return this.#run(session, demo, makeTransport);
      } catch (e) {
        this.#log(`Reconnect failed: ${e.message}`);
        transport.close();
        if (stale()) return;
      }
    }
    this.#set({ status: 'idle', message: '', error: 'Connection lost. Tap Reconnect to try again.' });
  }

  disconnect() {
    this.#attempt++;
    this.#poller?.stop();
    this.#poller = null;
    this.session = null;
    const t = this.transport;
    this.transport = null;
    t?.close();
    if (this.status !== 'idle') this.#set({ status: 'idle', message: '', error: null, problem: null, demo: false });
  }

  #onReading(key, value, t) {
    this.#store(key, value, t);
    // One "battery voltage": the ECU's if it has PID 42, otherwise the adapter's.
    if (key === 'ecuv' || (key === 'adapterv' && !this.session?.info.supported.has(0x42))) this.#store('volt', value, t);
    if (key in this.cold && this.cold[key] === null) this.cold[key] = value;
  }

  #store(key, v, ms) {
    this.latest[key] = { v, t: ms };
    if (HISTORY_KEYS.has(key)) {
      const h = (this.history[key] ??= []);
      h.push({ t: ms / 1000, v });
      while (h.length && h[0].t < ms / 1000 - HISTORY_SECONDS) h.shift();
    }
    this.dispatchEvent(new CustomEvent('reading', { detail: { key, value: v, t: ms } }));
  }

  /** Latest value of `key`, or null if there is none younger than `maxAge` ms. */
  value(key, maxAge = 15000) {
    const x = this.latest[key];
    return x && this.status === 'connected' && Date.now() - x.t <= maxAge ? x.v : null;
  }

  snapshot() {
    const out = {};
    for (const key of Object.keys(this.latest)) {
      const v = key === 'adapterv' || key === 'ecuv' ? null : this.value(key, 60000);
      if (v !== null) out[key] = v;
    }
    return Object.keys(out).length ? { demo: this.demo, ...out } : null;
  }
}

export const conn = new Connection();
