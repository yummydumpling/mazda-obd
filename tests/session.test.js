import test from 'node:test';
import assert from 'node:assert/strict';
import { ElmSession } from '../js/obd/session.js';
import { PID_BY_ID, PIDS } from '../js/obd/pids.js';
import { Poller } from '../js/obd/poller.js';
import { carState, SimulatedElm, SimulatedTransport } from '../js/obd/simulator.js';

const fast = (options = {}) => new SimulatedTransport({ latency: 0, searchDelay: 0, ...options });

/** Transport with canned replies; a reply of null means the adapter stays silent. */
function scripted(replies) {
  const sent = [];
  const t = {
    sent, onData: null, onClose: null,
    close() { t.onClose?.(); },
    async send(text) {
      sent.push(text);
      const cmd = text.trim();
      const list = replies[cmd];
      const reply = Array.isArray(list) ? (list.length > 1 ? list.shift() : list[0]) : list;
      if (reply != null) setTimeout(() => t.onData(reply), 0);
    },
  };
  return t;
}

test('simulator answers like an ELM327, with echo and spaces until switched off', () => {
  let now = 0;
  const elm = new SimulatedElm({ now: () => now });
  assert.equal(elm.handle('ATZ'), 'ATZ\rELM327 v1.5 (simulated)\r\r>');
  assert.ok(elm.handle('0105').startsWith('0105\rSEARCHING...\r41 05 2B'));
  elm.handle('ATE0');
  elm.handle('ATS0');
  assert.equal(elm.handle('0105'), '41052B\r\r>');
  assert.equal(elm.handle('03'), '008\r0:430301710300\r1:05060000000000\r\r>');
  assert.equal(elm.handle('XYZ'), '?\r\r>');
  assert.equal(elm.handle('0A'), 'NO DATA\r\r>');
  now = 1000;
  assert.equal(elm.handle('ATRV'), '12.3V\r\r>');
});

test('simulated car: hunting when cold, settled on LPG, trims follow the loop status', () => {
  const sd = (from, to) => {
    const r = [];
    for (let t = from; t < to; t += 0.5) r.push(carState(t).rpm);
    const m = r.reduce((a, b) => a + b) / r.length;
    return Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / r.length);
  };
  assert.equal(carState(0).rpm, 0);
  assert.equal(Math.round(carState(0).ect), 3);
  assert.ok(sd(35, 55) > 80, 'hunts when cold');
  assert.ok(sd(700, 720) < 30, 'steady when warm');
  assert.equal(carState(30).fss, 1);
  assert.equal(carState(30).stft, 0);
  assert.equal(carState(120).fss, 2);
  assert.equal(carState(120).lpg, false);
  assert.equal(carState(250).lpg, true);
  assert.ok(carState(250).ltft > 0);
});

test('init resets, configures, finds protocol and supported PIDs', async () => {
  const t = fast();
  const session = new ElmSession(t);
  const steps = [];
  const info = await session.init((s) => steps.push(s));
  assert.equal(info.version, 'ELM327 V1.5 (SIMULATED)');
  assert.equal(info.protocol.can, true);
  assert.equal(info.protocol.id, '6');
  for (const pid of [0x03, 0x05, 0x0c, 0x10, 0x20, 0x21, 0x34, 0x40, 0x42, 0x46]) assert.ok(info.supported.has(pid), `PID ${pid.toString(16)}`);
  for (const pid of [0x14, 0x24, 0x02]) assert.ok(!info.supported.has(pid), `PID ${pid.toString(16)}`);
  assert.ok(steps.length >= 3);
});

test('reads codes, freeze frame and clears them through the full command path', async () => {
  const session = new ElmSession(fast());
  await session.init();
  const before = await session.readCodes();
  assert.equal(before.mil, true);
  assert.equal(before.milCount, 3);
  assert.deepEqual(before.stored, { status: 'ok', codes: ['P0171', 'P0300', 'P0506'] });
  assert.deepEqual(before.pending.codes, ['P0505']);
  assert.equal(before.permanent.status, 'unsupported');
  assert.equal(before.freeze.code, 'P0171');
  assert.equal(before.freeze.values.find((v) => v.pid === 0x0c).value, 900);
  assert.equal(before.freeze.values.length, 12);

  await session.clearCodes();
  const after = await session.readCodes();
  assert.equal(after.mil, false);
  assert.deepEqual(after.stored.codes, []);
  assert.equal(after.freeze, null);
  assert.equal(Math.round((await session.readPid(0x07)).value), 0);
});

test('commands run one at a time, in order', async () => {
  const t = scripted({ '010C': '410C1AF8\r>', '0105': '41052B\r>' });
  const s = new ElmSession(t);
  const [a, b] = await Promise.all([s.readPid(0x0c), s.readPid(0x05)]);
  assert.equal(a.value, 1726);
  assert.equal(b.value, 3);
  assert.deepEqual(t.sent, ['010C\r', '0105\r']);
});

test('after a timeout the session resynchronises and the late reply is not mistaken for the next one', async () => {
  const t = scripted({ '010C': null, '0105': '41052B\r>' });
  const s = new ElmSession(t, { defaultTimeout: 40 });
  await assert.rejects(s.command('010C'), (e) => e.kind === 'timeout');
  setTimeout(() => t.onData('410C1AF8\r>'), 20);
  assert.equal((await s.readPid(0x05)).value, 3);
  assert.equal(t.sent[1], ' ');
});

test('a left-over prompt does not shift later replies', async () => {
  const t = scripted({ '0105': '>41052B\r>' });
  const s = new ElmSession(t);
  assert.equal((await s.readPid(0x05)).value, 3);
});

test('STOPPED and lost frames are retried once', async () => {
  const s = new ElmSession(scripted({ '0105': ['STOPPED\r>', '41052B\r>'], '03': ['008\r0:430301710300\r>', '008\r0:430301710300\r1:05060000000000\r>'] }));
  assert.equal((await s.readPid(0x05)).value, 3);
  assert.equal((await s.request('03')).messages.length, 1);
});

test('init explains a car that does not answer', async () => {
  const ok = 'OK\r>';
  const s = new ElmSession(scripted({
    ATZ: 'ELM327 v1.5\r>', ATE0: ok, ATL0: ok, ATS0: ok, ATH0: ok, ATAT1: '?\r>', ATSP0: ok, '0100': 'SEARCHING...\rUNABLE TO CONNECT\r>',
  }));
  await assert.rejects(s.init(), (e) => e.kind === 'vehicle' && /UNABLE TO CONNECT/.test(e.message));
});

test('closing the adapter rejects waiting commands', async () => {
  const t = scripted({ '010C': null });
  const s = new ElmSession(t);
  const waiting = [s.command('010C'), s.command('0105')];
  t.close();
  for (const p of waiting) await assert.rejects(p, (e) => e.kind === 'closed');
  await assert.rejects(s.command('0105'), (e) => e.kind === 'closed');
});

test('refused clear is reported', async () => {
  const s = new ElmSession(scripted({ '04': '7F0422\r>' }));
  await assert.rejects(s.clearCodes(), (e) => /conditions not correct/.test(e.message));
});

test('two ECUs: supported PIDs are combined', async () => {
  const ok = 'OK\r>';
  const s = new ElmSession(scripted({
    ATZ: 'ELM327 v1.5\r>', ATE0: ok, ATL0: ok, ATS0: ok, ATH0: ok, ATAT1: ok, ATSP0: ok, ATDPN: 'A6\r>',
    '0100': '410008000000\r410000100000\r>',
  }));
  const { supported } = await s.init();
  assert.deepEqual([...supported], [0x05, 0x0c]);
});

test('poller delivers every supported value and the adapter voltage', async () => {
  const session = new ElmSession(fast());
  await session.init();
  const seen = new Map();
  const poller = new Poller(session, { onReading: (k, v) => seen.set(k, v) });
  const run = poller.start();
  for (let i = 0; i < 300 && !seen.has('adapterv'); i++) await new Promise((r) => setTimeout(r, 10));
  poller.stop();
  await run;
  for (const k of ['rpm', 'stft', 'tps', 'ect', 'iat', 'fss', 'ltft', 'maf', 'lambda', 'runtime', 'status', 'adapterv']) assert.ok(seen.has(k), k);
});

test('poller reports when the car stops answering', async () => {
  const s = new ElmSession(scripted({ '010C': 'NO DATA\r>', ATRV: '12.1V\r>' }));
  s.info.supported = new Set([0x0c]);
  let problem = null;
  const poller = new Poller(s, { onReading: () => {}, onProblem: (p) => { problem = p; } });
  const run = poller.start();
  await new Promise((r) => setTimeout(r, 60));
  poller.stop();
  await run;
  assert.ok(/not answering/.test(problem));
});

test('a mode 22 line in the PID table is tried, read and decoded', async () => {
  const ok = 'OK\r>';
  const line = { pid: 0x221234, key: 'test22', label: 'Test', unit: '%', bytes: 1, decimals: 1, tier: 'medium', decode: (d) => (d[0] * 100) / 255 };
  PIDS.push(line);
  PID_BY_ID.set(line.pid, line);
  try {
    const t = scripted({
      ATZ: 'ELM327 v1.5\r>', ATE0: ok, ATL0: ok, ATS0: ok, ATH0: ok, ATAT1: ok, ATSP0: ok, ATDPN: 'A6\r>',
      '0100': '410008000000\r>', '221234': ['62123480\r>', '62999980\r>', '7F2231\r>'],
    });
    const s = new ElmSession(t);
    assert.ok((await s.init()).supported.has(0x221234));
    assert.equal((await s.readPid(0x221234)).value.toFixed(1), '50.2');
    assert.equal((await s.readPid(0x221234)).value, null, 'answer to another PID');
    assert.deepEqual(await s.readPid(0x221234), { value: null, error: 'request out of range' });
  } finally {
    PIDS.pop();
    PID_BY_ID.delete(line.pid);
  }
});
