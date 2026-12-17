// PID table. To add a PID, add a line here: polling and the "all values" grid pick it up.
// `tier` sets how often it is polled (see poller.js). To record it too, see FIELDS in analysis.js.
// A maker-specific mode 22 PID is written with its mode in front: 0x221234 is PID 1234 in mode 22.

const word = (d) => 256 * d[0] + d[1];
const percent = (d) => (d[0] * 100) / 255;
const trim = (d) => ((d[0] - 128) * 100) / 128;
const temp = (d) => d[0] - 40;

export const PIDS = [
  // pid, key, label, unit, data bytes, decimals, tier, decode
  [0x0c, 'rpm', 'Engine speed', 'rpm', 2, 0, 'fast', (d) => word(d) / 4],
  [0x06, 'stft', 'Short-term fuel trim', '%', 1, 1, 'fast', trim],
  [0x11, 'tps', 'Throttle', '%', 1, 1, 'fast', percent],
  [0x05, 'ect', 'Coolant', '°C', 1, 0, 'medium', temp],
  [0x0f, 'iat', 'Intake air', '°C', 1, 0, 'medium', temp],
  [0x03, 'fss', 'Fuel system', '', 1, 0, 'medium', (d) => d[0]],
  [0x07, 'ltft', 'Long-term fuel trim', '%', 1, 1, 'medium', trim],
  [0x10, 'maf', 'Air flow (MAF)', 'g/s', 2, 2, 'medium', (d) => word(d) / 100],
  [0x0d, 'spd', 'Speed', 'km/h', 1, 0, 'medium', (d) => d[0]],
  [0x04, 'load', 'Engine load', '%', 1, 0, 'medium', percent],
  [0x0b, 'map', 'Intake pressure', 'kPa', 1, 0, 'medium', (d) => d[0]],
  [0x0e, 'ign', 'Ignition advance', '°', 1, 1, 'medium', (d) => d[0] / 2 - 64],
  [0x42, 'ecuv', 'ECU voltage', 'V', 2, 2, 'medium', (d) => word(d) / 1000],
  [0x24, 'lambda', 'Lambda (wideband)', 'λ', 4, 3, 'medium', (d) => (word(d) * 2) / 65536],
  [0x34, 'lambda', 'Lambda (wideband)', 'λ', 4, 3, 'medium', (d) => (word(d) * 2) / 65536],
  [0x14, 'o2s1', 'O2 sensor 1', 'V', 2, 2, 'medium', (d) => d[0] / 200],
  [0x15, 'o2s2', 'O2 sensor 2', 'V', 2, 2, 'medium', (d) => d[0] / 200],
  [0x1f, 'runtime', 'Time since start', 's', 2, 0, 'rare', word],
  [0x01, 'status', 'Warning light', '', 4, 0, 'rare', (d) => ({ mil: (d[0] & 0x80) !== 0, count: d[0] & 0x7f })],
  [0x46, 'amb', 'Ambient air', '°C', 1, 0, 'rare', temp],
  [0x21, 'milkm', 'Distance with warning light on', 'km', 2, 0, 'rare', word],
  [0x31, 'clrkm', 'Distance since codes cleared', 'km', 2, 0, 'rare', word],
].map(([pid, key, label, unit, bytes, decimals, tier, decode]) => ({ pid, key, label, unit, bytes, decimals, tier, decode }));

export const isMode22 = (pid) => pid > 0xff;

export const PID_BY_ID = new Map(PIDS.map((p) => [p.pid, p]));
export const PID_BY_KEY = new Map([...PIDS].reverse().map((p) => [p.key, p]));

/** Decode the data bytes of a PID; null if the PID is unknown or the reply is too short. */
export function decodePid(pid, data) {
  const def = PID_BY_ID.get(pid);
  if (!def || !data) return null;
  // The wideband formulas only need the first two of the four bytes.
  const need = def.key === 'lambda' ? 2 : def.key === 'status' || def.key === 'o2s1' || def.key === 'o2s2' ? 1 : def.bytes;
  return data.length < need ? null : def.decode(data);
}

const FUEL_STATUS = {
  0: 'Off',
  1: 'Open loop (cold)',
  2: 'Closed loop',
  4: 'Open loop (load/decel)',
  8: 'Open loop (fault)',
  16: 'Closed loop (fault)',
};
export const fuelStatusText = (v) => (v === null || v === undefined ? '–' : FUEL_STATUS[v] ?? `Unknown (${v})`);

/** Format a decoded value for display, without the unit. */
export function formatValue(key, v) {
  if (v === null || v === undefined) return '–';
  if (key === 'fss') return fuelStatusText(v);
  if (key === 'status') return `${v.mil ? 'ON' : 'Off'}, ${v.count} code${v.count === 1 ? '' : 's'}`;
  const decimals = PID_BY_KEY.get(key)?.decimals ?? 1;
  const s = v.toFixed(decimals);
  const clean = Number(s) === 0 ? (0).toFixed(decimals) : s; // no "-0.0"
  return (key === 'stft' || key === 'ltft') && Number(clean) > 0 ? `+${clean}` : clean;
}
