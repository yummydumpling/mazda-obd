// Local storage in IndexedDB, plus backup export and import.
import { defaultIntervals } from './car.js';
import { DEFAULT_MODEL } from './claude.js';

const STORES = ['recordings', 'codes', 'service', 'conversations'];
const FORMAT = 'mazda-obd';

export const newId = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

const wrap = (request) =>
  new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

const opening = new Promise((resolve, reject) => {
  const req = indexedDB.open('mazda-obd', 1);
  req.onupgradeneeded = () => {
    for (const s of STORES) req.result.createObjectStore(s, { keyPath: 'id' });
    req.result.createObjectStore('settings');
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

async function inStore(name, mode, fn) {
  const tx = (await opening).transaction(name, mode);
  const result = await wrap(fn(tx.objectStore(name)));
  if (mode === 'readwrite') {
    await new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('Saving failed'));
    });
  }
  return result;
}

export const db = {
  all: (store) => inStore(store, 'readonly', (s) => s.getAll()),
  get: (store, id) => inStore(store, 'readonly', (s) => s.get(id)),
  put: (store, item) => inStore(store, 'readwrite', (s) => s.put(item)),
  remove: (store, id) => inStore(store, 'readwrite', (s) => s.delete(id)),
};

// ---------- Settings ----------

const DEFAULTS = {
  odometer: 0, // not set yet
  profile: '',
  intervals: defaultIntervals(),
  apiKey: '',
  model: DEFAULT_MODEL,
  effort: 'high',
  theme: 'auto',
  recordMinutes: 10,
  demoSpeed: 4,
};
const PRIVATE = ['apiKey']; // never exported or imported

export const settings = { ...DEFAULTS };

export async function saveSetting(key, value) {
  settings[key] = value;
  await inStore('settings', 'readwrite', (s) => s.put(value, key));
}

export async function loadSettings() {
  for (const key of Object.keys(DEFAULTS)) {
    const v = await inStore('settings', 'readonly', (s) => s.get(key));
    if (v !== undefined) settings[key] = v;
  }
}

// ---------- Backup ----------

/** Everything except demo data and the API key. */
export async function exportAll() {
  const out = { format: FORMAT, version: 1, exported: new Date().toISOString() };
  for (const s of STORES) out[s] = (await db.all(s)).filter((x) => !x.demo);
  out.settings = Object.fromEntries(Object.entries(settings).filter(([k]) => !PRIVATE.includes(k)));
  return out;
}

export const exportRecording = (rec) => ({ format: FORMAT, version: 1, exported: new Date().toISOString(), recordings: [rec] });

/** Merge a backup into the app: items with the same id are replaced, others are kept. */
export async function importAll(data) {
  if (data?.format !== FORMAT || data.version !== 1) throw new Error('This file is not a backup from this app.');
  const counts = {};
  const valid = {};
  for (const s of STORES) {
    const items = data[s] ?? [];
    if (!Array.isArray(items) || items.some((x) => typeof x?.id !== 'string')) throw new Error(`The "${s}" part of the file is damaged. Nothing was imported.`);
    valid[s] = items;
  }
  for (const s of STORES) {
    for (const item of valid[s]) await db.put(s, item);
    counts[s] = valid[s].length;
  }
  for (const [k, v] of Object.entries(data.settings ?? {})) {
    if (k in DEFAULTS && !PRIVATE.includes(k) && typeof v === typeof DEFAULTS[k]) await saveSetting(k, v);
  }
  return counts;
}

export async function removeDemoData() {
  let n = 0;
  for (const s of STORES) {
    for (const item of await db.all(s)) {
      if (item.demo) {
        await db.remove(s, item.id);
        n++;
      }
    }
  }
  return n;
}
