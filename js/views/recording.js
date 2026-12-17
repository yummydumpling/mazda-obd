// One saved recording: charts on a shared time axis, events, statistics, export.
import { button, card, confirmDialog, demoTag, download, fileName, fmtDateTime, fmtKm, h, promptDialog, toast } from '../ui.js';
import { db, exportRecording } from '../db.js';
import { TimeChart } from '../charts.js';
import { bandStats, clock, downsample, fuelSummary, rowsToCsv } from '../analysis.js';
import { formatValue, fuelStatusText } from '../obd/pids.js';
import { rowPoints } from './record.js';

const CHARTS = [
  { title: 'Engine speed', unit: 'rpm', height: 190, include: [0, 1500], series: [['rpm', 'rpm']] },
  { title: 'Temperature', unit: '°C', include: [0, 60], series: [['ect', 'coolant'], ['iat', 'intake air']] },
  { title: 'Fuel trims', unit: '%', include: [-10, 10], series: [['stft', 'short-term'], ['ltft', 'long-term']] },
  { title: 'Air flow (MAF)', unit: 'g/s', include: [0, 5], series: [['maf', 'MAF']] },
  { title: 'Throttle', unit: '%', include: [0, 30], series: [['tps', 'throttle']] },
  { title: 'Battery voltage', unit: 'V', include: [12, 15], series: [['volt', 'battery']] },
];
const fmt = { volt: (v) => v.toFixed(1) };
const formatter = (key) => fmt[key] ?? ((v) => formatValue(key, v));
const f = (v, d = 0) => (v === null ? '–' : (Number(v.toFixed(d)) || 0).toFixed(d));

function statsTable(stats) {
  const cols = [
    ['Coolant', (s) => s.band], ['Time', (s) => clock(s.seconds)], ['Mean rpm', (s) => f(s.rpmMean)], ['Rpm SD', (s) => f(s.rpmSd)],
    ['Hunting*', (s) => f(s.hunting)], ['Min rpm', (s) => f(s.rpmMin)], ['Dips <600', (s) => s.dips],
    ['Short trim %', (s) => f(s.stft, 1)], ['Long trim %', (s) => f(s.ltft, 1)], ['MAF g/s', (s) => f(s.maf, 2)], ['Fuel system', (s) => fuelSummary(s.fss)],
  ];
  return h('div', { class: 'scroll' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(([name]) => h('th', {}, name)))),
    h('tbody', {}, stats.map((s) => h('tr', {}, cols.map(([, get]) => h('td', {}, get(s))))))));
}

function dataTable(rows) {
  const d = downsample(rows, 160);
  const cols = [['Time', 't', (v) => clock(v)], ['Rpm', 'rpm'], ['Min', 'rpmMin'], ['Max', 'rpmMax'], ['Coolant °C', 'ect'], ['Intake °C', 'iat'], ['Short %', 'stft'], ['Long %', 'ltft'], ['MAF g/s', 'maf'], ['Throttle %', 'tps'], ['Battery V', 'volt'], ['Fuel system', 'fss', fuelStatusText]];
  const cell = ([, key, show], i) => {
    const v = d[key][i];
    return h('td', {}, v === null ? '–' : show ? show(v) : key.startsWith('rpm') ? v.toFixed(0) : formatter(key)(v));
  };
  return h('div', { class: 'scroll tall' }, h('table', {},
    h('thead', {}, h('tr', {}, cols.map(([name]) => h('th', {}, name)))),
    h('tbody', {}, d.t.map((_, i) => h('tr', {}, cols.map((c) => cell(c, i)))))));
}

export async function recordingView(id) {
  const rec = await db.get('recordings', id);
  if (!rec) return { title: 'Recording', back: '#record', el: card('Not found', h('p', {}, 'This recording no longer exists.')) };

  const title = h('h2', {}, rec.name, ' ', rec.demo && demoTag());
  const notes = h('p', { class: rec.notes ? '' : 'muted' }, rec.notes || 'No notes.');
  const save = () => db.put('recordings', rec);

  const domain = [0, Math.max(1, rec.rows.t.at(-1) ?? 1)];
  const markers = rec.events.map((e, i) => ({ t: e.t, label: String(i + 1) }));
  const charts = CHARTS.filter((c) => c.series.some(([k]) => rec.rows[k].some((v) => v !== null))).map((c, n) => {
    const chart = new TimeChart({
      ...c, series: c.series.map(([key, label]) => ({ key, label, format: formatter(key) })),
      onCursor: (t) => charts.forEach((x) => x.setCursor(t)),
    });
    chart.setData(Object.fromEntries(c.series.map(([k]) => [k, rowPoints(rec.rows, k)])), domain, n === 0 ? markers : markers.map(({ t }) => ({ t })));
    return chart;
  });

  const stats = bandStats(rec.rows, rec.events);
  const talks = (await db.all('conversations')).filter((c) => c.recordingId === id).sort((a, b) => b.created.localeCompare(a.created));
  const base = () => `${fileName(rec.name)}-${rec.started.slice(0, 10)}`;
  // A demo file says so even after it leaves the app
  const csv = () => `${rec.demo ? '# SIMULATED DEMO DATA, not from a real car\n' : ''}${rowsToCsv(rec.rows, { events: rec.events })}`;

  const el = h('div', { class: 'stack' },
    rec.demo && h('p', { class: 'banner demo' }, 'Simulated demo data, not from a real car.'),
    h('section', { class: 'card' }, title,
      h('p', { class: 'muted' }, [fmtDateTime(rec.started), clock(rec.duration), rec.odometer && fmtKm(rec.odometer), rec.adapter].filter(Boolean).join(' · ')),
      notes,
      h('div', { class: 'row' },
        h('a', { class: 'button primary', href: `#ask?recording=${id}` }, 'Ask Claude about this'),
        button('Rename', async () => {
          const name = await promptDialog('Rename recording', { value: rec.name });
          if (!name) return;
          rec.name = rec.demo && !/demo/i.test(name) ? `DEMO ${name}` : name;
          await save();
          title.firstChild.textContent = rec.name;
        }),
        button('Edit notes', async () => {
          const text = await promptDialog('Notes', { value: rec.notes, multiline: true });
          if (text === null) return;
          rec.notes = text;
          await save();
          notes.textContent = text || 'No notes.';
          notes.className = text ? '' : 'muted';
        }),
        button('Export CSV', () => download(`${base()}.csv`, csv(), 'text/csv')),
        button('Export JSON', () => download(`${base()}.json`, JSON.stringify(exportRecording(rec)), 'application/json')),
        button('Delete', async () => {
          if (!(await confirmDialog('Delete this recording?', `“${rec.name}” will be deleted from this device. This cannot be undone.`, { yes: 'Delete', danger: true }))) return;
          await db.remove('recordings', id);
          toast('Recording deleted');
          location.hash = '#record';
        }, { kind: 'danger-quiet' }))),
    h('section', { class: 'card charts' }, h('p', { class: 'muted' }, 'Touch or hover a chart to read the values at that moment.'), charts.map((c) => c.el)),
    card('Events', rec.events.length
      ? h('ol', { class: 'events' }, rec.events.map((e) => h('li', {}, h('span', { class: 'num' }, clock(e.t)), ` ${e.type}${e.note ? `: ${e.note}` : ''}`)))
      : h('p', { class: 'muted' }, 'None tapped.')),
    card('By coolant temperature', stats.length
      ? [statsTable(stats), h('p', { class: 'muted' }, '* Hunting is the rpm standard deviation within 20 s stretches. Unlike the plain SD, it leaves out the normal slow drop in idle speed as the engine warms. Above about 80 at a steady throttle is a hunting idle.')]
      : h('p', { class: 'muted' }, 'The engine was not running with a coolant reading.')),
    talks.length > 0 && card('Conversations about this recording', h('ul', { class: 'list' }, talks.map((c) => h('li', {}, h('a', { href: `#ask/${c.id}` }, h('strong', { class: 'grow' }, c.title), h('span', { class: 'muted' }, fmtDateTime(c.created))))))),
    h('details', { class: 'card', ontoggle: (e) => { if (e.target.open && e.target.children.length === 1) e.target.append(dataTable(rec.rows)); } }, h('summary', {}, 'Show the data as a table')));

  return { title: 'Recording', back: '#record', el, destroy: () => charts.forEach((c) => c.destroy()) };
}
