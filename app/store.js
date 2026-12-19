// Everything kept in this browser (IndexedDB): settings and chats.
// Also config.json, the deployment's defaults for settings.
import { get, set, setMany, delMany, keys, getMany, clear } from '../vendor/idb-keyval.js';

// ---- settings ----

const BUILT_IN = {
  baseUrl: '',
  apiKey: '',
  model: '',
  systemPrompt: '',
  theme: '',
};

// The settings config.json may give a default for. Anything else in it is refused with a message.
// Not the model or the system prompt: one edit there would change every person's chats.
const CONFIGURABLE = [
  'baseUrl',
  'theme',
];

// A connector's own settings and their starting values, added once on load. Its text settings may
// come from config.json too.
export function addDefaults(own) {
  for (const [key, value] of Object.entries(own)) {
    // A key that's already taken would quietly share one setting between two owners. It's a mistake in
    // the code, so it stops the app at once and every test run shows it.
    if (key in BUILT_IN) throw new Error(`The setting "${key}" is already taken.`);
    BUILT_IN[key] = value;
    if (typeof value === 'string') CONFIGURABLE.push(key);
  }
}

// Settings come in three layers: built in, then config.json, then what this person changed. Only the
// last is saved, so a changed config.json reaches everyone who hasn't changed that setting.
let fromConfig = {};
const defaults = () => ({ ...BUILT_IN, ...fromConfig });
export const defaultOf = (key) => defaults()[key];

// config.json: an optional file next to index.html (an OpenShift ConfigMap, say). Never a secret in it:
// anyone who loads the page can read it. Returns a message saying what was wrong with it, or ''.
export async function loadConfig() {
  let config;
  try {
    const res = await fetch('config.json', { cache: 'no-store' });
    if (!res.ok || res.status === 204) return '';
    config = await res.json();
  } catch {
    return "config.json isn't valid JSON, so it was ignored.";
  }
  const problems = [];
  for (const [key, value] of Object.entries(config ?? {})) {
    if (!CONFIGURABLE.includes(key)) {
      problems.push(`"${key}" isn't something config.json can set.`);
    } else if (typeof value !== 'string') {
      problems.push(`"${key}" must be text, in quotes.`);
    } else {
      fromConfig[key] = value;
    }
  }
  if (!problems.length) return '';
  return `config.json: ${problems.join(' ')} The rest of it applies.`;
}

export async function loadSettings() {
  return structuredClone({ ...defaults(), ...((await get('settings')) ?? {}) });
}

// Only what differs from the defaults is kept, so a changed config.json reaches everyone who kept its value.
export function saveSettings(settings) {
  const own = {};
  const base = defaults();
  for (const [key, value] of Object.entries(settings)) {
    if (JSON.stringify(value) === JSON.stringify(base[key])) continue;
    own[key] = value;
  }
  return set('settings', own);
}

// ---- chats ----

// Chats deleted while this page is open. A reply or a connector still holding one may try to save it
// afterwards; it stays deleted.
const deleted = new Set();
export const wasDeleted = (id) => deleted.has(id);

// A chat's list entry is kept apart from its messages, so the chat list loads fast.
export async function listChats() {
  const metaKeys = (await keys()).filter((k) => String(k).startsWith('meta:'));
  return (await getMany(metaKeys)).filter(Boolean).sort((a, b) => b.updated - a.updated);
}

export async function loadChat(meta) {
  const messages = await get(`chat:${meta.id}`);
  return { meta, messages: messages ?? [], saved: true };
}

// The whole chat, but for error notes.
export function saveChat(chat) {
  if (deleted.has(chat.meta.id)) return;
  const messages = chat.messages.filter((m) => m.role !== 'error');
  return setMany([[`meta:${chat.meta.id}`, chat.meta], [`chat:${chat.meta.id}`, messages]]);
}

export function saveMeta(chat) {
  if (!chat.saved || deleted.has(chat.meta.id)) return;
  return set(`meta:${chat.meta.id}`, chat.meta);
}

export function deleteChat(id) {
  deleted.add(id);
  return delMany([`meta:${id}`, `chat:${id}`]);
}
export const deleteAll = () => clear();

// Chats whose title or any message has the words in it.
export async function searchChats(query) {
  const q = query.toLowerCase();
  const metas = await listChats();
  const bodies = await getMany(metas.map((m) => `chat:${m.id}`));
  return metas.filter((meta, i) => {
    const text = [meta.title, ...(bodies[i] ?? []).map((m) => m.content)].join('\n');
    return text.toLowerCase().includes(q);
  });
}

// ---- export and import ----

export async function exportAll() {
  const metas = await listChats();
  const bodies = await getMany(metas.map((m) => `chat:${m.id}`));
  const chats = metas.map((meta, i) => ({ meta, messages: bodies[i] ?? [] }));
  return { version: 1, exportedAt: new Date().toISOString(), chats };
}

function cleanFiles(files) {
  if (!Array.isArray(files)) return undefined;
  return files.filter((f) => typeof f?.name === 'string').flatMap((f) => {
    if (f.kind === 'image' && String(f.dataUrl).startsWith('data:image/')) {
      return [{ kind: 'image', name: f.name, dataUrl: f.dataUrl }];
    }
    if (f.kind === 'text' && typeof f.text === 'string') return [{ kind: 'text', name: f.name, text: f.text }];
    if (f.kind === 'paste' && typeof f.id === 'string') return [{ kind: 'paste', name: f.name, id: f.id, lines: f.lines }];
    return [];
  });
}

// Only plain chats come back: title and dates, and messages with their text and attached files.
// Anything else in the file is left out, and a chat that's already here is skipped.
export async function importAll(data) {
  if (data?.version !== 1 || !Array.isArray(data.chats)) throw new Error('Not a version 1 chat export.');
  const here = new Set((await listChats()).map((m) => m.id));
  let added = 0;
  for (const { meta, messages } of data.chats.filter(Boolean)) {
    if (typeof meta?.id !== 'string' || !Array.isArray(messages) || here.has(meta.id)) continue;
    const clean = messages
      .filter((m) => ['user', 'assistant'].includes(m?.role) && typeof m.content === 'string')
      .map((m) => ({ role: m.role, content: m.content, ts: Number(m.ts) || 0, files: cleanFiles(m.files) }));
    const now = Date.now();
    const title = String(meta.title ?? 'Imported chat').slice(0, 200);
    const created = Number(meta.created) || now;
    const cleanMeta = { id: meta.id, title, created, updated: Number(meta.updated) || now };
    await saveChat({ meta: cleanMeta, messages: clean });
    here.add(meta.id);
    added++;
  }
  return { added, skipped: data.chats.length - added };
}
