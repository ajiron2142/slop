// config.json (optional): a file in the web root that sets up slop for everyone who opens it, for
// example as an OpenShift ConfigMap (see the README and config.example.json). Without one the app is
// exactly as before.
//
// Besides its "oidc" section (sign-in, oidc.js), it can give defaults for the settings below. A default
// fills a setting until someone changes it in Settings; their own value always wins, and Reset goes
// back to the default. Defaults aren't copied into anyone's browser: config.json is read on every load,
// so a change to it reaches everyone who hasn't changed that setting.
//
// Never put a secret in it: anyone who can load the page can read config.json. So an API key is refused.

import { listThemes } from './theme.js';

// The settings config.json may set, each a string. Anything else is refused with a message.
export const DEFAULTABLE = [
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

// The deployment's config.json, or null when there is none. Fetched fresh so a changed file applies on reload.
export async function loadConfig() {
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
export function defaultsFrom(config) {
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
