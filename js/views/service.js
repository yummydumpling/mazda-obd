import { button, card, confirmDialog, dialog, fmtKm, h, toast } from '../ui.js';
import { db, newId, saveSetting, settings } from '../db.js';
import { byDateDesc, CATEGORIES, categoryLabel, parseDate, reminders } from '../car.js';

const STATE = { ok: 'OK', soon: 'Due soon', due: 'Due now', none: 'No entry yet' };

/** "2026-06" -> "Jun 2026" */
function showDate(s) {
  const d = parseDate(s);
  if (!d) return s;
  const options = { 4: { year: 'numeric' }, 7: { month: 'short', year: 'numeric' }, 10: { day: 'numeric', month: 'short', year: 'numeric' } }[s.length];
  return d.toLocaleDateString('en-GB', options);
}
const euro = (n) => `€${Number(n).toLocaleString('en-GB', { minimumFractionDigits: Number.isInteger(Number(n)) ? 0 : 2, maximumFractionDigits: 2 })}`;
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint && h('span', { class: 'muted' }, hint));
const positive = (s) => (s.trim() === '' ? null : Math.max(0, Number(s)));

function entryDialog(entry) {
  const e = entry ?? { date: today(), odometer: settings.odometer || null, category: 'oil', work: '', parts: '', cost: null, notes: '' };
  return dialog(entry ? 'Edit entry' : 'New entry', (close) => {
    const full = e.date.length === 10 ? e.date : `${e.date}-01-01`.slice(0, 10);
    const date = h('input', { type: 'date', value: full, required: true });
    const precision = h('select', {}, [[10, 'Exact day'], [7, 'Month only'], [4, 'Year only']].map(([n, label]) => h('option', { value: n, selected: e.date.length === n }, label)));
    const odometer = h('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: e.odometer ?? '' });
    const category = h('select', {}, CATEGORIES.map((c) => h('option', { value: c.id, selected: c.id === e.category }, c.label)));
    const work = h('textarea', { rows: 2, required: true, value: e.work });
    const parts = h('input', { value: e.parts });
    const cost = h('input', { type: 'number', min: 0, step: 0.01, inputmode: 'decimal', value: e.cost ?? '' });
    const notes = h('textarea', { rows: 2, value: e.notes });
    const submit = (ev) => {
      ev.preventDefault();
      close({ ...e, id: e.id ?? newId(), date: date.value.slice(0, Number(precision.value)), odometer: positive(odometer.value), category: category.value, work: work.value.trim(), parts: parts.value.trim(), cost: positive(cost.value), notes: notes.value.trim() });
    };
    return h('form', { onsubmit: submit },
      h('div', { class: 'form-grid' }, field('Date', date), field('How exact', precision), field('Odometer (km)', odometer), field('Category', category)),
      field('Work done', work), field('Parts', parts),
      field('Cost (€)', cost), field('Notes', notes),
      h('div', { class: 'row end' }, button('Cancel', () => close(null)), h('button', { class: 'primary' }, 'Save')));
  });
}

function intervalDialog(r) {
  return dialog(`${r.label}: interval`, (close) => {
    const km = h('input', { type: 'number', min: 0, step: 500, inputmode: 'numeric', value: r.interval.km ?? '' });
    const months = h('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: r.interval.months ?? '' });
    return h('form', { onsubmit: (e) => { e.preventDefault(); close({ km: positive(km.value) || null, months: positive(months.value) || null }); } },
      h('p', { class: 'muted' }, 'Whichever comes first. Leave a field empty if it does not apply; leave both empty to turn the reminder off.'),
      h('div', { class: 'form-grid' }, field('Kilometres', km), field('Months', months)),
      h('div', { class: 'row end' }, button('Cancel', () => close(null)), h('button', { class: 'primary' }, 'Save')));
  });
}

export function serviceView() {
  const due = h('div');
  const log = h('div');
  const odometer = h('input', { type: 'number', min: 0, inputmode: 'numeric', value: settings.odometer || '', onchange: async () => {
    const v = Number(odometer.value);
    if (!(v > 0)) return;
    await saveSetting('odometer', v);
    render();
  } });

  async function edit(entry) {
    const e = await entryDialog(entry);
    if (!e) return;
    await db.put('service', e);
    if (e.odometer > settings.odometer) {
      await saveSetting('odometer', e.odometer);
      odometer.value = e.odometer;
    }
    toast('Saved');
    render();
  }

  async function render() {
    const entries = (await db.all('service')).sort(byDateDesc);
    const off = CATEGORIES.filter((c) => !settings.intervals[c.id]?.km && !settings.intervals[c.id]?.months);

    const changeInterval = async (r) => {
      const v = await intervalDialog(r);
      if (!v) return;
      await saveSetting('intervals', { ...settings.intervals, [r.id]: v });
      render();
    };
    due.replaceChildren(
      h('ul', { class: 'reminders' }, reminders(entries, settings.intervals, settings.odometer).map((r) => {
        const used = r.parts.map((p) => (p.unit === 'km' ? `${Math.round(p.used).toLocaleString('en-GB')} of ${fmtKm(p.limit)}` : `${Math.floor(p.used)} of ${p.limit} months`)).join(' · ');
        const interval = [r.interval.km && fmtKm(r.interval.km), r.interval.months && `${r.interval.months} months`].filter(Boolean).join(' or ');
        return h('li', { class: r.state },
          h('div', { class: 'row between' }, h('strong', {}, r.label), h('span', { class: 'state' }, STATE[r.state])),
          h('div', { class: 'meter', role: 'img', 'aria-label': r.fraction === null ? 'Unknown' : `${Math.round(r.fraction * 100)} % used` }, h('i', { style: `width:${Math.min(100, (r.fraction ?? 0) * 100)}%` })),
          h('div', { class: 'row between' },
            h('span', { class: 'muted' }, r.last ? `${used ? `${used} since ` : 'Since '}${showDate(r.last.date)}${r.missingKm ? ` (distance not counted: ${r.last.odometer ? 'enter the current odometer above' : 'this entry has no odometer'})` : ''}` : 'Add an entry to start counting.'),
            button(`Every ${interval}`, () => changeInterval(r), { kind: 'chip', 'aria-label': `Change interval for ${r.label}` })));
      })),
      off.length ? h('details', {}, h('summary', {}, 'Categories without a reminder'), h('div', { class: 'chips' }, off.map((c) => button(`${c.label}: set one`, () => changeInterval({ id: c.id, label: c.label, interval: {} }), { kind: 'chip' })))) : '');

    const total = entries.reduce((s, e) => s + (e.cost ?? 0), 0);
    log.replaceChildren(
      entries.length
        ? h('ul', { class: 'list entries' }, entries.map((e) => h('li', {},
          h('div', { class: 'grow' },
            h('div', { class: 'muted' }, [showDate(e.date), e.odometer && fmtKm(e.odometer), categoryLabel(e.category)].filter(Boolean).join(' · ')),
            h('strong', {}, e.work),
            e.parts && h('div', {}, `Parts: ${e.parts}`), e.notes && h('div', { class: 'muted' }, e.notes)),
          e.cost !== null && h('span', { class: 'cost' }, euro(e.cost)),
          button('Edit', () => edit(e), { 'aria-label': `Edit: ${e.work}` }),
          button('Delete', async () => {
            if (!(await confirmDialog('Delete this entry?', `“${e.work}” will be deleted. This cannot be undone.`, { yes: 'Delete', danger: true }))) return;
            await db.remove('service', e.id);
            render();
          }, { kind: 'danger-quiet', 'aria-label': `Delete: ${e.work}` }))))
        : h('p', { class: 'muted' }, 'No entries yet.'),
      total ? h('p', { class: 'muted' }, `Recorded costs: ${euro(total)}`) : '');
  }

  render();
  return {
    title: 'Service log',
    el: h('div', { class: 'stack' },
      card('Reminders', h('label', { class: 'field inline' }, h('span', {}, 'Current odometer (km)'), odometer), due),
      h('section', { class: 'card' }, h('div', { class: 'row between' }, h('h2', {}, 'Log'), button('Add entry', () => edit(null), { kind: 'primary' })), log)),
  };
}
