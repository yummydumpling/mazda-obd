// Time-series chart in SVG: lines with an optional min/max band, event markers and a cursor.
import { h } from './ui.js';
import { clock } from './analysis.js';

const M = { left: 48, right: 12, top: 10, bottom: 24 };

function niceTicks(min, max, count = 4) {
  const raw = (max - min) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * 0.999);
  const ticks = [];
  for (let v = Math.floor(min / step) * step; v < max + step * 0.999; v += step) ticks.push(Math.abs(v) < step / 1e6 ? 0 : v);
  return { ticks, decimals: Math.max(0, step % 1 === 0 ? 0 : step * 10 % 1 === 0 ? 1 : 2) };
}

const timeStep = (span) => [10, 15, 20, 30, 60, 120, 180, 300, 600].find((s) => span / s <= 6) ?? 900;

function nearest(points, t) {
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid;
    else hi = mid;
  }
  const p = Math.abs(points[lo]?.t - t) <= Math.abs(points[hi]?.t - t) ? points[lo] : points[hi];
  return p && Math.abs(p.t - t) < 10 ? p : null;
}

export class TimeChart {
  /**
   * series: [{ key, label, format(v) }], at most two, coloured by position.
   * include: values the y axis always covers. live: x axis counts back from now.
   * gap: seconds without a value after which the line is broken.
   */
  constructor({ title, unit, series, include = [], height = 150, gap = 8, live = false, onCursor = () => {} }) {
    Object.assign(this, { title, unit, series, include, height, gap, live, onCursor });
    this.data = { points: {}, domain: [0, 1], markers: [] };
    this.cursor = null;
    this.outputs = series.map(() => h('b'));
    this.time = h('span', { class: 'chart-time' });
    this.svg = h('svg', { class: 'chart-svg', height, role: 'img', tabindex: live ? null : '0', 'aria-label': `${title} over time` });
    this.el = h('figure', { class: 'chart' },
      h('figcaption', {},
        h('span', { class: 'chart-title' }, title, unit && h('span', { class: 'unit' }, ` ${unit}`)),
        h('span', { class: 'legend' }, series.map((s, i) => h('span', { class: 'legend-item' }, series.length > 1 && h('i', { class: `key s${i + 1}` }), this.outputs[i], series.length > 1 && ` ${s.label}`))),
        this.time),
      this.svg);
    this.observer = new ResizeObserver(() => this.draw());
    this.observer.observe(this.el);
    if (!live) this.#interact();
  }

  #interact() {
    const at = (e) => {
      const box = this.svg.getBoundingClientRect();
      const [a, b] = this.data.domain;
      const f = (e.clientX - box.left - M.left) / (box.width - M.left - M.right);
      this.onCursor(a + Math.min(1, Math.max(0, f)) * (b - a));
    };
    this.svg.addEventListener('pointermove', at);
    this.svg.addEventListener('pointerdown', at);
    this.svg.addEventListener('pointerleave', (e) => e.pointerType === 'mouse' && this.onCursor(null));
    this.svg.addEventListener('keydown', (e) => {
      const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (e.key === 'Escape') this.onCursor(null);
      if (!dir) return;
      e.preventDefault();
      const [a, b] = this.data.domain;
      this.onCursor(Math.min(b, Math.max(a, (this.cursor ?? a) + dir * (e.shiftKey ? 10 : 1))));
    });
  }

  /** points: { key: [{ t, v, lo?, hi? }] } sorted by t; null v breaks the line. */
  setData(points, domain, markers = []) {
    this.data = { points, domain, markers };
    this.draw();
  }

  setCursor(t) {
    this.cursor = t;
    this.draw();
  }

  draw() {
    const width = this.svg.clientWidth;
    if (!width) return;
    const { points, domain: [t0, t1], markers } = this.data;
    const all = this.series.map((s) => (points[s.key] ?? []).filter((p) => p.t >= t0 - 2 && p.t <= t1));

    let min = Math.min(...this.include);
    let max = Math.max(...this.include);
    for (const list of all) {
      for (const p of list) {
        if (p.v === null) continue;
        min = Math.min(min, p.lo ?? p.v);
        max = Math.max(max, p.hi ?? p.v);
      }
    }
    if (!Number.isFinite(min)) [min, max] = [0, 1];
    if (max - min < 1e-6) max = min + 1;
    const { ticks, decimals } = niceTicks(min, max);
    [min, max] = [ticks[0], ticks.at(-1)];

    const right = width - M.right;
    const bottom = this.height - M.bottom;
    const x = (t) => M.left + ((t - t0) / (t1 - t0)) * (right - M.left);
    const y = (v) => bottom - ((v - min) / (max - min)) * (bottom - M.top);
    const r = (n) => n.toFixed(1);
    const out = [];

    for (const v of ticks) {
      out.push(h('line', { class: v === 0 && min < 0 ? 'axis' : 'grid', x1: M.left, x2: right, y1: r(y(v)), y2: r(y(v)) }));
      out.push(h('text', { class: 'tick', x: M.left - 6, y: r(y(v) + 4), 'text-anchor': 'end' }, v.toFixed(decimals)));
    }
    const step = timeStep(t1 - t0);
    if (this.live) {
      for (let back = 0; back <= t1 - t0; back += step) {
        const anchor = back === 0 ? 'end' : back === t1 - t0 ? 'start' : 'middle';
        out.push(h('text', { class: 'tick', x: r(x(t1 - back)), y: this.height - 6, 'text-anchor': anchor }, back === 0 ? 'now' : `−${clock(back)}`));
      }
    } else {
      for (let t = Math.ceil(t0 / step) * step; t <= t1; t += step) {
        const anchor = x(t) > right - 12 ? 'end' : 'middle';
        out.push(h('text', { class: 'tick', x: r(x(t)), y: this.height - 6, 'text-anchor': anchor }, clock(t)));
      }
    }

    let lastX = -Infinity;
    let row = 0;
    for (const m of markers) {
      out.push(h('line', { class: 'marker', x1: r(x(m.t)), x2: r(x(m.t)), y1: M.top, y2: bottom }));
      if (!m.label) continue;
      const cx = Math.min(right - 9, Math.max(M.left + 9, x(m.t)));
      row = cx - lastX < 20 ? (row + 1) % 4 : 0; // events close together go below each other
      lastX = cx;
      const cy = M.top + 1 + row * 20;
      out.push(h('circle', { class: 'marker-dot', cx: r(cx), cy, r: 9 }));
      out.push(h('text', { class: 'marker-label', x: r(cx), y: cy + 4, 'text-anchor': 'middle' }, m.label));
    }

    all.forEach((list, i) => {
      const runs = [];
      let run = null;
      let prev = null;
      for (const p of list) {
        if (p.v === null || (prev && p.t - prev.t > this.gap)) run = null;
        if (p.v !== null) {
          if (!run) runs.push((run = []));
          run.push(p);
        }
        prev = p;
      }
      for (const pts of runs) {
        if (pts[0].lo !== undefined) {
          const up = pts.map((p) => `${r(x(p.t))},${r(y(p.hi))}`);
          const down = pts.map((p) => `${r(x(p.t))},${r(y(p.lo))}`).reverse();
          out.push(h('path', { class: `band s${i + 1}`, d: `M${[...up, ...down].join('L')}Z` }));
        }
        out.push(h('path', { class: `line s${i + 1}`, d: `M${pts.map((p) => `${r(x(p.t))},${r(y(p.v))}`).join('L')}` }));
      }
    });

    // Values at the cursor, or the latest ones on a live chart
    const t = this.live ? t1 : this.cursor;
    if (!this.live && t !== null) out.push(h('line', { class: 'cursor', x1: r(x(t)), x2: r(x(t)), y1: M.top, y2: bottom }));
    this.series.forEach((s, i) => {
      const p = t === null ? null : this.live ? all[i].at(-1) : nearest(all[i], t);
      const has = p && p.v !== null;
      this.outputs[i].textContent = has ? `${s.format(p.v)}${p.lo !== undefined && p.hi - p.lo >= 1 ? ` (${s.format(p.lo)}–${s.format(p.hi)})` : ''}` : '';
      if (has) out.push(h('circle', { class: `dot s${i + 1}`, cx: r(x(p.t)), cy: r(y(p.v)), r: 4 }));
    });
    this.time.textContent = !this.live && t !== null ? clock(t) : '';
    this.svg.replaceChildren(...out);
  }

  destroy() {
    this.observer.disconnect();
  }
}
