import test from 'node:test';
import assert from 'node:assert/strict';
import { bandStats, buildPacket, downsample, emptyRows, FIELDS, healthChecks, rowsToCsv } from '../js/analysis.js';
import { defaultIntervals, parseDate, reminders } from '../js/car.js';
import { createAccumulator, createSseParser, echoContent, textOf } from '../js/claude.js';
import { carState } from '../js/obd/simulator.js';

const SERVICE = [{ date: '2026-06', odometer: null, category: 'lpg', work: 'LPG filters replaced', parts: 'Sample filter', cost: null, notes: '' }];

/** A 2 Hz recording of the simulated cold start. */
function simulatedRows(seconds) {
  const rows = emptyRows();
  for (let t = 0; t < seconds; t += 0.5) {
    const s = carState(t);
    rows.t.push(t);
    for (const f of FIELDS) rows[f].push(f === 'rpmMin' || f === 'rpmMax' ? s.rpm : s[f] ?? null);
  }
  return rows;
}
function rowsFrom(rpm, extra = {}) {
  const rows = emptyRows();
  rpm.forEach((v, i) => {
    rows.t.push(i * 0.5);
    for (const f of FIELDS) rows[f].push(f.startsWith('rpm') ? v : f === 'ect' ? 10 : extra[f] ?? null);
  });
  return rows;
}

test('band statistics of a simulated cold start', () => {
  const stats = bandStats(simulatedRows(900));
  assert.deepEqual(stats.map((s) => s.band), ['<20 °C', '20–40 °C', '40–60 °C', '60–80 °C', '>80 °C']);
  assert.ok(stats[0].hunting > 80);
  assert.ok(stats[4].hunting < 30);
  assert.ok(stats[0].rpmMean > stats[4].rpmMean);
  assert.equal(stats[0].fss[0].value, 1);
  assert.equal(stats[4].fss[0].value, 2);
  assert.ok(Math.abs(stats[2].ltft - 4.7) < 0.01);
  assert.ok(stats[0].rpmMin > 0, 'standing still before the start is not a stall');
});

test('dips are counted once each; stalls count, switching off does not', () => {
  const idle = Array(10).fill(900);
  const [s] = bandStats(rowsFrom([0, 0, 250, ...idle, 550, 500, 560, ...idle, 400, 0, 0, 250, ...idle, 0, 0, 0]));
  assert.equal(s.dips, 2);
  assert.equal(s.rpmMin, 0);
  const [clean] = bandStats(rowsFrom([0, ...idle, 0, 0]));
  assert.equal(clean.dips, 0);
  assert.equal(clean.rpmMin, 900);
  const [stalled] = bandStats(rowsFrom([0, ...idle, 0, 0]), [{ t: 5.5, type: 'Stall' }]);
  assert.equal(stalled.dips, 1);
  assert.equal(stalled.rpmMin, 0);
  assert.deepEqual(bandStats(rowsFrom([0, 0, 0])), []);
});

test('downsampling keeps at most 160 rows and the rpm extremes', () => {
  const rows = simulatedRows(900);
  rows.rpmMin[777] = 123;
  rows.rpmMax[778] = 3456;
  const d = downsample(rows);
  assert.ok(d.t.length <= 160 && d.t.length > 100);
  assert.ok(d.rpmMin.includes(123));
  assert.ok(d.rpmMax.includes(3456));
  assert.equal(downsample(rowsFrom([900, 901, 902])).t.length, 3);
});

test('CSV leaves out empty columns and carries events', () => {
  const csv = rowsToCsv(rowsFrom([900, 910, 920]), { events: [{ t: 0.7, type: 'Note', note: 'fan, "loud"' }] }).split('\n');
  assert.equal(csv[0], 't,rpm,rpmMin,rpmMax,ect,event');
  assert.equal(csv[1], '0.0,900,900,900,10,');
  assert.equal(csv[2], '0.5,910,910,910,10,"Note: fan, ""loud"""');
});

const series = (fn, now = 100, seconds = 25) => Array.from({ length: seconds * 4 }, (_, i) => ({ t: now - seconds + (i + 1) / 4, v: fn(i) }));
const check = (input, id) => healthChecks({ now: 100, ...input }).find((c) => c.id === id);

test('health checks wait without data', () => {
  assert.ok(healthChecks({ now: 100 }).every((c) => c.status === 'wait'));
});

test('coolant sensor check needs a cold start', () => {
  assert.equal(check({ cold: { ect: 5, iat: 4, rpm: 0, runtime: 0 } }, 'coolant').status, 'ok');
  assert.equal(check({ cold: { ect: 20, iat: 4, rpm: 0, runtime: 0 } }, 'coolant').status, 'warn');
  assert.equal(check({ cold: { ect: 20, iat: 4, rpm: 900, runtime: 600 } }, 'coolant').status, 'wait');
  assert.equal(check({ cold: { ect: 70, iat: 30, rpm: 0, runtime: 0 } }, 'coolant').status, 'wait');
});

test('idle checks: trim, hunting, air flow, voltage', () => {
  const idle = { rpm: series(() => 760), tps: series(() => 14.5), spd: series(() => 0), ect: series(() => 88), fss: series(() => 2) };
  const trims = (s, l) => ({ ...idle, stft: series(() => s), ltft: series(() => l) });
  assert.equal(check({ history: trims(2, 4) }, 'trim').status, 'ok');
  assert.equal(check({ history: trims(4, 8) }, 'trim').status, 'warn');
  assert.equal(check({ history: trims(-4, -8) }, 'trim').status, 'warn');
  assert.equal(check({ history: { ...trims(4, 8), fss: series(() => 1) } }, 'trim').status, 'wait');
  assert.equal(check({ history: idle }, 'hunting').status, 'ok');
  assert.equal(check({ history: { ...idle, rpm: series((i) => 900 + 150 * Math.sin(i / 3)) } }, 'hunting').status, 'warn');
  assert.equal(check({ history: { ...idle, rpm: series((i) => 900 + 150 * Math.sin(i / 3)), tps: series((i) => (i > 50 ? 30 : 14)) } }, 'hunting').status, 'wait');
  assert.equal(check({ history: { ...idle, maf: series(() => 2.6) } }, 'maf').status, 'ok');
  assert.equal(check({ history: { ...idle, maf: series(() => 1.1) } }, 'maf').status, 'warn');
  assert.equal(check({ history: { ...idle, volt: series(() => 14.2) } }, 'volt').status, 'ok');
  assert.equal(check({ history: { ...idle, volt: series(() => 12.6) } }, 'volt').status, 'warn');
  assert.equal(check({ history: { ...idle, volt: series(() => 15.1) } }, 'volt').status, 'warn');
});

test('diagnosis packet contains only what was chosen and flags demo data', () => {
  const recording = { name: 'Cold start', demo: true, started: '2026-12-16T06:00:00.000Z', duration: 600, notes: '', events: [{ t: 61, type: 'Clutch released' }], rows: simulatedRows(600), cold: { ect: 3, iat: 4, rpm: 0 } };
  const codes = { date: '2026-12-16T06:20:00.000Z', odometer: 123400, mil: true, stored: { status: 'ok', codes: ['P0171'] }, pending: { status: 'ok', codes: [] }, permanent: { status: 'unsupported', codes: [] }, freeze: { code: 'P0171', values: [{ pid: 0x0c, value: 900 }] } };
  const p = buildPacket({ question: 'Why?', profile: 'Test car', recording, codes, service: SERVICE });
  for (const s of ['SIMULATED DEMO DATA', '# Question\nWhy?', 'Test car', '| <20 °C |', '1:01 Clutch released', 'P0171: System too lean', 'Permanent: not supported', 'Engine speed: 900 rpm', 'Sample filter']) assert.ok(p.includes(s), s);
  const csv = p.split('```csv\n')[1].split('\n```')[0].split('\n');
  assert.ok(csv.length <= 161);
  const small = buildPacket({ question: 'Why?' });
  assert.ok(!small.includes('Test car') && !small.includes('DEMO'));
});

test('reminders use distance and time since the last entry', () => {
  const today = new Date(2026, 11, 16);
  const r = Object.fromEntries(reminders(SERVICE, defaultIntervals(), 123400, today).map((x) => [x.id, x]));
  assert.equal(r.oil.state, 'none');
  assert.equal(r.lpg.state, 'ok');
  assert.equal(r.lpg.missingKm, true);
  assert.ok(Math.abs(r.lpg.fraction - 6.5 / 12) < 0.02);
  assert.equal(r.belt, undefined);
  const oil = (odo, date) => reminders([{ date, category: 'oil', odometer: 120000 }], defaultIntervals(), odo, today).find((x) => x.id === 'oil').state;
  assert.equal(oil(123000, '2026-10-01'), 'ok');
  assert.equal(oil(129000, '2026-10-01'), 'soon');
  assert.equal(oil(130000, '2026-10-01'), 'due');
  assert.equal(oil(123000, '2025-11'), 'due');
  assert.equal(parseDate('2025').getFullYear(), 2025);
  assert.equal(parseDate('soon'), null);
});

test('streamed answer is rebuilt exactly, in chunks of any size', () => {
  const events = [
    { type: 'message_start', message: { model: 'claude-opus-5-5', usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'abc' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'ping' },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'Air ' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'leak – maybe\n\nyes' } },
    { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ];
  const wire = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
  for (const size of [1, 7, 1000]) {
    const acc = createAccumulator();
    const feed = createSseParser((e) => acc.push(e));
    for (let i = 0; i < wire.length; i += size) feed(wire.slice(i, i + size));
    assert.equal(textOf(acc.message.content), 'Air leak – maybe\n\nyes');
    assert.deepEqual(acc.message.content[0], { type: 'thinking', thinking: '', signature: 'abc' });
    assert.equal(acc.message.stop_reason, 'end_turn');
    assert.deepEqual(acc.message.usage, { input_tokens: 10, output_tokens: 5 });
  }
});

test('thinking before a model fallback is not sent back', () => {
  const normal = [{ type: 'thinking', signature: 'a' }, { type: 'text', text: 'x' }];
  assert.deepEqual(echoContent(normal), normal);
  const switched = [{ type: 'thinking', signature: 'a' }, { type: 'text', text: 'x' }, { type: 'fallback' }, { type: 'thinking', signature: 'b' }, { type: 'text', text: 'y' }];
  assert.deepEqual(echoContent(switched), switched.slice(1));
});

test('recordings made before a field was added still export', () => {
  const rows = { ...emptyRows(), t: [0, 0.5], rpm: [900, 910] };
  delete rows.lambda;
  assert.equal(downsample(rows).lambda[0], null);
  assert.equal(rowsToCsv(rows).split('\n')[0], 't,rpm');
});
