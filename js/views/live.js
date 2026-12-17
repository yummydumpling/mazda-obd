import { card, h, icon, listeners, throttle } from '../ui.js';
import { conn } from '../connection.js';
import { connectPanel, drivingWarning } from './shared.js';
import { TimeChart } from '../charts.js';
import { healthChecks } from '../analysis.js';
import { formatValue, PIDS } from '../obd/pids.js';

const WINDOW = 120; // seconds shown in the live charts

const STATUS = { ok: 'Looks fine', warn: 'Check this', wait: 'Waiting' };

export function liveView() {
  const l = listeners();
  const tile = (key, label, unit, hero) => {
    const value = h('span', { class: 'value' }, '–');
    const note = h('span', { class: 'note' });
    return { key, value, note, el: h('div', { class: `tile${hero ? ' hero' : ''}` }, h('span', { class: 'label' }, label), h('span', {}, value, h('span', { class: 'unit' }, ` ${unit}`)), note) };
  };
  const tiles = [
    tile('rpm', 'Engine speed', 'rpm', true),
    tile('ect', 'Coolant', '°C'),
    tile('stft', 'Short-term trim', '%'),
    tile('ltft', 'Long-term trim', '%'),
    tile('volt', 'Battery', 'V'),
  ];
  const trimNote = tiles[3].note;

  const rpmChart = new TimeChart({ title: 'Engine speed, last 2 minutes', unit: 'rpm', live: true, height: 190, gap: 3, include: [0, 1500], series: [{ key: 'rpm', label: 'rpm', format: (v) => v.toFixed(0) }] });
  const trimChart = new TimeChart({
    title: 'Fuel trims, last 2 minutes', unit: '%', live: true, height: 190, include: [-10, 10],
    series: [{ key: 'stft', label: 'short-term', format: (v) => formatValue('stft', v) }, { key: 'ltft', label: 'long-term', format: (v) => formatValue('ltft', v) }],
  });

  const checks = h('ul', { class: 'checks' });
  const grid = h('dl', { class: 'values' });
  const panel = h('div');
  const body = h('div', { class: 'stack' },
    h('div', { class: 'tiles' }, tiles.map((t) => t.el)),
    h('div', { class: 'cols' }, card(null, rpmChart.el), card(null, trimChart.el)),
    h('div', { class: 'cols' },
      card('Health checks', h('p', { class: 'muted' }, 'Rough rules of thumb, not a diagnosis.'), checks),
      card('All values', grid)));

  const update = () => {
    for (const t of tiles) {
      const v = conn.value(t.key, t.key === 'rpm' ? 5000 : 20000);
      t.value.textContent = t.key === 'volt' ? (v === null ? '–' : v.toFixed(1)) : formatValue(t.key, v);
    }
    const st = conn.value('stft');
    const lt = conn.value('ltft');
    trimNote.textContent = st !== null && lt !== null ? `Total ${formatValue('stft', st + lt)} %` : '';

    const now = Date.now() / 1000;
    rpmChart.setData(conn.history, [now - WINDOW, now]);
    trimChart.setData(conn.history, [now - WINDOW, now]);

    checks.replaceChildren(...healthChecks({ history: conn.history, now, cold: conn.cold }).map((c) =>
      h('li', { class: c.status }, icon(c.status), h('div', {}, h('strong', {}, c.title), h('span', { class: 'state' }, STATUS[c.status]), h('p', {}, c.text)))));

    const supported = conn.session?.info.supported;
    const seen = new Set();
    grid.replaceChildren(...PIDS.filter((p) => supported?.has(p.pid) && !seen.has(p.key) && seen.add(p.key)).map((p) => {
      const v = conn.value(p.key, 120000);
      return h('div', {}, h('dt', {}, p.label), h('dd', {}, formatValue(p.key, v), v !== null && p.unit && h('span', { class: 'unit' }, ` ${p.unit}`)));
    }));
  };

  const layout = () => {
    const on = conn.status === 'connected' || conn.status === 'reconnecting';
    panel.replaceChildren(...(on ? (conn.problem ? [h('p', { class: 'banner warn' }, icon('warn'), conn.problem)] : []) : [connectPanel()]));
    body.hidden = !on;
    if (on) update();
  };
  l.on(conn, 'status', layout);
  l.on(conn, 'reading', throttle(() => body.isConnected && !body.hidden && update(), 400));
  layout();

  return {
    title: 'Live data',
    el: h('div', { class: 'stack' }, drivingWarning(), panel, body),
    destroy() {
      l.stop();
      rpmChart.destroy();
      trimChart.destroy();
    },
  };
}
