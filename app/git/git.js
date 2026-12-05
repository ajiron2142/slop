// Git, read-only (optional add-on). When the connected folder is a git repository, the model gets
// git_log and git_diff, and the folder chip shows the branch and how many commits it is ahead of
// or behind its upstream (as of your last fetch). It reads .git directly with the browser's own
// zlib and SHA-1: no library, no network, and nothing is ever written.
//
// To remove it: delete app/git/ and tests/suites/git.mjs, and every line tagged "git" (main.js,
// components/composer.js, index.html, tests/run.mjs).

import { fromModel, forModel } from '../folder.js';
import { diffLines, unifiedText } from './diff.js';
import { parseIgnore, ignoreRulesFor, withIgnoreFile, isIgnored } from '../ignore.js';

export const gitPrompt =
  'The folder is a git repository. Use git_log for its history and git_diff to see what changed, ' +
  'in a commit or in the uncommitted work. They only read: nothing can be committed, fetched or pushed.';

const str = (description) => ({ type: 'string', description });
const tool = (name, description, properties) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required: [] },
  },
});

export const GIT_TOOLS = [
  tool(
    'git_log',
    'List commits, newest first: short hash, date, author, subject, and the branches and tags that point at them.',
    {
      range: str('A branch, tag or commit like "main", "v1.2" or "HEAD~5", or a range "main..feature" (commits in feature that main lacks). Default: the current branch.'),
      path: str('Only commits that changed this file or folder (starting with the folder\'s name, like every path).'),
      search: str('Only commits whose message or author contains this text.'),
      limit: { type: 'integer', description: 'How many commits (default 20, at most 100).' },
    },
  ),
  tool(
    'git_diff',
    "Show changes as a unified diff. Without from: the uncommitted changes (staged or not, and new files) compared with the last commit. With only from: that commit's message and changes. With from and to: the changes between them.",
    {
      from: str('A commit, branch or tag, e.g. "a1b2c3d", "HEAD~1" or "main".'),
      to: str('A second commit, branch or tag to compare with from.'),
      path: str('Only this file or folder (starting with the folder\'s name).'),
    },
  ),
];

export const isGitTool = (name) => name === 'git_log' || name === 'git_diff';

// Commits looked at per question.
const MAX_WALK = 3000;
// Characters of diff per answer (~10k tokens).
const MAX_OUT = 40_000;
// A file's diff too big for any answer shows its start when at least this much room is left.
const MIN_CUT = 2_000;
// Files named in the "Not shown" list; the rest are counted.
const MAX_UNSHOWN = 50;
// Larger files are listed, not diffed.
const MAX_BLOB = 1024 * 1024;
// Files looked at for new, untracked ones.
const MAX_UNTRACKED = 20_000;

// Folder handle -> repo (objects stay cached while the page is open).
const repos = new WeakMap();
// Folder handle -> { branch, ahead, behind }, null when not a repo.
const statuses = new WeakMap();
// Repo -> sha -> parsed commit.
const commits = new WeakMap();

// ---- reading files ----

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const utf8 = (bytes) => new TextDecoder().decode(bytes);
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

async function dirAt(dir, path) {
  try {
    for (const part of path.split('/')) dir = await dir.getDirectoryHandle(part);
    return dir;
  } catch {
    return null;
  }
}

async function fileAt(dir, path) {
  const parts = path.split('/');
  const name = parts.pop();
  if (parts.length) dir = await dirAt(dir, parts.join('/'));
  try {
    return dir && await (await dir.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

const readText = async (dir, path) => (await fileAt(dir, path))?.text() ?? null;

// ---- opening a repository ----

async function openRepo(root) {
  if (repos.has(root)) return repos.get(root);
  let git;
  try {
    git = await root.getDirectoryHandle('.git');
  } catch (e) {
    if (e.name !== 'TypeMismatchError') return null;
    // .git is a file: a worktree or a submodule, whose repository is in another folder.
    const problem = 'its .git is a file pointing elsewhere (a worktree or submodule). Connect the main checkout instead';
    repos.set(root, { root, problem });
    return repos.get(root);
  }
  const repo = { root, git, objects: new Map(), packs: null };
  // Formats slop doesn't read: said plainly instead of failing on a ref or an object later.
  const config = (await readText(git, 'config')) ?? '';
  if (/^\s*objectformat\s*=\s*sha256/im.test(config)) repo.problem = "it uses SHA-256 ids, which slop can't read";
  if (/^\s*refstorage\s*=\s*reftable/im.test(config)) {
    repo.problem = "it keeps its branches in the reftable format, which slop can't read";
  }
  // A shallow clone lacks history before these commits; treat them as the first ones.
  repo.shallow = new Set(((await readText(git, 'shallow')) ?? '').split('\n').filter(Boolean));
  repos.set(root, repo);
  return repo;
}

export const isRepo = async (root) => Boolean(await openRepo(root));

// ---- objects ----

// A pack index, version 2: an 8-byte header and a 256 × 4-byte fan-out table (so the sorted ids
// start at 1032), then a 4-byte checksum and a 4-byte offset per object, then the large offsets.
function readIdx(idx, file) {
  const view = new DataView(idx.buffer);
  if (view.getUint32(0) !== 0xff744f63 || view.getUint32(4) !== 2) throw new Error('unsupported pack index');
  const count = view.getUint32(8 + 255 * 4);
  const shas = idx.subarray(1032, 1032 + count * 20);
  const small = 1032 + count * 24;
  const large = small + count * 4;
  // Named: used here for the ends, and by packedObject.
  const offsetOf = (i) => {
    const v = view.getUint32(small + i * 4);
    // With the top bit set, the rest is an index into the 8-byte offsets (packs over 2 GB).
    if (v & 0x80000000) {
      return Number(view.getBigUint64(large + (v & 0x7fffffff) * 8));
    }
    return v;
  };
  // Each object ends where the next one starts; the pack ends with a 20-byte checksum.
  const ends = Float64Array.from({ length: count }, (_, i) => offsetOf(i)).sort();
  const endOf = (offset) => {
    let lo = 0;
    let hi = count;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (ends[mid] <= offset) lo = mid + 1;
      else hi = mid;
    }
    if (lo < count) {
      return ends[lo];
    }
    return file.size - 20;
  };
  return { file, count, shas, offsetOf, endOf, cache: new Map() };
}

// The .idx files in objects/pack (version 2), with their .pack files.
async function packs(repo) {
  if (repo.packs) return repo.packs;
  const list = [];
  const dir = await dirAt(repo.git, 'objects/pack');
  if (dir) {
    for await (const entry of dir.values()) {
      if (entry.kind !== 'file' || !entry.name.endsWith('.idx')) continue;
      const pack = await fileAt(dir, entry.name.replace(/\.idx$/, '.pack'));
      if (pack) {
        const idx = new Uint8Array(await (await entry.getFile()).arrayBuffer());
        list.push(readIdx(idx, pack));
      }
    }
  }
  repo.packs = list;
  return list;
}

// The first index entry whose id is not below `prefix` (ids are sorted).
function lowerBound(pack, prefix) {
  let lo = 0;
  let hi = pack.count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (hex(pack.shas.subarray(mid * 20, mid * 20 + 20)) < prefix) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function applyDelta(base, delta) {
  let i = 0;
  // Named: the delta starts with the base's size, then the result's.
  const size = () => {
    let n = 0;
    let shift = 1;
    let c;
    do {
      c = delta[i++];
      n += (c & 0x7f) * shift;
      shift *= 128;
    } while (c & 0x80);
    return n;
  };
  // The base's size, not needed.
  size();
  const out = new Uint8Array(size());
  let o = 0;
  while (i < delta.length) {
    const op = delta[i++];
    if (op & 0x80) {
      // Copy from the base. Bits 0 to 3 say which offset bytes follow, bits 4 to 6 which size
      // bytes; a size of 0 means 0x10000.
      let from = 0;
      let len = 0;
      for (let b = 0; b < 4; b++) {
        if (op & (1 << b)) from += delta[i++] * 2 ** (8 * b);
      }
      for (let b = 0; b < 3; b++) {
        if (op & (16 << b)) len += delta[i++] * 2 ** (8 * b);
      }
      out.set(base.subarray(from, from + (len || 0x10000)), o);
      o += len || 0x10000;
    } else {
      // New bytes: op says how many.
      out.set(delta.subarray(i, i + op), o);
      o += op;
      i += op;
    }
  }
  return out;
}

const TYPES = [null, 'commit', 'tree', 'blob', 'tag'];

// Calls readObject (further down) for a change against an object named by id: the two call each other.
async function packEntry(repo, pack, offset) {
  if (pack.cache.has(offset)) return pack.cache.get(offset);
  const buf = new Uint8Array(await pack.file.slice(offset, pack.endOf(offset)).arrayBuffer());
  let i = 0;
  let c = buf[i++];
  const type = (c >> 4) & 7;
  // Skip the size; the data says it again.
  while (c & 0x80) c = buf[i++];
  let obj;
  if (type === 6) {
    // A change against an earlier object in this pack, `back` bytes before this one.
    c = buf[i++];
    let back = c & 0x7f;
    while (c & 0x80) {
      c = buf[i++];
      back = (back + 1) * 128 + (c & 0x7f);
    }
    const base = await packEntry(repo, pack, offset - back);
    obj = { type: base.type, data: applyDelta(base.data, await inflate(buf.subarray(i))) };
  } else if (type === 7) {
    // A change against an object named by id.
    const base = await readObject(repo, hex(buf.subarray(i, i + 20)));
    obj = { type: base.type, data: applyDelta(base.data, await inflate(buf.subarray(i + 20))) };
  } else {
    obj = { type: TYPES[type], data: await inflate(buf.subarray(i)) };
  }
  if (pack.cache.size > 500) pack.cache.clear();
  pack.cache.set(offset, obj);
  return obj;
}

async function packedObject(repo, sha) {
  for (const pack of await packs(repo)) {
    const i = lowerBound(pack, sha);
    if (i < pack.count && hex(pack.shas.subarray(i * 20, i * 20 + 20)) === sha) {
      return packEntry(repo, pack, pack.offsetOf(i));
    }
  }
  return null;
}

async function looseObject(repo, sha) {
  const file = await fileAt(repo.git, `objects/${sha.slice(0, 2)}/${sha.slice(2)}`);
  if (!file) return null;
  const raw = await inflate(new Uint8Array(await file.arrayBuffer()));
  const nul = raw.indexOf(0);
  return { type: utf8(raw.subarray(0, raw.indexOf(32))), data: raw.subarray(nul + 1) };
}

async function readObject(repo, sha) {
  if (repo.objects.has(sha)) return repo.objects.get(sha);
  let obj = await looseObject(repo, sha) ?? await packedObject(repo, sha).catch(() => null);
  if (!obj) {
    // A fetch or gc may have changed the packs.
    repo.packs = null;
    obj = await packedObject(repo, sha);
  }
  if (!obj) throw new Error(`object ${sha.slice(0, 7)} not found`);
  if (repo.objects.size > 2000) repo.objects.clear();
  repo.objects.set(sha, obj);
  return obj;
}

async function readCommit(repo, sha) {
  if (!commits.has(repo)) commits.set(repo, new Map());
  const cache = commits.get(repo);
  if (cache.has(sha)) return cache.get(sha);
  const obj = await readObject(repo, sha);
  if (obj.type !== 'commit') throw new Error(`${sha.slice(0, 7)} is not a commit`);
  const text = utf8(obj.data);
  const split = text.indexOf('\n\n');
  let head = text;
  let message = '';
  if (split !== -1) {
    head = text.slice(0, split);
    message = text.slice(split + 2);
  }
  const field = (key) => head.match(new RegExp(`^${key} (.*)$`, 'm'))?.[1];
  // A missing or odd line still gives a name, time 0 and UTC.
  const person = (key) => {
    const value = field(key) ?? '';
    return value.match(/^(.*) (\d+) ([+-]\d{4})$/) ?? [, value, '0', '+0000'];
  };
  const [, author, authored, tz] = person('author');
  let parents = [];
  if (!repo.shallow.has(sha)) {
    parents = [...head.matchAll(/^parent (\w+)$/gm)].map((m) => m[1]);
  }
  const c = {
    sha,
    tree: field('tree'),
    parents,
    author,
    authored: Number(authored),
    tz,
    // History is ordered by when commits were made, as in git.
    time: Number(person('committer')[2]),
    message,
  };
  cache.set(sha, c);
  return c;
}

// Tree entries in order, as name -> { mode, sha }.
async function readTree(repo, sha) {
  const { data } = await readObject(repo, sha);
  const out = new Map();
  // Each entry is "<mode> <name>\0" and then a 20-byte id.
  for (let i = 0; i < data.length;) {
    const space = data.indexOf(32, i);
    const nul = data.indexOf(0, space);
    const name = utf8(data.subarray(space + 1, nul));
    const mode = utf8(data.subarray(i, space));
    const id = hex(data.subarray(nul + 1, nul + 21));
    out.set(name, { mode, sha: id });
    i = nul + 21;
  }
  return out;
}

// ---- refs and revisions ----

async function packedRefs(repo) {
  const out = new Map();
  let last = null;
  for (const line of ((await readText(repo.git, 'packed-refs')) ?? '').split('\n')) {
    if (line.startsWith('^') && last) {
      // The commit that the annotated tag on the line above points at.
      last.peeled = line.slice(1, 41);
    } else if (/^[0-9a-f]{40} /.test(line)) {
      last = { sha: line.slice(0, 40) };
      out.set(line.slice(41).trim(), last);
    }
  }
  return out;
}

async function resolveRef(repo, name) {
  if (/^[0-9a-f]{40}$/.test(name)) return name;
  const packed = await packedRefs(repo);
  const candidates = [
    name,
    `refs/${name}`,
    `refs/tags/${name}`,
    `refs/heads/${name}`,
    `refs/remotes/${name}`,
    `refs/remotes/${name}/HEAD`,
  ];
  for (const ref of candidates) {
    // A ref may point at another ref; 5 steps stops a loop.
    for (let r = ref, depth = 0; depth < 5; depth++) {
      const loose = (await readText(repo.git, r))?.trim();
      // Only a loose file that looks like a ref counts, so a name never reads another .git file.
      let text;
      if (/^([0-9a-f]{40}|ref: refs\/\S+|ref: HEAD)$/.test(loose)) {
        text = loose;
      } else {
        text = packed.get(r)?.sha;
      }
      if (!text) break;
      if (!text.startsWith('ref: ')) return text;
      r = text.slice(5);
    }
  }
  return null;
}

// An annotated tag points at a tag object; follow it to the commit.
async function peel(repo, sha) {
  for (let obj = await readObject(repo, sha); obj.type === 'tag'; obj = await readObject(repo, sha)) {
    sha = utf8(obj.data).match(/^object ([0-9a-f]{40})/)[1];
  }
  return sha;
}

// A short commit id, like "a1b2c3d", to the full one.
async function expand(repo, prefix) {
  if (!/^[0-9a-f]{4,39}$/.test(prefix)) return null;
  const found = new Set();
  const dir = await dirAt(repo.git, `objects/${prefix.slice(0, 2)}`);
  if (dir) {
    for await (const name of dir.keys()) {
      if (name.startsWith(prefix.slice(2))) found.add(prefix.slice(0, 2) + name);
    }
  }
  for (const pack of await packs(repo)) {
    for (let i = lowerBound(pack, prefix); i < pack.count; i++) {
      const sha = hex(pack.shas.subarray(i * 20, i * 20 + 20));
      if (!sha.startsWith(prefix)) break;
      found.add(sha);
    }
  }
  if (found.size > 1) throw new Error(`"${prefix}" matches more than one object; use more characters`);
  return [...found][0] ?? null;
}

// A revision like "main", "v1.2", "a1b2c3d", "HEAD~2" or "main^2", as a commit id.
async function revision(repo, rev) {
  const [, base, steps] = String(rev).trim().match(/^(.*?)((?:[~^]\d*)*)$/);
  let sha = await resolveRef(repo, base || 'HEAD') ?? await expand(repo, base);
  if (!sha) throw new Error(`unknown revision "${rev}"`);
  sha = await peel(repo, sha);
  for (const [, op, num] of steps.matchAll(/([~^])(\d*)/g)) {
    let n = 1;
    if (num !== '') n = Number(num);
    // "~n" follows the first parent n times; "^n" takes the nth parent once.
    let times = 1;
    let which = n - 1;
    if (op === '~') {
      times = n;
      which = 0;
    }
    for (let k = 0; k < times; k++) {
      const parent = (await readCommit(repo, sha)).parents[which];
      if (!parent) throw new Error(`"${rev}" goes past the first commit`);
      sha = parent;
    }
  }
  return sha;
}

// Commit id -> the names that point at it, like git log --decorate: "HEAD -> main", "tag: v1.2".
async function refNames(repo) {
  const refs = new Map([...(await packedRefs(repo))].map(([name, r]) => [name, r.peeled ?? r.sha]));
  // Named: it calls itself for each folder under refs.
  const loose = async (dir, prefix) => {
    for await (const entry of dir.values()) {
      const name = `${prefix}/${entry.name}`;
      if (entry.kind === 'directory') {
        await loose(entry, name);
      } else {
        refs.set(name, (await (await entry.getFile()).text()).trim());
      }
    }
  };
  const top = await repo.git.getDirectoryHandle('refs').catch(() => null);
  if (top) await loose(top, 'refs');
  const head = (await readText(repo.git, 'HEAD'))?.trim() ?? '';
  const out = new Map();
  const add = (sha, name) => {
    if (!out.has(sha)) out.set(sha, []);
    out.get(sha).push(name);
  };
  if (!head.startsWith('ref: ')) add(head, 'HEAD');
  for (const [name, value] of refs) {
    // Like origin/HEAD.
    if (value.startsWith('ref: ')) continue;
    let sha = value;
    if (name.startsWith('refs/tags/')) sha = await peel(repo, value).catch(() => value);
    if (name === head.slice(5)) add(sha, `HEAD -> ${name.slice(11)}`);
    else if (name.startsWith('refs/heads/')) add(sha, name.slice(11));
    else if (name.startsWith('refs/remotes/')) add(sha, name.slice(13));
    else if (name.startsWith('refs/tags/')) add(sha, `tag: ${name.slice(10)}`);
  }
  return out;
}

// ---- comparing trees and the working folder ----

async function entryAt(repo, tree, path) {
  let entry = tree && { mode: '40000', sha: tree };
  for (const part of path.split('/')) {
    if (entry?.mode !== '40000') return null;
    entry = (await readTree(repo, entry.sha)).get(part) ?? null;
  }
  return entry;
}

async function compare(repo, a, b, path, out) {
  if (a?.sha === b?.sha) return;
  const isDir = (e) => e?.mode === '40000';
  if (!isDir(a) && !isDir(b)) {
    // 160000 is a submodule: its entry is a commit in another repository.
    const commit = (e) => (e?.mode === '160000' && e.sha.slice(0, 7)) || 'none';
    if (a?.mode === '160000' || b?.mode === '160000') {
      out.push({ path, note: `a submodule, moved from ${commit(a)} to ${commit(b)}; slop doesn't look inside` });
    } else {
      out.push({ path, before: a?.sha, after: b?.sha });
    }
    return;
  }
  let ta = new Map();
  if (isDir(a)) ta = await readTree(repo, a.sha);
  let tb = new Map();
  if (isDir(b)) tb = await readTree(repo, b.sha);
  // A file became a folder, or the reverse.
  if (a && !isDir(a)) await compare(repo, a, null, path, out);
  if (b && !isDir(b)) await compare(repo, null, b, path, out);
  for (const name of new Set([...ta.keys(), ...tb.keys()])) {
    let child = name;
    if (path) child = `${path}/${name}`;
    await compare(repo, ta.get(name), tb.get(name), child, out);
  }
}

// Blobs that differ between two trees (either may be missing), as { path, before, after }.
async function treeChanges(repo, a, b, path) {
  if (path) {
    [a, b] = await Promise.all([entryAt(repo, a, path), entryAt(repo, b, path)]);
  } else {
    a = a && { mode: '40000', sha: a };
    b = b && { mode: '40000', sha: b };
  }
  const out = [];
  await compare(repo, a, b, path, out);
  return out;
}

async function addEntry(repo, e, path, out) {
  // A submodule.
  if (e.mode === '160000') return;
  if (e.mode !== '40000') {
    out.set(path, e.sha);
    return;
  }
  for (const [name, sub] of await readTree(repo, e.sha)) {
    let child = name;
    if (path) child = `${path}/${name}`;
    await addEntry(repo, sub, child, out);
  }
}

// Every file in a tree (or in one path of it), as path -> blob id.
async function flatten(repo, tree, path) {
  const out = new Map();
  let entry;
  if (path) {
    entry = await entryAt(repo, tree, path);
  } else {
    entry = tree && { mode: '40000', sha: tree };
  }
  if (entry) await addEntry(repo, entry, path, out);
  return out;
}

// Files under `dir`, minus ignored ones and the folders in `skip` (submodules).
async function walkFiles(dir, prefix, rules, skip, out = []) {
  for await (const entry of dir.values()) {
    if (out.length >= MAX_UNTRACKED) break;
    let path = entry.name;
    if (prefix) path = `${prefix}/${entry.name}`;
    if (isIgnored(rules, path, entry.kind === 'directory') || skip.has(path)) continue;
    if (entry.kind === 'file') {
      out.push([path, entry]);
    } else {
      await walkFiles(entry, path, await withIgnoreFile(entry, path, rules), skip, out);
    }
  }
  return out;
}

// .git/index (versions 2 to 4): { entries: path -> { sha, size, mtime, mode, skip }, written }.
// skip is a sparse checkout's skip-worktree flag; written is when the index was saved, in seconds.
async function readIndex(repo) {
  const file = await fileAt(repo.git, 'index');
  const out = new Map();
  if (!file) return { entries: out, written: 0 };
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer);
  // "DIRC"
  if (view.getUint32(0) !== 0x44495243) throw new Error('not an index file');
  const version = view.getUint32(4);
  const count = view.getUint32(8);
  let i = 12;
  let name = '';
  for (let n = 0; n < count; n++) {
    const start = i;
    const mtime = view.getUint32(i + 8);
    const mode = view.getUint32(i + 24);
    const size = view.getUint32(i + 36);
    const sha = hex(buf.subarray(i + 40, i + 60));
    const flags = view.getUint16(i + 60);
    i += 62;
    // From version 3, the extended flag adds two more flag bytes; 0x4000 there is skip-worktree.
    let skip = false;
    if (version >= 3 && flags & 0x4000) {
      skip = Boolean(view.getUint16(i) & 0x4000);
      i += 2;
    }
    if (version === 4) {
      // The name is how much of the previous name to drop, then what to add.
      let c = buf[i++];
      let strip = c & 127;
      while (c & 128) {
        c = buf[i++];
        strip = ((strip + 1) << 7) | (c & 127);
      }
      const end = buf.indexOf(0, i);
      name = name.slice(0, name.length - strip) + utf8(buf.subarray(i, end));
      i = end + 1;
    } else {
      const end = buf.indexOf(0, i);
      name = utf8(buf.subarray(i, end));
      // Entries are padded with zero bytes to a multiple of 8.
      i = start + ((end - start + 8) & ~7);
    }
    // Only stage 0: in a merge conflict, stages 1 to 3 hold the versions being merged.
    if ((flags >> 12 & 3) === 0) out.set(name, { sha, size, mtime, mode, skip });
  }
  return { entries: out, written: Math.floor(file.lastModified / 1000) };
}

// A Git LFS pointer: the small text git keeps in place of a large file stored elsewhere.
const LFS = 'version https://git-lfs.github.com/spec/v1';
const isLfsPointer = async (repo, sha) => utf8((await readObject(repo, sha)).data.subarray(0, LFS.length)) === LFS;

async function hashBlob(bytes) {
  const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
  return hex(new Uint8Array(await crypto.subtle.digest('SHA-1', await new Blob([head, bytes]).arrayBuffer())));
}

// The working folder compared with the last commit: what `git diff HEAD` shows, plus new files.
// Files git's index says are unchanged (same size and time) aren't read, as in git itself.
async function workingChanges(repo, tree, path) {
  let committed = new Map();
  if (tree) committed = await flatten(repo, tree, path);
  const { entries: index, written } = await readIndex(repo).catch(() => ({ entries: new Map(), written: 0 }));
  const inPath = (p) => !path || p === path || p.startsWith(`${path}/`);
  // Left out of a sparse checkout on purpose (a sparse index lists whole folders, ending in "/"): git shows
  // nothing for them, so neither does slop.
  const sparse = [...index].filter(([, e]) => e.skip).map(([p]) => p);
  const outside = (p) => sparse.some((s) => p === s || (s.endsWith('/') && p.startsWith(s)));
  const submodules = new Set([...index].filter(([p, e]) => e.mode === 0o160000 && inPath(p)).map(([p]) => p));
  const listed = [...committed.keys(), ...[...index.keys()].filter(inPath)];
  const tracked = new Set(listed.filter((p) => !outside(p) && !submodules.has(p)));
  const out = [...submodules].map((p) => ({ path: p, note: "a submodule; slop doesn't look inside" }));

  // ---- tracked files ----
  for (const p of tracked) {
    const file = await fileAt(repo.root, p);
    const before = committed.get(p);
    if (!file) {
      if (before) out.push({ path: p, before, after: null });
      continue;
    }
    const known = index.get(p);
    const secs = Math.floor(file.lastModified / 1000);
    // A file saved in the same second as the index (or later) may have changed unseen: it's read, as in git.
    const same = known && known.size === file.size && known.mtime === secs && secs < written;
    let bytes = null;
    let sha;
    if (same) {
      sha = known.sha;
    } else {
      bytes = new Uint8Array(await file.arrayBuffer());
      sha = await hashBlob(bytes);
    }
    if (sha !== before && before && await isLfsPointer(repo, before)) {
      out.push({ path: p, note: "a Git LFS file: slop sees only its pointer, so it isn't compared" });
    } else if (sha !== before) {
      let after = sha;
      if (bytes) after = { bytes };
      out.push({ path: p, before, after });
    }
  }

  // ---- new files ----
  // New files git doesn't track yet, minus ignored ones (.gitignore files and .git/info/exclude).
  let start = repo.root;
  if (path) start = await dirAt(repo.root, path);
  const exclude = parseIgnore((await readText(repo.git, 'info/exclude')) ?? '');
  // Named: for files found in the walk, and for a path that names one new file.
  const untracked = async (p, file) => {
    let bytes;
    if (file.size > MAX_BLOB) {
      // A zero byte reads as binary, so the file is listed without being read.
      bytes = new Uint8Array([0]);
    } else {
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    out.push({ path: p, before: null, after: { bytes } });
  };
  if (start) {
    const rules = await ignoreRulesFor(repo.root, path, exclude);
    for (const [p, handle] of await walkFiles(start, path, rules, submodules)) {
      if (!tracked.has(p)) await untracked(p, await handle.getFile());
    }
  }
  // A path that names one new file (not a folder): that file, unless it or a folder above it is ignored.
  let lone = null;
  if (path && !start && !tracked.has(path)) lone = await fileAt(repo.root, path);
  if (lone) {
    const parts = path.split('/');
    const rules = await ignoreRulesFor(repo.root, parts.slice(0, -1).join('/'), exclude);
    const ignored = parts.some((_, i) => isIgnored(rules, parts.slice(0, i + 1).join('/'), i < parts.length - 1));
    if (!ignored) await untracked(path, lone);
  }
  return out;
}

// ---- history ----

// Walks commits newest first from `include`, leaving out everything reachable from `exclude`.
// `take(commit)` returns false to stop; with `count`, commits are only counted.
async function revWalk(repo, include, exclude, { take, count } = {}) {
  // sha -> 1 wanted, 2 left out
  const flags = new Map();
  const queue = [];
  // Named: for the starting commits and for each parent.
  const push = async (sha, flag) => {
    const had = flags.get(sha);
    if (had === 2 || had === flag) return;
    flags.set(sha, flag);
    // Already queued; now left out.
    if (had) return;
    const c = await readCommit(repo, sha);
    // The queue stays sorted by time, so pop takes the newest.
    let i = queue.length;
    while (i > 0 && queue[i - 1].time > c.time) i--;
    queue.splice(i, 0, c);
  };
  for (const sha of exclude) await push(sha, 2);
  for (const sha of include) await push(sha, 1);
  let seen = 0;
  let total = 0;
  while (queue.length && queue.some((c) => flags.get(c.sha) === 1)) {
    if (++seen > MAX_WALK) return { total, capped: true };
    const c = queue.pop();
    const flag = flags.get(c.sha);
    for (const p of c.parents) await push(p, flag);
    if (flag !== 1) continue;
    total++;
    if (!count && !(await take(c))) break;
  }
  return { total, capped: false };
}

// Whether a commit changed `path` compared with its first parent.
async function touches(repo, c, path) {
  const mine = await entryAt(repo, c.tree, path);
  const parent = c.parents[0] && await entryAt(repo, (await readCommit(repo, c.parents[0])).tree, path);
  return mine?.sha !== parent?.sha;
}

// The author's date in the author's own time zone.
function date(c, withTime) {
  const [, sign, h, m] = c.tz.match(/([+-])(\d\d)(\d\d)/) ?? [, '+', '00', '00'];
  let offset = h * 3600 + m * 60;
  if (sign === '-') offset = -offset;
  // Shifted by the offset, the UTC string shows the local time.
  const local = new Date((c.authored + offset) * 1000).toISOString();
  if (withTime) {
    return `${local.slice(0, 10)} ${local.slice(11, 16)} ${c.tz}`;
  }
  return local.slice(0, 10);
}

// ---- the tools ----

// Text of a blob or working file; null when it doesn't exist; undefined when binary or too big.
async function content(repo, side) {
  if (!side) return null;
  const bytes = side.bytes ?? (await readObject(repo, side)).data;
  if (bytes.length > MAX_BLOB || bytes.includes(0)) return undefined;
  return new TextDecoder().decode(bytes);
}

// Changes as text: a summary, then a unified diff per file until the size limit.
// Each change is { path, before, after } with blob ids or, for working files, { bytes }.
async function describe(repo, changes, what) {
  // Changes slop can't show (submodules, Git LFS files), listed last with why.
  const notes = changes.filter((c) => c.note).map((c) => `${forModel(repo.root, c.path)} (${c.note})`);
  let tail = '';
  if (notes.length) tail = `\n\nNot compared:\n${notes.sort().join('\n')}`;
  changes = changes.filter((c) => !c.note);
  if (!changes.length) return `No ${what}.${tail}`;
  // An exact move: a deleted file and a new one with the same content show as one rename.
  const gone = new Map(changes.filter((c) => c.before && !c.after).map((c) => [c.before, c]));
  for (const c of changes) {
    if (!gone.size || c.before || !c.after) continue;
    let id = c.after;
    if (c.after.bytes) id = await hashBlob(c.after.bytes);
    const old = gone.get(id);
    if (!old) continue;
    gone.delete(id);
    c.from = old.path;
    old.moved = true;
  }
  changes = changes.filter((c) => !c.moved);
  const parts = [];
  const listed = [];
  let size = 0;
  let add = 0;
  let del = 0;
  changes.sort((x, y) => {
    if (x.path < y.path) return -1;
    return 1;
  });
  for (const c of changes) {
    // With the folder's name, like every path the model sees.
    const shown = forModel(repo.root, c.path);
    if (c.from) {
      const was = forModel(repo.root, c.from);
      const text = `--- a/${was}\n+++ b/${shown}\n(renamed, no changes)`;
      if (size + text.length <= MAX_OUT) {
        size += text.length;
        parts.push(text);
      } else {
        listed.push(`${was} → ${shown} (renamed, no changes)`);
      }
      continue;
    }
    const before = await content(repo, c.before);
    const after = await content(repo, c.after);
    if (before === undefined || after === undefined) {
      listed.push(`${shown} (binary or larger than 1 MB, not shown)`);
      continue;
    }
    const lines = diffLines(before ?? '', after ?? '', before === null);
    add += lines.stats.add;
    del += lines.stats.del;
    let oldName = `a/${shown}`;
    if (before === null) oldName = '/dev/null';
    let newName = `b/${shown}`;
    let body;
    if (after === null) {
      newName = '/dev/null';
      body = '(deleted)';
    } else {
      body = unifiedText(lines);
    }
    const text = `--- ${oldName}\n+++ ${newName}\n${body}`;
    const counts = `+${lines.stats.add} −${lines.stats.del}`;
    if (size + text.length <= MAX_OUT) {
      size += text.length;
      parts.push(text);
      continue;
    }
    // Too big for any answer: its start, cut at a line, in the room that's left. Otherwise it waits.
    // 200 leaves room for the note after the cut.
    const room = MAX_OUT - size - 200;
    if (text.length > MAX_OUT && room >= MIN_CUT) {
      const start = text.slice(0, text.lastIndexOf('\n', room) + 1);
      const total = text.length.toLocaleString('en-US');
      const note = `cut off: this file's diff is ${total} characters, ${counts} in all, more than one answer holds`;
      parts.push(`${start}… (${note})`);
      size = MAX_OUT;
      continue;
    }
    let ask = '';
    if (text.length > MAX_OUT) ask = ' for its start';
    listed.push(`${shown} (${counts}, not shown: ask with path${ask})`);
  }
  const count = parts.length + listed.length;
  if (!count) return `No ${what}.${tail}`;
  let files = 'files';
  if (count === 1) files = 'file';
  const summary = `${count} ${files} changed, +${add} −${del}: ${what}`;
  let unshown = listed.slice(0, MAX_UNSHOWN).join('\n');
  if (listed.length > MAX_UNSHOWN) unshown += `\n…and ${listed.length - MAX_UNSHOWN} more`;
  const sections = [summary, ...parts];
  if (listed.length) sections.push(`Not shown:\n${unshown}`);
  return sections.join('\n\n') + tail;
}

async function log(repo, { range, path, search, limit }) {
  if (path) {
    path = fromModel(repo.root, path);
  } else {
    path = '';
  }
  limit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  if (!range && !(await resolveRef(repo, 'HEAD'))) return { label: 'Read git log', result: 'No commits yet.' };
  const [a, b] = String(range || 'HEAD').split('..');
  let include;
  let exclude;
  if (b === undefined) {
    include = [await revision(repo, a)];
    exclude = [];
  } else {
    include = [await revision(repo, b || 'HEAD')];
    exclude = [await revision(repo, a || 'HEAD')];
  }
  const needle = search?.toLowerCase();
  const names = await refNames(repo);
  const lines = [];
  const { capped } = await revWalk(repo, include, exclude, {
    async take(c) {
      if (needle && !`${c.message}\n${c.author}`.toLowerCase().includes(needle)) return true;
      if (path && !(await touches(repo, c, path))) return true;
      const refs = names.get(c.sha);
      const author = c.author.replace(/\s*<.*$/, '');
      const subject = c.message.split('\n')[0];
      let decoration = '';
      if (refs) decoration = ` (${refs.join(', ')})`;
      lines.push(`${c.sha.slice(0, 7)} ${date(c, false)} ${author}: ${subject}${decoration}`);
      return lines.length < limit;
    },
  });
  let label = 'Read git log';
  if (range) label += ` ${range}`;
  if (path) label += ` for ${forModel(repo.root, path)}`;
  if (!lines.length) {
    if (capped) return { label, result: `No matching commits in the newest ${MAX_WALK}.` };
    return { label, result: 'No matching commits.' };
  }
  let more = '';
  if (lines.length === limit) {
    more = `\n(showing ${limit}; ask for more with limit, or narrow it with path, search or range)`;
  }
  return { label, result: lines.join('\n') + more };
}

async function diff(repo, { from, to, path }) {
  if (path) {
    path = fromModel(repo.root, path);
  } else {
    path = '';
  }
  let where = '';
  if (path) where = ` in ${forModel(repo.root, path)}`;

  // ---- uncommitted changes ----
  if (!from && !to) {
    const head = await resolveRef(repo, 'HEAD');
    const changes = await workingChanges(repo, head && (await readCommit(repo, head)).tree, path);
    let what = `uncommitted changes${where}, compared with the last commit`;
    if (head) what += ` (${head.slice(0, 7)})`;
    const result = await describe(repo, changes, what);
    return { label: `Diffed uncommitted changes${where}`, result };
  }
  if (!from) throw new Error('give from as well as to');
  if (from.includes('...')) throw new Error('three-dot ranges aren\'t supported: give from and to');
  // "a..b", as git_log takes it: from a to b (either side empty is HEAD).
  if (!to && from.includes('..')) {
    [from, to] = from.split('..');
    from ||= 'HEAD';
    to ||= 'HEAD';
  }

  // ---- one commit ----
  const a = await readCommit(repo, await revision(repo, from));
  if (!to) {
    const parent = a.parents[0] && await readCommit(repo, a.parents[0]);
    const changes = await treeChanges(repo, parent?.tree, a.tree, path);
    const message = a.message
      .trimEnd()
      .split('\n')
      .map((l) => `    ${l}`)
      .join('\n');
    const head = `commit ${a.sha}\nAuthor: ${a.author}\nDate:   ${date(a, true)}\n\n${message}\n\n`;
    // A merge is shown against its first parent only, so it's said: the other side brought in more.
    let what = `changes in this commit${where}`;
    if (a.parents.length > 1) what = `changes in this merge against its first parent (${parent.sha.slice(0, 7)})${where}`;
    return {
      label: `Diffed ${from}${where}`,
      result: head + await describe(repo, changes, what),
    };
  }

  // ---- two commits ----
  const b = await readCommit(repo, await revision(repo, to));
  const changes = await treeChanges(repo, a.tree, b.tree, path);
  return {
    label: `Diffed ${from}..${to}${where}`,
    result: await describe(repo, changes, `changes from ${from} to ${to}${where}`),
  };
}

export async function runGitTool(root, name, argsJson) {
  let args = {};
  try {
    args = JSON.parse(argsJson || '{}');
    const repo = await openRepo(root);
    if (!repo) throw new Error('the connected folder is not a git repository');
    if (repo.problem) throw new Error(`slop can't read this repository: ${repo.problem}`);
    if (name === 'git_log') return await log(repo, args);
    return await diff(repo, args);
  } catch (e) {
    let what = 'diff';
    if (name === 'git_log') what = 'read the git log';
    let rev = '';
    if (args.range || args.from) rev = ` ${args.range || args.from}`;
    return { label: `Couldn't ${what}${rev}`, result: `Error: ${e.message}` };
  }
}

// ---- the folder chip ----

// The last known status, for drawing the chip.
export const gitStatusOf = (root) => statuses.get(root) ?? null;

// "refs/remotes/origin/main" for a branch that tracks origin/main, from .git/config.
async function upstreamOf(repo, branch) {
  const config = (await readText(repo.git, 'config')) ?? '';
  let inSection = false;
  let remote = null;
  let merge = null;
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      inSection = line === `[branch "${branch}"]`;
      continue;
    }
    if (!inSection) continue;
    const [, key, value] = line.match(/^(\w+)\s*=\s*(.*)$/) ?? [];
    if (key === 'remote') remote = value;
    if (key === 'merge') merge = value;
  }
  if (!remote || !merge?.startsWith('refs/heads/')) return null;
  // "." is the repository itself: the branch tracks a local branch.
  if (remote === '.') return merge;
  return `refs/remotes/${remote}/${merge.slice(11)}`;
}

async function branchStatus(repo) {
  if (repo.problem) return { branch: "can't read", ahead: null, behind: null, problem: repo.problem };
  const head = (await readText(repo.git, 'HEAD'))?.trim() ?? '';
  let branch = null;
  if (head.startsWith('ref: refs/heads/')) branch = head.slice(16);
  const status = {
    branch: branch ?? head.slice(0, 7),
    ahead: null,
    behind: null,
  };
  const local = await resolveRef(repo, 'HEAD');
  const upstream = branch && await upstreamOf(repo, branch);
  const remote = upstream && await resolveRef(repo, upstream);
  if (local && remote) {
    const ahead = await revWalk(repo, [local], [remote], { count: true });
    const behind = await revWalk(repo, [remote], [local], { count: true });
    if (!ahead.capped && !behind.capped) Object.assign(status, { ahead: ahead.total, behind: behind.total });
  }
  return status;
}

// Reads the branch and ahead/behind again. Quietly does nothing without permission to read.
export async function refreshGit(root) {
  try {
    if (!root || (await root.queryPermission({ mode: 'read' })) !== 'granted') return null;
    const repo = await openRepo(root);
    const status = repo && await branchStatus(repo);
    statuses.set(root, status);
    return status;
  } catch {
    return statuses.get(root) ?? null;
  }
}
