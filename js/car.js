// Service categories, reminder intervals and dates. Your own car's details are entered in the app, not here.

// `months` / `km`: service interval, null if it does not apply. Categories without either have no reminder.
export const CATEGORIES = [
  { id: 'oil', label: 'Oil & filter', km: 10000, months: 12 },
  { id: 'lpg', label: 'LPG filters', km: 15000, months: 12 },
  { id: 'plugs', label: 'Spark plugs', km: 30000, months: null, hint: 'Shorter than standard because of LPG' },
  { id: 'air', label: 'Air filter', km: 20000, months: null },
  { id: 'coolant', label: 'Coolant', km: null, months: 24 },
  { id: 'brake', label: 'Brake fluid', km: null, months: 24 },
  { id: 'belt', label: 'Drive belt', km: null, months: null },
  { id: 'mounts', label: 'Engine mounts', km: null, months: null },
  { id: 'lights', label: 'Lights', km: null, months: null },
  { id: 'other', label: 'Other', km: null, months: null },
];
export const categoryLabel = (id) => CATEGORIES.find((c) => c.id === id)?.label ?? id;
export const defaultIntervals = () => Object.fromEntries(CATEGORIES.map((c) => [c.id, { km: c.km, months: c.months }]));

/** Start of a full or partial date ("2025", "2026-06", "2026-11-06"), as a Date. Null if it is not a date. */
export function parseDate(s) {
  const m = /^(\d{4})(?:-(\d{2}))?(?:-(\d{2}))?$/.exec(s ?? '');
  return m ? new Date(Number(m[1]), Number(m[2] ?? 1) - 1, Number(m[3] ?? 1)) : null;
}

/** Newest first. A partial date sorts by its start. */
export const byDateDesc = (a, b) => (parseDate(b.date) ?? 0) - (parseDate(a.date) ?? 0);

/**
 * Progress of each reminder since the last entry of its category.
 * Returns [{ id, label, hint, interval, last, parts: [{ unit, used, limit }], fraction, state, missingKm }]
 * with state 'none' | 'ok' | 'soon' | 'due'.
 */
export function reminders(entries, intervals, odometer, today = new Date()) {
  return CATEGORIES.flatMap((c) => {
    const interval = intervals[c.id] ?? {};
    if (!interval.km && !interval.months) return [];
    const last = entries.filter((e) => e.category === c.id).sort(byDateDesc)[0] ?? null;
    const base = { id: c.id, label: c.label, hint: c.hint, interval, last, parts: [], fraction: null, state: 'none', missingKm: false };
    if (!last) return [base];

    const parts = [];
    if (interval.km) {
      if (last.odometer && odometer) parts.push({ unit: 'km', used: Math.max(0, odometer - last.odometer), limit: interval.km });
      else base.missingKm = true;
    }
    const start = parseDate(last.date);
    if (interval.months && start) parts.push({ unit: 'months', used: Math.max(0, (today - start) / (1000 * 60 * 60 * 24 * 30.44)), limit: interval.months });
    if (!parts.length) return [base];
    const fraction = Math.max(...parts.map((p) => p.used / p.limit));
    return [{ ...base, parts, fraction, state: fraction >= 1 ? 'due' : fraction >= 0.85 ? 'soon' : 'ok' }];
  });
}
