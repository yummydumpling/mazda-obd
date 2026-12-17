// A simulated ELM327 and car for demo mode and tests. It answers the same commands as a real
// adapter, with real hex, so demo mode exercises the same code path as the car does.
import { hex2 } from './elm.js';

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const byte = (x) => clamp(Math.round(x), 0, 255);
const word = (x) => {
  const n = clamp(Math.round(x), 0, 65535);
  return [n >> 8, n & 255];
};
// Repeatable noise in -1..1, so tests do not depend on Math.random.
const noise = (t, seed) => {
  const x = Math.sin(Math.floor(t * 4) * 12.9898 + seed * 78.233) * 43758.5453;
  return 2 * (x - Math.floor(x)) - 1;
};

const START = 3; // seconds of ignition on before the engine starts
const LPG_AT = 35; // °C
const CLOSED_LOOP_AT = 20; // °C
const DIPS = [26, 61, 98, 133]; // clutch-style rpm dips while cold, in seconds after start

/** State of the simulated car `t` seconds after ignition on: a cold start at 3 °C. */
export function carState(t, { cleared = false } = {}) {
  const run = t - START;
  const cranking = run > -1 && run <= 0;
  const on = run > 0;
  const ect = on ? 3 + 85 * (1 - Math.exp(-run / 330)) : 3;
  const cold = clamp((70 - ect) / 67);
  const lpg = on && ect >= LPG_AT;
  const closedLoop = on && ect >= CLOSED_LOOP_AT;

  let rpm = cranking ? 240 : 0;
  if (on) {
    const hunt = (lpg ? 14 : 175 * clamp((50 - ect) / 47)) * Math.sin((2 * Math.PI * run) / 4.6);
    rpm = 760 + 560 * cold + 450 * Math.exp(-run / 3) + hunt + 12 * noise(t, 1);
    if (!lpg) for (const d of DIPS) if (run > d && run < d + 2) rpm -= 560 * Math.sin((Math.PI * (run - d)) / 2);
  }
  const sway = on ? Math.sin((2 * Math.PI * run) / 3.1) : 0;
  return {
    on, lpg, rpm: Math.max(0, rpm), ect,
    iat: 4 + 14 * (1 - Math.exp(-Math.max(0, run) / 500)),
    amb: 3,
    fss: !on ? 0 : closedLoop ? 2 : 1,
    stft: closedLoop ? 1.5 + 2.4 * sway + 0.8 * noise(t, 2) : 0,
    ltft: cleared ? 0 : 4.7,
    load: on ? 21 + 14 * cold + 2 * noise(t, 3) : 0,
    map: on ? 33 + 12 * cold + noise(t, 4) : 101,
    maf: on ? 2.6 * (rpm / 760) * (1 + 0.3 * cold) : 0,
    tps: 14.5,
    ign: on ? 9 + 4 * cold + 2 * noise(t, 5) : 0,
    lambda: closedLoop ? 1 - 0.015 * sway : on ? 0.91 : 1,
    o2s2: closedLoop ? 0.62 + 0.04 * sway : 0.1,
    volt: cranking ? 9.9 : on ? 14.2 + 0.05 * noise(t, 6) : 12.3,
    runtime: Math.max(0, run),
  };
}

const PID_BYTES = {
  0x01: (s, sim) => [sim.cleared ? 0 : 0x80 | 3, 0x07, 0x65, 0x04],
  0x03: (s) => [s.fss, 0],
  0x04: (s) => [byte((s.load * 255) / 100)],
  0x05: (s) => [byte(s.ect + 40)],
  0x06: (s) => [byte((s.stft * 128) / 100 + 128)],
  0x07: (s) => [byte((s.ltft * 128) / 100 + 128)],
  0x0b: (s) => [byte(s.map)],
  0x0c: (s) => word(s.rpm * 4),
  0x0d: () => [0],
  0x0e: (s) => [byte((s.ign + 64) * 2)],
  0x0f: (s) => [byte(s.iat + 40)],
  0x10: (s) => word(s.maf * 100),
  0x11: (s) => [byte((s.tps * 255) / 100)],
  0x15: (s) => [byte(s.o2s2 * 200), 0xff],
  0x1f: (s) => word(s.runtime),
  0x21: (s, sim) => word(sim.cleared ? 0 : 112),
  0x31: (s, sim) => word(sim.cleared ? 0 : 2140),
  0x34: (s) => [...word((s.lambda * 65536) / 2), 0x80, 0x00],
  0x42: (s) => word(s.volt * 1000),
  0x46: (s) => [byte(s.amb + 40)],
};

// Freeze frame: a lean code stored at a cold idle.
const FREEZE = {
  0x02: [0x01, 0x71], 0x03: [2, 0], 0x04: [0x50], 0x05: [0x46], 0x06: [0x8d], 0x07: [0x8a],
  0x0b: [0x26], 0x0c: [0x0e, 0x10], 0x0d: [0], 0x0e: [0x94], 0x0f: [0x2e], 0x10: [0x01, 0x22], 0x11: [0x25],
};

function supportMask(base) {
  const pids = Object.keys(PID_BYTES).map(Number);
  let bits = 0n;
  for (let i = 0; i < 32; i++) {
    const pid = base + i + 1;
    const nextMask = pid % 0x20 === 0 && pids.some((p) => p > pid);
    if (pids.includes(pid) || nextMask) bits |= 1n << BigInt(31 - i);
  }
  return [24n, 16n, 8n, 0n].map((s) => Number((bits >> s) & 255n));
}

export class SimulatedElm {
  constructor({ speed = 1, now = () => Date.now() } = {}) {
    Object.assign(this, { speed, now, t0: now(), cleared: false });
    this.reset();
  }

  reset() {
    this.echo = true;
    this.spaces = true;
    this.searched = false;
  }

  state() {
    return carState(((this.now() - this.t0) / 1000) * this.speed, { cleared: this.cleared });
  }

  /** Format payload bytes as an ELM327 does with headers off, split into frames above 7 bytes. */
  format(bytes) {
    const join = (b) => b.map(hex2).join(this.spaces ? ' ' : '');
    if (bytes.length <= 7) return join(bytes);
    const lines = [bytes.length.toString(16).toUpperCase().padStart(3, '0')];
    for (let i = 0, seq = 0; i < bytes.length; seq++) {
      const size = seq === 0 ? 6 : 7;
      const part = bytes.slice(i, i + size);
      while (part.length < size) part.push(0); // CAN frames are padded
      lines.push(`${(seq & 15).toString(16).toUpperCase()}:${this.spaces ? ' ' : ''}${join(part)}`);
      i += size;
    }
    return lines.join('\r');
  }

  answer(cmd) {
    if (cmd.startsWith('AT')) {
      const at = cmd.slice(2);
      if (at === 'Z') {
        this.reset();
        return 'ELM327 v1.5 (simulated)';
      }
      if (/^E[01]$/.test(at)) this.echo = at === 'E1';
      else if (/^S[01]$/.test(at)) this.spaces = at === 'S1';
      else if (at === 'RV') return `${this.state().volt.toFixed(1)}V`;
      else if (at === 'DPN') return 'A6';
      else if (at === 'I') return 'ELM327 v1.5 (simulated)';
      else if (!/^(L[01]|H[01]|AT[012]|SP\w)$/.test(at)) return '?';
      return 'OK';
    }
    if (!/^([0-9A-F]{2})+$/.test(cmd)) return '?';
    const [mode, pid, frame] = cmd.match(/../g).map((h) => parseInt(h, 16));

    if (mode === 1) {
      const prefix = !this.searched ? 'SEARCHING...\r' : '';
      this.searched = true;
      if (pid % 0x20 === 0) {
        const mask = supportMask(pid);
        return mask.some(Boolean) ? prefix + this.format([0x41, pid, ...mask]) : 'NO DATA';
      }
      const make = PID_BYTES[pid];
      return make ? prefix + this.format([0x41, pid, ...make(this.state(), this)]) : 'NO DATA';
    }
    if (mode === 2) {
      if (pid === 0x02 && this.cleared) return this.format([0x42, 0x02, frame, 0, 0]);
      return FREEZE[pid] && !this.cleared && frame === 0 ? this.format([0x42, pid, frame, ...FREEZE[pid]]) : 'NO DATA';
    }
    if (mode === 3) return this.format(this.cleared ? [0x43, 0] : [0x43, 3, 0x01, 0x71, 0x03, 0x00, 0x05, 0x06]);
    if (mode === 7) return this.format(this.cleared ? [0x47, 0] : [0x47, 1, 0x05, 0x05]);
    if (mode === 4) {
      this.cleared = true;
      return this.format([0x44]);
    }
    return 'NO DATA';
  }

  /** Full adapter output for one command, with echo and prompt. */
  handle(raw) {
    const cmd = raw.replace(/\s/g, '').toUpperCase();
    const echo = this.echo ? `${cmd}\r` : '';
    return `${echo}${this.answer(cmd)}\r\r>`;
  }
}

/** Transport around SimulatedElm: splits replies into 20-byte chunks with BLE-like delays. */
export class SimulatedTransport {
  constructor({ speed = 1, latency = 35, searchDelay = 1500 } = {}) {
    this.elm = new SimulatedElm({ speed });
    Object.assign(this, { latency, searchDelay, name: 'Simulated adapter', input: '', closed: false, onData: null, onClose: null });
  }

  async send(text) {
    if (this.closed) throw new Error('simulated adapter is closed');
    this.input += text;
    let end;
    while ((end = this.input.indexOf('\r')) >= 0) {
      const cmd = this.input.slice(0, end);
      this.input = this.input.slice(end + 1);
      const reply = this.elm.handle(cmd);
      setTimeout(() => {
        for (let i = 0; i < reply.length && !this.closed; i += 20) this.onData?.(reply.slice(i, i + 20));
      }, this.latency + (reply.includes('SEARCHING') ? this.searchDelay : 0));
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.onClose?.();
  }
}
