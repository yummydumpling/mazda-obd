// Cold-start recorder: samples the live values at 2 Hz and saves as it goes.
import { conn } from './connection.js';
import { db, newId, settings } from './db.js';
import { emptyRows, FIELDS } from './analysis.js';

const SAMPLE_MS = 500;
const AUTOSAVE_MS = 15000;
const MAX_AGE = { rpm: 3000, stft: 3000, tps: 3000, volt: 20000 }; // ms; others 12 s

/** Events: 'change' (started, stopped, event added), 'tick' (new sample). */
class Recorder extends EventTarget {
  active = null;
  #timers = [];
  #rpm = [];
  #wakeLock = null;
  wakeLockFailed = false;

  constructor() {
    super();
    conn.addEventListener('reading', (e) => {
      if (this.active && e.detail.key === 'rpm') this.#rpm.push(e.detail.value);
    });
    // Disconnected on purpose, or reconnecting was given up: keep what there is.
    conn.addEventListener('status', () => {
      if (this.active && conn.status === 'idle') this.stop().catch(() => {});
    });
    // The system drops the wake lock when the app goes to the background.
    document.addEventListener('visibilitychange', () => {
      if (this.active && document.visibilityState === 'visible') this.#keepAwake();
    });
  }

  get elapsed() {
    return this.active ? (Date.now() - this.startMs) / 1000 : 0;
  }

  async start(minutes) {
    if (this.active || conn.status !== 'connected') return;
    this.startMs = Date.now();
    this.limit = minutes * 60;
    const now = new Date(this.startMs);
    const label = `${now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
    this.active = {
      id: newId(), demo: conn.demo, name: conn.demo ? `DEMO ${label}` : `Cold start ${label}`,
      started: now.toISOString(), duration: 0, notes: '', odometer: conn.demo ? null : settings.odometer || null,
      adapter: `${conn.session.info.version}, ${conn.session.info.protocol.name}`,
      cold: { ...conn.cold }, events: [], rows: emptyRows(), complete: false,
    };
    this.#rpm = [];
    this.#timers = [setInterval(() => this.#sample(), SAMPLE_MS), setInterval(() => this.#save().catch(() => {}), AUTOSAVE_MS)];
    this.#keepAwake();
    navigator.storage?.persist?.().catch(() => {});
    this.dispatchEvent(new Event('change'));
  }

  async #keepAwake() {
    try {
      this.#wakeLock = await navigator.wakeLock.request('screen');
      this.wakeLockFailed = false;
      if (!this.active) this.#wakeLock.release();
    } catch {
      this.wakeLockFailed = true; // unsupported, or refused at low battery
      this.dispatchEvent(new Event('change'));
    }
  }

  #sample() {
    const rec = this.active;
    const rows = rec.rows;
    rows.t.push(Math.round(this.elapsed * 10) / 10);
    const value = (k) => conn.value(k, MAX_AGE[k] ?? 12000);
    const readings = this.#rpm.length ? this.#rpm : [value('rpm')].filter((v) => v !== null);
    this.#rpm = [];
    for (const f of FIELDS) {
      if (f === 'rpm') rows.rpm.push(readings.length ? readings.reduce((a, b) => a + b) / readings.length : null);
      else if (f === 'rpmMin') rows.rpmMin.push(readings.length ? Math.min(...readings) : null);
      else if (f === 'rpmMax') rows.rpmMax.push(readings.length ? Math.max(...readings) : null);
      else rows[f].push(value(f));
    }
    for (const k of Object.keys(rec.cold)) rec.cold[k] ??= conn.cold[k];
    rec.duration = this.elapsed;
    this.dispatchEvent(new Event('tick'));
    if (this.elapsed >= this.limit) this.stop();
  }

  #save() {
    return this.active ? db.put('recordings', this.active) : Promise.resolve();
  }

  /** Add an event. `t` defaults to now; a note is stamped with the moment its button was tapped. */
  addEvent(type, note = '', t = this.elapsed) {
    if (!this.active) return;
    this.active.events.push({ t: Math.round(t * 10) / 10, type, note });
    this.active.events.sort((a, b) => a.t - b.t);
    this.dispatchEvent(new Event('change'));
  }

  /** Stop and save. Resolves with the recording. */
  async stop() {
    const rec = this.active;
    if (!rec) return null;
    this.#timers.forEach(clearInterval);
    this.active = null;
    this.#wakeLock?.release().catch(() => {});
    this.#wakeLock = null;
    rec.complete = true;
    const saved = db.put('recordings', rec);
    this.lastSaved = saved.then(() => rec);
    this.lastSaved.catch(() => {});
    this.dispatchEvent(new CustomEvent('change', { detail: { stopped: rec } }));
    return this.lastSaved;
  }
}

export const recorder = new Recorder();

/** Recordings cut off by a crash or a closed app keep what was autosaved. Returns how many there were. */
export async function recoverRecordings() {
  let n = 0;
  for (const rec of await db.all('recordings')) {
    if (rec.complete) continue;
    await db.put('recordings', { ...rec, complete: true, name: `${rec.name} (interrupted)` });
    n++;
  }
  return n;
}
