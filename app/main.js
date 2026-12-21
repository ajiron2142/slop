// The app: its state, and what each click, key and connector does to it. Drawing is in view.js, a
// reply in chat.js, storage in store.js, LiteLLM in api.js, and each connector in tools/.
import { $ } from './dom.js';
import * as store from './store.js';
import { listModels, getModelInfo } from './api.js';
import { reply, titleFor } from './chat.js';
import { renderMessages, renderChatList, renderTray, renderMenu, renderFolds, usageText } from './view.js';
import { MAX_CHARS } from './read.js';
import { isBigPaste, makePaste, createPasteTools } from './paste.js';
import { createFolder } from './tools/folder.js';
import { createGitlab } from './tools/gitlab.js';
import { createM365 } from './tools/m365.js';
import { createMcp } from './tools/mcp.js';
import { createWeb } from './tools/web.js';

const MAX_IMAGE = 10 * 1024 * 1024;
const TEXT_FILE = new RegExp('\\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|ini|xml|html|css|js|mjs|ts|jsx|' +
  'tsx|py|rb|go|rs|java|kt|c|h|cpp|hpp|cs|php|sh|ps1|sql|log|env|conf)$', 'i');

// ---- state ----

const state = {
  settings: null,
  models: [],
  // Context limits and prices by model.
  info: {},
  // Every chat's list entry, newest first.
  chats: [],
  // The open chat. A new one isn't saved until its first message.
  chat: null,
  // The reply being written: { chat, msg, controller }.
  replying: null,
  status: '',
  // Your message being edited in place, if any.
  editing: null,
  // Files attached to the message being written.
  files: [],
};

const newChat = () => ({
  meta: { id: crypto.randomUUID(), title: 'New chat', created: Date.now(), updated: Date.now() },
  messages: [],
  saved: false,
});

// ---- connectors ----

// What a connector can ask of the app.
const ctx = {
  settings: () => state.settings,
  // An emptied text setting goes back to its default here, for the core's fields and every connector's.
  async saveSettings(changes) {
    for (const [key, value] of Object.entries(changes)) {
      let kept = value;
      if (value === '') kept = store.defaultOf(key);
      state.settings[key] = kept;
    }
    await store.saveSettings(state.settings);
  },
  // Something changed: a chat's switches (saved with it), or a connector's own state. A connector
  // redraws its own Settings box; this redraws the rest of the page.
  changed(chat) {
    if (chat) store.saveMeta(chat);
    draw();
  },
  notify,
};

// The connectors, in the order their menu items, chips and system prompt lines appear. Each is a
// plain object with the same parts (see CLAUDE.md); none knows about another.
const connectors = [
  createFolder(ctx),
  createPasteTools(),
  createGitlab(ctx),
  createM365(ctx),
  createWeb(ctx),
  createMcp(ctx),
];
for (const c of connectors) store.addDefaults(c.defaults ?? {});

// One connector's part of the page (its chips, + menu items or Settings box). A part that throws shows
// the notice and gives nothing, so one connector can't stop the page drawing.
function partOf(c, part, ...args) {
  try {
    return c[part]?.(...args) ?? [];
  } catch (e) {
    notify(`A connector failed: ${e.message}`);
    return [];
  }
}

// Every connector's part, in list order.
function connectorParts(part, ...args) {
  return connectors.flatMap((c) => partOf(c, part, ...args));
}

// ---- drawing ----

function notify(text = '') {
  $('notice').textContent = text;
  $('notice').hidden = !text;
}

const messageActions = {
  retry,
  edit: editMessage,
  startEdit(msg) {
    state.editing = msg;
    drawMessages();
  },
  image(file) {
    $('viewer-img').src = file.dataUrl;
    $('viewer').showModal();
  },
};

// Messages are drawn at most once a frame, however fast a reply streams.
let frame = 0;
function drawMessages() {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    let live = null;
    if (state.replying?.chat === state.chat) live = state.replying.msg;
    const options = { replying: live, status: state.status, editing: state.editing, on: messageActions };
    renderMessages($('messages'), state.chat, options);
  });
}

function draw() {
  const { chat } = state;
  document.title = chat.meta.title;
  $('chat-title').textContent = chat.meta.title;
  $('usage').textContent = usageText(chat.messages);
  let none = 'No chats yet';
  if ($('search').value.trim()) none = 'No matches';
  renderChatList($('chat-list'), state.chats, chat.saved && chat.meta.id, none, { open: openChat, remove: removeChat });
  const files = state.files.map((f) => ({
    label: f.name,
    remove() {
      state.files = state.files.filter((x) => x !== f);
      draw();
    },
  }));
  renderTray($('tray'), [...files, ...connectorParts('chips', chat)]);
  $('composer').classList.toggle('busy', Boolean(state.replying));
  let label = 'Send';
  if (state.replying) label = 'Stop';
  $('send').textContent = label;
  drawMessages();
}

function drawModels() {
  const select = $('model');
  const names = state.models;
  select.replaceChildren(...names.map((name) => new Option(name, name)));
  if (!names.length) select.replaceChildren(new Option('No models', ''));
  select.value = state.settings.model;
}

// The chat list, or only the chats that match the search box when it has words in it.
async function refreshChats() {
  const query = $('search').value.trim();
  if (query) state.chats = await store.searchChats(query);
  else state.chats = await store.listChats();
  draw();
}

// ---- chats ----

async function openChat(id) {
  if (state.replying?.chat.meta.id === id) {
    state.chat = state.replying.chat;
  } else {
    const meta = state.chats.find((m) => m.id === id);
    if (!meta) return;
    state.chat = await store.loadChat(meta);
  }
  document.body.classList.remove('sidebar-toggled');
  draw();
  $('messages').scrollTop = $('messages').scrollHeight;
  $('input').focus();
}

async function removeChat(id) {
  if (!confirm('Delete this chat?')) return;
  await store.deleteChat(id);
  if (state.replying?.chat.meta.id === id) state.replying.controller.abort();
  if (state.chat.meta.id === id) state.chat = newChat();
  await refreshChats();
}

// ---- sending and replies ----

async function answer(chat) {
  const controller = new AbortController();
  const settings = { ...state.settings };
  state.replying = { chat, msg: null, controller };
  state.status = 'Thinking';
  draw();
  chat.meta.updated = Date.now();
  chat.saved = true;
  await store.saveChat(chat);
  refreshChats();
  const done = reply({
    chat,
    settings,
    info: state.info[settings.model],
    connectors,
    signal: controller.signal,
    on: {
      begin(msg) {
        state.replying.msg = msg;
        draw();
      },
      status(text) {
        state.status = text;
        drawMessages();
      },
      change: drawMessages,
    },
  });
  await done;
  state.replying = null;
  draw();
  if (store.wasDeleted(chat.meta.id)) return;
  chat.meta.updated = Date.now();
  await store.saveChat(chat);
  // The title, once, after the first reply that has text.
  if (!chat.meta.titled && chat.messages.some((m) => m.role === 'assistant' && m.content)) {
    chat.meta.titled = true;
    const title = await titleFor(settings, chat.messages);
    if (title) chat.meta.title = title;
    await store.saveMeta(chat);
  }
  await refreshChats();
}

function send() {
  if (state.replying) {
    state.replying.controller.abort();
    return;
  }
  const text = $('input').value.trim();
  if (!text && !state.files.length) return;
  const s = state.settings;
  if (!s.baseUrl || !s.apiKey) {
    openSettings('Set the LiteLLM base URL and an API key first.');
    return;
  }
  if (!s.model) {
    notify('Pick a model first.');
    return;
  }
  notify();
  const chat = state.chat;
  if (!chat.messages.length) chat.meta.title = (text || state.files[0].name).replace(/\s+/g, ' ').slice(0, 40);
  chat.messages = chat.messages.filter((m) => m.role !== 'error');
  const msg = { role: 'user', content: text, ts: Date.now() };
  if (state.files.length) msg.files = state.files;
  chat.messages.push(msg);
  $('input').value = '';
  state.files = [];
  autosize();
  answer(chat);
}

function retry() {
  const chat = state.chat;
  if (state.replying) return;
  chat.messages = chat.messages.filter((m) => m.role !== 'error');
  if (chat.messages.at(-1)?.role === 'assistant') chat.messages.pop();
  if (chat.messages.length) answer(chat);
}

// Your message in its new wording; everything after it goes, and the model answers again.
function editMessage(msg, text) {
  const chat = state.chat;
  if (state.replying) {
    notify('Stop the reply being written first.');
    return;
  }
  state.editing = null;
  const i = chat.messages.indexOf(msg);
  chat.messages = chat.messages.slice(0, i).filter((m) => m.role !== 'error');
  chat.messages.push({ ...msg, content: text, ts: Date.now() });
  answer(chat);
}

// ---- the message box ----

function autosize() {
  const input = $('input');
  input.style.height = 'auto';
  input.style.height = `${Math.min(input.scrollHeight + input.offsetHeight - input.clientHeight, 200)}px`;
}

function readAs(file, how) {
  if (how === 'url') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }
  // Four bytes a character is always enough to see past MAX_CHARS.
  return file.slice(0, MAX_CHARS * 4).text();
}

// Images and text files; text is cut at MAX_CHARS, like any read.
async function attach(files) {
  for (const file of files) {
    try {
      if (file.type.startsWith('image/')) {
        if (file.size > MAX_IMAGE) throw new Error(`${file.name} is larger than 10 MB.`);
        state.files.push({ kind: 'image', name: file.name || 'image.png', dataUrl: await readAs(file, 'url') });
      } else if (file.type.startsWith('text/') || TEXT_FILE.test(file.name)) {
        let text = await readAs(file, 'text');
        if (text.length > MAX_CHARS) {
          notify(`${file.name} is over 100,000 characters, so only its start is attached.`);
          text = `${text.slice(0, MAX_CHARS)}\n(cut: only the first 100,000 characters were attached)`;
        }
        state.files.push({ kind: 'text', name: file.name, text });
      } else {
        throw new Error(`${file.name} can't be attached: only images and text files.`);
      }
    } catch (e) {
      notify(e.message);
    }
  }
  draw();
}

$('composer').addEventListener('submit', (e) => {
  e.preventDefault();
  send();
});
$('input').addEventListener('input', autosize);
$('input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  send();
});
// A very long paste becomes an attachment the model searches instead of reading it all (paste.js).
$('input').addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) {
    e.preventDefault();
    attach(files);
    return;
  }
  const text = e.clipboardData?.getData('text/plain') ?? '';
  if (!isBigPaste(text)) return;
  e.preventDefault();
  try {
    state.files.push(makePaste(text));
  } catch (err) {
    notify(err.message);
  }
  draw();
});
$('file-input').addEventListener('change', () => {
  attach([...$('file-input').files]);
  $('file-input').value = '';
});

// Dropped anywhere on the chat.
const hasFiles = (e) => e.dataTransfer?.types?.includes('Files');
$('chat').addEventListener('dragover', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('chat').classList.add('dropping');
});
$('chat').addEventListener('dragleave', (e) => {
  if (!$('chat').contains(e.relatedTarget)) $('chat').classList.remove('dropping');
});
$('chat').addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  $('chat').classList.remove('dropping');
  attach([...e.dataTransfer.files]);
});

// ---- the + menu ----

function closeMenu() {
  $('attach-menu').hidden = true;
}
$('attach-btn').addEventListener('click', () => {
  if (!$('attach-menu').hidden) {
    closeMenu();
    return;
  }
  const items = [
    { label: 'Attach files', run: () => $('file-input').click() },
    ...connectorParts('menu', state.chat),
  ];
  renderMenu($('attach-menu'), items, closeMenu);
  $('attach-menu').hidden = false;
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('#attach-menu, #attach-btn')) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
});

// ---- dialogs ----

// Pressing outside any dialog closes it, as Esc does. A press, not a click, so dragging a selection out
// of a field doesn't close it.
document.addEventListener('pointerdown', (e) => {
  if (e.target.tagName !== 'DIALOG') return;
  const box = e.target.getBoundingClientRect();
  const inside = e.clientX >= box.left && e.clientX <= box.right && e.clientY >= box.top && e.clientY <= box.bottom;
  if (!inside) e.target.close();
});

// ---- the sidebar and header ----

$('new-chat').addEventListener('click', () => {
  if (state.chat.messages.length) state.chat = newChat();
  document.body.classList.remove('sidebar-toggled');
  draw();
  $('input').focus();
});
// One switch for every width: style.css hides the sidebar on a wide screen and slides it over on a narrow one.
$('menu-btn').addEventListener('click', () => document.body.classList.toggle('sidebar-toggled'));
$('scrim').addEventListener('click', () => document.body.classList.remove('sidebar-toggled'));
$('search').addEventListener('input', refreshChats);
$('model').addEventListener('change', () => ctx.saveSettings({ model: $('model').value }));

async function refreshModels() {
  const s = state.settings;
  if (!s.baseUrl || !s.apiKey) return;
  try {
    state.models = await listModels(s);
    // The last model you picked is kept while LiteLLM still lists it; otherwise its first model is used.
    if (state.models.length && !state.models.includes(s.model)) await ctx.saveSettings({ model: state.models[0] });
    notify();
  } catch (e) {
    notify(`Couldn't load the models: ${e.message}`);
  }
  drawModels();
  state.info = await getModelInfo(s);
  draw();
}

// ---- settings ----

function applyTheme(theme) {
  for (const link of document.querySelectorAll('link[data-theme]')) {
    let media = 'not all';
    if (link.dataset.theme === theme) media = 'all';
    link.media = media;
  }
  document.documentElement.dataset.theme = theme;
  // boot.js reads this before the first paint, so a reload doesn't flash the default theme.
  localStorage.setItem('theme', theme);
}

// The fields show the defaults (from config.json) as their placeholder; an empty field means "use it".
const FIELDS = { 'set-base-url': 'baseUrl', 'set-api-key': 'apiKey', 'set-system': 'systemPrompt', 'set-theme': 'theme' };

function drawSettings() {
  for (const [id, key] of Object.entries(FIELDS)) {
    const own = state.settings[key];
    let value = own;
    if (own === store.defaultOf(key) && $(id).tagName !== 'SELECT') value = '';
    $(id).value = value;
    if (store.defaultOf(key)) $(id).placeholder = store.defaultOf(key);
  }
  const folds = connectors.filter((c) => c.settings).map((c) => ({ name: c.name, nodes: [partOf(c, 'settings')].flat() }));
  renderFolds($('connectors'), folds);
}

function openSettings(message = '') {
  drawSettings();
  $('settings-status').textContent = message;
  $('settings').showModal();
}

$('settings-btn').addEventListener('click', () => openSettings());
$('save-settings').addEventListener('click', async () => {
  const changes = {};
  for (const [id, key] of Object.entries(FIELDS)) changes[key] = $(id).value.trim();
  changes.baseUrl = changes.baseUrl.replace(/\/+$/, '');
  await ctx.saveSettings(changes);
  applyTheme(state.settings.theme);
  $('settings-status').textContent = 'Saved.';
  refreshModels();
});
// A theme is seen and kept at once, like any choice in a list; the other fields wait for Save.
$('set-theme').addEventListener('change', () => {
  applyTheme($('set-theme').value);
  ctx.saveSettings({ theme: $('set-theme').value });
});

$('export-btn').addEventListener('click', async () => {
  const blob = new Blob([JSON.stringify(await store.exportAll(), null, 1)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `chats-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
});
$('import-btn').addEventListener('click', () => $('import-file').click());
$('import-file').addEventListener('change', async () => {
  const file = $('import-file').files[0];
  $('import-file').value = '';
  if (!file) return;
  try {
    const { added, skipped } = await store.importAll(JSON.parse(await file.text()));
    $('settings-status').textContent = `Imported ${added} chats; ${skipped} skipped.`;
  } catch (e) {
    $('settings-status').textContent = `Couldn't import: ${e.message}`;
  }
  await refreshChats();
});
$('delete-all').addEventListener('click', async () => {
  if (!confirm('Delete every chat and setting kept in this browser?')) return;
  await store.deleteAll();
  location.reload();
});

// ---- start ----

async function start() {
  const configProblem = await store.loadConfig();
  state.settings = await store.loadSettings();
  applyTheme(state.settings.theme);
  state.chat = newChat();
  // Each connector finishes a sign-in coming back to this page and starts what it needs. One that fails
  // says so in the notice, and the rest of the app still loads.
  const started = await Promise.allSettled(connectors.map(async (c) => c.start?.()));
  const messages = started.map((result) => {
    if (result.status === 'rejected') return `A connector couldn't start: ${result.reason?.message ?? result.reason}`;
    return result.value;
  });
  notify(messages.filter(Boolean).join(' ') || configProblem);
  drawModels();
  await refreshChats();
  if (!state.settings.baseUrl || !state.settings.apiKey) {
    openSettings('Set the LiteLLM base URL and an API key to start.');
    return;
  }
  refreshModels();
  $('input').focus();
}

start();
