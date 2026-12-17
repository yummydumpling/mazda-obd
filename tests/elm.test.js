import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanLines, negativeResponse, parseProtocol, parseReply, parseVoltage, responsesFor, supportedFromMask } from '../js/obd/elm.js';

test('space-separated and compact replies parse the same', () => {
  assert.deepEqual(parseReply('41 0C 1A F8\r\r>').messages, [[0x41, 0x0c, 0x1a, 0xf8]]);
  assert.deepEqual(parseReply('410C1AF8\r\r>').messages, [[0x41, 0x0c, 0x1a, 0xf8]]);
});

test('echo, NUL bytes, prompt and SEARCHING are removed', () => {
  assert.deepEqual(cleanLines('010C\r41 0C 1A F8\r\r>', '010C'), ['41 0C 1A F8']);
  assert.deepEqual(cleanLines('01 0C\r41 0C 1A F8\r\r>', '010C'), ['41 0C 1A F8']);
  assert.deepEqual(parseReply('SEARCHING...\r\0' + '41 00 BE 3E B8 13\r\r>', '0100').messages, [[0x41, 0, 0xbe, 0x3e, 0xb8, 0x13]]);
  assert.deepEqual(parseReply('SEARCHING...41 00 BE 3E B8 13\r\r>', '0100').messages.length, 1);
  assert.deepEqual(parseReply('BUS INIT: ...OK\r41 00 BE 3E B8 13\r\r>', '0100').messages.length, 1);
});

test('error replies are recognised', () => {
  const cases = {
    'NO DATA': 'NO DATA', '?': '?', STOPPED: 'STOPPED', 'SEARCHING...\rUNABLE TO CONNECT': 'UNABLE TO CONNECT',
    'CAN ERROR': 'CAN ERROR', 'BUS INIT: ...ERROR': 'BUS INIT ERROR', 'BUFFER FULL': 'BUFFER FULL', 'BUS BUSY': 'BUS BUSY', ERR94: 'ADAPTER ERROR',
  };
  for (const [raw, error] of Object.entries(cases)) {
    const r = parseReply(`${raw}\r\r>`);
    assert.equal(r.error, error);
    assert.equal(r.messages.length, 0);
  }
  assert.equal(parseReply('41 0C 1A F8\r\r>').error, null);
});

test('a line flagged as corrupt is dropped', () => {
  const r = parseReply('41 0C 1A F8 <DATA ERROR\r\r>');
  assert.equal(r.error, 'DATA ERROR');
  assert.equal(r.messages.length, 0);
});

test('multi-frame reply is joined and cut to its byte count', () => {
  const expected = [0x43, 4, 0x01, 0x71, 0x03, 0x00, 0x05, 0x06, 0x04, 0x20];
  assert.deepEqual(parseReply('00A\r0: 43 04 01 71 03 00\r1: 05 06 04 20 00 00 00\r\r>').messages, [expected]);
  assert.deepEqual(parseReply('00A\r0:430401710300\r1:05060420000000\r\r>').messages, [expected]);
});

test('multi-frame reply longer than 16 frames wraps its frame counter', () => {
  const total = 6 + 17 * 7;
  const bytes = Array.from({ length: total }, (_, i) => i & 255);
  const hex = (b) => b.map((x) => x.toString(16).padStart(2, '0')).join('');
  const lines = [total.toString(16).padStart(3, '0'), `0:${hex(bytes.slice(0, 6))}`];
  for (let i = 6, seq = 1; i < total; i += 7, seq++) lines.push(`${(seq & 15).toString(16)}:${hex(bytes.slice(i, i + 7))}`);
  assert.deepEqual(parseReply(`${lines.join('\r')}\r\r>`).messages, [bytes]);
});

test('a lost frame is reported instead of returning half a message', () => {
  const r = parseReply('00A\r0: 43 04 01 71 03 00\r\r>');
  assert.equal(r.incomplete, true);
  assert.deepEqual(r.messages, []);
});

test('two ECUs answer with single frames', () => {
  const r = parseReply('41 00 BE 3E B8 13\r41 00 80 00 00 01\r\r>', '0100');
  assert.equal(r.messages.length, 2);
  assert.deepEqual(responsesFor(r, 1, 0), [[0xbe, 0x3e, 0xb8, 0x13], [0x80, 0, 0, 1]]);
});

test('one ECU answers with several frames, the other with one', () => {
  const r = parseReply('43 01 C1 00\r008\r0: 43 03 01 71 03 00\r1: 05 06 00 00 00 00 00\r\r>');
  assert.deepEqual(r.messages, [[0x43, 1, 0xc1, 0], [0x43, 3, 1, 0x71, 3, 0, 5, 6]]);
});

test('two interleaved multi-frame replies are kept apart', () => {
  const r = parseReply('00A\r0: 43 04 01 71 03 00\r008\r0: 43 03 C1 00 C1 21\r1: 05 06 04 20 00 00 00\r1: C1 55 00 00 00 00 00\r\r>');
  assert.deepEqual(r.messages, [[0x43, 4, 1, 0x71, 3, 0, 5, 6, 4, 0x20], [0x43, 3, 0xc1, 0, 0xc1, 0x21, 0xc1, 0x55]]);
});

test('responsesFor ignores replies to another request', () => {
  assert.deepEqual(responsesFor(parseReply('41 0D 00\r\r>'), 1, 0x0c), []);
});

test('negative responses are explained', () => {
  assert.ok(negativeResponse(parseReply('7F 04 22\r\r>'), 4).includes('conditions not correct'));
  assert.equal(negativeResponse(parseReply('7F 04 78\r44\r\r>'), 4), null);
});

test('protocol, voltage and support mask', () => {
  assert.deepEqual(parseProtocol('A6\r\r>'), { id: '6', auto: true, can: true, name: 'CAN 11-bit 500k' });
  assert.equal(parseProtocol('3\r\r>').can, false);
  assert.equal(parseProtocol('A\r\r>').id, 'A');
  assert.equal(parseProtocol('?\r\r>').can, null);
  assert.equal(parseVoltage('12.6V\r\r>'), 12.6);
  assert.equal(parseVoltage('?\r\r>'), null);
  assert.deepEqual(supportedFromMask(0, [0x80, 0, 0, 1]), [1, 0x20]);
  assert.deepEqual(supportedFromMask(0x20, [0, 0x10, 0, 0]), [0x2c]);
});
