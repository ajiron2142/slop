// Where each setting's value comes from. Three layers, each over the one before:
//   1. the built-in defaults below;
//   2. the deployment's config.json (optional): a file in the web root that sets up slop for everyone who
//      opens it, for example as an OpenShift ConfigMap (see the README and config.example.json);
//   3. what this person changed in Settings.
// Only the last layer is saved, and a value equal to the default under it isn't kept: it follows the
// default, so when the deployment changes config.json, everyone who hasn't changed that setting gets the
// new value. config.json is read on every load and never copied into anyone's browser. Without one the
// app is exactly as before. Besides defaults, it can hold an "oidc" section (sign-in, oidc.js).
//
// Never put a secret in config.json: anyone who can load the page can read it. So an API key is refused.

import { get, set } from '../vendor/idb-keyval.js';
import { listThemes } from './theme.js';

const BUILT_IN = {
  baseUrl: '',
  apiKey: '',
  model: '',
  systemPrompt: '',
  theme: '',
  recentModels: [],
  sidebarCollapsed: false,
  showStats: false,
};

// The settings config.json may set, each a string. Anything else is refused with a message.
const DEFAULTABLE = [
  'baseUrl',
  'model',
  'systemPrompt',
  'theme',
  'gitlabUrl',
  'gitlabClientId',
  'm365Tenant',
  'm365ClientId',
];
const OTHER_KEYS = ['oidc']; // sign-in

// The defaults config.json gave on this load.
let fromConfig = {};

// ---- config.json ----

// The deployment's config.json, or null when there is none. Fetched fresh so a changed file applies on reload.
async function loadConfig() {
  let res;
  try {
    res = await fetch('config.json', { cache: 'no-store' });
  } catch {
    return null;
  }
  // 204: the web server's way of saying there's none.
  if (!res.ok || res.status === 204) return null;
  try {
    return await res.json();
  } catch {
    throw new Error("config.json isn't valid JSON, so it was ignored.");
  }
}

// The defaults config.json gives, and what was wrong with it ('' when nothing). A key that breaks a
// rule is left out on its own; the rest still apply.
function defaultsFrom(config) {
  const defaults = {};
  const problems = [];
  if (!config) return { defaults, problems: '' };
  if (typeof config !== 'object' || Array.isArray(config)) {
    return { defaults, problems: 'config.json must be one object, like { "baseUrl": "https://…" }.' };
  }
  const themes = listThemes().map((t) => t.id);
  for (const [key, value] of Object.entries(config)) {
    if (OTHER_KEYS.includes(key)) continue;
    if (key === 'apiKey') {
      problems.push('"apiKey" isn\'t allowed: anyone who loads the page can read config.json.');
    } else if (!DEFAULTABLE.includes(key)) {
      problems.push(`"${key}" isn't a setting config.json can set (it can set ${DEFAULTABLE.join(', ')}).`);
    } else if (typeof value !== 'string') {
      problems.push(`"${key}" must be text, in quotes.`);
    } else if (key === 'theme' && !themes.includes(value)) {
      problems.push(`"theme" must be one of ${themes.map((t) => `"${t}"`).join(', ')}.`);
    } else {
      defaults[key] = value;
    }
  }
  if (problems.length) {
    return { defaults, problems: `config.json: ${problems.join(' ')} The rest of it applies.` };
  }
  return { defaults, problems: '' };
}

// Reads config.json and keeps its defaults. Returns the file (for its other sections) and a message to
// show when something in it was wrong, '' otherwise.
export async function readConfig() {
  try {
    const config = await loadConfig();
    const { defaults, problems } = defaultsFrom(config);
    fromConfig = defaults;
    return { config, note: problems };
  } catch (e) {
    return { config: null, note: e.message };
  }
}

// ---- the layers ----

const defaults = () => ({ ...BUILT_IN, ...fromConfig });
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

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
