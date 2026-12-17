// Direct calls from the browser to the Anthropic Messages API, with streaming.
// Docs: https://platform.claude.com/docs/en/build-with-claude/streaming
// Plain fetch is used instead of the SDK so that the page that holds the API key loads no third-party code.

export const MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (recommended)', fallbacks: true },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (faster, about half the price)', fallbacks: true },
  { id: 'claude-fable-5-2', label: 'Claude Fable 5.2 (most capable, about twice the price)', fallbacks: true },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (cheapest)', fallbacks: false },
];
export const DEFAULT_MODEL = MODELS[0].id;

export function systemPrompt(profile) {
  return `You are an experienced car diagnostician. You know petrol engine management, idle control, sequential LPG conversions and OBD-II data well, and you are helping the owner of one specific car, who works on it at home with basic tools and an ELM327 adapter.
${profile ? `\nThe car:\n${profile}\n` : ''}
The owner sends a diagnosis packet with some of: recording statistics by coolant temperature, driver events, downsampled data, live values, fault codes with freeze frame, and the service log.

How to answer:
- Start with the most likely cause and how confident you are, citing the numbers in the data that support it.
- List the other plausible causes in order of likelihood, with what speaks for and against each.
- Give the next checks in order, cheapest and most informative first. For each, say what result would confirm or rule out which cause.
- Separate what the data shows from what you infer. If the data cannot answer the question, say which recording or test would.
- Open-loop fuel trims during warm-up say little; treat them accordingly.
- Warn about anything unsafe, especially around LPG, fuel, high-voltage xenon parts and hot or moving parts. LPG system work belongs with a certified installer.
- If the packet says the data is simulated demo data, say so in your answer.`;
}

/** Incremental server-sent events parser: feed text chunks, get parsed JSON `data` payloads. */
export function createSseParser(onEvent) {
  let buffer = '';
  return (text) => {
    buffer += text.replace(/\r\n/g, '\n');
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const data = buffer.slice(0, end).split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
      buffer = buffer.slice(end + 2);
      if (data) onEvent(JSON.parse(data));
    }
  };
}

/**
 * Builds the message from stream events. Content blocks are kept exactly as received (thinking
 * signatures included), because they must be sent back unchanged with a follow-up question.
 */
export function createAccumulator() {
  const msg = { content: [], model: null, stop_reason: null, stop_details: null, usage: {} };
  return {
    message: msg,
    push(ev) {
      if (ev.type === 'message_start') {
        msg.model = ev.message.model;
        Object.assign(msg.usage, ev.message.usage);
      } else if (ev.type === 'content_block_start') {
        msg.content[ev.index] = { ...ev.content_block };
      } else if (ev.type === 'content_block_delta') {
        const block = msg.content[ev.index];
        const d = ev.delta;
        if (d.type === 'text_delta') block.text = (block.text ?? '') + d.text;
        else if (d.type === 'thinking_delta') block.thinking = (block.thinking ?? '') + d.thinking;
        else if (d.type === 'signature_delta') block.signature = d.signature;
      } else if (ev.type === 'message_delta') {
        msg.stop_reason = ev.delta.stop_reason ?? msg.stop_reason;
        msg.stop_details = ev.delta.stop_details ?? msg.stop_details;
        Object.assign(msg.usage, ev.usage);
      }
    },
  };
}

export const textOf = (content) =>
  typeof content === 'string' ? content : content.filter((b) => b.type === 'text').map((b) => b.text).join('');

/**
 * An answer as it must be sent back in the conversation. Normally unchanged. If another model took
 * over halfway, the first model's thinking (everything but text before the last `fallback` block)
 * has to be left out, while the fallback block itself stays where it was.
 */
export function echoContent(content) {
  const boundary = content.findLastIndex((b) => b.type === 'fallback');
  return content.filter((b, i) => i >= boundary || b.type === 'text' || b.type === 'fallback');
}

export class ClaudeError extends Error {}

function explain(status, body) {
  const detail = body?.error?.message ?? '';
  if (status === 401) return 'The API key was rejected. Check it in Settings.';
  if (status === 403) return `This API key is not allowed to do that. ${detail}`;
  if (status === 429) return `Rate limit reached. Wait a moment and try again. ${detail}`;
  if (status === 529 || status >= 500) return 'The Claude API is overloaded or unavailable. Try again in a moment.';
  return detail || `The API answered with error ${status}.`;
}

/**
 * Send a conversation and stream the answer.
 * onText(fullTextSoFar) is called as text arrives. Resolves with the complete message.
 */
export async function askClaude({ apiKey, model, effort, system, messages, signal, onText = () => {} }) {
  const supportsFallbacks = MODELS.find((m) => m.id === model)?.fallbacks;
  const headers = {
    'content-type': 'application/json',
    'x-api-key': apiKey,
    'anthropic-version': '2026-10-21',
    'anthropic-dangerous-direct-browser-access': 'true', // required for calls from a web page
  };
  const body = {
    model,
    max_tokens: 32000,
    stream: true,
    system,
    messages,
    output_config: { effort },
    cache_control: { type: 'ephemeral' }, // makes follow-up questions on the same packet cheaper
  };
  if (supportsFallbacks) {
    // If a safety filter wrongly declines a request, the API retries it on another model.
    headers['anthropic-beta'] = 'server-side-fallback-2026-07-01';
    body.fallbacks = 'default';
  }

  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers, body: JSON.stringify(body), signal });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ClaudeError('Could not reach the Claude API. Check the internet connection.');
  }
  if (!res.ok) throw new ClaudeError(explain(res.status, await res.json().catch(() => null)));

  const acc = createAccumulator();
  let finished = false;
  const feed = createSseParser((ev) => {
    if (ev.type === 'error') throw new ClaudeError(ev.error?.type === 'overloaded_error' ? explain(529) : ev.error?.message ?? 'The answer was interrupted.');
    if (ev.type === 'message_stop') finished = true;
    acc.push(ev);
    if (ev.type === 'content_block_delta' && ev.delta.type === 'text_delta') onText(textOf(acc.message.content));
  });

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      feed(decoder.decode(value, { stream: true }));
    }
  } catch (e) {
    if (e.name === 'AbortError' || e instanceof ClaudeError) throw e;
    throw new ClaudeError('The connection dropped while Claude was answering.');
  }
  if (!finished) throw new ClaudeError('The answer was cut off before it finished.');
  if (acc.message.stop_reason === 'refusal') throw new ClaudeError(`Claude declined to answer this. ${acc.message.stop_details?.explanation ?? ''}`.trim());
  return acc.message;
}
