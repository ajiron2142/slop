// Which files to leave out, by the folder's own .gitignore files, the way git reads them: each
// .gitignore covers its folder and everything below; later lines win; "!" brings a path back;
// a trailing "/" matches only folders; any other "/" ties the pattern to that .gitignore's folder.
// A folder without a .gitignore leaves nothing out. .git itself is always left out.
// Shared by the folder tools (folder.js) and git (git/git.js).

// Rules from one .gitignore's text, for the folder at `base` ("" for the top).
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
    line = line.replace(/^\//, '');
    const body = line
      .replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*\*\/|\/\*\*|\*\*|\*|\?/g, (m) => {
        if (m === '**/') return '(.*/)?';
        if (m === '/**') return '/.*';
        if (m === '**') return '.*';
        if (m === '*') return '[^/]*';
        return '[^/]';
      });
    let pattern;
    if (anchored) {
      pattern = `^${body}$`;
    } else {
      pattern = `(^|/)${body}$`;
    }
    rules.push({ base, negate, dirOnly, re: new RegExp(pattern) });
  }
  return rules;
}

// The rules so far plus the .gitignore in `dir` (at path `base`), if it has one.
export async function withIgnoreFile(dir, base, rules) {
  try {
    const text = await (await (await dir.getFileHandle('.gitignore')).getFile()).text();
    return [...rules, ...parseIgnore(text, base)];
  } catch {
    return rules;
  }
}

// The rules that apply inside `path`: the top folder's .gitignore and those of each folder on the way.
export async function ignoreRulesFor(root, path, rules = []) {
  let dir = root;
  let base = '';
  rules = await withIgnoreFile(dir, base, rules);
  let parts = [];
  if (path) parts = path.split('/');
  for (const part of parts) {
    dir = await dir.getDirectoryHandle(part);
    if (base) {
      base = `${base}/${part}`;
    } else {
      base = part;
    }
    rules = await withIgnoreFile(dir, base, rules);
  }
  return rules;
}

export function isIgnored(rules, path, isDir) {
  if (path === '.git' || path.endsWith('/.git')) return true;
  let hit = false;
  for (const r of rules) {
    if (r.dirOnly && !isDir) continue;
    if (r.base && !path.startsWith(`${r.base}/`)) continue;
    let relative = path;
    if (r.base) relative = path.slice(r.base.length + 1);
    if (r.re.test(relative)) hit = !r.negate;
  }
  return hit;
}
