// One reply: the request, the model's tool calls and their results, round after round, until the
// model answers. Everything the reply did is kept on the message as steps (its thinking, each tool
// call with what it asked and what came back) and stats (tokens, cost, how it finished).
import { streamChat, costOf } from './api.js';
import { pasteNote } from './paste.js';
import { patchPrompt } from './patch.js';

// After this many rounds of tool calls the model is asked to answer with what it has.
const MAX_TOOL_ROUNDS = 20;
// Characters of a tool result kept on its step, for showing; the model gets all of it.
const SHOWN_RESULT = 2000;

// Today's date and time zone for the system prompt. No time of day, so the prompt changes once a day
// and providers keep caching it.
function today() {
  const d = new Date();
  const off = -d.getTimezoneOffset();
  let sign = '+';
  if (off < 0) sign = '-';
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const mm = String(Math.abs(off) % 60).padStart(2, '0');
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return `Today is ${d.toLocaleDateString('en-US', { dateStyle: 'full' })}. ` +
    `The user's time zone is ${zone} (UTC${sign}${hh}:${mm}).`;
}

// A message as the API takes it: attached text files and paste notes after the text, images as parts.
function apiContent(m) {
  let text = m.content;
  for (const f of m.files ?? []) {
    if (f.kind === 'text') text += `\n\n<file name="${f.name.replace(/"/g, '')}">\n${f.text}\n</file>`;
    if (f.kind === 'paste') text += `\n\n${pasteNote(f)}`;
  }
  const images = (m.files ?? []).filter((f) => f.kind === 'image');
  if (!images.length) return text;
  // An image sent alone has no text part: Anthropic refuses an empty one.
  const parts = [];
  if (text) parts.push({ type: 'text', text });
  return [...parts, ...images.map((f) => ({ type: 'image_url', image_url: { url: f.dataUrl } }))];
}

// What's sent: no error notes, no empty replies (some providers refuse one), and no reply the
// content filter blocked, with the message before it, so the filter isn't tripped again every time.
function history(messages) {
  return messages
    .filter((m, i) => m.role !== 'error' && m.stats?.finish !== 'content_filter' &&
      !(m.role === 'user' && messages[i + 1]?.stats?.finish === 'content_filter'))
    .filter((m) => m.role !== 'assistant' || m.content)
    .map((m) => ({ role: m.role, content: apiContent(m) }));
}

// A call to a tool this reply didn't offer, or with arguments that aren't JSON, isn't run: the model
// gets an error as its result and carries on. Broken arguments go back as {}, since some providers
// refuse a request that carries broken JSON.
function refused(call, owners) {
  const name = call.function.name;
  if (!owners.has(name)) {
    return { label: `Not available: ${name}`, result: `Error: ${name} isn't available in this chat, so it wasn't ` +
      'run. Use only the tools you were given.' };
  }
  const sent = call.function.arguments || '{}';
  try {
    const args = JSON.parse(sent);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('not a JSON object');
    return null;
  } catch (e) {
    call.function.arguments = '{}';
    return { label: `Couldn't read the call to ${name}`, result: `Error: the arguments weren't a valid JSON ` +
      `object (${e.message}), so the call wasn't run. You sent: ${sent.slice(0, 500)}\nSend it again.` };
  }
}

// Runs one call. Stop ends the reply; anything else that goes wrong is the call's result.
async function runTool(call, connector, chat, signal) {
  const name = call.function.name;
  try {
    return await connector.run(name, JSON.parse(call.function.arguments || '{}'), chat, signal);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    let why = e.message;
    if (e.name === 'TimeoutError') why = "it didn't answer within 30 seconds";
    return { label: `${name} failed`, result: `Error: ${why}` };
  }
}

// `on.begin(msg)` hands over the new message, `on.status(text)` says what's happening now, and
// `on.change()` repaints. Resolves when the reply ends.
export async function reply({ chat, settings, info, connectors, signal, on }) {
  const msg = { role: 'assistant', content: '', ts: Date.now(), steps: [] };
  const messages = history(chat.messages);
  chat.messages.push(msg);
  on.begin(msg);
  const model = settings.model;
  const used = { input: 0, output: 0, cached: 0, context: 0, cost: 0 };
  let finish = null;
  try {
    // ---- what this chat has: tools, and the system prompt ----
    for (const c of connectors) await c.ready?.(chat);
    const owners = new Map();
    const offered = [];
    for (const c of connectors) {
      for (const t of c.tools?.(chat) ?? []) {
        // Two tools with one name would reach the model as one, and only the last would ever run.
        if (owners.has(t.function.name)) throw new Error(`Two connectors offer a tool named ${t.function.name}.`);
        offered.push(t);
        owners.set(t.function.name, c);
      }
    }
    let tools;
    if (offered.length) tools = offered;
    // One patch note for the whole chat, naming every root, however many connectors have files.
    const roots = connectors.flatMap((c) => c.roots?.(chat) ?? []);
    let patches = '';
    if (roots.length) patches = patchPrompt(roots);
    const system = [today(), settings.systemPrompt.trim(), ...connectors.map((c) => c.prompt?.(chat)), patches]
      .filter(Boolean).join('\n\n');
    messages.unshift({ role: 'system', content: system });

    // ---- rounds ----
    for (let round = 1; ; round++) {
      let text = '';
      let think = null;
      on.status('Thinking');
      const result = await streamChat({
        settings,
        messages,
        tools,
        lastRound: round > MAX_TOOL_ROUNDS,
        maxTokens: info?.max_output_tokens,
        signal,
        on: {
          busy(e, wait) {
            if (e) on.status(`The model is busy (${e.message}). Trying again in ${wait / 1000} s`);
          },
          think(piece) {
            if (!think) {
              think = { kind: 'think', text: '' };
              msg.steps.push(think);
            }
            think.text += piece;
            on.change();
          },
          text(piece) {
            on.status('Writing');
            text += piece;
            msg.content += piece;
            on.change();
          },
          call() {
            on.status('Calling a tool');
          },
        },
      });
      // No finish: the stream stopped without saying how it ended, so the connection was lost.
      finish = result.finish ?? 'unfinished';
      if (result.usage) {
        used.input += result.usage.input;
        used.output += result.usage.output;
        used.cached += result.usage.cached;
        used.context = result.usage.input + result.usage.output;
        const cost = costOf(info, result.usage);
        if (cost === null || used.cost === null) used.cost = null;
        if (used.cost !== null) used.cost += cost;
      }
      // A cut-off or unfinished reply may end in a half-written call, so nothing more runs after one.
      if (!result.toolCalls.length || finish === 'length' || finish === 'unfinished') break;
      if (round > MAX_TOOL_ROUNDS) throw new Error(`Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`);

      // ---- the round's tool calls ----
      // What it wrote before calling tools is a note among the steps, not part of the answer.
      messages.push({ role: 'assistant', content: text || null, tool_calls: result.toolCalls });
      msg.content = msg.content.slice(0, msg.content.length - text.length);
      if (text.trim()) msg.steps.push({ kind: 'note', text: text.trim() });
      // All at once (they only read, so none waits on another); results go back in the order asked.
      const steps = result.toolCalls.map((call) => {
        const step = { kind: 'tool', label: `Running ${call.function.name}`, asked: call.function.arguments };
        msg.steps.push(step);
        return step;
      });
      on.status(`Running ${result.toolCalls.map((c) => c.function.name).join(', ')}`);
      on.change();
      const results = await Promise.all(result.toolCalls.map((call) => {
        const no = refused(call, owners);
        if (no) return no;
        return runTool(call, owners.get(call.function.name), chat, signal);
      }));
      result.toolCalls.forEach((call, i) => {
        steps[i].label = results[i].label;
        steps[i].result = results[i].result.slice(0, SHOWN_RESULT);
        messages.push({ role: 'tool', tool_call_id: call.id, content: results[i].result });
      });
      on.change();
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      finish = 'stopped';
    } else {
      finish = null;
      chat.messages.push({ role: 'error', content: e.message });
    }
  }

  // ---- end ----
  msg.content = msg.content.trimEnd();
  if (!msg.steps.length) delete msg.steps;
  // A reply you stopped, or that failed, before it did anything goes; one the model finished empty stays.
  if (!msg.content && !msg.steps && (!finish || finish === 'stopped')) {
    chat.messages.splice(chat.messages.indexOf(msg), 1);
    return;
  }
  msg.stats = { model, finish: finish ?? 'failed', ...used, limit: info?.max_input_tokens ?? null };
}

// ---- a title ----

// After a chat's first reply, one short request asks the same model for a title. It's used only if
// it's one line of at most 8 words and 60 characters; otherwise the first-message title stays.
const TITLE_PROMPT = 'Write a title for this conversation: at most 5 words and about 30 characters. ' +
  'Use common abbreviations when they help it fit (k8s, DB, config, auth, env). ' +
  'Reply with the title only: no quotes, no punctuation at the end, nothing else.';

export async function titleFor(settings, messages) {
  const first = messages.find((m) => m.role === 'user');
  const answer = messages.find((m) => m.role === 'assistant' && m.content);
  if (!first?.content || !answer) return null;
  let text = '';
  try {
    await streamChat({
      settings,
      messages: [
        { role: 'system', content: TITLE_PROMPT },
        { role: 'user', content: `User: ${first.content.slice(0, 1500)}\n\nAssistant: ${answer.content.slice(0, 1500)}` },
      ],
      // Room for models that think first; the title itself is a few words.
      maxTokens: 100,
      on: { text: (piece) => (text += piece) },
    });
  } catch {
    return null;
  }
  const title = (text.split('\n').find((l) => l.trim()) ?? '').trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/[.!?:;,]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!title || title.length > 60 || title.split(' ').length > 8) return null;
  return title;
}
