// Entry point. Owns the app state and connects the components:
//   composer (you type) -> send() -> complete() streams the reply via api.js
//   -> messages (renders it) and storage.js (saves it) -> sidebar (lists chats).
// Components only handle their own piece of the page and call back here.

import {
  listModels,
  getModelInfo,
  getKeyInfo,
  streamChat,
  toApiContent,
  useSignIn, // sign-in
} from './api.js';
import * as store from './storage.js';
import { $ } from './dom.js';
import { applyTheme, rememberForBoot } from './theme.js';
import { folderSupported, pickFolder, allowRead, folderPrompt, FOLDER_TOOLS, runTool } from './folder.js';
import { summarize, costOf, limitOf, maxOutputOf } from './stats.js';
import { createSidebar } from './components/sidebar.js';
import { createMessages } from './components/messages.js';
import { createComposer } from './components/composer.js';
import { createPicker } from './components/picker.js';
import { createSettings } from './components/settings.js';
import { readConfig, loadSettings, saveSettings } from './config.js';
import { createMeter } from './components/meter.js';
import { PASTE_TOOLS, hasPastes, isPasteTool, runPasteTool } from './paste/paste.js'; // paste
import { createViewer } from './viewer/viewer.js'; // viewer
import { createAuth, renderSignIn } from './oidc.js'; // sign-in
import { autoTitle } from './titles/titles.js'; // titles
import { createGitlab, GITLAB_TOOLS, gitlabPrompt, isGitlabTool } from './gitlab/gitlab.js'; // gitlab
import { createM365, isM365Tool } from './m365/m365.js'; // m365
import { createMcp } from './mcp/mcp.js'; // mcp
import { createConfluence, isConfluenceTool } from './confluence/confluence.js'; // confluence
import { createActivity } from './activity/activity.js'; // activity
import { createFlow } from './flow/flow.js'; // flow
import { patchPrompt, patchBlock } from './patch/patch.js'; // patch
import { // git
  GIT_TOOLS, // git
  gitPrompt, // git
  isGitTool, // git
  runGitTool, // git
  isRepo, // git
  refreshGit, // git
  gitStatusOf, // git
} from './git/git.js'; // git
import { editNode } from './edit/edit.js'; // edit

const state = {
  settings: null,
  models: [],
  // Context limits and prices by model name, from LiteLLM.
  modelInfo: {},
  // Your key's budget and expiry, when LiteLLM reports them.
  keyInfo: null,
  // Settles once the model info asked for at the last refresh has arrived.
  infoReady: Promise.resolve(),
  // Settles once the model list asked for at the last refresh has arrived.
  listReady: Promise.resolve(),
  // Chat metadata, newest first (filtered by search).
  chats: [],
  // { meta, messages, folder }, or null for a new unsaved chat.
  active: null,
  // Folder connected before a new chat's first message.
  draftFolder: null,
  draftGitlab: null, // gitlab: project connected before a new chat's first message
  draftM365: false, // m365: turned on before a new chat's first message
  draftMcp: [], // mcp: servers turned on before a new chat's first message
  draftConfluence: false, // confluence: turned on before a new chat's first message
  // { chat, msg, controller }
  streaming: null,
  auth: null, // sign-in, when config.json sets it up
};

let signInBox = null; // sign-in: the Sign in / Signed in as part of Settings

// Each chat's folder as first opened in this tab, by chat id: the saved one comes back as a new object
// each time, and the folder and git caches are kept per object, so reusing it keeps them warm between chats.
const folders = new Map();

// Chats deleted in this tab, so work that finishes after the delete (a chat title) doesn't save them back.
const deletedIds = new Set();

// ---- helpers ----

const notice = $('notice');
// Looked up once, like the rest.

// Changes settings and saves your own changes. Named: Settings, the sidebar, the model picker and each
// connector use it.
function changeSettings(changes) {
  Object.assign(state.settings, changes);
  return saveSettings(state.settings);
}

// Requests can go out with a pasted API key or, when sign-in is set up, while signed in.
const canAuth = () => Boolean(state.settings.apiKey || state.auth?.signedIn());

const openSettings = (message) => {
  signInBox?.draw(); // sign-in
  gitlab.draw(); // gitlab
  m365.draw(); // m365
  mcp.draw(); // mcp
  confluence.draw(); // confluence
  settings.open(message);
};

const notify = (text = '') => {
  notice.textContent = text;
  notice.hidden = !text;
};

const withoutErrors = (messages) => messages.filter((m) => m.role !== 'error');

// A reply the provider's content filter blocked is left out of what's sent, with the message just
// before it, so the filter isn't tripped again by every later message. Both stay on screen.
const blockedOut = (messages) => messages.filter((m, i) => m.stats?.finish !== 'content_filter'
  && !(m.role === 'user' && messages[i + 1]?.stats?.finish === 'content_filter'));

// Then one more request, without tool calls, for the answer.
const MAX_TOOL_ROUNDS = 20;

// Today's date and this computer's time zone, for the system prompt: "Today is Thursday, October 8,
// 2026. The user's time zone is America/Denver (UTC-06:00)." Models don't know the date otherwise.
// No time of day: the line then only changes once a day, so providers can keep caching the request.
function today(d = new Date()) {
  const off = -d.getTimezoneOffset();
  const hours = String(Math.floor(Math.abs(off) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(off) % 60).padStart(2, '0');
  const date = d.toLocaleDateString('en-US', { dateStyle: 'full' });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  let sign;
  if (off < 0) {
    sign = '-';
  } else {
    sign = '+';
  }
  return `Today is ${date}. The user's time zone is ${zone} (UTC${sign}${hours}:${minutes}).`;
}

// ---- unsent drafts ----

// What you've typed but not sent is kept per chat (and for the next new one) while this tab is open,
// through switching chats and reloads. Only the text, not attachments; gone when the tab closes.
const DRAFTS = 'chat-drafts';
const drafts = (() => {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFTS)) || {};
  } catch {
    return {};
  }
})();
const draftKey = () => state.active?.meta.id ?? 'new';
function saveDrafts() {
  try {
    sessionStorage.setItem(DRAFTS, JSON.stringify(drafts));
  } catch {}
}
const showDraft = () => composer.setText(drafts[draftKey()] ?? '');

// ---- what's on for this chat ----

// m365: on per chat (or for the next new one), saved with the chat.
const m365On = () => {
  if (state.active) {
    return Boolean(state.active.meta.m365);
  }
  return Boolean(state.draftM365);
};

// mcp: a server on or off for this chat (or for the next new one), saved with the chat.
const mcpKeys = () => {
  if (state.active) {
    return mcp.keys(state.active.meta.mcp);
  }
  return mcp.keys(state.draftMcp);
};

// confluence: on per chat (or for the next new one), saved with the chat.
const confluenceOn = () => {
  if (state.active) {
    return Boolean(state.active.meta.confluence);
  }
  return Boolean(state.draftConfluence);
};

// ---- rendering ----

function render(options) {
  sidebar.render(state.chats, state.active?.meta.id);
  let streamingMsg = null;
  if (state.streaming?.chat === state.active) {
    streamingMsg = state.streaming.msg;
  }
  messages.render(state.active?.messages ?? [], streamingMsg, { ...options, showStats: state.settings.showStats });
  const meta = state.active?.meta;
  const usage = summarize(state.active?.messages ?? [], state.modelInfo, {
    calls: [meta?.titleUse].filter(Boolean), // titles: titleUse
    missed: meta?.missed ?? 0,
  });
  meter.render(usage, { key: state.keyInfo });
  composer.setBusy(Boolean(state.streaming));
  composer.fit();
  let folder;
  if (state.active) {
    folder = state.active.folder;
  } else {
    folder = state.draftFolder;
  }
  composer.setFolder(folder?.name, folder && gitStatusOf(folder)); // git
  let gitlabProject = null; // gitlab
  if (gitlab.connected()) { // gitlab
    if (state.active) { // gitlab
      gitlabProject = state.active.meta.gitlab; // gitlab
    } else { // gitlab
      gitlabProject = state.draftGitlab; // gitlab
    } // gitlab
  } // gitlab
  composer.setGitlab(gitlabProject); // gitlab
  composer.setM365(m365.connected() && m365On()); // m365
  composer.setMcp(mcp.chips(mcpKeys())); // mcp
  composer.setConfluence(confluenceOn() && { live: confluence.connected() }); // confluence
}

async function reloadChatList() {
  const q = sidebar.query();
  if (q) {
    state.chats = await store.searchChats(q);
  } else {
    state.chats = await store.listChatMeta();
  }
  sidebar.render(state.chats, state.active?.meta.id);
}

// ---- models ----

function showModels() {
  const s = state.settings;
  modelPicker.set(state.models.map((id) => ({ id, name: id })), s.model, s.recentModels);
}

// The proxy's model list shows as soon as it answers. Context limits, prices and the key's budget come
// in their own requests and fill in when they arrive, so the slowest of them never holds up the list.
// A reply sent before the list or the model info has arrived waits for them (state.listReady,
// state.infoReady): the list may have dropped the chosen model, and the reply's output limit comes
// from the info.
// A newer refresh wins over one still waiting.
// Returns why the models didn't load, '' when they did (or when there was nothing to ask with, or a newer
// refresh took over).
let refreshing = 0;
async function refreshModels() {
  const s = state.settings;
  const run = ++refreshing;
  const ready = Boolean(s.baseUrl && canAuth());
  state.models = [];
  showModels();
  render();
  if (!ready) return '';
  state.infoReady = getModelInfo(s).then((info) => {
    if (run === refreshing) {
      state.modelInfo = info;
      render();
    }
  });
  getKeyInfo(s).then((key) => {
    if (run === refreshing) {
      state.keyInfo = key;
      render();
    }
  });
  state.listReady = (async () => {
    let models = [];
    let problem = '';
    try {
      models = await listModels(s);
      notify('');
    } catch (e) {
      problem = `Could not load models: ${e.message}`;
      if (run === refreshing) notify(problem);
    }
    if (run !== refreshing) return '';
    state.models = models;
    // Only when none was ever chosen (a first visit): a chosen model that's gone stays, and sending says so.
    if (models.length && !s.model) await changeSettings({ model: models[0] });
    showModels();
    render();
    return problem;
  })();
  return state.listReady;
}

// ---- tool calls ----

// A tool runs only if this reply offered it, as agent tools do: any other call gets an error as its
// result, so the model can carry on.
function notOffered(call, tools) {
  const name = call.function.name;
  if (tools?.some((t) => t.function.name === name)) return null;
  return {
    label: `Not available: ${name}`,
    result: `Error: ${name} isn't available in this chat, so it wasn't run. Use only the tools you were given.`,
  };
}

// A tool call whose arguments aren't valid JSON isn't run. The model is told what it sent, and the
// call goes back to the provider with {} as its arguments, since some providers refuse a request
// that carries broken JSON. Returns null for a call that's fine.
function unreadable(call) {
  const sent = call.function.arguments || '{}';
  try {
    JSON.parse(sent);
    return null;
  } catch (e) {
    call.function.arguments = '{}';
    return {
      label: `Couldn't read the call to ${call.function.name}`,
      result: `Error: the arguments weren't valid JSON (${e.message}), so the call wasn't run. ` +
        `You sent: ${sent.slice(0, 500)}\nSend the call again with complete JSON.`,
    };
  }
}

// ---- chat titles ----

// titles: once per chat, after its first finished reply; the first-message title stays if it fails.
async function nameChat(chat) {
  chat.meta.titled = true;
  const { model } = state.settings;
  const { title, usage, missed } = await autoTitle(state.settings, withoutErrors(chat.messages));
  if (chat.deleted || deletedIds.has(chat.meta.id)) return;
  // What the title cost goes in the chat's totals, like a reply's.
  if (usage) {
    chat.meta.titleUse = {
      model,
      input: usage.input,
      output: usage.output,
      cached: usage.cached,
      cost: costOf(state.modelInfo[model], usage),
    };
  }
  if (missed) chat.meta.missed = (chat.meta.missed ?? 0) + 1;
  if (title) chat.meta.title = title;
  await store.saveMeta(chat.meta);
  await reloadChatList();
  render();
}

// ---- the reply ----

async function complete(chat) {
  // ---- start ----
  const s = state.settings;
  const folder = chat.folder;
  let tools;
  // A reply with no text (it only ran tools, or the model finished empty) has nothing to send back; some
  // providers refuse one.
  const history = blockedOut(withoutErrors(chat.messages))
    .filter((m) => m.role !== 'assistant' || m.content)
    .map((m) => ({ role: m.role, content: toApiContent(m) }));

  const msg = { role: 'assistant', content: '', ts: Date.now() };
  chat.messages.push(msg);
  const controller = new AbortController();
  state.streaming = { chat, msg, controller };
  const act = activity.start(chat.meta.id, msg, s.model); // activity
  render({ toBottom: true });

  // ---- what this reply used ----
  // Summed over every round, with timing from the first visible word.
  let model = s.model;
  // calls: requests to the model for this reply; missed: ones taken but never reported; cost: each call
  // priced on its own (a higher price can start past 200k tokens), null once one has no known price.
  const used = {
    input: 0,
    output: 0,
    cached: 0,
    written: 0,
    context: 0,
    calls: 0,
    missed: 0,
    cost: { input: 0, output: 0 },
  };
  // The provider took this round's request and its token report hasn't come yet.
  let unreported = false;
  const started = performance.now();
  let firstAt = null;
  let finish = null;
  // In the last round.
  let reasoned = false;
  let frame = 0;
  // What the model has written in this round.
  let text = '';
  try {
    // Only waits right after the page loads: the chosen model still listed, its output limit known.
    await Promise.all([state.listReady, state.infoReady]);
    model = s.model;
    // A model the proxy no longer lists is said plainly, never swapped for another.
    if (state.models.length && !state.models.includes(model)) {
      throw new Error(`The model "${model}" isn't on LiteLLM's model list anymore. Pick another model.`);
    }
    if (folder && !(await allowRead(folder))) {
      throw new Error(`Access to the folder "${folder.name}" wasn't allowed. Retry and allow it, or disconnect the folder.`);
    }

    // ---- tools for this chat ----
    const repo = Boolean(folder) && await isRepo(folder); // git
    let project = null; // gitlab
    if (gitlab.connected()) { // gitlab
      project = chat.meta.gitlab; // gitlab
    } // gitlab
    const microsoft = m365.connected() && Boolean(chat.meta.m365); // m365
    const servers = mcp.keys(chat.meta.mcp); // mcp: the chat's servers that are still connected
    const wiki = confluence.connected() && Boolean(chat.meta.confluence); // confluence
    // Tools only for what this chat has: a folder, a git repo, a GitLab project, Microsoft 365, a paste still
    // in memory, MCP servers.
    const offered = [];
    if (folder) offered.push(...FOLDER_TOOLS);
    if (repo) offered.push(...GIT_TOOLS); // git
    if (project) offered.push(...GITLAB_TOOLS); // gitlab
    if (microsoft) offered.push(...m365.tools()); // m365
    if (hasPastes(chat.messages)) offered.push(...PASTE_TOOLS); // paste
    offered.push(...mcp.tools(servers)); // mcp
    if (wiki) offered.push(...confluence.tools()); // confluence
    if (offered.length) tools = offered;
    const names = (list) => list.map((t) => t.function.name); // flow: which place each tool reaches
    const folderTools = [...FOLDER_TOOLS]; // flow
    if (repo) folderTools.push(...GIT_TOOLS); // flow, git
    act.places([ // flow
      folder && { id: 'folder', kind: 'Folder', name: folder.name, tools: names(folderTools) }, // flow
      project && { // flow, gitlab
        id: 'gitlab', // flow, gitlab
        kind: 'GitLab project', // flow, gitlab
        name: project.path, // flow, gitlab
        sub: `branch ${project.ref}`, // flow, gitlab
        tools: names(GITLAB_TOOLS), // flow, gitlab
      }, // flow, gitlab
      microsoft && { // flow, m365
        id: 'm365', // flow, m365
        kind: 'Microsoft 365', // flow, m365
        name: m365.user() || 'Mail and Teams', // flow, m365
        tools: names(m365.tools()), // flow, m365
      }, // flow, m365
      hasPastes(chat.messages) && { // flow, paste
        id: 'paste', // flow, paste
        kind: 'Pasted text', // flow, paste
        name: 'Pastes in this chat', // flow, paste
        tools: names(PASTE_TOOLS), // flow, paste
      }, // flow, paste
      ...mcp.places(servers), // flow, mcp
      wiki && { // flow, confluence
        id: 'confluence', // flow, confluence
        kind: 'Confluence', // flow, confluence
        name: confluence.site(), // flow, confluence
        tools: names(confluence.tools()), // flow, confluence
      }, // flow, confluence
    ].filter(Boolean)); // flow

    // ---- system prompt ----
    const system = [
      today(),
      s.systemPrompt.trim(),
      folder && folderPrompt(folder),
      repo && gitPrompt, // git
      project && gitlabPrompt(project), // gitlab
      microsoft && m365.prompt(), // m365
      (folder || project) && patchPrompt([folder?.name, project?.path].filter(Boolean)), // patch, gitlab
      mcp.prompt(servers), // mcp
      wiki && confluence.prompt(), // confluence
    ].filter(Boolean).join('\n\n');
    history.unshift({ role: 'system', content: system });

    // ---- rounds ----
    // With a folder connected the model may ask to read files first: run those and ask again.
    for (let round = 1; ; round++) {
      // ---- ask the model ----
      text = '';
      const callStarts = []; // activity: when the model started writing each of this round's calls, by index
      used.calls++;
      act.asking(); // activity
      const { toolCalls, usage, finish: why, reasoning } = await streamChat({
        // The whole reply stays on the model it started with, even if the picker changes meanwhile.
        settings: { ...s, model },
        messages: history,
        tools,
        // After the last round of tool calls the model answers with what it has.
        noMoreTools: round > MAX_TOOL_ROUNDS,
        maxTokens: maxOutputOf(state.modelInfo[model]),
        signal: controller.signal,
        onOpen: () => { unreported = true; },
        onReasoning: (delta) => {
          act.thinking(delta); // activity
        },
        onToolCall: (index) => {
          callStarts[index] = act.calling(); // activity
        },
        onRetry: (e, wait) => {
          if (e) {
            notify(`The model is busy (${e.message}). Trying again in ${Math.round(wait / 1000)} s…`);
          } else {
            notify('');
          }
        },
        onDelta: (delta) => {
          act.writing(); // activity
          firstAt ??= performance.now();
          text += delta;
          msg.content += delta;
          if (frame) return;
          // Repaint once per frame; very long replies repaint less often, since each repaint
          // re-renders the whole reply's markdown (up to 150 ms apart at ~30,000 characters).
          const paint = () => {
            frame = 0;
            if (state.active === chat) messages.update(msg);
          };
          const wait = Math.min(150, msg.content.length / 200);
          if (wait < 16) {
            frame = requestAnimationFrame(paint);
          } else {
            frame = setTimeout(paint, wait);
          }
        },
      });

      // ---- what the round used ----
      // No finish means the stream stopped without saying how it ended: the connection was lost.
      finish = why ?? 'unfinished';
      reasoned = Boolean(reasoning);
      unreported = false;
      if (!usage) used.missed++;
      if (usage) {
        used.input += usage.input;
        used.output += usage.output;
        used.cached += usage.cached;
        used.written += usage.written;
        used.context = usage.input + usage.output;
        const cost = costOf(state.modelInfo[model], usage);
        if (cost && used.cost) {
          used.cost.input += cost.input;
          used.cost.output += cost.output;
        } else {
          used.cost = null;
        }
      }
      // A cut-off or unfinished reply may end in a half-written tool call, so nothing more runs after one.
      if (!toolCalls.length || finish === 'length' || finish === 'unfinished') {
        if (text) history.push({ role: 'assistant', content: text });
        break;
      }
      // Asked to answer, it called a tool anyway.
      if (round > MAX_TOOL_ROUNDS) throw new Error(`Stopped after ${MAX_TOOL_ROUNDS} rounds of tool calls.`);

      // ---- run the round's tool calls ----
      history.push({
        role: 'assistant',
        content: text || null,
        tool_calls: toolCalls,
      });
      // activity: what it wrote before its tool calls is a note among the steps, not the answer
      if (text.trim()) { // activity
        act.note(text.trim()); // activity
        msg.content = msg.content.slice(0, -text.length); // activity
      } // activity
      // The round's calls all start at once (they only read, so none waits on another); their results
      // go back in the order the model asked for them.
      // In the same order as toolCalls, which skip unused indexes too.
      const starts = callStarts.filter((t) => t != null);
      const done = await Promise.all(toolCalls.map(async (call, i) => {
        const name = call.function.name;
        const stepDone = act.tool(call, starts[i]); // activity
        const refused = notOffered(call, tools) ?? unreadable(call);
        let run;
        if (refused) {
          run = refused;
        } else if (isPasteTool(name)) { // paste
          run = await runPasteTool(name, call.function.arguments, chat.messages); // paste
        } else if (isGitTool(name)) { // git
          run = await runGitTool(folder, name, call.function.arguments); // git
        } else if (isGitlabTool(name)) { // gitlab
          run = await gitlab.run(project, name, call.function.arguments, controller.signal); // gitlab
        } else if (isM365Tool(name)) { // m365
          run = await m365.run(name, call.function.arguments, controller.signal); // m365
        } else if (mcp.isTool(name)) { // mcp
          run = await mcp.run(name, call.function.arguments, controller.signal); // mcp
        } else if (isConfluenceTool(name)) { // confluence
          run = await confluence.run(name, call.function.arguments, controller.signal); // confluence
        } else {
          run = await runTool(folder, name, call.function.arguments);
        }
        stepDone(run.label, run.result); // activity
        return run;
      }));
      toolCalls.forEach((call, i) => {
        const { label, result } = done[i];
        (msg.tools ??= []).push(label);
        history.push({ role: 'tool', tool_call_id: call.id, content: result });
      });
      if (msg.content) msg.content += '\n\n';
      if (state.active === chat) render();
    }
  } catch (e) {
    // ---- stopped or failed ----
    // Clears a "trying again" notice from a retry that came to nothing.
    notify('');
    // Stopped or failed mid-answer: the provider may bill it, but never said how much.
    if (unreported) used.missed++;
    if (e.name === 'AbortError') {
      finish = 'stopped';
    } else {
      finish = null;
      chat.messages.push({ role: 'error', content: e.message });
    }
  }

  // ---- end ----
  const ended = performance.now();
  act.end(finish); // activity
  cancelAnimationFrame(frame);
  clearTimeout(frame);
  if (folder) refreshGit(folder).then(() => render()); // git: commits or a fetch may have happened meanwhile

  // ---- the reply's stats ----
  msg.content = msg.content.trimEnd();
  // An empty reply goes away only when you stopped it or it failed; one the model finished
  // empty stays, and says so. A reply that failed still shows what its finished rounds used.
  if (!msg.content && !msg.tools && (!finish || finish === 'stopped')) {
    chat.messages.splice(chat.messages.indexOf(msg), 1);
  } else if (finish || used.context > 0) {
    const info = state.modelInfo[model];
    // A stopped reply never gets the usage report for the round it stopped in.
    const counted = used.context > 0;
    msg.stats = {
      model,
      finish: finish ?? 'failed',
      ...(!msg.content && reasoned && { reasoned }),
      ms: Math.round(ended - started),
      firstMs: firstAt && Math.round(firstAt - started),
      ...(counted && {
        input: used.input,
        output: used.output,
        cached: used.cached,
        context: used.context,
        cost: used.cost,
        calls: used.calls,
      }),
      ...(used.missed && { missed: used.missed }),
      limit: limitOf(info),
    };
  }

  // ---- go on, save ----
  // Kept with the chat, not the reply: a reply stopped before it wrote anything is removed, and its call
  // still counts.
  if (used.missed) chat.meta.missed = (chat.meta.missed ?? 0) + used.missed;
  state.streaming = null;
  // Spend changed, so refresh the budget in the background.
  getKeyInfo(s).then((key) => {
    state.keyInfo = key;
    render();
  });
  if (!chat.deleted) {
    chat.meta.updated = Date.now();
    // Not the reply that just started.
    await store.saveChat(chat.meta, withoutErrors(chat.messages).filter((m) => m !== state.streaming?.msg));
    await reloadChatList();
    if (finish && msg.content && !chat.meta.titled) nameChat(chat); // titles
  }
  render();
}

// ---- sending ----

// Sent: the box empties right after this, so there's no draft left to keep.
function sent(chat) {
  delete drafts.new;
  delete drafts[chat.meta.id];
  saveDrafts();
}

function send({ text, files }) {
  // One reply at a time: Stop it first.
  if (state.streaming) return false;
  const s = state.settings;
  if (!s.baseUrl || !canAuth()) {
    if (state.auth) {
      openSettings('Sign in, or set a base URL and API key, first.');
    } else {
      openSettings('Set a base URL and API key first.');
    }
    return false;
  }
  if (!s.model) {
    notify('Pick a model first.');
    return false;
  }

  if (!state.active) {
    const now = Date.now();
    const title = (text || files[0].name).replace(/\s+/g, ' ').slice(0, 40);
    state.active = {
      meta: {
        id: crypto.randomUUID(),
        title,
        created: now,
        updated: now,
        ...(state.draftGitlab && { gitlab: state.draftGitlab }), // gitlab
        ...(state.draftM365 && { m365: true }), // m365
        ...(state.draftMcp.length && { mcp: state.draftMcp }), // mcp
        ...(state.draftConfluence && { confluence: true }), // confluence
      },
      messages: [],
      folder: state.draftFolder,
    };
    if (state.draftFolder) {
      store.saveFolder(state.active.meta.id, state.draftFolder);
      folders.set(state.active.meta.id, state.draftFolder);
    }
    state.draftFolder = null;
    state.draftGitlab = null; // gitlab
    state.draftM365 = false; // m365
    state.draftMcp = []; // mcp
    state.draftConfluence = false; // confluence
  }
  notify('');
  const chat = state.active;
  chat.messages = withoutErrors(chat.messages);
  chat.messages.push({ role: 'user', content: text, ts: Date.now(), ...(files.length && { files }) });
  store.saveChat(chat.meta, chat.messages).then(reloadChatList);
  complete(chat);
  sent(chat);
  return true;
}

function stop() {
  state.streaming?.controller.abort();
}

function retry() {
  const chat = state.active;
  if (!chat || state.streaming) return;
  chat.messages = withoutErrors(chat.messages);
  if (chat.messages.at(-1)?.role === 'assistant') chat.messages.pop();
  if (chat.messages.length) complete(chat);
  else render();
}

// edit: your message in its new wording, in its old place; everything after it goes, and the model answers again.
function editMessage(msg, text) {
  const chat = state.active;
  const i = chat?.messages.indexOf(msg) ?? -1;
  if (i < 0) return false;
  if (state.streaming) {
    notify('Wait for the reply being written to finish, or stop it, then save.');
    return false;
  }
  notify('');
  chat.messages = withoutErrors(chat.messages.slice(0, i));
  chat.messages.push({ ...msg, content: text, ts: Date.now() });
  store.saveChat(chat.meta, chat.messages).then(reloadChatList);
  complete(chat);
  return true;
}

// ---- chat list ----

// The latest openChat: an earlier one that finishes loading later gives way to it.
let opening = 0;

async function openChat(id) {
  const turn = ++opening;
  if (state.streaming?.chat.meta.id === id) {
    state.active = state.streaming.chat;
  } else {
    const meta = state.chats.find((c) => c.id === id);
    if (!meta) return;
    const messages = await store.loadMessages(id);
    let folder = null;
    if (folderSupported) {
      folder = await store.loadFolder(id);
    }
    const known = folders.get(id);
    if (folder && known && await known.isSameEntry(folder)) folder = known;
    if (folder) {
      folders.set(id, folder);
    } else {
      folders.delete(id);
    }
    if (turn !== opening) return;
    state.active = { meta, messages, folder };
  }
  render({ toBottom: true });
  showDraft();
  composer.focus();
  if (state.active.folder) refreshGit(state.active.folder).then(() => render()); // git
}

async function removeChat(id) {
  const meta = state.chats.find((c) => c.id === id);
  if (!meta || !confirm(`Delete "${meta.title}"?`)) return;
  deletedIds.add(id);
  folders.delete(id);
  activity.forget(id); // activity
  if (state.streaming?.chat.meta.id === id) {
    state.streaming.chat.deleted = true;
    state.streaming.controller.abort();
  }
  await store.deleteChat(id);
  delete drafts[id];
  saveDrafts();
  if (state.active?.meta.id === id) {
    state.active = null;
    showDraft();
  }
  await reloadChatList();
  render();
}

// ---- connected folder (per chat; read-only) ----

async function setFolder(handle) {
  if (state.active) {
    state.active.folder = handle;
    if (handle) {
      folders.set(state.active.meta.id, handle);
    } else {
      folders.delete(state.active.meta.id);
    }
    await store.saveFolder(state.active.meta.id, handle);
  } else {
    state.draftFolder = handle;
  }
  composer.setFolder(handle?.name);
  composer.focus();
  if (handle) refreshGit(handle).then(() => render()); // git
}

async function connectFolder() {
  try {
    await setFolder(await pickFolder());
  } catch (e) {
    if (e.name !== 'AbortError') notify(`Couldn't open the folder: ${e.message}`);
  }
}

// ---- per-chat switches ----

// gitlab: the project for this chat (or the next new one), saved with the chat.
async function setGitlabProject(project) {
  if (state.active) {
    if (project) state.active.meta.gitlab = project;
    else delete state.active.meta.gitlab;
    await store.saveMeta(state.active.meta);
  } else {
    state.draftGitlab = project;
  }
  render();
  composer.focus();
}

// m365: on per chat (or for the next new one), saved with the chat.
async function setM365(on) {
  if (!state.active) state.draftM365 = on;
  else if (on) state.active.meta.m365 = true;
  else delete state.active.meta.m365;
  render();
  if (state.active) await store.saveMeta(state.active.meta);
}

// mcp: a server on or off for this chat (or for the next new one), saved with the chat.
async function toggleMcp(key) {
  const now = mcpKeys();
  let next;
  if (now.includes(key)) {
    next = now.filter((k) => k !== key);
  } else {
    next = [...now, key];
  }
  if (!state.active) state.draftMcp = next;
  else if (next.length) state.active.meta.mcp = next;
  else delete state.active.meta.mcp;
  render();
  if (state.active) await store.saveMeta(state.active.meta);
}

// confluence: on per chat (or for the next new one), saved with the chat.
async function setConfluence(on) {
  if (!state.active) state.draftConfluence = on;
  else if (on) state.active.meta.confluence = true;
  else delete state.active.meta.confluence;
  render();
  if (state.active) await store.saveMeta(state.active.meta);
}

// ---- components ----

const sidebar = createSidebar({
  app: $('app'),
  list: $('chat-list'),
  search: $('search'),
  menuButton: $('menu-btn'),
  collapseButton: $('collapse-btn'),
  scrim: $('scrim'),
  onOpen: openChat,
  onDelete: removeChat,
  onSearch: reloadChatList,
  onCollapse: (collapsed) => {
    changeSettings({ sidebarCollapsed: collapsed });
    rememberForBoot({ collapsed });
  },
});


// gitlab: its part of Settings, the "Connect GitLab project" menu item and the project picker.
const gitlab = createGitlab({
  box: $('gitlab-settings'),
  menuItem: document.querySelector('#attach-menu [data-action="gitlab"]'),
  chat: $('chat'),
  getSettings: () => state.settings,
  saveSettings: changeSettings,
  onChange: () => render(),
});

// m365: its part of Settings and the "Microsoft 365" switch in the + menu.
const m365 = createM365({
  box: $('m365-settings'),
  menuItem: document.querySelector('#attach-menu [data-action="m365"]'),
  getSettings: () => state.settings,
  saveSettings: changeSettings,
  onChange: () => render(),
});

// mcp: its part of Settings and a switch per server in the + menu.
const mcp = createMcp({
  box: $('mcp-settings'),
  menuSlot: $('mcp-menu'),
  getSettings: () => state.settings,
  saveSettings: changeSettings,
  onChange: () => render(),
});

// confluence: its part of Settings and the "Confluence" switch in the + menu. Pairing a Confluence tab turns it
// on for the open chat, since that's what clicking the bookmark is for.
const confluence = createConfluence({
  box: $('confluence-settings'),
  menuItem: document.querySelector('#attach-menu [data-action="confluence"]'),
  getSettings: () => state.settings,
  saveSettings: changeSettings,
  onPaired: () => setConfluence(true),
  onChange: () => render(),
  notify,
});

const activity = createActivity({ flow: createFlow() }); // activity, flow
const messages = createMessages($('messages'), {
  onRetry: retry,
  activity: (m) => activity.node(state.active?.meta.id, m), // activity
  codeBlock: (lang, text) => patchBlock(lang, text), // patch
  mine: (m) => editNode(m, editMessage), // edit
});

const meter = createMeter({ row: $('meter-row'), button: $('meter-btn'), pop: $('meter-pop') });

let onConnectFolder;
if (folderSupported) {
  onConnectFolder = connectFolder;
} else {
  onConnectFolder = null;
}
const composer = createComposer({
  form: $('composer'),
  input: $('input'),
  send: $('send-btn'),
  attach: $('attach-btn'),
  fileInput: $('file-input'),
  tray: $('tray'),
  dropZone: $('chat'),
  overlay: $('drop'),
  menu: $('attach-menu'),
  onConnectFolder,
  onDisconnectFolder: () => setFolder(null),
  onConnectGitlab: async () => { // gitlab
    const project = await gitlab.pick(); // gitlab
    if (project) setGitlabProject(project); // gitlab
  }, // gitlab
  onDisconnectGitlab: () => setGitlabProject(null), // gitlab
  onPickGitlabBranch: async (chipEl) => { // gitlab
    let current; // gitlab
    if (state.active) { // gitlab
      current = state.active.meta.gitlab; // gitlab
    } else { // gitlab
      current = state.draftGitlab; // gitlab
    } // gitlab
    const project = current && await gitlab.pickBranch(current, chipEl); // gitlab
    if (project) setGitlabProject(project); // gitlab
  }, // gitlab
  onToggleM365: () => setM365(!m365On()), // m365
  onToggleMcp: (key) => toggleMcp(key), // mcp
  onToggleConfluence: () => setConfluence(!confluenceOn()), // confluence
  onSend: send,
  onStop: stop,
  notify,
});

const modelPicker = createPicker($('model-picker'), {
  label: 'Model',
  empty: 'No models',
  onSelect: (id) => {
    changeSettings({
      model: id,
      recentModels: [id, ...state.settings.recentModels.filter((m) => m !== id)].slice(0, 5),
    });
    showModels();
    render();
  },
});

const settings = createSettings({
  getSettings: () => state.settings,
  hasSignIn: () => Boolean(state.auth), // sign-in
  async onSave(changes, { quiet } = {}) {
    await changeSettings(changes);
    signInBox?.draw(); // sign-in: which one is in use may have changed
    if (quiet) {
      render();
      return ['', ''];
    }
    // Said here as well as on the page behind, so a URL or key LiteLLM turns down shows where it was typed.
    const problem = await refreshModels();
    if (problem) return [problem, 'bad'];
    if (!state.models.length) return ['', ''];
    let using = 'your API key';
    if (!state.settings.apiKey) using = 'your sign-in'; // sign-in
    return [`Connected with ${using} (${state.models.length} models).`, 'ok'];
  },
  async onDeleteAll() {
    if (!confirm('Delete all chats, settings and your API key from this browser?')) return ['', ''];
    if (state.streaming) {
      state.streaming.chat.deleted = true;
      state.streaming.controller.abort();
    }
    for (const meta of await store.listChatMeta()) { // titles: a title still on its way isn't saved
      deletedIds.add(meta.id); // titles
    } // titles
    await store.clearAll();
    for (const key of Object.keys(drafts)) delete drafts[key];
    saveDrafts();
    composer.setText('');
    state.auth?.signOut(); // sign-in
    signInBox?.draw(); // sign-in
    gitlab.disconnect(); // gitlab
    m365.disconnect(); // m365
    confluence.disconnect(); // confluence
    state.settings = await loadSettings();
    mcp.draw(); // mcp: no servers left
    state.active = null;
    state.draftFolder = null;
    state.draftM365 = false; // m365
    state.draftMcp = []; // mcp
    state.draftConfluence = false; // confluence
    applyTheme('');
    sidebar.setCollapsed(false);
    rememberForBoot({ collapsed: false });
    await reloadChatList();
    await refreshModels();
    render();
    // The form is open with the old values; refill it so they aren't saved back.
    openSettings();
    return ['All local data deleted.', 'ok'];
  },
  async onExport() {
    const data = await store.exportAll();
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
    const a = Object.assign(document.createElement('a'), {
      href: url,
      download: `chats-${new Date().toISOString().slice(0, 10)}.json`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return [`Exported ${data.chats.length} chat(s).`, 'ok'];
  },
  async onImport(file) {
    const { added, skipped } = await store.importData(JSON.parse(await file.text()));
    await reloadChatList();
    let skippedNote;
    if (skipped) {
      skippedNote = `, skipped ${skipped}`;
    } else {
      skippedNote = '';
    }
    return [`Imported ${added} chat(s)${skippedNote}.`, 'ok'];
  },
});

createViewer($('chat')); // viewer

// ---- page events ----

$('new-chat').addEventListener('click', () => {
  state.active = null;
  state.draftFolder = null;
  state.draftGitlab = null; // gitlab
  state.draftM365 = false; // m365
  state.draftMcp = []; // mcp
  state.draftConfluence = false; // confluence
  sidebar.close();
  render();
  showDraft();
  composer.focus();
});
$('settings-btn').addEventListener('click', () => openSettings());

$('input').addEventListener('input', () => {
  const text = composer.text();
  if (text.trim()) drafts[draftKey()] = text;
  else delete drafts[draftKey()];
  saveDrafts();
});

// git: coming back to slop (from another app, or another tab) reads the branch again, so a pull or a commit
// made meanwhile shows on the chip. Focus and the page showing again often come together: one read is enough.
let gitLooked = 0; // git
const gitLookAgain = () => { // git
  // The chat's folder, or one connected before a new chat's first message.
  const folder = state.active?.folder ?? state.draftFolder; // git
  if (document.hidden || !folder || Date.now() - gitLooked < 1000) return; // git
  gitLooked = Date.now(); // git
  refreshGit(folder).then(() => render()); // git
}; // git
addEventListener('focus', gitLookAgain); // git
document.addEventListener('visibilitychange', gitLookAgain); // git

// ---- start ----

// sign-in: when config.json has an "oidc" section, signing in takes the place of an API key. Returns a
// message to show when something went wrong, '' otherwise.
async function setUpSignIn(config) {
  try {
    if (!config?.oidc) return '';
    state.auth = createAuth(config.oidc);
    useSignIn((options) => state.auth.getToken(options));
    signInBox = renderSignIn($('signin'), state.auth, {
      onSignOut: refreshModels,
      hasKey: () => Boolean(state.settings.apiKey),
    });
    return await state.auth.handleCallback();
  } catch (e) {
    return e.message;
  }
}

async function init() {
  navigator.storage?.persist?.().catch(() => {});
  const { config, note: configNote } = await readConfig();
  state.settings = await loadSettings();
  applyTheme(state.settings.theme);
  sidebar.setCollapsed(state.settings.sidebarCollapsed);
  rememberForBoot({ collapsed: state.settings.sidebarCollapsed });
  await reloadChatList();
  modelPicker.set([], state.settings.model);
  render();
  // A draft for a new chat, after a reload.
  showDraft();
  const notes = [configNote];
  notes.push(await setUpSignIn(config)); // sign-in
  const note = notes.filter(Boolean).join(' ');
  // gitlab: also finishes a connect coming back from GitLab. Models don't wait for it.
  gitlab.start().then((gitlabNote) => { if (gitlabNote) openSettings(gitlabNote); });
  m365.start().then((m365Note) => { // m365: also finishes a connect coming back from Microsoft
    if (m365Note) openSettings(m365Note); // m365
    else render(); // m365
  }); // m365
  mcp.start(); // mcp: each server lists its tools again; models don't wait for it
  if (!state.settings.baseUrl) {
    openSettings(note || 'Welcome! Enter your LiteLLM base URL and API key.');
  } else if (!canAuth()) {
    let message = note;
    if (!message) {
      if (state.auth) {
        message = `Welcome! ${state.auth.label} to start.`;
      } else {
        message = 'Enter your API key to start.';
      }
    }
    openSettings(message);
  } else {
    if (note) notify(note);
    refreshModels();
  }
}

init();
