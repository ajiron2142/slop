import {
  get,
  set,
  del,
  setMany,
  delMany,
  keys,
  getMany,
  clear,
} from '../vendor/idb-keyval.js';

const DEFAULT_SETTINGS = {
  baseUrl: '',
  apiKey: '',
  model: '',
  systemPrompt: '',
  theme: '',
  recentModels: [],
  knownModels: [],
  knownModelsFrom: '',
  sidebarCollapsed: false,
  showStats: false,
};

// Settings come in three layers, each over the one before: the built-in defaults above, the
// deployment's config.json (see config.js), then what this person changed. Only that last layer is
// saved, and a value equal to the default under it isn't kept: it follows the default, so when the
// deployment changes config.json, everyone who hasn't changed that setting gets the new value.
let fromConfig = {};

// Lower-cased title and message text per chat, built on the first search and kept up to date,
// so typing in the search box doesn't reload every chat (attachments included) each time.
let searchIndex = null;

// ---- settings ----

const defaults = () => ({ ...DEFAULT_SETTINGS, ...fromConfig });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export const useDefaults = (values) => {
  fromConfig = { ...values };
};

// The value config.json gives a setting, or undefined when it gives none.
export const configDefault = (key) => fromConfig[key];

function ownChanges(settings) {
  const base = defaults();
  return Object.fromEntries(Object.entries(settings).filter(([key, value]) => !same(value, base[key])));
}

export async function loadSettings() {
  return structuredClone({ ...defaults(), ...ownChanges((await get('settings')) ?? {}) });
}

export const saveSettings = (settings) => set('settings', ownChanges(settings));

// ---- chats ----

async function metaKeys() {
  return (await keys()).filter((k) => typeof k === 'string' && k.startsWith('chatmeta:'));
}

export async function listChatMeta() {
  const metas = await getMany(await metaKeys());
  return metas.filter(Boolean).sort((a, b) => b.updated - a.updated);
}

export async function loadMessages(id) {
  return (await get(`chat:${id}`))?.messages ?? [];
}

const searchText = (meta, messages) => [meta.title, ...messages.map((m) => m.content)].join('\n').toLowerCase();

export function saveChat(meta, messages) {
  searchIndex?.set(meta.id, searchText(meta, messages));
  return setMany([
    [`chatmeta:${meta.id}`, meta],
    [`chat:${meta.id}`, { id: meta.id, messages }],
  ]);
}

// Just a chat's title and dates, without touching its messages.
export const saveMeta = (meta) => set(`chatmeta:${meta.id}`, meta);

// Chats whose title or any message contains the query (case-insensitive).
export async function searchChats(query) {
  const q = query.toLowerCase();
  const metas = await listChatMeta();
  if (!searchIndex) {
    const bodies = await getMany(metas.map((m) => `chat:${m.id}`));
    searchIndex = new Map(metas.map((m, i) => [m.id, searchText(m, bodies[i]?.messages ?? [])]));
  }
  return metas.filter((m) => (searchIndex.get(m.id) ?? m.title.toLowerCase()).includes(q));
}

export function deleteChat(id) {
  searchIndex?.delete(id);
  return delMany([
    `chatmeta:${id}`,
    `chat:${id}`,
    `folder:${id}`,
  ]);
}

// A chat's connected folder is a browser file handle, which IndexedDB can store as is.
export const loadFolder = (id) => get(`folder:${id}`);
export const saveFolder = (id, handle) => {
  if (handle) return set(`folder:${id}`, handle);
  return del(`folder:${id}`);
};

export function clearAll() {
  searchIndex = null;
  return clear();
}

// ---- export and import ----

export async function exportAll() {
  const metas = await listChatMeta();
  const bodies = await getMany(metas.map((m) => `chat:${m.id}`));
  return {
    version: 1,
    exportedAt: new Date().toISOString(),
    chats: metas.map((meta, i) => ({ meta, messages: bodies[i]?.messages ?? [] })),
  };
}

const isMessage = (m) =>
  m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string';

// What Import restores, and nothing else. Chat: id, title, created, updated, titled. Message: role,
// content, ts, files (images, text files, paste chips) and pictures. Each is optional, anything not
// listed is left out, and a field in the wrong form is left out on its own. Not restored: stats, tool
// summaries, a chat's sandbox switch or GitLab project; a paste's text is never in an export.
const isFile = (f) =>
  f && typeof f.name === 'string' &&
  ((f.kind === 'image' && typeof f.dataUrl === 'string' && f.dataUrl.startsWith('data:image/')) ||
   (f.kind === 'text' && typeof f.text === 'string') ||
   (f.kind === 'paste' && typeof f.id === 'string' && Number.isInteger(f.lines)));

const cleanFiles = (files) =>
  files.filter(isFile).map(({ kind, name, dataUrl, text, id, lines }) => {
    if (kind === 'image') return { kind, name, dataUrl };
    if (kind === 'paste') return { kind, id, lines, name };
    return { kind, name, text };
  });

// The same size limit the sandbox puts on a picture.
const MAX_PICTURE = 200 * 1024;
const isPicture = (x) =>
  typeof x === 'string' &&
  /^\s*<svg[\s>]/.test(x) &&
  new TextEncoder().encode(x).length <= MAX_PICTURE;

export async function importData(data) {
  if (data?.version !== 1 || !Array.isArray(data.chats)) {
    throw new Error('Not a version 1 chat export.');
  }
  const existing = new Set((await metaKeys()).map((k) => k.slice('chatmeta:'.length)));
  let added = 0;
  let skipped = 0;
  for (const chat of data.chats) {
    const m = chat?.meta;
    if (typeof m?.id !== 'string' || !m.id || !Array.isArray(chat.messages) || existing.has(m.id)) {
      skipped++;
      continue;
    }
    const messages = chat.messages.filter(isMessage).map(({ role, content, ts, files, pictures }) => ({
      role,
      content,
      ts: Number(ts) || 0,
      ...(Array.isArray(files) && { files: cleanFiles(files) }),
      ...(Array.isArray(pictures) && pictures.some(isPicture) && { pictures: pictures.filter(isPicture) }),
    }));
    const meta = {
      id: m.id,
      title: String(m.title ?? 'Imported chat').slice(0, 200),
      created: Number(m.created) || Date.now(),
      updated: Number(m.updated) || Date.now(),
      ...(m.titled === true && { titled: true }),
    };
    await saveChat(meta, messages);
    existing.add(m.id);
    added++;
  }
  return { added, skipped };
}
