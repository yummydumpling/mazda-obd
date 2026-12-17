import test from 'node:test';
import assert from 'node:assert/strict';
import { decodePid, formatValue, fuelStatusText, PIDS } from '../js/obd/pids.js';
import { decodeDtc, decodeFreeze, describeDtc, freezeTrigger, parseDtcs } from '../js/obd/dtc.js';
import { parseReply } from '../js/obd/elm.js';
import { pickCharacteristics } from '../js/obd/ble-pick.js';

const near = (a, b, eps = 0.01) => assert.ok(Math.abs(a - b) <= eps, `${a} is not close to ${b}`);
const msgs = (raw) => parseReply(raw).messages;

test('every PID formula from the specification', () => {
  near(decodePid(0x04, [255]), 100);
  assert.equal(decodePid(0x05, [43]), 3);
  near(decodePid(0x06, [134]), 4.69);
  near(decodePid(0x07, [118]), -7.81);
  assert.equal(decodePid(0x0b, [35]), 35);
  assert.equal(decodePid(0x0c, [0x1a, 0xf8]), 1726);
  assert.equal(decodePid(0x0d, [50]), 50);
  assert.equal(decodePid(0x0e, [148]), 10);
  assert.equal(decodePid(0x0f, [0]), -40);
  near(decodePid(0x10, [1, 4]), 2.6);
  near(decodePid(0x11, [37]), 14.51);
  near(decodePid(0x14, [90, 255]), 0.45);
  near(decodePid(0x15, [124, 255]), 0.62);
  near(decodePid(0x24, [0x80, 0, 0, 0]), 1);
  near(decodePid(0x34, [0x73, 0x33, 0x80, 0]), 0.9, 0.001);
  assert.equal(decodePid(0x1f, [1, 0]), 256);
  assert.equal(decodePid(0x21, [0, 112]), 112);
  assert.equal(decodePid(0x31, [8, 92]), 2140);
  near(decodePid(0x42, [0x37, 0x78]), 14.2);
  assert.equal(decodePid(0x46, [43]), 3);
  assert.equal(decodePid(0x03, [2, 0]), 2);
  assert.deepEqual(decodePid(0x01, [0x83, 7, 0x65, 4]), { mil: true, count: 3 });
  assert.deepEqual(decodePid(0x01, [0, 7, 0x65, 4]), { mil: false, count: 0 });
});

test('short replies and unknown PIDs give null', () => {
  assert.equal(decodePid(0x0c, [0x1a]), null);
  assert.equal(decodePid(0x05, []), null);
  assert.equal(decodePid(0x99, [1]), null);
  assert.equal(new Set(PIDS.map((p) => p.pid)).size, PIDS.length);
});

test('values are formatted for display', () => {
  assert.equal(formatValue('stft', 4.69), '+4.7');
  assert.equal(formatValue('stft', -0.02), '0.0');
  assert.equal(formatValue('rpm', null), '–');
  assert.equal(formatValue('fss', 1), 'Open loop (cold)');
  assert.equal(formatValue('status', { mil: true, count: 1 }), 'ON, 1 code');
  assert.equal(fuelStatusText(16), 'Closed loop (fault)');
});

test('code letters and digits', () => {
  assert.equal(decodeDtc(0x01, 0x71), 'P0171');
  assert.equal(decodeDtc(0x43, 0x00), 'C0300');
  assert.equal(decodeDtc(0x92, 0x34), 'B1234');
  assert.equal(decodeDtc(0xc1, 0x00), 'U0100');
  assert.equal(decodeDtc(0x2a, 0xbc), 'P2ABC');
});

test('CAN codes: the first byte is the count', () => {
  assert.deepEqual(parseDtcs(msgs('43 00'), 3, true), []);
  assert.deepEqual(parseDtcs(msgs('43 01 01 71'), 3, true), ['P0171']);
  assert.deepEqual(parseDtcs(msgs('43 02 01 71 05 06'), 3, true), ['P0171', 'P0506']);
  // Padding after the stated count is not a code
  assert.deepEqual(parseDtcs(msgs('43 01 01 71 AA AA'), 3, true), ['P0171']);
});

test('CAN codes in a multi-frame reply, and from two ECUs', () => {
  assert.deepEqual(parseDtcs(msgs('00A\r0: 43 04 01 71 03 00\r1: 05 06 04 20 00 00 00'), 3, true), ['P0171', 'P0300', 'P0506', 'P0420']);
  assert.deepEqual(parseDtcs(msgs('43 01 01 71\r43 01 C1 00'), 3, true), ['P0171', 'U0100']);
  assert.deepEqual(parseDtcs(msgs('43 01 01 71\r43 01 01 71'), 3, true), ['P0171']);
});

test('older protocols: three codes per line, 0000 skipped', () => {
  assert.deepEqual(parseDtcs(msgs('43 01 71 05 06 00 00'), 3, false), ['P0171', 'P0506']);
  assert.deepEqual(parseDtcs(msgs('43 01 71 05 06 03 01\r43 03 02 00 00 00 00'), 3, false), ['P0171', 'P0506', 'P0301', 'P0302']);
  assert.deepEqual(parseDtcs(msgs('43 00 00 00 00 00 00'), 3, false), []);
});

test('pending and permanent codes use their own reply byte', () => {
  assert.deepEqual(parseDtcs(msgs('47 01 05 05'), 7, true), ['P0505']);
  assert.deepEqual(parseDtcs(msgs('4A 01 04 20'), 10, true), ['P0420']);
  assert.deepEqual(parseDtcs(msgs('43 01 05 05'), 7, true), []);
});

test('format is guessed when the protocol is unknown', () => {
  assert.deepEqual(parseDtcs(msgs('43 01 01 71'), 3, null), ['P0171']);
  assert.deepEqual(parseDtcs(msgs('43 01 71 00 00 00 00'), 3, null), ['P0171']);
});

test('freeze frame', () => {
  assert.equal(freezeTrigger(msgs('42 02 00 01 71')), 'P0171');
  assert.equal(freezeTrigger(msgs('42 02 00 00 00')), null);
  assert.equal(freezeTrigger([]), null);
  assert.equal(decodeFreeze(msgs('42 0C 00 0E 10'), 0x0c), 900);
  assert.equal(decodeFreeze(msgs('42 05 00 46'), 0x05), 30);
  assert.equal(decodeFreeze(msgs('42 05 00 46'), 0x0f), null);
});

test('descriptions', () => {
  assert.equal(describeDtc('P0171'), 'System too lean (bank 1)');
  assert.ok(describeDtc('P1345').startsWith('Manufacturer-specific'));
  for (const c of ['P0100', 'P0175', 'P0300', 'P0304', 'P0325', 'P0335', 'P0340', 'P0420', 'P0440', 'P0456', 'P0500', 'P0505', 'P0507', 'P0560', 'P0563', 'P0603', 'P0704']) {
    assert.ok(!describeDtc(c).startsWith('No built-in'), c);
  }
});

test('adapter characteristics are picked automatically', () => {
  const u = (s) => `0000${s}-0000-1000-8000-00805f9b34fb`;
  const fff0 = { uuid: u('fff0'), characteristics: [{ uuid: u('fff2'), writeWithoutResponse: true }, { uuid: u('fff1'), notify: true }] };
  const battery = { uuid: u('180f'), characteristics: [{ uuid: u('2a19'), notify: true }] };
  assert.deepEqual(pickCharacteristics([battery, fff0])[0], { service: u('fff0'), notify: u('fff1'), write: u('fff2') });
  // One characteristic for both directions
  const ffe0 = { uuid: u('ffe0'), characteristics: [{ uuid: u('ffe1'), notify: true, write: true }] };
  assert.deepEqual(pickCharacteristics([ffe0]), [{ service: u('ffe0'), notify: u('ffe1'), write: u('ffe1') }]);
  // Known service with unusual characteristics still gives a result
  const odd = { uuid: u('18f0'), characteristics: [{ uuid: u('aaa1'), indicate: true }, { uuid: u('aaa2'), write: true }] };
  assert.deepEqual(pickCharacteristics([odd]), [{ service: u('18f0'), notify: u('aaa1'), write: u('aaa2') }]);
  assert.deepEqual(pickCharacteristics([battery]), []);
});
