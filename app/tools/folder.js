// A local folder connected to a chat, read-only (Chrome and Edge only): list_files, search_files and
// read_file. Nothing is ever written. What the folder's .gitignore files list is left out, the way
// git reads them. Results are kept short on purpose: every line the model gets costs tokens.
import { tool, str, RANGE, readResult, queryRegex, searchTexts, globTest } from '../read.js';

// Files searches skip because they only add noise; listing and reading still show them.
const NOISE = new RegExp('(^|/)(package-lock\\.json|yarn\\.lock|pnpm-lock\\.yaml|poetry\\.lock|Cargo\\.lock|go\\.sum)$' +
  '|\\.(min\\.(js|css)|map|png|jpe?g|gif|webp|ico|pdf|zip|gz|tgz|jar|woff2?|ttf|exe|dll|so|dylib|bin)$', 'i');
const MAX_FILES = 500;
// Files looked through per search, matching lines per search, and per file.
const MAX_SCAN = 5000;
const MAX_MATCHES = 100;
const PER_FILE = 15;
const MAX_BYTES = 4 * 1024 * 1024;

const TOOLS = [
  tool('list_files', "List file paths in the connected folder or a subfolder, including subfolders. Leaves out what " +
    "the folder's .gitignore files list.", {
    path: str("Subfolder, starting with the folder's name like every path. Empty for the whole folder."),
    pattern: str('Only names matching this glob, e.g. "*.yaml". A pattern with "/" matches the whole path.'),
  }),
  tool('search_files', 'Search file contents, like grep. Returns matching lines with line numbers, grouped by file. ' +
    'Case-insensitive unless the query has capitals. Leaves out what the .gitignore files list, and lockfiles, ' +
    'minified and binary files (read_file still opens them).', {
    query: str('A JavaScript regular expression; escape characters like ( and . to find them as text.'),
    path: str("Subfolder to search, starting with the folder's name. Empty for the whole folder."),
    pattern: str('Only files matching this glob, e.g. "*.py".'),
  }, ['query']),
  tool('read_file', 'Read a text file. Long files come back 1000 lines at a time; ask for the next part with start_line.', {
    path: str("File path, starting with the folder's name."),
    ...RANGE,
  }, ['path']),
];

// ---- .gitignore ----

// Rules from one .gitignore, for the folder at `base` ("" for the top). Each covers its folder and
// everything below; later lines win; "!" brings a path back; a trailing "/" matches only folders;
// any other "/" ties the pattern to that .gitignore's folder.
export function parseIgnore(text, base = '') {
  const rules = [];
  for (let line of text.split('\n')) {
    line = line.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;
    const negate = line.startsWith('!');
    if (negate) line = line.slice(1);
    const dirOnly = line.endsWith('/');
    line = line.replace(/\/+$/, '');
    const anchored = line.includes('/');
    const body = line.replace(/^\//, '')
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\/|\/\*\*|\*\*|\*|\?/g, (m) => {
        const parts = { '**/': '(.*/)?', '/**': '/.*', '**': '.*', '*': '[^/]*' };
        return parts[m] ?? '[^/]';
      });
    let re = new RegExp(`(^|/)${body}$`);
    if (anchored) re = new RegExp(`^${body}$`);
    rules.push({ base, negate, dirOnly, re });
  }
  return rules;
}

export function isIgnored(rules, path, isDir) {
  if (path === '.git' || path.endsWith('/.git')) return true;
  let hit = false;
  for (const r of rules) {
    if ((r.dirOnly && !isDir) || (r.base && !path.startsWith(`${r.base}/`))) continue;
    let relative = path;
    if (r.base) relative = path.slice(r.base.length + 1);
    if (r.re.test(relative)) hit = !r.negate;
  }
  return hit;
}

// The rules so far plus the .gitignore in `dir` (at path `base`), if it has one.
async function withIgnoreFile(dir, base, rules) {
  try {
    const text = await (await (await dir.getFileHandle('.gitignore')).getFile()).text();
    return [...rules, ...parseIgnore(text, base)];
  } catch {
    return rules;
  }
}

// ---- paths ----

// Paths between the app and the model start with the folder's name ("test/src/app.js", and "test"
// for the folder itself); the browser never says where the folder is on disk. Inside the app they're
// relative to the folder.
function fromModel(root, path) {
  const parts = String(path ?? '').split('/').filter((p) => p && p !== '.');
  if (parts.includes('..')) throw new Error('paths must stay inside the folder');
  if (parts.length && parts[0] !== root.name) {
    throw new Error(`paths start with the folder's name, like "${root.name}/${parts.join('/')}"`);
  }
  return parts.slice(1).join('/');
}
const forModel = (root, path) => [root.name, path].filter(Boolean).join('/');

// The folder at `path`, with the .gitignore rules that apply inside it.
async function openDir(root, path) {
  let dir = root;
  let base = '';
  let rules = await withIgnoreFile(dir, base, []);
  for (const part of path.split('/').filter(Boolean)) {
    dir = await dir.getDirectoryHandle(part);
    base = [base, part].filter(Boolean).join('/');
    rules = await withIgnoreFile(dir, base, rules);
  }
  return { dir, rules };
}

// Every file under dir as [path, handle], in name order, leaving out what .gitignore lists.
async function walk(dir, prefix, rules) {
  const entries = [];
  for await (const entry of dir.values()) entries.push(entry);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  const parts = await Promise.all(entries.map(async (entry) => {
    const path = [prefix, entry.name].filter(Boolean).join('/');
    if (isIgnored(rules, path, entry.kind === 'directory')) return [];
    if (entry.kind === 'file') return [[path, entry]];
    return walk(entry, path, await withIgnoreFile(entry, path, rules));
  }));
  return parts.flat();
}

async function filesIn(root, path, pattern) {
  const { dir, rules } = await openDir(root, path);
  const test = globTest(pattern);
  return (await walk(dir, path, rules)).filter(([p]) => test(forModel(root, p)));
}

// ---- the tools ----

async function list(root, args) {
  const path = fromModel(root, args.path);
  const files = (await filesIn(root, path, args.pattern)).map(([p]) => forModel(root, p));
  let result = files.slice(0, MAX_FILES).join('\n') || '(no files)';
  if (files.length > MAX_FILES) result += `\n…and ${files.length - MAX_FILES} more. Narrow it with path or pattern.`;
  return { label: `Listed ${forModel(root, path)}`, result };
}

// A file's text for searching, or null for a binary or very large one.
async function textOf(handle) {
  const file = await handle.getFile();
  if (file.size > MAX_BYTES) return null;
  const text = await file.text();
  if (text.includes('\0')) return null;
  return text;
}

async function search(root, args) {
  const re = queryRegex(args.query);
  const path = fromModel(root, args.path);
  const files = (await filesIn(root, path, args.pattern)).filter(([p]) => !NOISE.test(p)).slice(0, MAX_SCAN);
  const out = [];
  let total = 0;
  let hitFiles = 0;
  // 64 files at a time; results stay in path order.
  for (let i = 0; i < files.length && total < MAX_MATCHES; i += 64) {
    const batch = files.slice(i, i + 64);
    const found = await searchTexts(await Promise.all(batch.map(([, handle]) => textOf(handle))), re, PER_FILE);
    found.forEach((match, j) => {
      if (!match?.count || total >= MAX_MATCHES) return;
      const shown = match.hits.slice(0, MAX_MATCHES - total);
      out.push(forModel(root, batch[j][0]), ...shown.map(({ n, line }) => `  ${n + 1}: ${line}`));
      if (match.count > shown.length) out.push('  …more in this file');
      total += shown.length;
      hitFiles++;
    });
  }
  let where = '';
  if (path) where = ` in ${forModel(root, path)}`;
  const label = `Searched "${args.query}"${where}`;
  if (!out.length) return { label, result: `No matches for /${args.query}/ in ${files.length} files.` };
  let capped = '';
  if (total >= MAX_MATCHES) capped = ` (stopped at ${MAX_MATCHES}; narrow it with path or pattern)`;
  return { label, result: `${total} matching lines in ${hitFiles} files${capped}\n${out.join('\n')}` };
}

async function read(root, args) {
  const parts = fromModel(root, args.path).split('/').filter(Boolean);
  const name = parts.pop();
  if (!name) throw new Error('give a file path, not the folder itself');
  const { dir } = await openDir(root, parts.join('/'));
  const file = await (await dir.getFileHandle(name)).getFile();
  if (file.size > MAX_BYTES) throw new Error('file is larger than 4 MB');
  const text = await file.text();
  if (text.includes('\0')) throw new Error('not a text file');
  return readResult(text, args, `Read ${forModel(root, fromModel(root, args.path))}`);
}

// ---- the branch, for the chip ----

// The checked-out branch, from .git/HEAD ("ref: refs/heads/main"); a short commit when it's detached;
// '' when the folder isn't a git repo.
async function branchOf(root) {
  try {
    const git = await root.getDirectoryHandle('.git');
    const head = (await (await (await git.getFileHandle('HEAD')).getFile()).text()).trim();
    if (head.startsWith('ref: refs/heads/')) return head.slice(16);
    return head.slice(0, 8);
  } catch {
    return '';
  }
}

export function createFolder(ctx) {
  // Folder → its branch, looked up once per page load.
  const branches = new WeakMap();

  return {
    // The browser asks again after a reload; that needs a click or key press, which sending is.
    async ready(chat) {
      if (!chat.meta.folder) return;
      const opts = { mode: 'read' };
      if ((await chat.meta.folder.queryPermission(opts)) === 'granted') return;
      if ((await chat.meta.folder.requestPermission(opts)) === 'granted') return;
      throw new Error(`Reading the folder "${chat.meta.folder.name}" wasn't allowed. Send again and allow it, ` +
        'or take the folder off this chat.');
    },

    menu(chat) {
      if (!window.showDirectoryPicker) return [];
      return [{
        label: 'Connect folder (read-only)',
        async run() {
          try {
            // Kept on the chat's switches like any connector's; IndexedDB keeps a file handle as it is.
            chat.meta.folder = await window.showDirectoryPicker({ mode: 'read' });
          } catch {
            return;
          }
          ctx.changed(chat);
        },
      }];
    },

    chips(chat) {
      const root = chat.meta.folder;
      if (!root) return [];
      if (!branches.has(root)) {
        branches.set(root, '');
        branchOf(root).then((branch) => {
          branches.set(root, branch);
          if (branch) ctx.changed();
        });
      }
      let label = root.name;
      if (branches.get(root)) label += ` · ${branches.get(root)}`;
      return [{
        label,
        title: 'Local folder, read-only',
        remove() {
          delete chat.meta.folder;
          ctx.changed(chat);
        },
      }];
    },

    tools(chat) {
      if (chat.meta.folder) return TOOLS;
      return [];
    },

    prompt(chat) {
      const root = chat.meta.folder;
      if (!root) return '';
      return `The user connected their local folder "${root.name}" to this chat (read-only). To find something, ` +
        'use search_files first, then read_file with start_line/end_line around the matches instead of reading ' +
        'whole files. Use list_files to see how the folder is laid out. You can call several tools at once. ' +
        `Every path starts with the folder's name, like "${root.name}/src/app.js"; "${root.name}" alone is the ` +
        'whole folder.';
    },

    roots(chat) {
      if (chat.meta.folder) return [chat.meta.folder.name];
      return [];
    },

    run(name, args, chat) {
      const tools = { list_files: list, search_files: search, read_file: read };
      return tools[name](chat.meta.folder, args);
    },
  };
}
