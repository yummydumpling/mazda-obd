// Polls live values: fast PIDs every cycle, medium ones in rotation, rare ones now and then.
import { PIDS } from './pids.js';

const MEDIUM_PER_CYCLE = 2;
const RARE_EVERY = 5; // cycles
const MISSES_BEFORE_PAUSE = 4;
const PAUSE_MS = 30000;
const ADAPTER_VOLTAGE = { key: 'adapterv' }; // ATRV, not a PID

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class Poller {
  #running = false;
  #misses = new Map();
  #pausedUntil = new Map();

  /** onReading(key, value, timeMs) per value; onProblem(text | null); onLost() when the adapter goes silent. */
  constructor(session, { onReading, onProblem = () => {}, onLost = () => {} }) {
    Object.assign(this, { session, onReading, onProblem, onLost });
    const seen = new Set();
    const usable = PIDS.filter((p) => {
      // PID 24 and 34 are the same lambda reading: the first supported one is used.
      if (!session.info.supported.has(p.pid) || seen.has(p.key)) return false;
      seen.add(p.key);
      return true;
    });
    this.fast = usable.filter((p) => p.tier === 'fast');
    this.medium = usable.filter((p) => p.tier === 'medium');
    this.rare = usable.filter((p) => p.tier === 'rare');
    // Without PID 42 the adapter's own measurement is the only battery voltage, so read it more often.
    (session.info.supported.has(0x42) ? this.rare : this.medium).push(ADAPTER_VOLTAGE);
  }

  /** Read one item. True only if the car itself answered, so not for the adapter's own voltage. */
  async #read(item) {
    if ((this.#pausedUntil.get(item.key) ?? 0) > Date.now()) return false;
    let value;
    let error = null;
    try {
      if (item === ADAPTER_VOLTAGE) value = await this.session.readVoltage();
      else ({ value, error } = await this.session.readPid(item.pid));
    } catch (e) {
      if (e.kind === 'closed') throw e;
      error = e.message;
    }
    if (!this.#running) return false;
    if (value !== null && value !== undefined) {
      this.#misses.set(item.key, 0);
      this.onReading(item.key, value, Date.now());
      return item !== ADAPTER_VOLTAGE;
    }
    const misses = (this.#misses.get(item.key) ?? 0) + 1;
    this.#misses.set(item.key, misses);
    this.lastError = error;
    return false;
  }

  async start() {
    this.#running = true;
    let mediumIndex = 0;
    let rareIndex = 0;
    try {
      for (const item of [...this.fast, ...this.medium, ...this.rare]) {
        if (!this.#running) return;
        await this.#read(item);
      }
      for (let cycle = 1; this.#running; cycle++) {
        const batch = [...this.fast];
        for (let i = 0; i < Math.min(MEDIUM_PER_CYCLE, this.medium.length); i++) batch.push(this.medium[mediumIndex++ % this.medium.length]);
        if (cycle % RARE_EVERY === 0 && this.rare.length) batch.push(this.rare[rareIndex++ % this.rare.length]);

        let good = 0;
        for (const item of batch) {
          if (!this.#running) return;
          if (await this.#read(item)) good++;
        }
        if (!this.#running) return;

        if (good) {
          this.onProblem(null);
          // The car answers, so an item that keeps failing is the odd one out: try it less often.
          for (const item of batch) {
            if ((this.#misses.get(item.key) ?? 0) >= MISSES_BEFORE_PAUSE) {
              this.#pausedUntil.set(item.key, Date.now() + PAUSE_MS);
              this.#misses.set(item.key, 0);
            }
          }
        } else {
          if (this.session.timeoutsInARow >= 4) return this.onLost();
          this.onProblem(`The car is not answering (${this.lastError ?? 'no data'}). Ignition off?`);
          await sleep(1000);
        }
      }
    } catch (e) {
      if (this.#running && e.kind !== 'closed') throw e;
    }
  }

  stop() {
    this.#running = false;
  }
}
