// Small DOM helpers shared by all screens. Text is always set as text, never as HTML.

const SVG = new Set(['svg', 'path', 'circle', 'line', 'rect', 'g', 'text']);

/** h('button', { class: 'primary', onclick: fn }, 'Save') */
export function h(tag, props = {}, ...children) {
  const el = SVG.has(tag) ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value' || k === 'checked' || k === 'disabled' || k === 'open') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false));
  return el;
}

const ICONS = {
  live: 'M4 18a9 9 0 1 1 16 0M12 14l4-5',
  record: 'M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16M12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5',
  codes: 'M12 4L21 19.5H3zM12 10v4.5M12 17v.2',
  ask: 'M4 5h16v11H11l-4.5 4V16H4zM8 9h8M8 12h5',
  service: 'M5 4h11l3 3v13H5zM8.5 10h7M8.5 13.5h7M8.5 17h4',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5',
  ok: 'M5 12.5l4.5 4.5L19 7.5',
  warn: 'M12 4L21 19.5H3zM12 10v4.5M12 17v.2',
  wait: 'M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16M12 8v4.5l3 1.5',
  back: 'M14.5 5.5L8 12l6.5 6.5',
};
export const icon = (name) =>
  h('svg', { viewBox: '0 0 24 24', class: 'icon', 'aria-hidden': 'true' }, h('path', { d: ICONS[name] }));

export const button = (label, onclick, { kind = '', ...props } = {}) => h('button', { type: 'button', class: kind, onclick, ...props }, label);
export const demoTag = () => h('span', { class: 'tag demo' }, 'DEMO');
export const card = (title, ...children) => h('section', { class: 'card' }, title && h('h2', {}, title), ...children);

let toastTimer;
export function toast(text) {
  const el = document.getElementById('toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 4000);
}

/** Open a modal dialog. `build(close)` returns its content; resolves with the value given to close(). */
export function dialog(title, build) {
  return new Promise((resolve) => {
    let result = null;
    const close = (v = null) => {
      result = v;
      el.close();
    };
    const el = h('dialog', { 'aria-label': title }, h('h2', {}, title), build(close));
    el.addEventListener('close', () => {
      el.remove();
      resolve(result);
    });
    document.body.append(el);
    el.showModal();
  });
}

export const confirmDialog = (title, text, { yes = 'OK', danger = false } = {}) =>
  dialog(title, (close) => [
    ...[].concat(text).map((t) => h('p', {}, t)),
    h('div', { class: 'row end' }, button('Cancel', () => close(false)), button(yes, () => close(true), { kind: danger ? 'danger' : 'primary' })),
  ]);

export const promptDialog = (title, { value = '', yes = 'Save', multiline = false } = {}) =>
  dialog(title, (close) => {
    const input = h(multiline ? 'textarea' : 'input', { value, rows: 4, 'aria-label': title, autofocus: true });
    return h('form', { onsubmit: (e) => { e.preventDefault(); close(input.value.trim()); } },
      input,
      h('div', { class: 'row end' }, button('Cancel', () => close(null)), h('button', { class: 'primary' }, yes)));
  });

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    toast('Copied');
  } catch {
    await dialog('Copy this text', (close) => [h('textarea', { rows: 12, value: text, readonly: true }), h('div', { class: 'row end' }, button('Close', () => close()))]);
  }
}

export function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  h('a', { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export const fileName = (s) => s.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '');
export const fmtDateTime = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fmtKm = (n) => `${Math.round(n).toLocaleString('en-GB')} km`;

/** Call fn at most every `ms`, including once after the last trigger. */
export function throttle(fn, ms) {
  let timer = null;
  return () => {
    timer ??= setTimeout(() => {
      timer = null;
      fn();
    }, ms);
  };
}

/** Event listeners that are removed together when a screen closes. */
export function listeners() {
  const abort = new AbortController();
  return {
    on: (target, type, fn) => target.addEventListener(type, fn, { signal: abort.signal }),
    stop: () => abort.abort(),
  };
}
