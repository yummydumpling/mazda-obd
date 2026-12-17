import { button, card, confirmDialog, copyText, download, h, toast } from '../ui.js';
import { exportAll, importAll, removeDemoData, saveSetting, settings } from '../db.js';
import { conn } from '../connection.js';
import { recorder } from '../recorder.js';
import { MODELS } from '../claude.js';
import { choice } from './shared.js';

export function applyTheme() {
  if (settings.theme === 'auto') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = settings.theme;
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', {}, label), input, hint && h('span', { class: 'muted' }, hint));

export function settingsView() {
  const save = (key, message = 'Saved') => async (e) => {
    await saveSetting(key, e.target.value.trim());
    toast(message);
  };

  const odometer = h('input', { type: 'number', min: 0, inputmode: 'numeric', value: settings.odometer || '', onchange: async () => {
    if (!(Number(odometer.value) > 0)) return;
    await saveSetting('odometer', Number(odometer.value));
    toast('Saved');
  } });
  const profile = h('textarea', { rows: 14, value: settings.profile, placeholder: 'Make, model, year, engine, gearbox, mileage, modifications (for example LPG), known problems…', onchange: save('profile', 'Car profile saved') });
  const apiKey = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'sk-ant-…', value: settings.apiKey, onchange: save('apiKey', 'API key saved on this device') });
  const model = h('select', { onchange: save('model') }, MODELS.map((m) => h('option', { value: m.id, selected: m.id === settings.model }, m.label)));
  const effort = h('select', { onchange: save('effort') }, [['low', 'Low: quick and cheap'], ['medium', 'Medium'], ['high', 'High: thorough']].map(([v, t]) => h('option', { value: v, selected: v === settings.effort }, t)));

  const file = h('input', { type: 'file', accept: '.json,application/json', hidden: true, onchange: async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    try {
      const n = await importAll(JSON.parse(await f.text()));
      applyTheme();
      toast(`Imported ${n.recordings} recordings, ${n.codes} code reads, ${n.service} service entries, ${n.conversations} conversations`);
      window.dispatchEvent(new HashChangeEvent('hashchange')); // show the imported settings
    } catch (e) {
      toast(e instanceof SyntaxError ? 'This file is not valid JSON.' : e.message);
    }
  } });

  const logText = () => conn.log.join('\n') || 'Nothing yet. Connect to an adapter first.';
  const log = h('pre', { class: 'packet' });

  return {
    title: 'Settings',
    el: h('div', { class: 'stack' },
      card('Car',
        field('Current odometer (km)', odometer),
        field('Car profile', profile, 'Stored only on this device. Sent to Claude when you include it.')),

      card('Claude API (optional)',
        h('p', {}, 'Only needed to ask Claude from inside this app. Create a key at platform.claude.com. API use is billed separately from a Claude subscription, so set a spending limit there.'),
        field('API key', apiKey, 'Stored only on this device and sent only to api.anthropic.com. It is never part of a backup. Anyone who can unlock this tablet could use it.'),
        h('div', { class: 'row' }, button('Remove key', async () => { apiKey.value = ''; await saveSetting('apiKey', ''); toast('API key removed'); })),
        h('div', { class: 'form-grid' }, field('Model', model), field('Thinking effort', effort, 'Higher costs more and takes longer.')),
        h('p', { class: 'muted' }, 'Model and effort apply to new conversations.')),
      card('Display', choice('Theme', [['auto', 'Same as device'], ['light', 'Light'], ['dark', 'Dark']], settings.theme, async (v) => { await saveSetting('theme', v); applyTheme(); })),
      card('Backup',
        h('p', {}, 'Everything is stored only in this browser. Clearing the browser data deletes it, so export a backup now and then. Demo data and the API key are left out.'),
        h('div', { class: 'row' },
          button('Export all data', async () => download(`mazda-obd-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(await exportAll()), 'application/json'), { kind: 'primary' }),
          button('Import…', () => file.click()), file,
          button('Delete demo data', async () => {
            if (recorder.active) return toast('Stop the recording first.');
            if (!(await confirmDialog('Delete all demo data?', 'Demo recordings, code reads and conversations will be deleted. Real data is not touched.', { yes: 'Delete', danger: true }))) return;
            toast(`Deleted ${await removeDemoData()} demo items`);
          }, { kind: 'danger-quiet' })),
        h('p', { class: 'muted' }, 'Importing adds to what is here; items that are in both are replaced by the file, and so are the settings.')),
      h('details', { class: 'card', ontoggle: (e) => { if (e.target.open) log.textContent = logText(); } }, h('summary', {}, 'Adapter log'),
        h('p', { class: 'muted' }, 'The latest commands and replies, and the Bluetooth characteristics chosen. Useful when an adapter does not work.'),
        h('div', { class: 'row' }, button('Copy log', () => copyText(logText())), button('Refresh', () => { log.textContent = logText(); })), log)),
  };
}
