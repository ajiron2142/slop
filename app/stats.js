// Usage numbers for the cost meter and the per-reply Stats card. Plain arithmetic on what
// each reply recorded (msg.stats) and what LiteLLM publishes about each model (/v2/model/info).

// Past this many input tokens in one call, some models (Claude, Gemini) charge a higher price for the
// whole call, which LiteLLM lists under the same names ending in _above_200k_tokens.
const TIER = 200_000;

// A model's prices per token, or null (unknown) unless LiteLLM gives both an input and an output
// price. A price of 0 is free. Without a separate cached-input price, cached tokens cost the same
// as other input, which is what no cache discount means; the same goes for input written to the
// cache without a cache-write price. A call past TIER uses the higher prices where LiteLLM has them.
function pricesOf(info, big) {
  let price = (name) => info?.[name];
  if (big) price = (name) => info?.[`${name}_above_200k_tokens`] ?? info?.[name];
  const input = price('input_cost_per_token');
  const output = price('output_cost_per_token');
  if (typeof input !== 'number' || typeof output !== 'number') return null;
  return {
    input,
    output,
    cached: price('cache_read_input_token_cost') ?? input,
    written: price('cache_creation_input_token_cost') ?? input,
  };
}

// The context window. Only max_input_tokens says that: LiteLLM's max_tokens is often the output
// limit, so it isn't used. Unknown means the meter shows tokens without a percentage.
export const limitOf = (info) => info?.max_input_tokens ?? null;

// How much the model may write in one turn, from LiteLLM's max_output_tokens; sent with each request
// so a reply isn't cut short by a lower default. Unknown means the provider's default applies.
export const maxOutputOf = (info) => {
  if (Number.isInteger(info?.max_output_tokens) && info.max_output_tokens > 0) return info.max_output_tokens;
  return undefined;
};

// Cost of one call to the model in dollars, split into input and output; null when the price is unknown.
export function costOf(info, { input, output, cached = 0, written = 0 }) {
  const p = pricesOf(info, input > TIER);
  if (!p) return null;
  return {
    input: (input - cached - written) * p.input + cached * p.cached + written * p.written,
    output: output * p.output,
  };
}

export const speedOf = (s) => {
  if (s.output && s.ms > s.firstMs) return s.output / ((s.ms - s.firstMs) / 1000);
  return null;
};

// Everything the meter shows for one chat: its context and its cost. The context window is the one of
// the model that wrote the chat's last reply (LiteLLM's figure, or the one saved with the reply when
// LiteLLM no longer lists it), so a chat's numbers stay the same whichever model is picked. `model` is
// the picked one: only to warn when the chat no longer fits it, since it would get the whole chat next.
// Each reply's cost was worked out at its own model's price when it came. `calls` are the chat's other
// calls to a model, outside its replies (the chat title), counted in the cost like a reply's; `missed`
// is how many calls the provider took whose token report never came (stopped or failed mid-answer), so
// their cost is missing from the total and it's shown as a lower bound.
export function summarize(messages, modelInfo, model, { calls = [], missed = 0 } = {}) {
  const replies = messages.filter((m) => m.role === 'assistant' && m.stats?.input != null);
  if (!replies.length) return null;
  const last = replies.at(-1).stats;
  const context = last.context;
  const limit = limitOf(modelInfo[last.model]) ?? last.limit ?? null;
  const fits = (max) => !(max && context > max);
  const picked = limitOf(modelInfo[model]);
  let percent = null;
  if (limit) percent = Math.round((context / limit) * 100);
  // The model the chat no longer fits, named in the warning.
  let tooLongFor;
  if (fits(picked)) {
    tooLongFor = last.model;
  } else {
    tooLongFor = model;
  }
  // Unknown when any call's price is.
  const all = [...replies.map((m) => m.stats), ...calls];
  let cost = null;
  if (all.every((c) => c.cost)) cost = all.reduce((a, c) => a + c.cost.input + c.cost.output, 0);
  return {
    model: last.model,
    context,
    limit,
    percent,
    tooLong: !fits(limit) || !fits(picked),
    tooLongFor,
    cost,
    // Calls not in the cost: it's at least this much.
    missed,
  };
}


export const fmt = {
  int: (n) => Math.round(n).toLocaleString('en-US'),
  short: (n) => {
    if (n >= 1e6) return `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M`;
    if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return String(Math.round(n));
  },
  usd: (n) => {
    if (n === 0) return 'Free';
    if (n < 0.0001) return '<$0.0001';
    if (n < 0.01) return `$${n.toFixed(4)}`;
    return `$${n.toFixed(3)}`;
  },
  usdShort: (n) => {
    if (n === 0) return 'Free';
    if (n < 0.01) return '<$0.01';
    return `$${n.toFixed(2)}`;
  },
  usd2: (n) => `$${(n ?? 0).toFixed(2)}`,
  secs: (ms) => {
    if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
    return `${Math.floor(ms / 60_000)} m ${Math.floor((ms % 60_000) / 1000)} s`;
  },
};
