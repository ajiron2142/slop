// Usage numbers for the cost meter and the per-reply Stats card. Plain arithmetic on what
// each reply recorded (msg.stats) and what LiteLLM publishes about each model (/v2/model/info).

// A model's prices per token, or null (unknown) unless LiteLLM gives both an input and an output
// price. A price of 0 is free. Without a separate cached-input price, cached tokens cost the same
// as other input, which is what no cache discount means; the same goes for input written to the
// cache without a cache-write price.
export function pricesOf(info) {
  const input = info?.input_cost_per_token;
  const output = info?.output_cost_per_token;
  if (typeof input !== 'number' || typeof output !== 'number') return null;
  return { input, output, cached: info.cache_read_input_token_cost ?? input, written: info.cache_creation_input_token_cost ?? input };
}

// The context window. Only max_input_tokens says that: LiteLLM's max_tokens is often the output
// limit, so it isn't used. Unknown means the meter shows tokens without a percentage.
export const limitOf = (info) => info?.max_input_tokens ?? null;

// How much the model may write in one turn, from LiteLLM's max_output_tokens; sent with each request
// so a reply isn't cut short by a lower default. Unknown means the provider's default applies.
export const maxOutputOf = (info) => (Number.isInteger(info?.max_output_tokens) && info.max_output_tokens > 0 ? info.max_output_tokens : undefined);

// Cost of one reply in dollars, split into input and output; null when the price is unknown.
export function costOf(info, { input, output, cached = 0, written = 0 }) {
  const p = pricesOf(info);
  if (!p) return null;
  return { input: (input - cached - written) * p.input + cached * p.cached + written * p.written, output: output * p.output };
}

const speedOf = (s) => (s.output && s.ms > s.firstMs ? s.output / ((s.ms - s.firstMs) / 1000) : null);
const average = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Everything the meter shows for one chat. The context window is the one of the model that wrote the
// chat's last reply (LiteLLM's figure, or the one saved with the reply when LiteLLM no longer lists it),
// so a chat's numbers stay the same whichever model is picked. `model` is the picked one: only to warn
// when the chat no longer fits it, since it would get the whole chat next. `calls` are the chat's
// other calls to a model, outside its replies (the chat title), counted in the totals like a reply's;
// `missed` is how many calls the provider took whose token report never came (stopped or failed
// mid-answer), so their cost is missing from the total and it's shown as a lower bound.
export function summarize(messages, modelInfo, model, { calls = [], missed = 0 } = {}) {
  const replies = messages.filter((m) => m.role === 'assistant' && m.stats?.input != null);
  if (!replies.length) return null;
  const byModel = new Map();
  const add = (s, reply) => {
    const row = byModel.get(s.model) ?? { model: s.model, replies: 0, input: 0, output: 0, cached: 0, cost: 0, priced: true, speeds: [] };
    if (reply) row.replies++;
    row.input += s.input;
    row.output += s.output;
    row.cached += s.cached ?? 0;
    if (s.cost) row.cost += s.cost.input + s.cost.output;
    else row.priced = false;
    const speed = reply && speedOf(s);
    if (speed) row.speeds.push(speed);
    byModel.set(s.model, row);
  };
  for (const { stats: s } of replies) add(s, true);
  for (const s of calls) add(s, false);
  const models = [...byModel.values()].map((r) => ({ ...r, speed: average(r.speeds) }));
  const contexts = replies.map((m) => m.stats.context);
  const last = replies.at(-1).stats;
  const context = last.context;
  const limit = limitOf(modelInfo[last.model]) ?? last.limit ?? null;
  const fits = (max) => !(max && context > max);
  const picked = limitOf(modelInfo[model]);
  return {
    model: last.model,
    context,
    limit,
    percent: limit ? Math.round((context / limit) * 100) : null,
    tooLong: !fits(limit) || !fits(picked),
    tooLongFor: fits(picked) ? last.model : model, // the model the chat no longer fits, named in the warning
    models,
    cost: models.every((r) => r.priced) ? models.reduce((a, r) => a + r.cost, 0) : null,
    missed, // calls not in the cost: it's at least this much
    replies: replies.length,
    input: models.reduce((a, r) => a + r.input, 0),
    output: models.reduce((a, r) => a + r.output, 0),
    cached: models.reduce((a, r) => a + r.cached, 0),
    speed: average(replies.map((m) => speedOf(m.stats)).filter(Boolean)),
    growth: contexts.length > 1 ? (contexts.at(-1) - contexts[0]) / (contexts.length - 1) : null,
  };
}

export const replySpeed = speedOf;

export const fmt = {
  int: (n) => Math.round(n).toLocaleString('en-US'),
  short: (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1).replace(/\.0$/, '')}M` : n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(Math.round(n))),
  usd: (n) => (n === 0 ? 'Free' : n < 0.0001 ? '<$0.0001' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(3)}`),
  usdShort: (n) => (n === 0 ? 'Free' : n < 0.01 ? '<$0.01' : `$${n.toFixed(2)}`),
  usd2: (n) => `$${(n ?? 0).toFixed(2)}`,
  secs: (ms) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.floor(ms / 60_000)} m ${Math.floor((ms % 60_000) / 1000)} s`),
};
