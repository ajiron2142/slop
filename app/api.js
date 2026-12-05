// Talking to LiteLLM: the model list, model info (context limits and prices), and streaming a reply.

// ---- one request ----

// Turned down as busy before anything streamed: asked again after 2 s, then after 5 s.
const BUSY = [429, 500, 502, 503, 504, 529];
const WAITS = [2000, 5000];

async function request(settings, path, init = {}) {
  let res;
  try {
    res = await fetch(settings.baseUrl + path, {
      ...init,
      headers: { Authorization: `Bearer ${settings.apiKey}`, ...init.headers },
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error('No response arrived. The URL may be wrong, the host unreachable, ' +
      'or the host may not allow this site (CORS).');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    let message = body?.error?.message ?? body?.message ?? body?.detail ?? res.statusText;
    if (typeof message !== 'string') message = JSON.stringify(message);
    const e = new Error(`HTTP ${res.status}: ${message || 'Request failed'}`);
    e.status = res.status;
    throw e;
  }
  return res;
}

// Waits `ms`, or rejects at once when Stop fires.
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Stopped', 'AbortError'));
    }, { once: true });
  });
}

// ---- models ----

export async function listModels(settings) {
  const body = await (await request(settings, '/v1/models')).json();
  return [...new Set((body.data ?? []).map((m) => m.id).filter(Boolean))].sort();
}

// Context limits and prices by model name, from /v2/model/info (or /model/info), every page of it.
// Optional: {} when the proxy allows neither.
export async function getModelInfo(settings) {
  for (const path of ['/v2/model/info', '/model/info']) {
    try {
      const first = await (await request(settings, path)).json();
      const pages = Math.min(Number(first.total_pages) || 1, 50);
      let size = '';
      if (first.size) size = `&size=${first.size}`;
      const rest = await Promise.all(Array.from({ length: pages - 1 }, async (_, i) => {
        return (await request(settings, `${path}?page=${i + 2}${size}`)).json();
      }));
      const info = {};
      for (const m of [first, ...rest].flatMap((body) => body.data ?? [])) {
        if (m.model_name && !info[m.model_name]) info[m.model_name] = m.model_info ?? {};
      }
      if (Object.keys(info).length) return info;
    } catch {
      // Try the other path.
    }
  }
  return {};
}

// ---- prompt caching ----

// Providers that cache only what they're told to (Claude through LiteLLM) get two marks: on the system
// prompt and on the newest message, so the next request reuses everything up to there. A mark goes on a
// message's last part; a tool result carries it on the message itself.
const MARK = { type: 'ephemeral' };
function marked(m) {
  if (m.role === 'tool') {
    if (m.content) return { ...m, cache_control: MARK };
    return m;
  }
  let parts = m.content ?? [];
  if (typeof m.content === 'string') parts = [{ type: 'text', text: m.content }];
  if (!m.content) parts = [];
  if (!parts.length) return m;
  return { ...m, content: [...parts.slice(0, -1), { ...parts.at(-1), cache_control: MARK }] };
}
function withCacheMarks(messages) {
  return messages.map((m, i) => {
    if ((i === 0 && m.role === 'system') || i === messages.length - 1) return marked(m);
    return m;
  });
}

// ---- streaming a reply ----

// Streams one request. Calls onText with each piece of the answer and onThink with each piece of
// reasoning. Resolves with the tool calls the model made, the token usage and how it finished
// ("stop", "length", "tool_calls"…, or null when the stream just ended: a lost connection).
export async function streamChat({ settings, messages, tools, lastRound, maxTokens, signal, on = {} }) {
  const body = { model: settings.model, messages: withCacheMarks(messages), stream: true };
  body.stream_options = { include_usage: true };
  if (tools) body.tools = tools;
  if (tools && lastRound) body.tool_choice = 'none';
  if (maxTokens) body.max_tokens = maxTokens;

  // ---- send, asking again while the provider is busy ----
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await request(settings, '/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal,
      });
      break;
    } catch (e) {
      if (!BUSY.includes(e.status) || attempt >= WAITS.length) throw e;
      on.busy?.(e, WAITS[attempt]);
      await pause(WAITS[attempt], signal);
    }
  }
  on.busy?.(null);
  on.open?.();

  // ---- read the stream, line by line ----
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const calls = [];
  let usage = null;
  let finish = null;
  let buffer = '';
  for (let done = false; !done;) {
    const chunk = await reader.read();
    done = chunk.done;
    buffer += decoder.decode(chunk.value, { stream: !done });
    const lines = buffer.split('\n');
    buffer = '';
    if (!done) buffer = lines.pop();
    for (const line of lines) {
      if (!line.trim().startsWith('data:')) continue;
      const data = line.trim().slice(5).trim();
      if (data === '[DONE]') {
        finish ??= 'stop';
        done = true;
        break;
      }
      let part;
      try {
        part = JSON.parse(data);
      } catch {
        continue;
      }
      if (part.error) throw new Error(part.error.message || 'Stream error');
      if (part.usage) usage = readUsage(part.usage);
      const choice = part.choices?.[0];
      finish = choice?.finish_reason ?? finish;
      const delta = choice?.delta ?? {};
      if (delta.content) on.text?.(delta.content);
      const thought = delta.reasoning_content || delta.reasoning;
      if (typeof thought === 'string' && thought) on.think?.(thought);
      // Tool calls arrive in pieces; joined up by index.
      for (const piece of delta.tool_calls ?? []) {
        const index = piece.index ?? 0;
        if (!calls[index]) on.call?.();
        calls[index] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
        const call = calls[index];
        if (piece.id) call.id = piece.id;
        if (piece.function?.name) call.function.name += piece.function.name;
        if (piece.function?.arguments) call.function.arguments += piece.function.arguments;
      }
    }
  }
  const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` }));
  return { toolCalls, usage, finish };
}

// Token counts; LiteLLM counts cached input inside prompt_tokens.
function readUsage(u) {
  return {
    input: u.prompt_tokens ?? 0,
    output: u.completion_tokens ?? 0,
    cached: u.prompt_tokens_details?.cached_tokens ?? u.cache_read_input_tokens ?? 0,
    written: u.cache_creation_input_tokens ?? u.prompt_tokens_details?.cache_creation_tokens ?? 0,
  };
}

// ---- prices ----

// Past 200k input tokens some models charge more for the whole call (LiteLLM's *_above_200k_tokens).
// Cost of one call in dollars, or null when LiteLLM gives no price.
export function costOf(info, { input, output, cached = 0, written = 0 }) {
  let price = (name) => info?.[name];
  if (input > 200_000) price = (name) => info?.[`${name}_above_200k_tokens`] ?? info?.[name];
  const perInput = price('input_cost_per_token');
  const perOutput = price('output_cost_per_token');
  if (typeof perInput !== 'number' || typeof perOutput !== 'number') return null;
  const perCached = price('cache_read_input_token_cost') ?? perInput;
  const perWritten = price('cache_creation_input_token_cost') ?? perInput;
  return (input - cached - written) * perInput + cached * perCached + written * perWritten + output * perOutput;
}
