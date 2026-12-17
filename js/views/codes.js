import { button, card, confirmDialog, demoTag, fmtDateTime, fmtKm, h, icon, listeners, toast } from '../ui.js';
import { conn } from '../connection.js';
import { recorder } from '../recorder.js';
import { db, newId, settings } from '../db.js';
import { connectPanel } from './shared.js';
import { describeDtc } from '../obd/dtc.js';
import { formatValue, PID_BY_ID } from '../obd/pids.js';

const codeCount = (r) => [...new Set([...r.stored.codes, ...r.pending.codes, ...r.permanent.codes])];

function codeList(title, hint, r) {
  return h('div', {}, h('h3', {}, title), h('p', { class: 'muted' }, hint),
    r.status !== 'ok'
      ? h('p', {}, 'Not supported by this car.')
      : r.codes.length
        ? h('ul', { class: 'codes' }, r.codes.map((c) => h('li', {}, h('strong', {}, c), ' ', describeDtc(c))))
        : h('p', {}, 'None.'));
}

/** The full result of one code read. */
function readResult(r) {
  return [
    h('p', { class: `banner ${r.mil ? 'warn' : ''}` }, icon(r.mil ? 'warn' : r.mil === null ? 'wait' : 'ok'),
      `Warning light ${r.mil === null ? 'status unknown' : r.mil ? `ON, ${r.milCount} confirmed code${r.milCount === 1 ? '' : 's'}` : 'off'}.`),
    h('div', { class: 'cols three' },
      codeList('Stored', 'Confirmed faults.', r.stored),
      codeList('Pending', 'Seen once, not confirmed yet.', r.pending),
      codeList('Permanent', 'Cleared only by the car itself. Cars from before about 2010 usually lack these.', r.permanent)),
    h('h3', {}, 'Freeze frame'),
    r.freeze
      ? [h('p', {}, 'Conditions when ', h('strong', {}, r.freeze.code), ' was stored:'),
        h('dl', { class: 'values' }, r.freeze.values.map(({ pid, value }) => {
          const p = PID_BY_ID.get(pid);
          return h('div', {}, h('dt', {}, p.label), h('dd', {}, formatValue(p.key, value), p.unit && h('span', { class: 'unit' }, ` ${p.unit}`)));
        }))]
      : h('p', { class: 'muted' }, 'None stored.'),
  ];
}

export function codesView() {
  const l = listeners();
  const action = h('div');
  const history = h('div');
  let busy = null; // text while working
  let latest = null; // the read shown on top

  async function read(note = '') {
    busy = 'Reading codes…';
    layout();
    try {
      const demo = conn.demo;
      const result = await conn.session.readCodes((s) => { busy = s; layout(); });
      latest = { id: newId(), date: new Date().toISOString(), demo, odometer: demo ? null : settings.odometer || null, note, ...result };
      await db.put('codes', latest);
      await showHistory();
      return true;
    } catch (e) {
      toast(`Reading failed: ${e.message}`);
      return false;
    } finally {
      busy = null;
      layout();
    }
  }

  async function clear() {
    if (recorder.active) return toast('Stop the recording first.');
    const yes = await confirmDialog('Clear all fault codes?', [
      'This erases stored and pending codes and the freeze frame, and turns the warning light off.',
      'It also resets the readiness monitors and the fuel trims the engine has learned. The idle may be rougher until it has learned them again, and an emissions test can fail until the monitors have run.',
      'Clearing does not repair anything: a real fault comes back. The codes are read and saved to the history first. Best done with the ignition on and the engine off.',
    ], { yes: 'Clear codes', danger: true });
    if (!yes) return;
    if (!(await read('Before clearing'))) return; // do not erase what could not be saved
    busy = 'Clearing codes…';
    layout();
    try {
      await conn.session.clearCodes();
      toast('Codes cleared');
      await read('After clearing');
    } catch (e) {
      toast(e.message);
      busy = null;
      layout();
    }
  }

  function layout() {
    const parts = [];
    if (conn.status === 'connected') {
      parts.push(card('Fault codes',
        busy
          ? h('p', { class: 'busy', role: 'status' }, busy)
          : h('div', { class: 'row' }, button('Read codes', () => read(), { kind: 'primary big' }), button('Clear codes…', clear, { kind: 'danger-quiet' }), conn.demo && demoTag()),
        latest && !busy && h('div', { class: 'stack' }, h('p', { class: 'muted' }, `Read ${fmtDateTime(latest.date)}${latest.note ? ` (${latest.note.toLowerCase()})` : ''}`), readResult(latest))));
    } else parts.push(connectPanel());
    action.replaceChildren(...parts);
  }

  async function showHistory() {
    const list = (await db.all('codes')).sort((a, b) => b.date.localeCompare(a.date));
    history.replaceChildren(list.length
      ? h('div', { class: 'history' }, list.map((r) => {
        const codes = codeCount(r);
        const meta = [fmtDateTime(r.date), r.odometer && fmtKm(r.odometer), r.note].filter(Boolean).join(' · ');
        return h('details', {}, h('summary', {}, h('strong', {}, codes.length ? codes.join(', ') : 'No codes'), ' ', r.demo && demoTag(), h('span', { class: 'muted' }, ` ${meta}`)),
          h('div', { class: 'stack' }, readResult(r),
            h('div', { class: 'row' }, button('Delete this entry', async () => {
              if (!(await confirmDialog('Delete this entry?', 'It is only removed from this history. The car is not changed.', { yes: 'Delete', danger: true }))) return;
              await db.remove('codes', r.id);
              showHistory();
            }, { kind: 'danger-quiet' }))));
      }))
      : h('p', { class: 'muted' }, 'Every read is saved here with its date and odometer.'));
  }

  l.on(conn, 'status', layout);
  layout();
  showHistory();
  return { title: 'Fault codes', el: h('div', { class: 'stack' }, action, card('History', history)), destroy: l.stop };
}
