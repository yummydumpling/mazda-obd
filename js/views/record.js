import { button, card, demoTag, fmtDateTime, h, icon, listeners, promptDialog, throttle, toast } from '../ui.js';
import { conn } from '../connection.js';
import { recorder } from '../recorder.js';
import { db, saveSetting, settings } from '../db.js';
import { choice, connectPanel, drivingWarning } from './shared.js';
import { TimeChart } from '../charts.js';
import { clock } from '../analysis.js';
import { formatValue } from '../obd/pids.js';

const EVENTS = ['Stall', 'Switched to LPG', 'A/C on', 'Clutch released', 'Revs dipping'];

/** Recording rows as chart points. */
export const rowPoints = (rows, key) =>
  rows.t.map((t, i) => (key === 'rpm' ? { t, v: rows.rpm[i], lo: rows.rpmMin[i] ?? rows.rpm[i], hi: rows.rpmMax[i] ?? rows.rpm[i] } : { t, v: rows[key][i] }));

export function recordView() {
  const l = listeners();
  const el = h('div', { class: 'stack' });
  const saved = h('div');
  let chart = null;
  let shown = null; // 'active' or 'idle:<connection status>': what is on screen now
  let refresh = () => {};

  async function addNote() {
    const t = recorder.elapsed; // the moment of the tap, not of saving
    const note = await promptDialog('Note', { yes: 'Add note' });
    if (note) recorder.addEvent('Note', note, t);
  }

  function activeScreen() {
    const time = h('div', { class: 'timer' });
    const bar = h('div', { class: 'meter' }, h('i'));
    const lost = h('p', { class: 'banner warn', hidden: true });
    const values = [['rpm', 'rpm', ''], ['ect', 'Coolant', '°C'], ['stft', 'Short trim', '%'], ['ltft', 'Long trim', '%'], ['fss', 'Fuel system', '']].map(([key, label, unit]) => {
      const out = h('b');
      return { key, out, unit, el: h('div', {}, h('span', { class: 'label' }, label), out) };
    });
    const events = h('ol', { class: 'events' });
    const seconds = recorder.limit;
    chart = new TimeChart({ title: 'Engine speed', unit: 'rpm', height: 190, include: [0, 1500], series: [{ key: 'rpm', label: 'rpm', format: (v) => v.toFixed(0) }], onCursor: () => {} });

    refresh = () => {
      const rec = recorder.active;
      if (!rec) return;
      time.textContent = `${clock(recorder.elapsed)} / ${clock(seconds)}`;
      bar.firstChild.style.width = `${Math.min(100, (recorder.elapsed / seconds) * 100)}%`;
      for (const v of values) {
        const x = conn.value(v.key);
        v.out.textContent = x === null ? '–' : `${formatValue(v.key, x)}${v.unit ? ` ${v.unit}` : ''}`;
      }
      const trouble = conn.status !== 'connected' ? conn.message : conn.problem;
      lost.hidden = !trouble;
      lost.replaceChildren(icon('warn'), `${trouble ?? ''} The recording keeps running.`);
      chart.setData({ rpm: rowPoints(rec.rows, 'rpm') }, [0, Math.max(60, recorder.elapsed)], rec.events.map((e, i) => ({ t: e.t, label: String(i + 1) })));
    };
    const showEvents = () => events.replaceChildren(...recorder.active.events.map((e) => h('li', {}, h('span', { class: 'num' }, clock(e.t)), ` ${e.type}${e.note ? `: ${e.note}` : ''}`)));
    showEvents();

    return [
      h('section', { class: 'card recording' },
        h('div', { class: 'row between' },
          h('div', {}, h('h2', {}, h('span', { class: 'rec-dot' }), ' Recording ', recorder.active.demo && demoTag()), time),
          button('Stop and save', stop, { kind: 'danger big' })),
        bar, lost,
        recorder.wakeLockFailed && h('p', { class: 'muted' }, 'The screen cannot be kept awake automatically here: raise the screen timeout in Android settings.'),
        h('div', { class: 'readings' }, values.map((v) => v.el))),
      h('section', { class: 'card' }, h('h2', {}, 'Tap when it happens'),
        h('div', { class: 'event-buttons' },
          EVENTS.map((type) => button(type, () => { recorder.addEvent(type); toast(`${type} at ${clock(recorder.elapsed)}`); })),
          button('Note…', addNote)),
        events),
      h('section', { class: 'card' }, chart.el),
    ];
  }

  async function stop() {
    try {
      const rec = await recorder.stop();
      if (rec) location.hash = `#recording/${rec.id}`;
    } catch (e) {
      toast(`Saving failed: ${e.message}`);
    }
  }

  function idleScreen() {
    const ready = conn.status === 'connected';
    return [
      ready
        ? card('New recording',
          conn.problem && h('p', { class: 'banner warn' }, icon('warn'), conn.problem),
          h('p', {}, 'For a useful cold-start recording: leave the car overnight, turn the ignition on, start recording here, then start the engine.'),
          choice('Stop automatically after', [[5, '5 min'], [10, '10 min'], [15, '15 min']], settings.recordMinutes, (v) => saveSetting('recordMinutes', v)),
          h('div', { class: 'row' }, button('Start recording', () => recorder.start(settings.recordMinutes), { kind: 'primary big' }), conn.demo && demoTag()))
        : connectPanel(),
      card('Saved recordings', saved),
    ];
  }

  async function showSaved() {
    const list = (await db.all('recordings')).filter((r) => r.id !== recorder.active?.id).sort((a, b) => b.started.localeCompare(a.started));
    saved.replaceChildren(list.length
      ? h('ul', { class: 'list' }, list.map((r) => h('li', {}, h('a', { href: `#recording/${r.id}` },
        h('span', { class: 'grow' }, h('strong', {}, r.name), r.demo && demoTag(), r.notes && h('span', { class: 'muted block' }, r.notes)),
        h('span', { class: 'muted' }, `${fmtDateTime(r.started)} · ${clock(r.duration)}`)))))
      : h('p', { class: 'muted' }, 'None yet.'));
  }

  function layout() {
    const want = recorder.active ? `active:${recorder.active.id}:${recorder.active.events.length}:${recorder.wakeLockFailed}` : `idle:${conn.status}:${conn.message}:${conn.error}:${conn.problem}`;
    if (want === shown) return refresh();
    shown = want;
    chart?.destroy();
    chart = null;
    refresh = () => {};
    el.replaceChildren(drivingWarning(), ...(recorder.active ? activeScreen() : idleScreen()));
    refresh();
  }

  l.on(recorder, 'change', () => {
    layout();
    if (!recorder.active) recorder.lastSaved?.then(showSaved).catch(() => {});
  });
  l.on(recorder, 'tick', throttle(() => refresh(), 450));
  l.on(conn, 'status', layout);
  layout();
  showSaved();

  return { title: 'Cold-start recorder', el, destroy: () => { l.stop(); chart?.destroy(); } };
}
