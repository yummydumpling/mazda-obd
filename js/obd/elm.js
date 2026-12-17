// Parsing of raw ELM327 text replies into bytes. No browser APIs here, so it runs in Node too.

// Order matters: the first match wins.
const ERRORS = [
  ['UNABLE TO CONNECT', /UNABLE ?TO ?CONNECT/],
  ['BUS INIT ERROR', /BUS ?INIT.*ERROR/],
  ['NO DATA', /NO ?DATA/],
  ['CAN ERROR', /CAN ?ERROR/],
  ['STOPPED', /STOPPED/],
  ['BUFFER FULL', /BUFFER ?FULL/],
  ['BUS BUSY', /BUS ?BUSY/],
  ['BUS ERROR', /BUS ?ERROR/],
  ['DATA ERROR', /DATA ?ERROR/],
  ['RX ERROR', /RX ?ERROR/],
  ['FB ERROR', /FB ?ERROR/],
  ['LV RESET', /LV ?RESET/],
  ['ADAPTER ERROR', /\bERR\d\d/],
  ['?', /^\?$/],
];

/** Split a raw reply into clean upper-case lines: no prompt, echo, NULs or progress text. */
export function cleanLines(raw, command = '') {
  const echo = command.replace(/\s/g, '').toUpperCase();
  return String(raw)
    .replace(/\0/g, '')
    .replace(/>/g, '')
    .toUpperCase()
    .split(/[\r\n]+/)
    // "SEARCHING..." and "BUS INIT: ...OK" can share a line with the real data.
    .map((l) => l.replace(/SEARCHING\.*/g, '').replace(/BUS ?INIT: ?\.*(OK)?(?!.*ERROR)/g, '').trim())
    .filter((l) => l && l.replace(/\s/g, '') !== echo);
}

function hexToBytes(hex) {
  const out = [];
  for (let i = 0; i < hex.length; i += 2) out.push(parseInt(hex.slice(i, i + 2), 16));
  return out;
}

/**
 * Parse a reply to an OBD request.
 * Returns { lines, error, messages, incomplete }: `messages` holds one byte array per ECU message,
 * with ISO-TP multi-frame replies already joined and cut to their stated length.
 */
export function parseReply(raw, command = '') {
  const lines = cleanLines(raw, command);
  let error = null;
  const entries = []; // in arrival order; multi-frame entries are filled in as frames arrive
  const lengths = []; // byte-count lines not yet claimed by a "0:" frame

  for (const line of lines) {
    const hit = ERRORS.find(([, re]) => re.test(line));
    if (hit) {
      error = error ?? hit[0];
      continue; // a line flagged "<DATA ERROR" is corrupt, so its bytes are dropped too
    }
    const s = line.replace(/\s/g, '');

    // Byte-count line that announces a multi-frame reply, e.g. "00A"
    if (/^[0-9A-F]{3}$/.test(s)) {
      lengths.push(parseInt(s, 16));
      continue;
    }

    // Frame of a multi-frame reply, e.g. "1:0300050600"
    const frame = /^([0-9A-F]):((?:[0-9A-F]{2})+)$/.exec(s);
    if (frame) {
      const seq = parseInt(frame[1], 16);
      const bytes = hexToBytes(frame[2]);
      // With headers off, frames of two ECUs may interleave: give each frame to the first
      // message still waiting for that sequence number.
      const open = entries.find((e) => e.multi && e.next === seq && e.bytes.length < e.length);
      if (open) {
        open.bytes.push(...bytes);
        open.next = (seq + 1) & 15;
      } else if (seq === 0) {
        entries.push({ multi: true, length: lengths.shift() ?? Infinity, bytes, next: 1 });
      }
      continue;
    }

    if (/^(?:[0-9A-F]{2})+$/.test(s)) entries.push({ multi: false, bytes: hexToBytes(s) });
  }

  const messages = [];
  let incomplete = false;
  for (const e of entries) {
    if (e.multi && e.length !== Infinity && e.bytes.length < e.length) {
      incomplete = true; // a frame was lost: half a list of codes is worse than a retry
      continue;
    }
    messages.push(e.multi && e.length !== Infinity ? e.bytes.slice(0, e.length) : e.bytes);
  }
  return { lines, error, messages, incomplete };
}

/** Data bytes of every message that answers `mode` (and `pid`, if given), one entry per ECU. */
export function responsesFor(parsed, mode, pid = null) {
  return parsed.messages
    .filter((m) => m[0] === mode + 0x40 && (pid === null || m[1] === pid))
    .map((m) => m.slice(pid === null ? 1 : 2));
}

const NEGATIVE = {
  0x10: 'general reject',
  0x11: 'service not supported',
  0x12: 'request not supported',
  0x21: 'ECU busy, try again',
  0x22: 'conditions not correct (try ignition on, engine off)',
  0x31: 'request out of range',
  0x33: 'security access denied',
  0x78: 'response pending',
};

/** An ECU refusal (7F xx code) for `mode`, as text, or null. */
export function negativeResponse(parsed, mode) {
  const m = parsed.messages.find((x) => x[0] === 0x7f && x[1] === mode && x[2] !== 0x78);
  return m ? (NEGATIVE[m[2]] ?? `code 0x${(m[2] ?? 0).toString(16)}`) : null;
}

const PROTOCOLS = {
  1: 'SAE J1850 PWM', 2: 'SAE J1850 VPW', 3: 'ISO 9141-2',
  4: 'ISO 14230-4 KWP (5 baud)', 5: 'ISO 14230-4 KWP (fast)',
  6: 'CAN 11-bit 500k', 7: 'CAN 29-bit 500k', 8: 'CAN 11-bit 250k', 9: 'CAN 29-bit 250k',
  A: 'SAE J1939 CAN', B: 'User CAN 1', C: 'User CAN 2',
};

/** Parse the ATDPN reply. "A6" means protocol 6, found automatically. */
export function parseProtocol(raw) {
  const s = (cleanLines(raw, 'ATDPN').find((l) => /^A?[0-9A-C]$/.test(l.replace(/\s/g, ''))) ?? '').replace(/\s/g, '');
  if (!s) return { id: null, auto: false, can: null, name: 'Unknown protocol' };
  const auto = s.length === 2;
  const id = auto ? s[1] : s;
  return { id, auto, can: /[6-9A-C]/.test(id), name: PROTOCOLS[id] ?? `Protocol ${id}` };
}

/** "12.6V" -> 12.6, or null. */
export function parseVoltage(raw) {
  const m = /(\d{1,2}\.\d{1,2})\s*V?/i.exec(String(raw));
  return m ? Number(m[1]) : null;
}

/** PIDs flagged in a 4-byte support mask that follows `base` (0x00, 0x20, 0x40 ...). */
export function supportedFromMask(base, bytes) {
  const out = [];
  for (let i = 0; i < 32; i++) {
    if (((bytes[i >> 3] ?? 0) >> (7 - (i & 7))) & 1) out.push(base + i + 1);
  }
  return out;
}

export const hex2 = (n) => n.toString(16).toUpperCase().padStart(2, '0');
