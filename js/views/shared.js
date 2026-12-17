// Pieces used by more than one screen.
import { button, card, h, icon } from '../ui.js';
import { conn } from '../connection.js';
import { bluetoothProblem } from '../ble.js';
import { saveSetting, settings } from '../db.js';

export const drivingWarning = () =>
  h('p', { class: 'banner' }, icon('warn'), 'Set this up before driving. Do not use it while driving.');

/** A row of buttons of which one is chosen. options: [[value, label]] */
export function choice(label, options, value, onchange) {
  const name = `c${Math.random().toString(36).slice(2)}`;
  return h('fieldset', { class: 'choice' }, h('legend', {}, label),
    h('div', {}, options.map(([v, text]) =>
      h('label', {}, h('input', { type: 'radio', name, checked: v === value, onchange: () => onchange(v) }), h('span', {}, text)))));
}

/** Shown wherever a connection is needed but missing. */
export function connectPanel() {
  const problem = bluetoothProblem();
  const busy = conn.status === 'connecting';
  return h('div', { class: 'cols' },
    card('Connect to the car',
      conn.error && h('p', { class: 'banner warn' }, icon('warn'), conn.error),
      busy
        ? h('p', { class: 'busy', role: 'status' }, conn.message)
        : problem
          ? h('p', { class: 'banner warn' }, icon('warn'), problem)
          : h('ol', {}, h('li', {}, 'Plug the adapter into the OBD socket.'), h('li', {}, 'Turn the ignition on. For a cold-start recording, do not start the engine yet.'), h('li', {}, 'Tap Connect and pick the adapter. Do not pair it in Android’s Bluetooth settings.')),
      h('div', { class: 'row' },
        busy && button('Cancel', () => conn.disconnect()),
        !busy && !problem && button(conn.canReconnect ? 'Reconnect' : 'Connect adapter', () => conn.connectBle(), { kind: 'primary' }),
        !busy && !problem && conn.canReconnect && button('Choose another adapter', () => conn.connectBle({ chooseNew: true })))),
    !busy && card('Try it without a car',
      h('p', {}, 'Demo mode simulates an adapter and a cold start at 3 °C: hunting idle, then closed loop, then the switch to LPG at about 35 °C.'),
      choice('Warm-up speed', [[1, 'Real time'], [4, '4× faster'], [10, '10× faster']], settings.demoSpeed, (v) => saveSetting('demoSpeed', v)),
      h('div', { class: 'row' }, button('Start demo', () => conn.connectDemo(settings.demoSpeed)))));
}
