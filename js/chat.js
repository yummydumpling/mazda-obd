// Conversations with Claude. They keep running while other screens are open.
import { askClaude, echoContent } from './claude.js';
import { db, newId, settings } from './db.js';

/** Events: 'update' (detail: conversation id). */
class Chat extends EventTarget {
  #running = new Map(); // conversation id -> { conv, text, abort }

  /** The conversation as it is now, with `pending` (text so far) while Claude is answering. */
  async get(id) {
    const run = this.#running.get(id);
    return run ? { ...run.conv, pending: run.text } : db.get('conversations', id);
  }

  /** Start a conversation. The system prompt is frozen with it, so follow-ups can use the cache. */
  async create({ question, packet, system, recordingId, demo }) {
    const now = new Date().toISOString();
    const conv = {
      id: newId(), title: question.length > 80 ? `${question.slice(0, 77)}…` : question, created: now, recordingId, demo,
      model: settings.model, effort: settings.effort, system, error: null,
      messages: [{ role: 'user', content: packet, question }],
    };
    await db.put('conversations', conv);
    this.#run(conv);
    return conv;
  }

  async followUp(id, question) {
    const conv = await db.get('conversations', id);
    conv.messages.push({ role: 'user', content: question, question });
    this.#run(conv);
  }

  /** Ask again after an error or a stop. */
  async retry(id) {
    this.#run(await db.get('conversations', id));
  }

  stop(id) {
    this.#running.get(id)?.abort.abort();
  }

  #changed(id) {
    this.dispatchEvent(new CustomEvent('update', { detail: id }));
  }

  async #run(conv) {
    if (this.#running.has(conv.id)) return;
    const run = { conv, text: '', abort: new AbortController() };
    this.#running.set(conv.id, run);
    conv.error = null;
    this.#changed(conv.id);
    try {
      await db.put('conversations', conv);
      const answer = await askClaude({
        apiKey: settings.apiKey, model: conv.model, effort: conv.effort, system: conv.system, signal: run.abort.signal,
        messages: conv.messages.map((m) => ({ role: m.role, content: m.role === 'assistant' ? echoContent(m.content) : m.content })),
        onText: (text) => {
          run.text = text;
          this.#changed(conv.id);
        },
      });
      conv.messages.push({ role: 'assistant', content: answer.content, model: answer.model, usage: answer.usage, cut: answer.stop_reason === 'max_tokens' });
    } catch (e) {
      conv.error = e.name === 'AbortError' ? 'Stopped.' : e.message;
    }
    await db.put('conversations', conv).catch(() => {});
    this.#running.delete(conv.id);
    this.#changed(conv.id);
  }
}

export const chat = new Chat();
