import { pasteNote } from './paste.js'; // smart paste

export class ApiError extends Error {
  constructor(message, kind, status, retryAfter = null) {
    super(message);
    this.kind = kind; // 'cors' | 'auth' | 'http'
    this.status = status;
    this.retryAfter = retryAfter; // seconds, when the server said how long to wait
  }
}

// A reply the provider turns down for being busy or rate-limited, before anything has streamed, is asked
// for again: at most twice, after 2 s and then 5 s, or after the wait the server gives (Retry-After, up to
// 30 s). Nothing else is retried. Returns the wait in ms, or null for "don't".
const BUSY = new Set([429, 500, 502, 503, 504, 529]);
const WAITS = [2000, 5000];
function retryWait(e, attempt) {
  if (e.kind !== 'http' || !BUSY.has(e.status) || attempt >= WAITS.length) return null;
  return e.retryAfter != null ? Math.min(e.retryAfter, 30) * 1000 : WAITS[attempt];
}
const pause = (ms, signal) => new Promise((resolve, reject) => {
  const done = () => { clearTimeout(timer); reject(new DOMException('Stopped', 'AbortError')); };
  const timer = setTimeout(() => { signal?.removeEventListener('abort', done); resolve(); }, ms);
  signal?.addEventListener('abort', done, { once: true });
});

// Accept the base URL with or without a trailing slash or "/v1".
const endpoint = (baseUrl, path) => baseUrl.trim().replace(/\/+$/, '').replace(/\/v1$/, '') + path;

// sign-in: when signed in, the token comes from here instead of the pasted API key.
let signedInToken = null;
export const useSignIn = (getToken) => { signedInToken = getToken; };

async function request(settings, path, init = {}, retried = false) {
  const token = signedInToken && await signedInToken({ force: retried }); // sign-in
  let res;
  try {
    res = await fetch(endpoint(settings.baseUrl, path), {
      ...init,
      headers: { Authorization: `Bearer ${token || settings.apiKey}`, ...init.headers },
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(
      'The request failed before any response arrived. Most likely CORS (the LiteLLM host does not allow this origin), or the URL is wrong or unreachable.',
      'cors',
    );
  }
  // sign-in: a 401 while signed in gets one fresh token and one more try, then asks you to sign in again.
  if (res.status === 401 && token) {
    if (!retried) return request(settings, path, init, true);
    throw new ApiError('Your sign-in has expired. Sign in again in Settings.', 'auth', 401);
  }
  if (!res.ok) {
    let msg = res.statusText || 'Request failed';
    try {
      const body = await res.json();
      const m = body?.error?.message ?? body?.message ?? body?.detail;
      if (m) msg = typeof m === 'string' ? m : JSON.stringify(m);
    } catch {}
    const kind = res.status === 401 || res.status === 403 ? 'auth' : 'http';
    const after = res.headers.get('Retry-After'); // seconds; readable when the proxy exposes it (CORS)
    throw new ApiError(`HTTP ${res.status}: ${msg}`, kind, res.status, /^\d+$/.test(after ?? '') ? Number(after) : null);
  }
  return res;
}

// A stored message becomes API content: text files are inlined, images become image parts.
export function toApiContent(msg) {
  const files = msg.files ?? [];
  let text = msg.content;
  for (const f of files) {
    if (f.kind === 'text') text += `\n\n<file name="${f.name.replace(/"/g, '')}">\n${f.text}\n</file>`;
    if (f.kind === 'paste') text += `\n\n${pasteNote(f)}`; // smart paste
  }
  const images = files.filter((f) => f.kind === 'image');
  if (!images.length) return text;
  // An image sent on its own has no text part: Anthropic refuses an empty one.
  return [...(text ? [{ type: 'text', text }] : []), ...images.map((f) => ({ type: 'image_url', image_url: { url: f.dataUrl } }))];
}

export async function listModels(settings) {
  const res = await request(settings, '/v1/models');
  const body = await res.json();
  return [...new Set((body.data ?? []).map((m) => m.id).filter(Boolean))].sort();
}

const MAX_INFO_PAGES = 50; // a fixed stop, so a proxy that says thousands of pages can't hold the app up

// Context limits and prices per model from LiteLLM's /v2/model/info, or /model/info on proxies
// where that's the one with data. Optional: if the proxy allows neither, the meter just shows
// tokens without limits or costs.
export async function getModelInfo(settings) {
  for (const path of ['/v2/model/info', '/model/info']) {
    try {
      const first = await (await request(settings, path)).json();
      // Newer LiteLLM pages the list (total_pages, size): the rest come at once, every page up to the last.
      const pages = Math.min(Number(first.total_pages) || 1, MAX_INFO_PAGES);
      const rest = await Promise.all(Array.from({ length: pages - 1 }, async (_, i) => (await request(settings, `${path}?page=${i + 2}${first.size ? `&size=${first.size}` : ''}`)).json()));
      const info = {};
      for (const m of [first, ...rest].flatMap((body) => body.data ?? [])) if (m.model_name && !info[m.model_name]) info[m.model_name] = m.model_info ?? {};
      if (Object.keys(info).length) return info;
    } catch {}
  }
  return {};
}

// Your key's budget from LiteLLM's /key/info: spend, max_budget and budget_reset_at.
// Optional: null when the proxy doesn't allow it or the key has no budget.
export async function getKeyInfo(settings) {
  try {
    const info = (await (await request(settings, '/key/info')).json())?.info;
    return info?.max_budget != null ? info : null;
  } catch {
    return null;
  }
}

// Prompt caching, for providers that cache only what they're told to (Claude through LiteLLM):
// every request marks the system prompt (the tools come before it, so they're covered too) and its
// newest message, so the next request reuses everything up to there. Two of the four marks Anthropic
// allows. A mark goes on a message's last part, so plain text becomes a one-part list to carry it; a
// message with nothing in it gets none. A tool result is the exception: its mark goes on the message
// itself, which LiteLLM puts on the tool_result block Anthropic reads (Bedrock: a cache point after
// it); a mark on its text would land inside that block instead. LiteLLM drops the marks for other
// providers. The messages passed in are left as they are.
const MARK = { type: 'ephemeral' };
function marked(m) {
  if (m.role === 'tool') return m.content ? { ...m, cache_control: MARK } : m;
  const parts = typeof m.content === 'string' ? (m.content ? [{ type: 'text', text: m.content }] : []) : m.content ?? [];
  return parts.length ? { ...m, content: [...parts.slice(0, -1), { ...parts.at(-1), cache_control: MARK }] } : m;
}
const withCacheMarks = (messages) => messages.map((m, i) => ((i === 0 && m.role === 'system') || i === messages.length - 1 ? marked(m) : m));

// Streams a reply, calling onDelta with each piece of text. Resolves with any tool calls
// the model made (only possible when tools are sent), the token usage the server reports
// at the end, and why the reply finished ("stop", "length", "tool_calls"). `maxTokens` caps how
// much the model may write; without it the provider's own default applies. `onOpen` is called once
// the provider has taken the request and starts answering: from then on it may bill for it.
export async function streamChat({ settings, messages, tools, noMoreTools, maxTokens, signal, onDelta, onReasoning, onRetry, onToolCall, onOpen }) {
  const body = JSON.stringify({
    model: settings.model,
    messages: withCacheMarks(messages),
    stream: true,
    stream_options: { include_usage: true },
    ...(tools && { tools }),
    ...(tools && noMoreTools && { tool_choice: 'none' }), // the last round: answer with what's been found
    ...(maxTokens && { max_tokens: maxTokens }),
  });
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await request(settings, '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, signal });
      break;
    } catch (e) {
      const wait = retryWait(e, attempt);
      if (wait == null) throw e;
      onRetry?.(e, wait); // shown until the next try's answer
      await pause(wait, signal);
    }
  }
  if (onRetry) onRetry(null, 0);
  onOpen?.();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const calls = [];
  let usage = null;
  let finish = null; // how the provider says it ended; null if the stream just stopped (a lost connection)
  let reasoning = ''; // what the model reasoned (not shown in the reply), whatever it then wrote
  let buffer = '';
  read: for (;;) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = done ? '' : lines.pop(); // at the end, the last line counts even without a line break
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') { finish ??= 'stop'; break read; } // [DONE] is also the provider saying it's done
      let chunk;
      try { chunk = JSON.parse(data); } catch { continue; }
      if (chunk.error) throw new ApiError(chunk.error.message || 'Stream error', 'http');
      if (chunk.usage) usage = readUsage(chunk.usage);
      finish = chunk.choices?.[0]?.finish_reason ?? finish;
      const delta = chunk.choices?.[0]?.delta;
      if (delta?.content) onDelta(delta.content);
      const thought = delta?.reasoning_content || delta?.reasoning;
      if (typeof thought === 'string' && thought) { reasoning += thought; onReasoning?.(thought); } // activity: shown there
      // Tool calls arrive in pieces; join them up by index.
      for (const part of delta?.tool_calls ?? []) {
        const index = part.index ?? 0;
        if (!calls[index]) onToolCall?.(index); // activity: the model started writing this call
        const call = (calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } });
        if (part.id) call.id = part.id;
        if (part.function?.name) call.function.name += part.function.name;
        if (part.function?.arguments) call.function.arguments += part.function.arguments;
      }
    }
    if (done) break;
  }
  return { toolCalls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` })), usage, finish, reasoning };
}

// Token counts, including how much input the provider served from its cache (cached) and how much it
// wrote to its cache (written); LiteLLM counts both inside prompt_tokens.
const readUsage = (u) => ({
  input: u.prompt_tokens ?? 0,
  output: u.completion_tokens ?? 0,
  cached: u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? 0,
  written: u.cache_creation_input_tokens ?? u.prompt_tokens_details?.cache_creation_tokens ?? 0,
});
