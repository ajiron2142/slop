// Patches: when a connector gives the chat file paths (`roots`), the model answers change requests with one git
// patch in a ```diff block. A valid patch shows as a block to review (a row per file that opens into
// its diff) with a "Copy for terminal" button. The copied text is one command: pasted in the repo
// folder, Enter applies the whole patch with git (all of it or nothing). slop itself never writes.
//
// A block is a patch only if every line is one git patches are made of (file headers, @@ hunk
// headers, and lines starting with a space, + or -). A line that is exactly the end marker, or that
// has a control character (one a terminal could act on when pasted), leaves it a plain code block
// with a note saying which line. The patch sits between <<'END_OF_PATCH' and END_OF_PATCH, so the
// shell treats it as data and runs nothing in it.
import { el } from './dom.js';

const MARKER = 'END_OF_PATCH';

// For the system prompt. `roots` are what the model's paths start with in this chat (each connector's
// own, from its roots() part); a patch's paths start at the repo's root instead.
export const patchPrompt = (roots) =>
  'To change files, reply with one git patch in a ````diff block (four backticks, so a ``` line inside the patch ' +
  "can't end it), exactly as `git diff` prints it: for each file a " +
  '"diff --git a/… b/…" line, its --- and +++ lines, then @@ hunks. Write it against the files as you last read ' +
  `them, put every change in one patch, and give paths from the repo's root, without ` +
  `${roots.map((r) => `"${r}/"`).join(' or ')}. ` +
  "You can't change files yourself. The app shows your patch as a card with a \"Copy for terminal\" button that " +
  'copies one command applying the whole patch, so never tell the user to save it, run git apply or any other ' +
  "command for it, and don't repeat the patch outside the block. After it, say in a line or two what it changes.";

const FILE_HEADER = new RegExp('^(index [0-9a-f]+\\.\\.[0-9a-f]+( \\d+)?|--- (a/.+|/dev/null)|\\+\\+\\+ (b/.+|/dev/null)' +
  '|(new|deleted) file mode \\d+|old mode \\d+|new mode \\d+|(dis)?similarity index \\d+%' +
  '|rename (from|to) .+|copy (from|to) .+)$');
const HUNK = /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/;
// Characters a terminal can act on when pasted (escape, Ctrl-C…) and ones that make text read
// differently from what it is (direction overrides, zero-width marks). Tab is fine.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩﻿]/;
// A patch without "diff --git" lines, as plain `diff -u` prints it: each ---/+++ pair starts a file.
const PLAIN_START = /^--- (a\/.+|\/dev\/null)$/;
const PLAIN_NEXT = /^\+\+\+ (b\/.+|\/dev\/null)$/;
const isPlain = (lines) => PLAIN_START.test(lines[0] ?? '') && PLAIN_NEXT.test(lines[1] ?? '');
const startsPlainFile = (lines, i) => PLAIN_START.test(lines[i]) && PLAIN_NEXT.test(lines[i + 1] ?? '');

// The files a patch changes, or { error } naming the first line that breaks the rules.
export function parsePatch(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const plain = isPlain(lines);
  const files = [];
  let file = null;
  let inHunk = false;
  for (const [i, line] of lines.entries()) {
    const bad = (why) => ({ error: `line ${i + 1} ${why}: ${JSON.stringify(line.slice(0, 80))}` });
    if (line === MARKER) return bad('is the end marker the command uses');
    if (CONTROL.test(line)) return bad('has a control character in it');
    const gitStart = !plain && line.match(/^diff --git a\/(.+) b\/(.+)$/);
    if (gitStart || (plain && startsPlainFile(lines, i))) {
      let path = line.slice(6);
      if (gitStart) path = gitStart[2];
      let kind = '';
      if (line === '--- /dev/null') kind = 'new';
      file = { path, kind, adds: 0, dels: 0, lines: [] };
      files.push(file);
      inHunk = false;
    } else if (!file) {
      return bad('should start the patch with "diff --git a/… b/…", or with a "--- a/…" line and its "+++ b/…" line');
    } else if (HUNK.test(line)) {
      inHunk = true;
      file.lines.push(line);
    } else if (inHunk && /^[ +\-\\]/.test(line)) {
      if (line[0] === '+') file.adds++;
      if (line[0] === '-') file.dels++;
      file.lines.push(line);
    } else if (inHunk && line === '') {
      // An empty context line whose space was trimmed; git reads it the same way.
      file.lines.push(' ');
    } else if (!inHunk && FILE_HEADER.test(line)) {
      if (/^new file mode|^--- \/dev\/null/.test(line)) file.kind = 'new';
      if (/^deleted file mode|^\+\+\+ \/dev\/null/.test(line)) file.kind = 'deleted';
      if (line.startsWith('rename to ')) {
        file.kind = 'renamed';
        file.path = line.slice(10);
      }
      if (line.startsWith('+++ b/')) file.path = line.slice(6);
    } else {
      return bad("isn't part of a git patch");
    }
  }
  if (!files.length) return { error: 'there are no files in it' };
  return { files };
}

// A plain patch gets a "diff --git" line before each file, so git can tell where each file starts
// (--recount alone can't when there are several). /dev/null needs a mode line to mean new or deleted.
function withGitHeaders(text) {
  const lines = text.split('\n');
  if (!isPlain(lines)) return text;
  return lines.flatMap((line, i) => {
    if (!startsPlainFile(lines, i)) return [line];
    const next = lines[i + 1];
    let path = line.slice(6);
    let mode = [];
    if (line === '--- /dev/null') {
      path = next.slice(6);
      mode = ['new file mode 100644'];
    } else if (next === '+++ /dev/null') {
      mode = ['deleted file mode 100644'];
    }
    return [`diff --git a/${path} b/${path}`, ...mode, line];
  }).join('\n');
}

// What "Copy for terminal" puts on the clipboard.
export function patchCommand(text) {
  const patch = withGitHeaders(text).replace(/\n?$/, '\n');
  return `git apply --recount --stat --summary --apply <<'${MARKER}'\n${patch}${MARKER}`;
}

function counts(adds, dels) {
  const span = el('span', 'patch-counts');
  if (adds) span.append(el('span', 'add', `+${adds}`));
  if (adds && dels) span.append(' ');
  if (dels) span.append(el('span', 'del', `−${dels}`));
  return span;
}

// A ```diff block becomes a patch block ({ node }), stays a code block with a note saying why
// ({ note }), or isn't a diff block at all (null).
export function patchBlock(lang, text) {
  if (lang !== 'diff' && lang !== 'patch') return null;
  const parsed = parsePatch(text);
  if (parsed.error) return { note: el('div', 'patch-note', `Not a patch slop can apply: ${parsed.error}.`) };
  const { files } = parsed;

  const copy = el('button', 'patch-copy', 'Copy for terminal');
  copy.type = 'button';
  copy.title = 'Copies a git apply command. Paste it in your repo folder and press Enter.';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(patchCommand(text));
      copy.textContent = 'Copied';
    } catch {
      copy.textContent = 'Copy failed';
    }
    setTimeout(() => {
      copy.textContent = 'Copy for terminal';
    }, 1200);
  });
  let fileCount = `${files.length} files`;
  if (files.length === 1) fileCount = '1 file';
  const head = el('div', 'patch-head');
  const sum = (key) => files.reduce((n, f) => n + f[key], 0);
  head.append(el('b', '', 'Patch'), el('span', '', fileCount), counts(sum('adds'), sum('dels')), copy);

  const node = el('div', 'patch');
  node.append(head);
  // Each file opens into its diff; the first starts open.
  files.forEach((f, i) => {
    const file = el('details', 'patch-file');
    file.open = i === 0;
    const row = el('summary');
    row.append(el('span', 'patch-path', f.path));
    if (f.kind) row.append(el('span', `patch-tag ${f.kind}`, f.kind));
    row.append(counts(f.adds, f.dels));
    const diff = el('pre', 'patch-diff');
    for (const line of f.lines) {
      let kind = '';
      if (line.startsWith('@@')) kind = 'hunk';
      if (line[0] === '+') kind = 'add';
      if (line[0] === '-') kind = 'del';
      diff.append(el('span', kind, line), '\n');
    }
    file.append(row, diff);
    node.append(file);
  });
  node.append(el('div', 'patch-foot', 'Paste it in your repo folder and press Enter: git applies all of it or nothing.'));
  return { node };
}
