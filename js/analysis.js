// Statistics, health checks, downsampling and the diagnosis packet. Pure functions, tested in Node.
import { formatValue, fuelStatusText, PID_BY_ID, PID_BY_KEY } from './obd/pids.js';
import { describeDtc } from './obd/dtc.js';

/** Columns of a recording. `rpm` is the average of the readings within each sample. */
export const FIELDS = ['rpm', 'rpmMin', 'rpmMax', 'ect', 'iat', 'stft', 'ltft', 'maf', 'tps', 'volt', 'fss', 'load', 'spd', 'map', 'ign', 'lambda', 'o2s2'];

const RUNNING_RPM = 300; // below this the engine is stopped or cranking
const DIP_RPM = 600;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
export const mean = (a) => {
  const x = a.filter(isNum);
  return x.length ? x.reduce((s, v) => s + v, 0) / x.length : null;
};
export const stdDev = (a) => {
  const x = a.filter(isNum);
  if (x.length < 2) return null;
  const m = mean(x);
  return Math.sqrt(x.reduce((s, v) => s + (v - m) ** 2, 0) / x.length);
};
const minOf = (a) => a.filter(isNum).reduce((m, v) => (m === null || v < m ? v : m), null);
const maxOf = (a) => a.filter(isNum).reduce((m, v) => (m === null || v > m ? v : m), null);

export const emptyRows = () => Object.fromEntries(['t', ...FIELDS].map((f) => [f, []]));

// ---------- Recording statistics ----------

export const BANDS = [
  { label: '<20 °C', lo: -Infinity, hi: 20 },
  { label: '20–40 °C', lo: 20, hi: 40 },
  { label: '40–60 °C', lo: 40, hi: 60 },
  { label: '60–80 °C', lo: 60, hi: 80 },
  { label: '>80 °C', lo: 80, hi: Infinity },
];

/**
 * Samples between the first start and the final switch-off. Without this, the time before cranking
 * and after turning the key would count as stalls. A tapped Stall event keeps a final stall in.
 */
function engineSpan(rows, events = []) {
  const low = (i) => rows.rpmMin[i] ?? rows.rpm[i];
  const running = (i) => isNum(rows.rpm[i]) && rows.rpm[i] >= RUNNING_RPM;
  const n = rows.t.length;
  let first = 0;
  while (first < n && !running(first)) first++;
  let last = n - 1;
  while (last > first && !running(last)) last--;
  if (first >= n) return null;
  if (last < n - 1 && events.some((e) => e.type === 'Stall' && e.t >= rows.t[last] - 10)) last++;
  // The sample in which the engine starts or is switched off mixes running and stopped readings.
  const edge = (i) => (i === first && first > 0) || (i === last && last < n - 1 && !events.some((e) => e.type === 'Stall' && e.t >= rows.t[last] - 10));
  return { first, last, low: (i) => (edge(i) ? rows.rpm[i] : low(i)), running };
}

/** Spread of rpm around its 20 s average: shows hunting without the slow warm-up drop in idle speed. */
function rollingSd(rows, indexes, seconds = 20) {
  const sds = [];
  let window = [];
  for (const i of indexes) {
    if (window.length && rows.t[i] - rows.t[window[0]] >= seconds) {
      sds.push(stdDev(window.map((j) => rows.rpm[j])));
      window = [];
    }
    window.push(i);
  }
  if (window.length >= 10) sds.push(stdDev(window.map((j) => rows.rpm[j])));
  return mean(sds);
}

/** One stats row per coolant temperature band that has data. */
export function bandStats(rows, events = []) {
  const span = engineSpan(rows, events);
  if (!span) return [];
  const groups = BANDS.map(() => []);
  let ect = null;
  const bandOf = [];
  for (let i = span.first; i <= span.last; i++) {
    ect = rows.ect[i] ?? ect; // bridge short gaps
    const b = ect === null ? -1 : BANDS.findIndex((x) => ect >= x.lo && ect < x.hi);
    bandOf[i] = b;
    if (b >= 0) groups[b].push(i);
  }

  // A dip is one crossing below 600 rpm, however many samples it lasts.
  const dips = BANDS.map(() => 0);
  let below = false;
  for (let i = span.first; i <= span.last; i++) {
    const v = span.low(i);
    if (!isNum(v)) continue;
    if (v < DIP_RPM && !below && bandOf[i] >= 0 && i > span.first) dips[bandOf[i]]++;
    below = v < DIP_RPM;
  }

  const out = [];
  groups.forEach((idx, b) => {
    if (!idx.length) return;
    const run = idx.filter(span.running);
    const col = (f, from = run) => from.map((i) => rows[f][i]);
    const counts = new Map();
    for (const v of col('fss').filter(isNum)) counts.set(v, (counts.get(v) ?? 0) + 1);
    const total = [...counts.values()].reduce((s, v) => s + v, 0);
    out.push({
      band: BANDS[b].label,
      samples: idx.length,
      seconds: idx.length * medianStep(rows.t),
      rpmMean: mean(col('rpm')),
      rpmSd: stdDev(col('rpm')),
      hunting: rollingSd(rows, run),
      rpmMin: minOf(idx.map(span.low)),
      dips: dips[b],
      stft: mean(col('stft')),
      ltft: mean(col('ltft')),
      maf: mean(col('maf')),
      fss: [...counts].sort((a, c) => c[1] - a[1]).map(([v, c]) => ({ value: v, share: c / total })),
    });
  });
  return out;
}

function medianStep(t) {
  const d = t.slice(1).map((v, i) => v - t[i]).sort((a, b) => a - b);
  return d.length ? d[d.length >> 1] : 0;
}

export const fuelSummary = (fss) =>
  fss.filter((x) => x.share >= 0.05).map((x) => (fss.length > 1 ? `${fuelStatusText(x.value)} ${Math.round(x.share * 100)} %` : fuelStatusText(x.value))).join(', ') || '–';

// ---------- Downsampling and CSV ----------

const CSV_DECIMALS = { t: 1, rpm: 0, rpmMin: 0, rpmMax: 0, ect: 0, iat: 0, stft: 1, ltft: 1, maf: 2, tps: 1, volt: 2, fss: 0, load: 0, spd: 0, map: 0, ign: 1, lambda: 3, o2s2: 2 };

/** Reduce a recording to at most `maxRows` windows: rpm keeps average, minimum and maximum. */
export function downsample(rows, maxRows = 160) {
  const n = rows.t.length;
  const size = Math.max(1, Math.ceil(n / maxRows));
  const out = emptyRows();
  for (let a = 0; a < n; a += size) {
    const cut = (f) => (rows[f] ?? []).slice(a, a + size); // older recordings may lack a newer field
    out.t.push(rows.t[a]);
    for (const f of FIELDS) {
      if (f === 'rpmMin') out[f].push(minOf([...cut('rpmMin'), ...cut('rpm')]));
      else if (f === 'rpmMax') out[f].push(maxOf([...cut('rpmMax'), ...cut('rpm')]));
      else if (f === 'fss') out[f].push(cut(f).filter(isNum).at(-1) ?? null);
      else out[f].push(mean(cut(f)));
    }
  }
  return out;
}

/** CSV text. Columns without any data are left out. */
export function rowsToCsv(rows, { events = null } = {}) {
  const cols = ['t', ...FIELDS.filter((f) => rows[f]?.some(isNum))];
  const lines = [[...cols, ...(events ? ['event'] : [])].join(',')];
  const quote = (s) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  rows.t.forEach((t, i) => {
    const line = cols.map((c) => (isNum(rows[c][i]) ? rows[c][i].toFixed(CSV_DECIMALS[c] ?? 2) : ''));
    if (events) {
      const end = rows.t[i + 1] ?? Infinity;
      const here = events.filter((e) => (e.t >= t || i === 0) && e.t < end);
      line.push(quote(here.map((e) => (e.note ? `${e.type}: ${e.note}` : e.type)).join('; ')));
    }
    lines.push(line.join(','));
  });
  return lines.join('\n');
}

// ---------- Health checks ----------

const inLast = (series, now, seconds) => (series ?? []).filter((p) => p.t > now - seconds);
const values = (points) => points.map((p) => p.v);

/**
 * Rules of thumb for the live dashboard.
 * history: { key: [{ t (seconds), v }] }, cold: first readings after connecting { ect, iat, rpm, runtime }.
 * Each result: { id, title, status: 'ok' | 'warn' | 'wait', text }.
 */
export function healthChecks({ history = {}, now, cold = null }) {
  const last = (key, maxAge = 12) => inLast(history[key], now, maxAge).at(-1)?.v ?? null;
  const out = [];
  const add = (id, title, status, text) => out.push({ id, title, status, text });
  const f1 = (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}`;

  const rpm = last('rpm', 3);
  const running = rpm !== null && rpm >= 400;
  const ect = last('ect');
  const speed = last('spd');
  const tps = last('tps', 3);
  // A closed throttle rarely reads 0 %, so it is compared with the lowest value seen.
  const closedAt = minOf(values(history.tps ?? []));
  const atIdle = running && !(speed > 0) && (tps === null || tps <= closedAt + 2);

  // 1. Coolant sensor against intake air on a cold start
  if (!cold || cold.ect === null || cold.iat === null) add('coolant', 'Coolant sensor', 'wait', 'Waiting for coolant and intake air readings.');
  else {
    const justStarted = cold.rpm === 0 || (cold.runtime !== null && cold.runtime < 120);
    if (!justStarted || cold.ect >= 40) add('coolant', 'Coolant sensor', 'wait', 'Can only be judged on a cold start: connect before starting, after the car has stood overnight.');
    else {
      const diff = cold.ect - cold.iat;
      const pair = `At start: coolant ${cold.ect.toFixed(0)} °C, intake air ${cold.iat.toFixed(0)} °C.`;
      if (Math.abs(diff) <= 5) add('coolant', 'Coolant sensor', 'ok', `${pair} They agree.`);
      else add('coolant', 'Coolant sensor', 'warn', `${pair} They differ by ${Math.abs(diff).toFixed(0)} °C. If the car stood overnight, suspect the coolant sensor.`);
    }
  }

  // 2. Total fuel trim at idle
  const fss = last('fss');
  const st = mean(values(inLast(history.stft, now, 20)));
  const lt = mean(values(inLast(history.ltft, now, 20)));
  if (!atIdle || st === null || lt === null) add('trim', 'Fuel trim at idle', 'wait', 'Needs the engine idling with both trims available.');
  else if (fss !== null && fss !== 2) add('trim', 'Fuel trim at idle', 'wait', 'Open loop: the ECU is not correcting from the O2 sensor yet.');
  else {
    const total = st + lt;
    const text = `Short ${f1(st)} % + long ${f1(lt)} % = ${f1(total)} %.`;
    if (total > 10) add('trim', 'Fuel trim at idle', 'warn', `${text} Running lean: possible air leak after the MAF (LPG reducer vacuum hose, PCV or IAC hoses).`);
    else if (total < -10) add('trim', 'Fuel trim at idle', 'warn', `${text} Running rich: check for leaking injectors, a purge valve stuck open or a wrong coolant reading.`);
    else add('trim', 'Fuel trim at idle', 'ok', `${text} Within ±10 %.`);
  }

  // 3. Hunting idle
  const recent = inLast(history.rpm, now, 20);
  const covered = recent.length > 8 && recent.at(-1).t - recent[0].t > 15;
  const steady = atIdle && covered && recent.every((p) => p.v >= 300) && values(inLast(history.tps, now, 20)).every((v) => v <= closedAt + 2);
  if (!steady) add('hunting', 'Idle stability', 'wait', 'Needs 20 s of idling with the throttle closed.');
  else {
    const sd = stdDev(values(recent));
    if (sd > 80) add('hunting', 'Idle stability', 'warn', `Rpm varies by ±${sd.toFixed(0)} (standard deviation over 20 s). Above 80 means a hunting idle.`);
    else add('hunting', 'Idle stability', 'ok', `Rpm varies by ±${sd.toFixed(0)} (standard deviation over 20 s).`);
  }

  // 4. Air flow at warm idle
  const maf = mean(values(inLast(history.maf, now, 20)));
  if (!atIdle || rpm > 1000 || !(ect >= 75) || maf === null) add('maf', 'Air flow at warm idle', 'wait', 'Needs a warm engine (75 °C or more) at idle.');
  else if (maf < 1.6) add('maf', 'Air flow at warm idle', 'warn', `${maf.toFixed(1)} g/s is well below the usual 2–3.5 g/s: unmetered air or a dirty MAF sensor.`);
  else add('maf', 'Air flow at warm idle', 'ok', `${maf.toFixed(1)} g/s. Usual is about 2–3.5 g/s; A/C and electrical load raise it.`);

  // 5. Charging voltage
  const volt = mean(values(inLast(history.volt, now, 20)));
  if (!running || volt === null) add('volt', 'Charging voltage', 'wait', 'Needs the engine running.');
  else if (volt < 13.2) add('volt', 'Charging voltage', 'warn', `${volt.toFixed(1)} V is low with the engine running: check the alternator, belt and connections.`);
  else if (volt > 14.8) add('volt', 'Charging voltage', 'warn', `${volt.toFixed(1)} V is high: check the voltage regulator.`);
  else add('volt', 'Charging voltage', 'ok', `${volt.toFixed(1)} V.`);

  return out;
}

// ---------- Diagnosis packet ----------

const num = (v, d = 0) => (isNum(v) ? (Number(v.toFixed(d)) === 0 ? (0).toFixed(d) : v.toFixed(d)) : '–');
export const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

export function statsMarkdown(stats) {
  const head = ['Coolant band', 'Time', 'Mean rpm', 'Rpm SD', 'Hunting (20 s SD)', 'Min rpm', 'Dips <600', 'Mean STFT %', 'Mean LTFT %', 'Mean MAF g/s', 'Fuel system'];
  const rows = stats.map((s) => [s.band, clock(s.seconds), num(s.rpmMean), num(s.rpmSd), num(s.hunting), num(s.rpmMin), s.dips, num(s.stft, 1), num(s.ltft, 1), num(s.maf, 2), fuelSummary(s.fss)]);
  return [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
}

const codeLine = (c) => `- ${c}: ${describeDtc(c)}`;

function codesSection(read) {
  const list = (name, r) => {
    if (r.status !== 'ok') return `${name}: not supported by this car`;
    return r.codes.length ? `${name}:\n${r.codes.map(codeLine).join('\n')}` : `${name}: none`;
  };
  const out = [`## Fault codes (read ${read.date.slice(0, 16).replace('T', ' ')} UTC${read.odometer ? `, ${read.odometer} km` : ''})`];
  out.push(`Warning light: ${read.mil === null ? 'unknown' : read.mil ? 'ON' : 'off'}`);
  out.push(list('Stored', read.stored), list('Pending', read.pending), list('Permanent', read.permanent));
  if (read.freeze) {
    out.push(`Freeze frame, stored by ${read.freeze.code}:`);
    out.push(read.freeze.values.map(({ pid, value }) => {
      const p = PID_BY_ID.get(pid);
      return `- ${p.label}: ${formatValue(p.key, value)} ${p.unit}`.trimEnd();
    }).join('\n'));
  }
  return out.join('\n');
}

/**
 * Build the text sent to Claude. Every part is optional:
 * { question, profile, recording, snapshot: { key: value }, codes, service: [entries] }
 */
export function buildPacket({ question, profile, recording, snapshot, codes, service }) {
  const parts = [];
  const demo = recording?.demo || codes?.demo || snapshot?.demo;
  if (demo) parts.push('**NOTE: the live data, recording or codes below are SIMULATED DEMO DATA, not from a real car.**');
  if (question) parts.push(`# Question\n${question}`);
  if (profile) parts.push(`## Car\n${profile}`);

  if (recording) {
    const r = recording;
    const lines = [`## Recording: ${r.name}${r.demo ? ' (DEMO)' : ''}`];
    lines.push(`Started ${r.started.slice(0, 16).replace('T', ' ')} UTC, duration ${clock(r.duration)}, sampled at 2 Hz.`);
    if (r.notes) lines.push(`Driver's notes: ${r.notes}`);
    if (r.cold && isNum(r.cold.ect) && isNum(r.cold.iat)) lines.push(`First readings after connecting: coolant ${r.cold.ect} °C, intake air ${r.cold.iat} °C, rpm ${num(r.cold.rpm)}.`);
    lines.push('', '### Statistics by coolant temperature', statsMarkdown(bandStats(r.rows, r.events)));
    lines.push('Hunting = average rpm standard deviation within 20 s windows; it leaves out the normal slow drop in idle speed. Rpm figures cover a running engine; min rpm includes stalls.');
    lines.push('', '### Events tapped by the driver', r.events.length ? r.events.map((e) => `- ${clock(e.t)} ${e.type}${e.note ? `: ${e.note}` : ''}`).join('\n') : 'None');
    const small = downsample(r.rows, 160);
    lines.push('', `### Data (${small.t.length} rows; t in seconds; rpm average/min/max per window)`);
    lines.push('Units: ect/iat °C, stft/ltft %, maf g/s, tps %, volt V, fss 1=open loop cold 2=closed loop 4=open loop load/decel, load %, spd km/h, map kPa, ign ° BTDC, lambda 1.0 = stoichiometric, o2s2 V.');
    lines.push('```csv', rowsToCsv(small), '```');
    parts.push(lines.join('\n'));
  }

  if (snapshot) {
    const rows = Object.entries(snapshot)
      .filter(([k]) => PID_BY_KEY.has(k) || k === 'volt')
      .map(([k, v]) => (k === 'volt' ? `- Battery voltage: ${num(v, 1)} V` : `- ${PID_BY_KEY.get(k).label}: ${formatValue(k, v)} ${PID_BY_KEY.get(k).unit}`.trimEnd()));
    parts.push(`## Live snapshot\n${rows.join('\n')}`);
  }
  if (codes) parts.push(codesSection(codes));
  if (service?.length) {
    parts.push(`## Service log (most recent first)\n${service.map((s) => {
      const bits = [s.date, s.odometer ? `${s.odometer} km` : null, s.category, s.work, s.parts ? `parts: ${s.parts}` : null, s.notes].filter(Boolean);
      return `- ${bits.join(' | ')}`;
    }).join('\n')}`);
  }
  return parts.join('\n\n');
}
