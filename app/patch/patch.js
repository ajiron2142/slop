import { el } from '../dom.js';

// Patches (optional add-on): when a folder or GitLab project is connected, the model is asked to
// answer change requests with one git patch in a ```diff block. A valid patch shows as a block to
// review (each file a row that opens into its diff, with the totals) and a "Copy for terminal"
// button. The copied text is one readable command: pasted in the repo folder, Enter applies the
// whole patch with git (all of it or nothing) and prints what changed. slop itself never writes.
//
// Rules, all fixed: a block is a patch only if every line is a line git patches are made of
// (file headers, @@ hunk headers, and lines starting with a space, + or -); anything else, a line
// that is exactly the end marker, or a control character (one a terminal could act on when the
// command is pasted), leaves it a plain code block with a note saying which line. A patch starts
// either with "diff --git" lines, as `git diff` prints them, or with a "--- " line straight followed
// by a "+++ " line, as plain `diff -u` does; in the second form each such pair starts a file. The
// command is always `git apply --recount --stat --summary --apply` with the patch between
// <<'END_OF_PATCH' and END_OF_PATCH, so the shell treats the patch as data and runs nothing in it.
//
// To remove it: delete app/patch/ and tests/suites/patch.mjs, and every line tagged "patch" (main.js,
// index.html, tests/run.mjs). The code-block slot in components/messages.js is core: 3D models use it too.

const MARKER = 'END_OF_PATCH';
const COPY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';

// For the system prompt. `roots` are the prefixes the model's paths start with in this chat (the
// folder's name, the GitLab project's path); a patch's paths start at the repo's root instead.
export const patchPrompt = (roots) =>
  'To change files, reply with one git patch in a ````diff block (four backticks, so a ``` line inside the patch ' +
  "can't end it), exactly as `git diff` prints it: for each file a " +
  '"diff --git a/… b/…" line, its --- and +++ lines, then @@ hunks. Write it against the files as you last read them, ' +
  `put every change in one patch, and give paths from the repo's root, without ${roots.map((r) => `"${r}/"`).join(' or ')}. ` +
  "You can't change files yourself. The app shows your patch as a card with a \"Copy for terminal\" button that copies " +
  'one command applying the whole patch, so never tell the user to save it, run git apply or any other command for it, ' +
  "and don't repeat the patch outside the block. After it, say in a line or two what it changes.";

const FILE_HEADER = /^(index [0-9a-f]+\.\.[0-9a-f]+( \d+)?|--- (a\/.+|\/dev\/null)|\+\+\+ (b\/.+|\/dev\/null)|(new|deleted) file mode \d+|old mode \d+|new mode \d+|(dis)?similarity index \d+%|rename (from|to) .+|copy (from|to) .+)$/;
const HUNK = /^@@ -\d+(,\d+)? \+\d+(,\d+)? @@/;

// Characters a terminal can act on when they're pasted (escape, Ctrl-C and the like) and ones that
// make text read differently from what it is (direction overrides, zero-width marks). Tab is fine.
const CONTROL = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/;
// The "---" line that starts a file in a patch without "diff --git" lines.
const PLAIN_START = /^--- (a\/.+|\/dev\/null)$/;
const PLAIN_NEXT = /^\+\+\+ (b\/.+|\/dev\/null)$/;

// The files a patch changes, or { error } naming the first line that breaks the rules.
function parsePatch(text) {
  const lines = text.replace(/\n$/, '').split('\n');
  const files = [];
  let file = null;
  let inHunk = false;
  // No "diff --git" lines: the second form.
  const plain = PLAIN_START.test(lines[0] ?? '') && PLAIN_NEXT.test(lines[1] ?? '');
  for (const [i, line] of lines.entries()) {
    const bad = (why) => ({ error: `line ${i + 1} ${why}: ${JSON.stringify(line.slice(0, 80))}` });
    if (line === MARKER) return bad('is the end marker the command uses');
    if (CONTROL.test(line)) return bad('has a control character in it');
    let start = null;
    if (!plain) {
      start = line.match(/^diff --git a\/(.+) b\/(.+)$/);
    }
    if (start || (plain && PLAIN_START.test(line) && PLAIN_NEXT.test(lines[i + 1] ?? ''))) {
      // In the second form the path is this line's, and the +++ line just after (read as a header) sets it again.
      let path;
      if (start) {
        path = start[2];
      } else {
        path = line.slice(6);
      }
      let kind = '';
      if (!start && line === '--- /dev/null') {
        kind = 'new';
      }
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
      if (/^rename to /.test(line)) {
        file.kind = 'renamed';
        file.path = line.slice(10);
      }
      if (line.startsWith('+++ b/')) file.path = line.slice(6);
    } else {
      return bad("isn't part of a git patch");
    }
  }
  if (files.length) {
    return { files };
  } else {
    return { error: 'there are no files in it' };
  }
}

// A patch in the second form gets a "diff --git" line before each file, by the same rule the
// parser uses, so git can tell where each file starts (--recount alone can't when there are several).
function withGitHeaders(text) {
  const lines = text.split('\n');
  if (!(PLAIN_START.test(lines[0] ?? '') && PLAIN_NEXT.test(lines[1] ?? ''))) return text;
  return lines.flatMap((line, i) => {
    if (!PLAIN_START.test(line) || !PLAIN_NEXT.test(lines[i + 1] ?? '')) return [line];
    const added = line === '--- /dev/null';
    const removed = lines[i + 1] === '+++ /dev/null';
    let path;
    if (added) {
      path = lines[i + 1].slice(6);
    } else {
      path = line.slice(6);
    }
    // git reads /dev/null as a new or deleted file only with its mode line; 100644 is a plain file's.
    let mode = [];
    if (added) {
      mode = ['new file mode 100644'];
    } else if (removed) {
      mode = ['deleted file mode 100644'];
    }
    return [`diff --git a/${path} b/${path}`, ...mode, line];
  }).join('\n');
}

// The text "Copy for terminal" puts on the clipboard.
function patchCommand(text) {
  const patch = withGitHeaders(text).replace(/\n?$/, '\n');
  return `git apply --recount --stat --summary --apply <<'${MARKER}'\n${patch}${MARKER}`;
}

function counts(prefix, adds, dels) {
  const span = el('span', 'patch-counts', prefix);
  if (adds) span.append(el('span', 'patch-add', `+${adds}`));
  if (adds && dels) span.append(' ');
  if (dels) span.append(el('span', 'patch-del', `−${dels}`));
  return span;
}

// For messages.js: a ```diff block becomes a patch block ({ node }), stays a code block with a note
// saying why ({ note }), or isn't a diff block at all (null).
export function patchBlock(lang, text) {
  if (lang !== 'diff' && lang !== 'patch') return null;
  const parsed = parsePatch(text);
  if (parsed.error) return { note: el('div', 'patch-note', `Not a patch slop can apply: ${parsed.error}.`) };
  const { files } = parsed;
  const adds = files.reduce((n, f) => n + f.adds, 0);
  const dels = files.reduce((n, f) => n + f.dels, 0);

  // Like a code block's Copy: the icon and a label.
  const copy = el('button', 'patch-copy');
  copy.type = 'button';
  copy.innerHTML = COPY_ICON;
  const label = el('span', '', 'Copy for terminal');
  copy.append(label);
  let which;
  if (files.length === 1) {
    which = 'this file';
  } else {
    which = `these ${files.length} files`;
  }
  copy.title = `Copies a git apply command for ${which}. Paste it in your repo folder and press Enter.`;
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(patchCommand(text));
      label.textContent = 'Copied';
    } catch {
      label.textContent = 'Copy failed';
    }
    setTimeout(() => { label.textContent = 'Copy for terminal'; }, 1200);
  });
  const head = el('div', 'patch-head');
  let plural = 's';
  if (files.length === 1) {
    plural = '';
  }
  head.append(
    el('b', '', 'Patch'),
    counts(`${files.length} file${plural} · `, adds, dels),
    el('span', 'patch-space'),
    copy,
  );

  const node = el('div', 'patch');

  // ---- file rows ----
  // Each opens into its diff; the first file starts open.
  const rows = files.map((f, i) => {
    const row = el('button', 'patch-row');
    row.type = 'button';
    const name = el('span', 'patch-path', f.path);
    if (f.kind) name.append(el('span', `patch-tag ${f.kind}`, f.kind));
    row.append(el('span', 'patch-tw'), name, counts('', f.adds, f.dels));
    const diff = el('pre', 'patch-diff');
    for (const line of f.lines) {
      let cls = '';
      if (line.startsWith('@@')) {
        cls = 'hunk';
      } else if (line[0] === '+') {
        cls = 'add';
      } else if (line[0] === '-') {
        cls = 'del';
      }
      diff.append(el('span', cls, line), '\n');
    }
    const wrap = el('div', 'patch-file');
    // Named: called on each click and once to set the first state.
    const show = (value) => {
      diff.hidden = !value;
      row.setAttribute('aria-expanded', String(value));
      if (value) {
        row.firstChild.textContent = '▾';
      } else {
        row.firstChild.textContent = '▸';
      }
    };
    row.addEventListener('click', () => show(diff.hidden));
    show(i === 0);
    wrap.append(row, diff);
    return wrap;
  });

  node.append(
    head,
    ...rows,
    el('div', 'patch-foot', 'Paste it in your repo folder and press Enter: git applies all of it or nothing, and lists what changed.'),
  );
  return { node };
}
