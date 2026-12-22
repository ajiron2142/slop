// GitLab, read-only (optional add-on). Each person connects their own GitLab in Settings, using their
// own GitLab app (the steps are shown right there), then connects one project to a chat. That chat
// gets five tools: list, search, outline and read files, and gitlab_api for the rest of the project's
// API (pipelines, jobs and their logs, merge requests, commits…), where the model finds its own way.
// Every request is a read (GET); nothing in here can change anything in GitLab.
//
// Rules, all fixed: the token must not grant more than the scopes in ALLOWED, or it's refused and
// never kept; file paths start with the project's path ("team/app/src/main.js"); gitlab_api paths
// are relative to the project ("pipelines?ref=main") and can't leave it; the branch is the
// project's default branch unless you pick another on the chip; GitLab gets 30 seconds per
// request, then the tool says it didn't answer; an outline is the lines whose first word is in
// OUTLINE_WORDS, whatever the language. Settings (address and Application ID) are stored with
// the other settings; the token lives in this tab only, like sign-in's.
//
// To remove it: delete app/gitlab/ and tests/suites/gitlab.mjs, and every line tagged "gitlab" (main.js,
// components/composer.js, index.html with its menu item and Settings slot, tests/run.mjs).

import { el } from '../dom.js';
import { createAuth } from '../oidc.js';
import { defaultNoteFor } from '../components/default-note.js'; // config defaults
import { globTest } from '../folder.js';
import {
  MAX_LINES,
  MAX_CHARS,
  splitLines,
  numberedRange,
  headAndTail,
} from '../lines.js';

const ALLOWED = ['openid', 'profile', 'email', 'read_user', 'read_api', 'read_repository'];
const SCOPE = 'openid read_api';
// Per listing.
const MAX_FILES = 500;
// Lines per search, from at most MAX_PLACES places GitLab finds.
const MAX_MATCHES = 100;
const MAX_PLACES = 50;
// Lines per outline.
const MAX_OUTLINE = 500;
const MAX_BYTES = 4 * 1024 * 1024;
// Seconds GitLab gets to answer one request.
const WAIT = 30;
// A long plain-text answer (a job log) comes back as its first LOG_HEAD lines and its last LOG_TAIL.
const LOG_HEAD = 100;
const LOG_TAIL = 400;

// Words that start a definition: `class`, `def`, `func`… and, as Java and C# methods have no word of
// their own, the ones that say who may use it (`public`, `private`…).
const OUTLINE_WORDS = [
  'abstract',
  'async',
  'class',
  'def',
  'enum',
  'export',
  'final',
  'fn',
  'fun',
  'func',
  'function',
  'impl',
  'interface',
  'internal',
  'module',
  'namespace',
  'override',
  'partial',
  'private',
  'protected',
  'pub',
  'public',
  'record',
  'sealed',
  'static',
  'struct',
  'trait',
  'type',
];
// The word, a space, then a name or a bracket, so `type = 3` and `module.exports` aren't in it.
const OUTLINE_LINE = new RegExp(`^\\s*(${OUTLINE_WORDS.join('|')})\\s+[\\w$({*@[]`);

// A file's definition lines with their line numbers, indented as in the file.
export function outline(lines) {
  const found = lines
    .map((line, i) => [i + 1, line.trimEnd()])
    .filter(([, line]) => OUTLINE_LINE.test(line));
  if (!found.length) {
    return `No definition lines in this file (${lines.length} lines). Read the part you need with gitlab_read.`;
  }
  let note = `(${found.length} definition lines; the file has ${lines.length} lines)`;
  if (found.length > MAX_OUTLINE) {
    note = `(the first ${MAX_OUTLINE} of ${found.length} definition lines; the file has ${lines.length} lines)`;
  }
  const body = found.slice(0, MAX_OUTLINE).map(([n, line]) => `${n}\t${line.slice(0, 200)}\n`);
  return body.join('') + note;
}

// How long ago, in the largest whole unit: "now", "5m", "3h", "2d", "3w", "4mo", "2y". Unknown: "".
export function ago(date, now = Date.now()) {
  const s = (now - Date.parse(date)) / 1000;
  if (!(s >= 0)) return '';
  const units = [
    ['y', 31_536_000],
    ['mo', 2_592_000],
    ['w', 604_800],
    ['d', 86_400],
    ['h', 3600],
    ['m', 60],
  ];
  for (const [unit, size] of units) {
    if (s >= size) return `${Math.floor(s / size)}${unit}`;
  }
  return 'now';
}

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const tool = (name, description, properties, required = []) => ({
  type: 'function',
  function: {
    name,
    description,
    parameters: { type: 'object', properties, required },
  },
});

export const GITLAB_TOOLS = [
  tool(
    'gitlab_list',
    'List file paths in the connected GitLab project, or in one of its folders, on the connected branch.',
    {
      path: str('Folder, starting with the project path like every path. Empty for the whole project.'),
      pattern: str('Only names matching this glob, e.g. "*.yaml".'),
    },
  ),
  tool(
    'gitlab_search',
    "Search the connected GitLab project's files for text. Returns matching lines with line numbers, grouped by file.",
    {
      query: str('Text to find.'),
    },
    ['query'],
  ),
  tool(
    'gitlab_outline',
    "Show what's in a source file from the connected GitLab project, and where: only the lines that start with a definition word (class, def, func, function, public, private, export and the like), with line numbers.",
    {
      path: str('File path, starting with the project path.'),
    },
    ['path'],
  ),
  tool(
    'gitlab_read',
    `Read a file from the connected GitLab project. Long files come back ${MAX_LINES} lines at a time; ask for the next part with start_line.`,
    {
      path: str('File path, starting with the project path.'),
      start_line: int('First line to read (from 1).'),
      end_line: int('Last line to read.'),
    },
    ['path'],
  ),
  tool(
    'gitlab_api',
    `A read-only GitLab API request (GET) for the connected project: anything GitLab's REST API has under /projects/:id/, such as pipelines, jobs and their logs, merge requests, commits and issues. JSON comes back indented; long JSON comes back ${MAX_LINES} lines at a time, and a long plain-text answer like a job log comes back as its first ${LOG_HEAD} and last ${LOG_TAIL} lines. The note says how many lines there are, so ask for any other part with start_line.`,
    {
      path: str('The API path after /projects/:id/, with any query, e.g. "pipelines?ref=main&per_page=5", "pipelines/123/jobs", "jobs/456/trace", "merge_requests?state=opened", "repository/compare?from=main&to=feat/x" (what changed between two branches). Empty, or only a query like "?statistics=true", for the project itself (created_at, last_activity_at, default_branch, …).'),
      start_line: int('First line to read (from 1).'),
      end_line: int('Last line to read.'),
    },
    ['path'],
  ),
];

export const isGitlabTool = (name) => name.startsWith('gitlab_');

export const gitlabPrompt = (project) =>
  `The user connected the GitLab project "${project.path}" (branch ${project.ref}) to this chat, read-only. ` +
  `Every path starts with "${project.path}/". To find something, use gitlab_search first, then gitlab_read with ` +
  'start_line/end_line around the matches instead of reading whole files. ' +
  "To see what's in a long file, use gitlab_outline, then read the part you need the same way. " +
  'gitlab_api reads the rest of the project from GitLab\'s API (pipelines, jobs and their logs, merge requests, commits, issues); an empty path is the project itself. ' +
  'When you mention something GitLab gave a web_url for, link to it with that URL.';

export function createGitlab({ box, menuItem, chat, getSettings, saveSettings, onChange }) {
  let auth = null;
  let user = '';
  // The address last checked, and whether it's a GitLab: { url, ok } (ok is a promise).
  let found = null;

  const address = () => String(getSettings().gitlabUrl ?? '').trim().replace(/\/+$/, '');
  const clientId = () => String(getSettings().gitlabClientId ?? '').trim();

  function makeAuth() {
    if (address() && clientId()) {
      auth = createAuth(
        { issuer: address(), clientId: clientId(), scope: SCOPE },
        { name: 'gitlab', allowedScopes: ALLOWED },
      );
    } else {
      auth = null;
    }
    return auth;
  }

  // ---- reading GitLab: only ever GET ----

  // Each request (with its body) gets WAIT seconds; Stop (`signal`) ends it at once.
  async function get(path, { text = false, raw = false, signal } = {}) {
    for (let force = false; ; force = true) {
      const token = await auth?.getToken({ force });
      if (!token) throw new Error('GitLab is not connected. Connect it again in Settings.');
      // WAIT seconds, or sooner if Stop is pressed.
      const signals = [AbortSignal.timeout(WAIT * 1000), signal].filter(Boolean);
      const limit = AbortSignal.any(signals);
      const res = await fetch(`${address()}/api/v4${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: limit,
      });
      // One fresh token, then give up.
      if (res.status === 401 && !force) continue;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        let detail = '';
        if (body.message) {
          if (typeof body.message === 'string') {
            detail = `: ${body.message}`;
          } else {
            detail = `: ${JSON.stringify(body.message)}`;
          }
        }
        throw new Error(`GitLab answered HTTP ${res.status}${detail}`);
      }
      if (raw) return res;
      if (text) return res.text();
      return res.json();
    }
  }

  // ---- Settings ----

  // Each address keeps its own answer, so a slow answer for an earlier address can't land on a later one.
  function check(url) {
    if (found?.url === url) return found.ok;
    const ok = (async () => {
      try {
        const res = await fetch(`${url}/.well-known/openid-configuration`);
        let info = null;
        if (res.ok) info = await res.json();
        return String(info?.issuer ?? '').replace(/\/+$/, '') === url;
      } catch {
        return false;
      }
    })();
    found = { url, ok };
    return ok;
  }

  function copyRow(label, value) {
    const copy = el('button', 'btn gitlab-copy', 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(value);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Select it';
      }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
    });
    return [el('span', 'k', label), el('span', 'v', value), copy];
  }

  function steps(url) {
    const list = el('ol', 'gitlab-steps');
    const open = el('a', 'btn primary', 'Open GitLab applications');
    open.href = `${url}/-/user_settings/applications`;
    open.target = '_blank';
    open.rel = 'noopener';
    const values = el('div', 'gitlab-values');
    values.append(
      ...copyRow('Name', 'slop'),
      ...copyRow('Redirect URI', location.origin + location.pathname),
    );
    const ticks = el('div', 'gitlab-ticks');
    ticks.append(
      el('span', 'tick', 'openid'),
      el('span', 'tick', 'read_api'),
      el('span', 'tick no', 'Confidential'),
    );
    const item = (...parts) => {
      const li = el('li');
      const d = el('div');
      d.append(...parts);
      li.append(d);
      return li;
    };
    list.append(
      item('Open your GitLab\'s applications page', open),
      item(
        'Add a new application with these values',
        values,
        el('span', '', 'Tick only these, and untick Confidential:'),
        ticks,
      ),
      item('Save, then copy the Application ID it shows into the box below.'),
    );
    return list;
  }

  function draw(message = '') {
    if (!box) return;
    const urlInput = el('input');
    Object.assign(urlInput, {
      id: 'gitlab-url',
      type: 'url',
      placeholder: 'https://gitlab.example.com',
      value: getSettings().gitlabUrl ?? '',
      spellcheck: false,
      autocomplete: 'off',
    });
    const urlLabel = el('label', '', 'GitLab address');
    const status = el('span', 'gitlab-found');
    urlLabel.append(urlInput, status);
    if (!auth?.signedIn()) urlLabel.append(defaultNoteFor(urlInput, 'gitlabUrl').node); // config defaults
    const nodes = [urlLabel];

    // ---- connected: who, and Disconnect ----
    if (auth?.signedIn()) {
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', disconnect);
      const who = el('div', 'gitlab-who');
      let whoText;
      if (user) {
        whoText = `Connected as ${user}`;
      } else {
        whoText = 'Connected';
      }
      who.append(el('span', '', whoText), el('small', '', auth.scopes() || SCOPE));
      const row = el('div', 'gitlab-row');
      row.append(who, out);
      nodes.push(row);
      urlInput.disabled = true;
    } else {
      // ---- not connected: the steps, the Application ID and Connect ----
      const idInput = el('input');
      Object.assign(idInput, {
        id: 'gitlab-client-id',
        placeholder: 'paste it here after step 3',
        value: getSettings().gitlabClientId ?? '',
        spellcheck: false,
        autocomplete: 'off',
      });
      const idLabel = el('label', '', "Your app's Application ID");
      idLabel.append(idInput, defaultNoteFor(idInput, 'gitlabClientId').node); // config defaults
      const go = el('button', 'btn primary', 'Connect GitLab');
      go.type = 'button';
      const note = el('span', 'gitlab-note', message);
      const row = el('div', 'gitlab-row');
      row.append(go, note);
      const stepsSlot = el('div');
      nodes.push(stepsSlot, idLabel, row);

      // The steps, the Application ID box and Connect appear together, once the address answers as a
      // GitLab: "after step 3" then always has its steps above it. A message (a failed connect) still shows.
      const show = (ok) => {
        idLabel.hidden = !ok;
        row.hidden = !ok && !note.textContent;
      };
      // Named: runs on every keystroke in the address box, and once below to start.
      const refresh = async () => {
        const url = urlInput.value.trim().replace(/\/+$/, '');
        stepsSlot.replaceChildren();
        status.textContent = '';
        show(false);
        go.disabled = !url || !idInput.value.trim();
        if (!/^https?:\/\/\S+$/.test(url)) return;
        const ok = await check(url);
        // Typed on meanwhile.
        if (urlInput.value.trim().replace(/\/+$/, '') !== url) return;
        if (ok) {
          status.textContent = 'GitLab found';
          status.className = 'gitlab-found ok';
          stepsSlot.replaceChildren(steps(url));
        } else {
          status.textContent = 'No GitLab sign-in at this address';
          status.className = 'gitlab-found bad';
        }
        show(ok);
      };
      // Typing checks the address; leaving the box only saves it, so tapping into the Application ID box
      // never hides that box mid-tap.
      urlInput.addEventListener('change', () => saveSettings({ gitlabUrl: urlInput.value.trim() }));
      urlInput.addEventListener('input', refresh);
      idInput.addEventListener('input', () => { go.disabled = !urlInput.value.trim() || !idInput.value.trim(); });
      idInput.addEventListener('change', () => saveSettings({ gitlabClientId: idInput.value.trim() }));
      go.addEventListener('click', async () => {
        await saveSettings({ gitlabUrl: urlInput.value.trim(), gitlabClientId: idInput.value.trim() });
        try {
          await makeAuth().signIn();
        } catch (e) {
          note.textContent = `Couldn't connect: ${e.message}`;
        }
      });
      refresh();
    }
    box.replaceChildren(...nodes);
  }

  // Named: the Disconnect button and main.js (through the returned object) both call it.
  function disconnect() {
    auth?.signOut();
    user = '';
    if (menuItem) menuItem.hidden = true;
    draw();
    onChange();
  }

  async function whoAmI() {
    try {
      user = (await get('/user')).username ?? '';
    } catch {
      user = '';
    }
  }

  // ---- picking a project for a chat, and its branch ----

  // A searchable list in a dialog: `load(query)` gives the items, `row(item)` its [name, note, disabled], and
  // picking one closes the dialog with it (Esc or a click outside closes it with null). With `chip`, the
  // list grows up out of that chip: a copy of it is the dialog's bottom edge, right where it was.
  function choose({ className, placeholder, load, row, chip: from = null }) {
    return new Promise((resolve) => {
      const dialog = el('dialog', `gitlab-picker ${className}`);
      const q = el('input');
      Object.assign(q, { placeholder, spellcheck: false, autocomplete: 'off' });
      const list = el('div', 'gitlab-projects');
      dialog.append(q, list);
      let timer = 0;
      let asked = 0;

      // Every way of closing the dialog ends here: picking a row, Esc, a click outside, the chip.
      const done = (item) => {
        dialog.close();
        dialog.remove();
        resolve(item);
      };
      // Named: runs after typing settles, and once below to fill the list.
      const show = async () => {
        const n = ++asked;
        let items = [];
        try {
          items = await load(q.value.trim());
        } catch (e) {
          if (n === asked) list.replaceChildren(el('div', 'gitlab-note', e.message));
          return;
        }
        if (n !== asked) return;
        if (!items.length) {
          list.replaceChildren(el('div', 'gitlab-note', 'Nothing matches.'));
          return;
        }
        list.replaceChildren(...items.map((item) => {
          const [name, note, off = false, chosen = false] = row(item);
          // chosen: a tinted row, semibold (base.css)
          let buttonClass = 'gitlab-project';
          if (chosen) buttonClass = 'gitlab-project chosen';
          const button = el('button', buttonClass);
          button.type = 'button';
          button.disabled = off;
          let parts;
          if (typeof name === 'string') {
            parts = [el('span', '', name)];
          } else {
            parts = [...name];
          }
          if (note) parts.push(note);
          button.append(...parts);
          button.addEventListener('click', () => done(item));
          return button;
        }));
      };
      q.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(show, 250);
      });
      dialog.addEventListener('cancel', () => done(null));
      // A click on the dialog itself, not on anything in it, is a click outside it.
      dialog.addEventListener('click', (e) => { if (e.target === dialog) done(null); });
      // Inside the chat, so it has the chat's theme.
      chat.append(dialog);

      // ---- grown out of the chip ----
      if (from) {
        const head = from.cloneNode(true);
        head.querySelector('.tray-remove')?.remove();
        const caret = head.querySelector('.gitlab-caret');
        if (caret) caret.textContent = '▴';
        head.classList.add('gitlab-head-chip');
        head.addEventListener('click', () => done(null));
        dialog.append(head);
        const r = from.getBoundingClientRect();
        Object.assign(dialog.style, {
          left: `${r.left}px`,
          bottom: `${innerHeight - r.bottom}px`,
          minWidth: `${r.width}px`,
        });
      }
      dialog.showModal();
      q.focus();
      show();
    });
  }

  // Picking a project connects it straight away, on its default branch.
  async function pick() {
    const p = await choose({
      className: 'projects',
      placeholder: 'Search your projects',
      load: (query) => {
        let search = '';
        if (query) search = `&search=${encodeURIComponent(query)}`;
        return get(`/projects?membership=true&simple=true&order_by=last_activity_at&per_page=20${search}`);
      },
      // The project's name, and its group underneath: "route-service" over "platform/backend".
      row: (p) => {
        const at = p.path_with_namespace.lastIndexOf('/');
        let group = p.path_with_namespace.slice(0, at);
        if (!p.default_branch) group += ' · no branches yet';
        return [
          [
            el('span', 'gitlab-project-name', p.path_with_namespace.slice(at + 1)),
            el('span', 'gitlab-project-group', group),
          ],
          null,
          !p.default_branch,
        ];
      },
    });
    if (!p) return null;
    return { id: p.id, path: p.path_with_namespace, ref: p.default_branch };
  }

  // The branch list, grown out of the chip: the default branch first, then the most recently pushed,
  // each with how long ago its last commit was. The one in use is marked like any choice: a tinted row, semibold.
  async function pickBranch(project, chipEl) {
    const b = await choose({
      className: 'branches',
      placeholder: 'Find a branch',
      chip: chipEl,
      load: async (query) => {
        let search = '';
        if (query) search = `&search=${encodeURIComponent(query)}`;
        const all = await get(`/projects/${project.id}/repository/branches?per_page=20&sort=updated_desc${search}`);
        return [...all.filter((x) => x.default), ...all.filter((x) => !x.default)];
      },
      row: (b) => {
        // The row's name, semibold when it's the branch in use.
        const name = el('span', 'gitlab-branch-name mark', b.name);
        if (b.default) name.append(el('small', '', 'default'));
        return [
          [name],
          el('small', 'gitlab-ago', ago(b.commit?.committed_date)),
          false,
          b.name === project.ref,
        ];
      },
    });
    if (!b) return null;
    return { ...project, ref: b.name };
  }

  // ---- the tools ----

  // A path from the model: it must start with the project path, which is then removed.
  function inside(project, path) {
    const parts = String(path ?? '').split('/').filter((p) => p && p !== '.');
    if (parts.includes('..')) throw new Error('paths must stay inside the project');
    const top = project.path.split('/');
    if (top.some((p, i) => parts[i] !== p)) {
      throw new Error(`paths start with the project path, like "${project.path}/${parts.join('/') || '…'}"`);
    }
    return parts.slice(top.length).join('/');
  }
  const shown = (project, path) => {
    if (path) return `${project.path}/${path}`;
    return project.path;
  };

  // A text file from the project, by the path the model gave, as { path, text }.
  async function readFile(project, given, signal) {
    const path = inside(project, given);
    if (!path) throw new Error('give a file path, not the project itself');
    const text = await get(
      `/projects/${project.id}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(project.ref)}`,
      { text: true, signal },
    );
    if (text.length > MAX_BYTES) throw new Error('file is larger than 4 MB');
    if (text.includes('\0')) throw new Error('not a text file');
    return { path, text };
  }

  async function run(project, name, argsJson, signal) {
    let args = {};
    try {
      args = JSON.parse(argsJson || '{}');
      const p = `/projects/${project.id}`;
      const ref = encodeURIComponent(project.ref);

      // ---- gitlab_list ----
      if (name === 'gitlab_list') {
        let path = '';
        if (args.path) path = inside(project, args.path);
        const test = globTest(args.pattern);
        const files = [];
        let inPath = '';
        if (path) inPath = `&path=${encodeURIComponent(path)}`;
        for (let page = 1; page <= 5 && files.length < MAX_FILES; page++) {
          const items = await get(
            `${p}/repository/tree?recursive=true&per_page=100&page=${page}&ref=${ref}${inPath}`,
            { signal },
          );
          files.push(...items
            .filter((i) => i.type === 'blob')
            .map((i) => shown(project, i.path))
            .filter(test));
          if (items.length < 100) break;
        }
        let result;
        if (files.length) {
          result = files.slice(0, MAX_FILES).join('\n');
          if (files.length >= MAX_FILES) result += '\n…and maybe more. Narrow it with path or pattern.';
        } else if (args.pattern) {
          result = `No files match ${args.pattern}.`;
        } else {
          result = '(no files)';
        }
        return { label: `Listed ${shown(project, path)}`, result };
      }

      // ---- gitlab_search ----
      if (name === 'gitlab_search') {
        if (!args.query) throw new Error('no query given');
        const hits = await get(
          `${p}/search?scope=blobs&ref=${ref}&search=${encodeURIComponent(args.query)}&per_page=${MAX_PLACES}`,
          { signal },
        );
        const needle = String(args.query).toLowerCase();
        const out = [];
        let total = 0;
        for (const hit of hits) {
          const lines = splitLines(hit.data ?? '');
          const matching = lines
            .map((l, i) => [hit.startline + i, l])
            .filter(([, l]) => l.toLowerCase().includes(needle));
          if (!matching.length || total >= MAX_MATCHES) continue;
          out.push(
            shown(project, hit.path),
            ...matching.slice(0, MAX_MATCHES - total).map(([n, l]) => `  ${n}: ${l.trim().slice(0, 200)}`),
          );
          total += Math.min(matching.length, MAX_MATCHES - total);
        }
        let result;
        if (out.length) {
          let capped = '';
          if (total >= MAX_MATCHES || hits.length >= MAX_PLACES) {
            capped = ' (stopped there, so there may be more; search for something narrower)';
          }
          result = `${total} matching lines${capped}\n${out.join('\n')}`;
        } else {
          result = `No matches for "${args.query}".`;
        }
        return { label: `Searched GitLab for "${args.query}"`, result };
      }

      // ---- gitlab_outline ----
      if (name === 'gitlab_outline') {
        const { path, text } = await readFile(project, args.path, signal);
        return { label: `Outlined ${shown(project, path)}`, result: outline(splitLines(text)) };
      }

      // ---- gitlab_read ----
      if (name === 'gitlab_read') {
        const { path, text } = await readFile(project, args.path, signal);
        const lines = splitLines(text);
        const ranged = args.start_line != null || args.end_line != null;
        if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) {
          return { label: `Read ${shown(project, path)}`, result: text || '(empty file)' };
        }
        const { from, last, text: result } = numberedRange(lines, args.start_line, args.end_line);
        let label = `Read ${shown(project, path)}`;
        if (ranged) label += `:${from}–${last}`;
        return { label, result };
      }

      // ---- gitlab_api ----
      if (name === 'gitlab_api') {
        const path = String(args.path ?? '');
        // Browsers also read "%2e%2e" as ".." and a backslash as "/", so neither can leave the project.
        const parts = path
          .split(/[?#]/)[0]
          .split(/[/\\]/)
          .map((x) => x.toLowerCase().replace(/%2e/g, '.'));
        if (/^[/\\]/.test(path) || path.includes('://') || parts.some((x) => x === '..' || x === '.')) {
          throw new Error('give the path after /projects/:id/, like "pipelines?ref=main", or nothing for the project itself');
        }
        // Empty or a bare query is the project itself: /projects/:id, never /projects/:id/ (GitLab has nothing there).
        let url;
        if (!path || path.startsWith('?')) {
          url = `${p}${path}`;
        } else {
          url = `${p}/${path}`;
        }
        const res = await get(url, { raw: true, signal });
        let text = await res.text();
        if (text.length > MAX_BYTES) {
          throw new Error('the answer is larger than 4 MB; ask for less (per_page, filters)');
        }
        // JSON indented so it reads in lines; colour codes (as in job logs) removed.
        const json = (res.headers.get('content-type') ?? '').includes('json');
        if (json) text = JSON.stringify(JSON.parse(text), null, 1);
        text = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
        const lines = splitLines(text);
        const ranged = args.start_line != null || args.end_line != null;
        if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) {
          return { label: `Read GitLab ${path || 'project'}`, result: text || '(empty)' };
        }
        // A long plain-text answer, like a job log: its start and its end, where a failure usually is.
        if (!ranged && !json && lines.length > LOG_HEAD + LOG_TAIL) {
          return {
            label: `Read GitLab ${path || 'project'} (start and end)`,
            result: headAndTail(lines, LOG_HEAD, LOG_TAIL),
          };
        }
        const { from, last, text: result } = numberedRange(lines, args.start_line, args.end_line);
        let label = `Read GitLab ${path || 'project'}`;
        if (ranged) label += `:${from}–${last}`;
        return { label, result };
      }
      throw new Error(`unknown tool ${name}`);
    } catch (e) {
      // The user pressed Stop: pass it on.
      if (e.name === 'AbortError') throw e;
      if (e.name === 'TimeoutError') e = new Error(`GitLab didn't answer within ${WAIT} seconds`);
      return { label: `Couldn't ${name.replace('gitlab_', '')} in GitLab`, result: `Error: ${e.message}` };
    }
  }

  return {
    connected: () => Boolean(auth?.signedIn()),
    // At start: set up from Settings, finish a connect that's coming back from GitLab, learn who you are.
    async start() {
      makeAuth();
      let message = '';
      if (auth) message = await auth.handleCallback();
      if (menuItem) menuItem.hidden = !auth?.signedIn();
      draw(message);
      // "Connected as …" fills in when GitLab answers.
      if (auth?.signedIn()) whoAmI().then(() => draw(message));
      return message;
    },
    draw: (message) => {
      if (menuItem) menuItem.hidden = !auth?.signedIn();
      draw(message);
    },
    disconnect,
    pick,
    pickBranch,
    run,
  };
}
