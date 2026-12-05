// Syntax colours for code blocks, using highlight.js. The library and its languages load
// the first time a code block appears, so they never slow down opening the app. Each
// language also answers to its usual short names (js, ts, py, sh, html, yml, toml, ps1…).
// To add one, copy its file into vendor/highlight/languages/ and add its name here.
const LANGUAGES = [
  'bash',
  'c',
  'cpp',
  'csharp',
  'css',
  'diff',
  'dockerfile',
  'go',
  'ini',
  'java',
  'javascript',
  'json',
  'kotlin',
  'markdown',
  'php',
  'powershell',
  'python',
  'ruby',
  'rust',
  'sql',
  'typescript',
  'xml',
  'yaml',
];
// Finished blocks kept; past this the least recently used one goes.
const KEEP = 200;

let hljs = null;
let loading = null;
// Code elements to colour once the library has loaded.
const waiting = new Set();
// Highlighted HTML by language + code, most recently used last, so a redraw reuses finished blocks.
const done = new Map();

function load() {
  loading ??= Promise.all([
    import('../vendor/highlight/core.min.js'),
    ...LANGUAGES.map((name) => import(`../vendor/highlight/languages/${name}.min.js`)),
  ]).then(([core, ...langs]) => {
    hljs = core.default;
    LANGUAGES.forEach((name, i) => hljs.registerLanguage(name, langs[i].default));
    for (const [code, lang] of waiting) {
      if (code.isConnected) highlight(code, lang);
    }
    waiting.clear();
  });
  return loading;
}

// Colours a <code> element in place. Unknown or missing languages stay plain.
// highlight.js escapes the text, so this is as safe as setting textContent.
export function highlight(code, lang) {
  if (!code || !lang) return;
  if (!hljs) {
    waiting.add([code, lang]);
    load();
    return;
  }
  if (!hljs.getLanguage(lang)) return;
  const text = code.textContent;
  const key = `${lang}\n${text}`;
  let html = done.get(key);
  if (html === undefined) {
    html = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
    if (done.size >= KEEP) done.delete(done.keys().next().value);
  } else {
    // Taken out and set again below, so it moves to the most recently used end.
    done.delete(key);
  }
  done.set(key, html);
  code.innerHTML = html;
}
