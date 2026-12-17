import { button, card, confirmDialog, copyText, demoTag, fmtDateTime, h, icon, listeners, throttle, toast } from '../ui.js';
import { chat } from '../chat.js';
import { conn } from '../connection.js';
import { db, settings } from '../db.js';
import { buildPacket } from '../analysis.js';
import { MODELS, systemPrompt, textOf } from '../claude.js';
import { byDateDesc, categoryLabel } from '../car.js';
import { markdown } from '../markdown.js';

const PRESETS = [
  'Why does my idle hunt when cold?',
  'Is there a vacuum leak?',
  'Is my coolant sensor reading right?',
  'Could the IAC valve be sticking?',
  'Why do the revs flick when I press the clutch while it warms up?',
  'What should I check next?',
];
const RECENT_SERVICE = 10;

/** New question: choose what to include, then copy the packet or ask directly. */
export async function askView(params) {
  const recordings = (await db.all('recordings')).filter((r) => r.complete).sort((a, b) => b.started.localeCompare(a.started));
  const reads = (await db.all('codes')).sort((a, b) => b.date.localeCompare(a.date));
  const service = (await db.all('service')).sort(byDateDesc).slice(0, RECENT_SERVICE);
  const talks = (await db.all('conversations')).sort((a, b) => b.created.localeCompare(a.created));
  const snapshot = conn.snapshot();

  const question = h('textarea', { rows: 3, placeholder: 'What do you want to know?', 'aria-label': 'Question', oninput: () => update() });
  const picked = params.get('recording') ?? '';
  const select = h('select', { 'aria-label': 'Recording', onchange: () => update() },
    h('option', { value: '' }, 'No recording'),
    recordings.map((r) => h('option', { value: r.id, selected: r.id === picked }, `${r.name} (${fmtDateTime(r.started)})`)));

  const box = (label, checked) => {
    const input = h('input', { type: 'checkbox', checked, onchange: () => update() });
    const note = h('span', { class: 'muted block' });
    return {
      el: h('label', { class: 'check' }, input, h('span', {}, label, note)),
      /** Offer `item`, or explain why there is none. */
      offer(item, text) {
        input.disabled = !item;
        note.textContent = text;
        this.value = item && input.checked ? item : null;
      },
    };
  };
  const include = {
    profile: box('Car profile', true),
    snapshot: box('Current live values', !picked), // next to a recording it usually adds nothing
    codes: box('Latest fault code read', true),
    service: box('Service log', true),
  };

  const preview = h('pre', { class: 'packet' });
  const size = h('span', { class: 'muted' });
  const parts = () => ({
    question: question.value.trim(),
    recording: recordings.find((r) => r.id === select.value),
    snapshot: include.snapshot.value,
    codes: include.codes.value,
    service: include.service.value?.map((s) => ({ ...s, category: categoryLabel(s.category) })),
  });
  const profile = () => include.profile.value ?? '';
  function update() {
    // Real and demo data never go into the same packet.
    const recording = recordings.find((r) => r.id === select.value);
    const demo = recording ? recording.demo : conn.demo;
    const codes = reads.find((r) => r.demo === demo);
    const live = snapshot?.demo === demo ? snapshot : null;
    include.profile.offer(settings.profile, settings.profile ? '' : 'Empty. Describe your car in Settings.');
    include.snapshot.offer(live, live ? (demo ? 'Demo data' : '') : snapshot ? 'Not from the same source as the recording' : 'Not connected');
    include.codes.offer(codes, codes ? `${fmtDateTime(codes.date)}${demo ? ', demo data' : ''}` : 'No codes read yet');
    include.service.offer(service.length ? service : null, service.length ? `Last ${service.length} entries` : 'Empty');
    const text = buildPacket({ ...parts(), profile: profile() });
    preview.textContent = text || 'Nothing chosen yet.';
    size.textContent = `${text.length.toLocaleString('en-GB')} characters`;
  }

  async function send() {
    const p = parts();
    if (!p.question) {
      toast('Type a question first');
      return question.focus();
    }
    // Sent directly, the profile goes into the system prompt instead of the packet.
    const conv = await chat.create({
      question: p.question, packet: buildPacket(p), system: systemPrompt(profile()),
      recordingId: p.recording?.id ?? null, demo: Boolean(p.recording?.demo || p.snapshot?.demo || p.codes?.demo),
    });
    location.hash = `#ask/${conv.id}`;
  }

  update();
  const model = MODELS.find((m) => m.id === settings.model)?.label.replace(/ \(.*/, '') ?? settings.model;
  return {
    title: 'Ask Claude',
    el: h('div', { class: 'stack' },
      h('section', { class: 'card' },
        h('h2', {}, 'Your question'), question,
        h('div', { class: 'chips' }, PRESETS.map((q) => button(q, () => { question.value = q; update(); }, { kind: 'chip' }))),
        h('h2', {}, 'Include'),
        h('label', { class: 'field' }, h('span', {}, 'Recording'), select),
        h('div', { class: 'checks-grid' }, Object.values(include).map((x) => x.el)),
        h('div', { class: 'row' },
          settings.apiKey && button(`Ask ${model}`, send, { kind: 'primary big' }),
          button('Copy packet', () => copyText(preview.textContent), { kind: settings.apiKey ? '' : 'primary big' }),
          size),
        h('p', { class: 'muted' }, settings.apiKey
          ? 'Asking here uses your API key, billed separately from a Claude subscription. Copy packet is for pasting into a Claude chat instead.'
          : ['Paste the packet into a chat at claude.ai. To ask from inside this app, add an API key in ', h('a', { href: '#settings' }, 'Settings'), '.']),
        h('details', {}, h('summary', {}, 'Preview the packet'), preview)),
      card('Conversations', talks.length
        ? h('ul', { class: 'list' }, talks.map((c) => h('li', {}, h('a', { href: `#ask/${c.id}` }, h('span', { class: 'grow' }, h('strong', {}, c.title), c.demo && demoTag()), h('span', { class: 'muted' }, fmtDateTime(c.created))))))
        : h('p', { class: 'muted' }, 'None yet.'))),
  };
}

/** One conversation, with follow-up questions. */
export async function conversationView(id) {
  const first = await chat.get(id);
  if (!first) return { title: 'Conversation', back: '#ask', el: card('Not found', h('p', {}, 'This conversation no longer exists.')) };

  const l = listeners();
  const thread = h('div', { class: 'thread' });
  const status = h('div', { 'aria-live': 'polite' });
  const input = h('textarea', { rows: 2, placeholder: 'Ask a follow-up question', 'aria-label': 'Follow-up question' });
  const sendButton = h('button', { class: 'primary' }, 'Send');
  const form = h('form', { class: 'composer', onsubmit: async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await chat.followUp(id, text);
  } }, input, sendButton);
  const answering = h('div', { class: 'msg claude' });
  let shown = -1;

  const message = (m) => {
    if (m.role === 'user') {
      return h('div', { class: 'msg user' }, h('p', {}, m.question ?? m.content),
        m.question !== m.content && h('details', {}, h('summary', {}, 'Data sent'), h('pre', { class: 'packet' }, m.content)));
    }
    const u = m.usage ?? {};
    const inTokens = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0);
    return h('div', { class: 'msg claude' }, markdown(textOf(m.content)),
      m.cut && h('p', { class: 'banner warn' }, icon('warn'), 'The answer reached the length limit and stops early.'),
      h('div', { class: 'row muted' }, button('Copy answer', () => copyText(textOf(m.content)), { kind: 'chip' }), `${m.model} · ${inTokens.toLocaleString('en-GB')} tokens in, ${(u.output_tokens ?? 0).toLocaleString('en-GB')} out`));
  };

  async function render() {
    const c = await chat.get(id);
    if (!c) return;
    const busy = c.pending !== undefined;
    if (c.messages.length !== shown) {
      shown = c.messages.length;
      thread.replaceChildren(...c.messages.map(message));
    }
    if (busy && c.pending) {
      answering.replaceChildren(markdown(c.pending));
      if (!answering.isConnected) thread.append(answering);
    } else answering.remove();
    status.replaceChildren(...(busy
      ? [h('div', { class: 'row' }, h('span', { class: 'busy' }, c.pending ? 'Answering…' : 'Thinking…'), button('Stop', () => chat.stop(id)))]
      : c.error
        ? [h('p', { class: 'banner warn' }, icon('warn'), c.error), h('div', { class: 'row' }, button('Try again', () => chat.retry(id), { kind: 'primary' }))]
        : []));
    sendButton.disabled = busy || !settings.apiKey;
  }

  l.on(chat, 'update', throttle(render, 120));
  await render();

  return {
    title: 'Conversation', back: first.recordingId ? `#recording/${first.recordingId}` : '#ask', destroy: l.stop,
    el: h('div', { class: 'stack' },
      first.demo && h('p', { class: 'banner demo' }, 'This conversation is about simulated demo data.'),
      thread, status,
      settings.apiKey ? form : h('p', { class: 'muted' }, 'Add an API key in Settings to ask follow-up questions.'),
      h('div', { class: 'row end' }, button('Delete conversation', async () => {
        if (!(await confirmDialog('Delete this conversation?', 'It will be deleted from this device. This cannot be undone.', { yes: 'Delete', danger: true }))) return;
        chat.stop(id);
        await db.remove('conversations', id);
        location.hash = '#ask';
      }, { kind: 'danger-quiet' }))),
  };
}
