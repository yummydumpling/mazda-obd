// App shell: navigation, status bar, start-up.
import { button, confirmDialog, h, icon, toast } from './ui.js';
import { conn } from './connection.js';
import { recorder, recoverRecordings } from './recorder.js';
import { loadSettings } from './db.js';
import { clock } from './analysis.js';
import { liveView } from './views/live.js';
import { recordView } from './views/record.js';
import { recordingView } from './views/recording.js';
import { codesView } from './views/codes.js';
import { askView, conversationView } from './views/ask.js';
import { serviceView } from './views/service.js';
import { applyTheme, settingsView } from './views/settings.js';

const TABS = [['live', 'Live'], ['record', 'Record'], ['codes', 'Codes'], ['ask', 'Ask Claude'], ['service', 'Service'], ['settings', 'Settings']];

const main = document.getElementById('main');
const nav = document.getElementById('nav');
const bar = document.getElementById('bar');
let current = null;
let navigation = 0;

async function route() {
  const id = ++navigation;
  const [path, query] = (location.hash.slice(1) || 'live').split('?');
  const [name, arg] = path.split('/');
  const params = new URLSearchParams(query);
  let view;
  try {
    view = await ({
      live: liveView, record: recordView, recording: () => recordingView(arg), codes: codesView,
      ask: () => (arg ? conversationView(arg) : askView(params)), service: serviceView, settings: settingsView,
    }[name] ?? liveView)();
  } catch (e) {
    console.error(e);
    view = { title: 'Something went wrong', el: h('p', { class: 'banner warn' }, icon('warn'), e.message) };
  }
  if (id !== navigation) return view.destroy?.(); // a later tap won
  current?.destroy?.();
  current = view;
  document.title = `${view.title} · Mazda OBD`;
  main.replaceChildren(h('div', { class: 'title' }, view.back && h('a', { class: 'back', href: view.back, 'aria-label': 'Back' }, icon('back')), h('h1', {}, view.title)), view.el);
  main.scrollTop = 0;
  const tab = name === 'recording' ? 'record' : name;
  for (const a of nav.children) {
    if (a.dataset.tab === tab) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
}

async function disconnect() {
  if (recorder.active && !(await confirmDialog('Disconnect now?', 'The recording will be stopped and saved.', { yes: 'Disconnect' }))) return;
  conn.disconnect();
}

function statusBar() {
  const { status } = conn;
  const on = status === 'connected';
  const text = on
    ? conn.problem ? 'Connected, car not answering' : conn.demo ? 'Demo running' : `Connected: ${conn.transport?.name ?? 'adapter'}`
    : status === 'idle' ? 'Not connected' : conn.message;
  const volts = conn.value('adapterv', 120000);
  bar.className = conn.demo ? 'demo' : '';
  bar.replaceChildren(
    h('span', { class: `dot ${on && !conn.problem ? 'on' : status === 'idle' ? '' : 'busy'}` }),
    h('span', { class: 'grow', role: 'status' }, conn.demo && h('strong', {}, 'DEMO DATA · '), text, on && h('span', { class: 'muted wide' }, ` · ${conn.session.info.protocol.name}`)),
    ...[
      recorder.active && h('a', { class: 'rec', href: '#record' }, h('span', { class: 'rec-dot' }), ' REC ', clock(recorder.elapsed)),
      volts !== null && h('span', { class: 'volts' }, h('span', { class: 'wide' }, 'Adapter '), `${volts.toFixed(1)} V`),
      status === 'idle' ? conn.canReconnect && button('Reconnect', () => conn.connectBle()) : button(status === 'connected' ? 'Disconnect' : 'Cancel', disconnect),
    ].filter(Boolean));
}

async function start() {
  nav.append(...TABS.map(([id, label]) => h('a', { href: `#${id}`, 'data-tab': id }, icon(id), h('span', {}, label))));
  await loadSettings();
  applyTheme();
  const recovered = await recoverRecordings();
  if (recovered) toast(`Recovered ${recovered === 1 ? 'an interrupted recording' : `${recovered} interrupted recordings`}`);

  conn.addEventListener('status', statusBar);
  conn.addEventListener('reading', (e) => e.detail.key === 'adapterv' && statusBar());
  recorder.addEventListener('tick', () => recorder.active && bar.querySelector('.rec')?.lastChild && (bar.querySelector('.rec').lastChild.textContent = clock(recorder.elapsed)));
  recorder.addEventListener('change', (e) => {
    statusBar();
    if (e.detail?.stopped) recorder.lastSaved.then((r) => toast(`Saved: ${r.name}`), (err) => toast(`Saving failed: ${err.message}`));
  });
  window.addEventListener('beforeunload', (e) => recorder.active && e.preventDefault());
  window.addEventListener('hashchange', route);
  statusBar();
  await route();

  if ('serviceWorker' in navigator && window.isSecureContext) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('Offline mode is not available:', e));
  }
}

start().catch((e) => {
  main.replaceChildren(h('p', { class: 'banner warn' }, `The app could not start: ${e.message}. Private browsing mode can block storage.`));
});
