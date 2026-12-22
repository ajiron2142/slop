// GitLab, read-only. Each person connects their own GitLab in Settings with their own GitLab
// application (openid and read_api, not confidential, redirect URI this page's address), then
// connects one project to a chat from the + menu, picked from a list (or typed as "group/project@branch");
// clicking its chip picks another branch.
// That chat gets gitlab_list, gitlab_search, gitlab_read, and gitlab_api for the rest of the project's
// API (pipelines, jobs and their logs, merge requests…). Every request is a GET.
import { el } from '../dom.js';
import { createSignIn } from '../signin.js';
import { tool, str, RANGE, MAX_LINES, splitLines, readResult, headAndTail, globTest, timeLimit } from '../read.js';

const SCOPE = 'openid read_api';
// A token that can do anything else is refused.
const ALLOWED = ['openid', 'profile', 'email', 'read_user', 'read_api', 'read_repository'];
const MAX_FILES = 500;
// Lines per search, from at most MAX_PLACES places GitLab finds.
const MAX_MATCHES = 100;
const MAX_PLACES = 50;
const MAX_BYTES = 4 * 1024 * 1024;
// A long plain-text answer (a job log) comes back as its first LOG_HEAD lines and last LOG_TAIL.
const LOG_HEAD = 100;
const LOG_TAIL = 400;

const TOOLS = [
  tool('gitlab_list', 'List file paths in the connected GitLab project, or one of its folders, on the connected branch.', {
    path: str('Folder, starting with the project path like every path. Empty for the whole project.'),
    pattern: str('Only names matching this glob, e.g. "*.yaml".'),
  }),
  tool('gitlab_search', "Search the connected GitLab project's files for text. Returns matching lines with line " +
    'numbers, grouped by file.', {
    query: str('Plain text to find, as it is in the file; no patterns, and no filters like path:.'),
  }, ['query']),
  tool('gitlab_read', `Read a file from the connected GitLab project. Long files come back ${MAX_LINES} lines at a ` +
    'time; ask for the next part with start_line.', {
    path: str('File path, starting with the project path.'),
    ...RANGE,
  }, ['path']),
  tool('gitlab_api', 'A read-only GitLab API request (GET) for the connected project: anything under ' +
    '/projects/:id/, such as pipelines, jobs and their logs, merge requests, commits and issues. JSON comes back ' +
    `indented, ${MAX_LINES} lines at a time; a long plain-text answer like a job log comes back as its first ` +
    `${LOG_HEAD} and last ${LOG_TAIL} lines. Ask for any other part with start_line.`, {
    path: str('The API path after /projects/:id/, with any query, e.g. "pipelines?ref=main&per_page=5", ' +
      '"jobs/456/trace", "merge_requests?state=opened", "repository/compare?from=main&to=feat/x". Empty, or ' +
      'only a query, for the project itself.'),
    ...RANGE,
  }, ['path']),
];

export function createGitlab(ctx) {
  let signIn = null;
  const address = () => String(ctx.settings().gitlabUrl ?? '').trim().replace(/\/+$/, '');
  const clientId = () => String(ctx.settings().gitlabClientId ?? '').trim();
  const connected = () => Boolean(signIn?.signedIn());
  const projectOf = (chat) => {
    if (connected()) return chat.meta.gitlab ?? null;
    return null;
  };

  function setUp() {
    signIn = null;
    if (!address() || !clientId()) return;
    signIn = createSignIn({ name: 'gitlab', issuer: address(), clientId: clientId(), scope: SCOPE, allowed: ALLOWED });
  }

  // ---- reading GitLab: only ever GET ----

  async function get(path, signal) {
    for (let fresh = false; ; fresh = true) {
      const token = await signIn?.token({ force: fresh });
      if (!token) throw new Error('GitLab is not connected. Connect it again in Settings.');
      const res = await fetch(`${address()}/api/v4${path}`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: timeLimit(signal),
      });
      // One fresh token, then give up.
      if (res.status === 401 && !fresh) continue;
      if (res.ok) return res;
      let message = (await res.json().catch(() => ({}))).message ?? '';
      if (typeof message !== 'string') message = JSON.stringify(message);
      let detail = '';
      if (message) detail = `: ${message}`;
      throw new Error(`GitLab answered HTTP ${res.status}${detail}`);
    }
  }
  const getJson = async (path, signal) => (await get(path, signal)).json();

  // "group/project" or "group/project@branch": the project's id, path and branch (its default
  // branch unless one is given).
  async function findProject(typed) {
    const [path, branch] = typed.trim().replace(/^\/+|\/+$/g, '').split('@');
    const p = await getJson(`/projects/${encodeURIComponent(path)}`);
    const ref = branch || p.default_branch;
    if (!ref) throw new Error(`${p.path_with_namespace} has no branches yet`);
    // A typed branch must exist, so a typo shows now rather than on the first read.
    if (branch) await getJson(`/projects/${p.id}/repository/branches/${encodeURIComponent(branch)}`);
    return { id: p.id, path: p.path_with_namespace, ref };
  }

  // ---- picking a project and its branch ----

  // One dialog serves both lists. `load(query)` gives the names to show; `pick(name)` takes the one
  // clicked, or what's typed when Enter is pressed. Typing narrows the list.
  function choose(title, placeholder, load, pick) {
    const dialog = el('dialog', 'gitlab-pick');
    dialog.innerHTML = '<form method="dialog"><button class="icon close" aria-label="Close">×</button></form>';
    const box = el('input');
    box.type = 'search';
    box.placeholder = placeholder;
    box.setAttribute('aria-label', title);
    const list = el('div', 'menu');
    dialog.append(el('h2', '', title), box, list);
    const done = (name) => {
      dialog.close();
      pick(name);
    };
    // Named: on opening and on every keystroke. Only the newest search's answer is shown.
    let asked = 0;
    const show = async () => {
      const run = ++asked;
      const names = await load(box.value.trim()).catch(() => []);
      if (run !== asked) return;
      list.replaceChildren(...names.map((name) => {
        const row = el('button', 'item', name);
        row.type = 'button';
        row.addEventListener('click', () => done(name));
        return row;
      }));
      if (!names.length) list.append(el('p', 'note', 'Nothing matches.'));
    };
    box.addEventListener('input', show);
    box.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && box.value.trim()) done(box.value.trim());
    });
    dialog.addEventListener('close', () => dialog.remove());
    document.body.append(dialog);
    dialog.showModal();
    show();
  }

  // Your projects, most recently active first. "group/project@branch" searches by its project part.
  async function projectNames(query) {
    let search = '';
    if (query) search = `&search=${encodeURIComponent(query.split('@')[0])}`;
    const found = await getJson(`/projects?membership=true&simple=true&order_by=last_activity_at&per_page=20${search}`);
    return found.map((p) => p.path_with_namespace);
  }

  // A project's branches, most recently pushed first.
  async function branchNames(project, query) {
    let search = '';
    if (query) search = `&search=${encodeURIComponent(query)}`;
    const found = await getJson(`/projects/${project.id}/repository/branches?per_page=20&sort=updated_desc${search}`);
    return found.map((b) => b.name);
  }

  // Connects a picked or typed "group/project" or "group/project@branch" to the chat.
  async function connect(chat, typed) {
    try {
      chat.meta.gitlab = await findProject(typed);
      ctx.changed(chat);
    } catch (e) {
      ctx.notify(`Couldn't connect that project: ${e.message}`);
    }
  }

  // ---- the tools ----

  // A path from the model starts with the project path, which is then taken off.
  function inside(project, path) {
    const parts = String(path ?? '').split('/').filter((p) => p && p !== '.');
    if (parts.includes('..')) throw new Error('paths must stay inside the project');
    const top = project.path.split('/');
    if (top.some((p, i) => parts[i] !== p)) {
      throw new Error(`paths start with the project path, like "${project.path}/${parts.join('/') || '…'}"`);
    }
    return parts.slice(top.length).join('/');
  }
  const shown = (project, path) => [project.path, path].filter(Boolean).join('/');

  async function list(project, args, signal) {
    const path = inside(project, args.path || project.path);
    const test = globTest(args.pattern);
    let where = '';
    if (path) where = `&path=${encodeURIComponent(path)}`;
    // The whole tree in one answer, so nothing is missed. In pages, GitLab gives every folder first, and a
    // big project's files only start many pages in. Needs GitLab 15.3 or newer.
    const items = await getJson(`/projects/${project.id}/repository/tree?recursive=true&pagination=none` +
      `&ref=${encodeURIComponent(project.ref)}${where}`, signal);
    const files = items.filter((i) => i.type === 'blob').map((i) => shown(project, i.path)).filter(test);
    let result = files.slice(0, MAX_FILES).join('\n') || '(no files)';
    if (files.length > MAX_FILES) result += `\n…and ${files.length - MAX_FILES} more. Narrow it with path or pattern.`;
    return { label: `Listed ${shown(project, path)}`, result };
  }

  async function search(project, args, signal) {
    if (!args.query) throw new Error('no query given');
    // Basic search takes the query as plain text. A paid GitLab's own choice can read it as a pattern.
    const hits = await getJson(`/projects/${project.id}/search?scope=blobs&search_type=basic&per_page=${MAX_PLACES}` +
      `&ref=${encodeURIComponent(project.ref)}&search=${encodeURIComponent(args.query)}`, signal);
    const needle = String(args.query).toLowerCase();
    const out = [];
    let total = 0;
    for (const hit of hits) {
      const matching = splitLines(hit.data ?? '')
        .map((line, i) => [hit.startline + i, line])
        .filter(([, line]) => line.toLowerCase().includes(needle))
        .slice(0, MAX_MATCHES - total);
      if (!matching.length) continue;
      out.push(shown(project, hit.path), ...matching.map(([n, line]) => `  ${n}: ${line.trim().slice(0, 200)}`));
      total += matching.length;
    }
    let result = `No matches for "${args.query}".`;
    // GitLab also finds files by their name, and leaves words like path:src out of the text.
    if (hits.length) {
      result = `GitLab found ${hits.length} places for "${args.query}", but no line it gave has that exact text. ` +
        'There may still be some: search for other plain text.';
    }
    let capped = '';
    if (total >= MAX_MATCHES || hits.length >= MAX_PLACES) {
      capped = ' (stopped there, so there may be more; search for something narrower)';
    }
    if (out.length) result = `${total} matching lines${capped}\n${out.join('\n')}`;
    return { label: `Searched GitLab for "${args.query}"`, result };
  }

  async function read(project, args, signal) {
    const path = inside(project, args.path);
    if (!path) throw new Error('give a file path, not the project itself');
    const text = await (await get(`/projects/${project.id}/repository/files/${encodeURIComponent(path)}/raw` +
      `?ref=${encodeURIComponent(project.ref)}`, signal)).text();
    if (text.length > MAX_BYTES) throw new Error('file is larger than 4 MB');
    if (text.includes('\0')) throw new Error('not a text file');
    return readResult(text, args, `Read ${shown(project, path)}`);
  }

  async function api(project, args, signal) {
    const path = String(args.path ?? '');
    // Browsers also read "%2e%2e" as ".." and a backslash as "/", so neither can leave the project.
    const parts = path.split(/[?#]/)[0].split(/[/\\]/).map((x) => x.toLowerCase().replace(/%2e/g, '.'));
    if (/^[/\\]/.test(path) || path.includes('://') || parts.some((x) => x === '..' || x === '.')) {
      throw new Error('give the path after /projects/:id/, like "pipelines?ref=main", or nothing for the project');
    }
    // The project itself is /projects/:id, never /projects/:id/.
    let url = `/projects/${project.id}/${path}`;
    if (!path || path.startsWith('?')) url = `/projects/${project.id}${path}`;
    const res = await get(url, signal);
    let text = await res.text();
    if (text.length > MAX_BYTES) throw new Error('the answer is larger than 4 MB; ask for less (per_page, filters)');
    // JSON indented so it reads in lines; colour codes (as in job logs) taken out.
    const json = (res.headers.get('content-type') ?? '').includes('json');
    if (json) text = JSON.stringify(JSON.parse(text), null, 1);
    text = text.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r/g, '');
    const label = `Read GitLab ${path || 'project'}`;
    const lines = splitLines(text);
    const ranged = args.start_line != null || args.end_line != null;
    // A long log: its start and its end, where a failure usually is.
    if (!ranged && !json && lines.length > LOG_HEAD + LOG_TAIL) {
      return { label: `${label} (start and end)`, result: headAndTail(lines, LOG_HEAD, LOG_TAIL) };
    }
    return readResult(text, args, label);
  }

  // ---- Settings ----

  // Its Settings box, kept so it can redraw itself when it connects or disconnects.
  const box = el('div');

  function settings() {
    box.replaceChildren();
    if (connected()) {
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', () => {
        signIn.signOut();
        settings();
        ctx.changed();
      });
      let who = 'Connected';
      if (signIn.user()) who = `Connected as ${signIn.user()}`;
      box.append(el('p', '', `${who} to ${address()}. Read-only.`), out);
      return box;
    }
    // Key → its box. What's typed is saved when Connect is pressed, not before.
    const inputs = {};
    const field = (label, key, placeholder) => {
      const input = el('input');
      Object.assign(input, { value: ctx.settings()[key] ?? '', placeholder, spellcheck: false, id: `set-${key}` });
      inputs[key] = input;
      const wrap = el('label', '', label);
      wrap.append(input);
      return wrap;
    };
    const go = el('button', 'btn', 'Connect GitLab');
    go.type = 'button';
    const note = el('span', 'note');
    go.addEventListener('click', async () => {
      const changes = {};
      for (const [key, input] of Object.entries(inputs)) changes[key] = input.value.trim();
      // Awaited: the sign-in leaves this page, and the settings must be stored before it does.
      await ctx.saveSettings(changes);
      setUp();
      if (!signIn) {
        note.textContent = 'Give the GitLab address and the Application ID first.';
        return;
      }
      signIn.signIn().catch((e) => {
        note.textContent = `Couldn't connect: ${e.message}`;
      });
    });
    box.append(
      field('GitLab address', 'gitlabUrl', 'https://gitlab.example.com'),
      field('Application ID', 'gitlabClientId', 'from your GitLab application'),
      el('p', 'hint', `Make a GitLab application (User settings → Applications) with the scopes openid and ` +
        `read_api, Confidential unticked, and the redirect URI ${location.origin + location.pathname}`),
      go,
      note,
    );
    return box;
  }

  return {
    name: 'GitLab',
    defaults: {
      gitlabUrl: '',
      gitlabClientId: '',
    },

    async start() {
      setUp();
      return (await signIn?.finishSignIn()) ?? '';
    },

    settings,

    menu(chat) {
      if (!connected()) return [];
      return [{
        label: 'GitLab project…',
        run: () => choose('GitLab project', 'Search, or type group/project@branch', projectNames,
          (name) => connect(chat, name)),
      }];
    },

    chips(chat) {
      const project = projectOf(chat);
      if (!project) return [];
      return [{
        label: `${project.path} · ${project.ref}`,
        title: 'GitLab project, read-only. Click to change the branch.',
        open: () => choose('Branch', 'Search branches', (query) => branchNames(project, query),
          (name) => connect(chat, `${project.path}@${name}`)),
        remove() {
          delete chat.meta.gitlab;
          ctx.changed(chat);
        },
      }];
    },

    tools(chat) {
      if (projectOf(chat)) return TOOLS;
      return [];
    },

    prompt(chat) {
      const project = projectOf(chat);
      if (!project) return '';
      return `The user connected the GitLab project "${project.path}" (branch ${project.ref}) to this chat, ` +
        `read-only. Every path starts with "${project.path}/". To find something, use gitlab_search first, then ` +
        'gitlab_read with start_line/end_line around the matches instead of reading whole files. gitlab_api reads ' +
        "the rest of the project from GitLab's API (pipelines, jobs and their logs, merge requests, commits, " +
        'issues); an empty path is the project itself. When you mention something GitLab gave a web_url for, link ' +
        'to it.';
    },

    roots(chat) {
      const project = projectOf(chat);
      if (project) return [project.path];
      return [];
    },

    run(name, args, chat, signal) {
      const project = projectOf(chat);
      const tools = { gitlab_list: list, gitlab_search: search, gitlab_read: read, gitlab_api: api };
      return tools[name](project, args, signal);
    },
  };
}
