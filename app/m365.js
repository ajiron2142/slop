// Microsoft 365, read-only (optional add-on). Each person connects their own Microsoft 365 account in
// Settings, with an app registration their IT team makes (what to ask for is shown right there), then
// turns it on per chat from the + menu. That chat gets two tools: m365_search (Microsoft Search with a
// KQL query, over mail, Teams chats and channel messages, and OneDrive and SharePoint files) and
// m365_read (one email, Teams conversation or file in full, cleaned by m365-text.js so it costs few tokens).
//
// Rules, all fixed: sign-in asks only for the read permissions in SCOPE, and a token that grants
// anything not in ALLOWED is refused and never kept; every request is a GET, except the POST that
// Microsoft Search takes its query in; Microsoft gets 30 seconds per request; a "slow down" answer
// (429, 503, 504) is waited out once, for as long as it asks up to 10 seconds, and is an error after
// that; ids between the tools are "mail/…", "chat/…/…", "channel/…/…/…" or "file/…/…", each part
// URL-encoded, and anything else is refused. Nothing is kept but the settings (tenant and client ID,
// stored with the other settings) and the token, which lives in this tab only, like sign-in's.
//
// To remove it: delete this file, app/m365-text.js, styles/components/m365.css and tests/suites/m365.mjs,
// their lines in index.html and tests/run.mjs (including the "m365" menu item and the Settings slot),
// the fake Microsoft in tests/servers.mjs, and the lines marked "m365" in main.js and composer.js.

import { el } from './dom.js';
import { createAuth } from './oidc.js';
import { MAX_LINES, MAX_CHARS, splitLines, numberedRange } from './lines.js';
import { cleanMail, teamsText, snippet, htmlToText, officeText, OFFICE } from './m365-text.js';

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
export const PERMISSIONS = ['Mail.Read', 'Chat.Read', 'ChannelMessage.Read.All', 'Files.Read.All', 'Sites.Read.All'];
const SCOPE = ['openid', 'profile', 'offline_access', ...PERMISSIONS].join(' ');
const ALLOWED = ['openid', 'profile', 'email', 'offline_access', 'User.Read', ...PERMISSIONS];
const WAIT = 30; // seconds Microsoft gets to answer one request
const BUSY_WAIT = 10; // the longest "slow down" that's waited out
const MAX_BYTES = 20 * 1024 * 1024; // a file to read
const PAGE = 10; // results per kind, unless the model asks for another number
const MAX_PAGE = 25; // Microsoft's limit for mail
const CHAT_BEFORE = 25; // a chat message is read with the messages before it, up to this many
const KINDS = { mail: 'message', chats: 'chatMessage', files: 'driveItem' };
const TEXT_FILE = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|xml|html?|log|ini|conf|toml|sql|ps1|sh|py|js|ts|cs|java|go)$/i;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const tool = (name, description, properties, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

export const M365_TOOLS = [
  tool('m365_search', "Search the user's Microsoft 365, read-only: mail, Teams chats and channel messages, OneDrive and SharePoint files. " +
    'The query is KQL (Microsoft Search): words, "exact phrases", AND/OR/NOT, and properties such as from:dana, to:, subject:budget, ' +
    'hasattachment:true, received>=2026-11-01 (mail); filename:, filetype:docx, author:, lastmodifiedtime>=2026-11-01 (files). ' +
    'Returns, for each kind, a short list: an id in brackets, when, who, the subject or file name, and a snippet. Read one in full with m365_read.', {
    query: str('KQL query.'),
    kinds: { type: 'array', items: { type: 'string', enum: Object.keys(KINDS) }, description: 'Which kinds to search; all three if left out.' },
    size: int(`Results per kind (1–${MAX_PAGE}, default ${PAGE}).`),
    from: int('Skip this many results per kind, for the next page (default 0).'),
  }, ['query']),
  tool('m365_read', `Read one item from m365_search in full, by its id: an email (only its own new text unless full is true; quoted earlier messages and the signature are left out), a Teams chat message with up to ${CHAT_BEFORE} messages before it, a channel message with its whole thread, or a file's text (Word, PowerPoint, Excel and text files). Long text comes back ${MAX_LINES} lines at a time; ask for the next part with start_line.`, {
    id: str('The id from m365_search, like "mail/AAMk…".'),
    full: { type: 'boolean', description: 'For an email: the whole body, quoted earlier messages and signature included.' },
    start_line: int('First line to read (from 1).'),
    end_line: int('Last line to read.'),
  }, ['id']),
];

export const isM365Tool = (name) => name.startsWith('m365_');

export const m365Prompt = (user) =>
  `The user connected their Microsoft 365 account${user ? ` (${user})` : ''} to this chat, read-only: mail, Teams chats and channel messages, OneDrive and SharePoint files. ` +
  'Use m365_search to find things, then m365_read with an id from its results to read one in full. Nothing in Microsoft 365 can be sent or changed from here. ' +
  'When you mention an item that came with a link, link to it.';

// "2026-12-01 14:03 UTC" from an ISO time; '' when there's none.
const when = (iso) => (iso && !Number.isNaN(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '');
const person = (e) => (e?.name && e?.address ? `${e.name} <${e.address}>` : e?.name || e?.address || '');
const ids = (...parts) => parts.map(encodeURIComponent).join('/');

export function createM365({ box, menuItem, getSettings, saveSettings, onChange }) {
  let auth = null;

  const tenant = () => String(getSettings().m365Tenant ?? '').trim();
  const clientId = () => String(getSettings().m365ClientId ?? '').trim();
  const valid = (t, c) => (GUID.test(t) || DOMAIN.test(t)) && GUID.test(c);

  function makeAuth() {
    auth = valid(tenant(), clientId())
      ? createAuth({ issuer: `${LOGIN}/${tenant()}/v2.0`, clientId: clientId(), scope: SCOPE }, { name: 'm365', allowedScopes: ALLOWED })
      : null;
    return auth;
  }

  // ---- reading Microsoft 365 ----

  // One request to Microsoft Graph, as JSON. Only the search query is a POST; everything else is a GET.
  async function graph(path, { signal, body } = {}) {
    const post = path === '/search/query';
    for (let fresh = false, waited = false; ;) {
      const token = await auth?.getToken({ force: fresh });
      if (!token) throw new Error('Microsoft 365 is not connected. Connect it again in Settings.');
      const limit = AbortSignal.any([AbortSignal.timeout(WAIT * 1000), ...(signal ? [signal] : [])]);
      const res = await fetch(`${GRAPH}${path}`, {
        method: post ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${token}`, ...(post && { 'Content-Type': 'application/json' }) },
        ...(post && { body: JSON.stringify(body) }),
        signal: limit,
      });
      if (res.status === 401 && !fresh) { fresh = true; continue; } // one fresh token, then give up
      if ([429, 503, 504].includes(res.status)) {
        const after = Number(res.headers.get('Retry-After') ?? 2);
        if (!waited && after <= BUSY_WAIT) { waited = true; await pause(after * 1000, signal); continue; }
        throw new Error(`Microsoft 365 is busy (HTTP ${res.status}). Try again in ${after > BUSY_WAIT ? `${Math.ceil(after)} seconds` : 'a minute'}.`);
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))).error ?? {};
        const why = err.message ? `: ${err.message}` : '';
        if (res.status === 403) throw new Error(`Microsoft 365 refused this (HTTP 403${why}). Your account, or the app IT registered, may be missing a permission: ${PERMISSIONS.join(', ')}.`);
        throw new Error(`Microsoft 365 answered HTTP ${res.status}${why}`);
      }
      return res.json();
    }
  }

  // ---- Settings ----

  function copyRow(label, value) {
    const copy = el('button', 'btn m365-copy', 'Copy');
    copy.type = 'button';
    copy.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(value); copy.textContent = 'Copied'; } catch { copy.textContent = 'Select it'; }
      setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
    });
    return [el('span', 'k', label), el('span', 'v', value), copy];
  }

  // What to ask IT for: an app registration for a single-page app, with this page as its redirect URI
  // and these delegated, read-only permissions.
  function steps() {
    const list = el('ol', 'm365-steps');
    const values = el('div', 'm365-values');
    values.append(...copyRow('Platform', 'Single-page application'), ...copyRow('Redirect URI', location.origin + location.pathname));
    const ticks = el('div', 'm365-ticks');
    ticks.append(...PERMISSIONS.map((p) => el('span', 'tick', p)));
    const item = (...parts) => { const li = el('li'); const d = el('div'); d.append(...parts); li.append(d); return li; };
    list.append(
      item('Ask your IT team for a Microsoft Entra app registration with these values', values),
      item(el('span', '', 'and these delegated Microsoft Graph permissions, all read-only, with admin consent:'), ticks),
      item('Copy the Directory (tenant) ID and Application (client) ID they give you into the boxes below.'),
    );
    return list;
  }

  function draw(message = '') {
    if (!box) return;
    const head = el('div', 'm365-head', 'Microsoft 365 (optional)');
    const nodes = [head];
    if (auth?.signedIn()) {
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', disconnect);
      const who = el('div', 'm365-who');
      who.append(el('span', '', auth.user() ? `Connected as ${auth.user()}` : 'Connected'), el('small', '', 'Read-only: mail, Teams, OneDrive and SharePoint'));
      const row = el('div', 'm365-row');
      row.append(who, out);
      nodes.push(row);
    } else {
      const field = (id, label, value, placeholder) => {
        const input = el('input');
        Object.assign(input, { id, value, placeholder, spellcheck: false, autocomplete: 'off' });
        const l = el('label', '', label);
        l.append(input);
        return [l, input];
      };
      const [tenantLabel, tenantInput] = field('m365-tenant', 'Directory (tenant) ID', getSettings().m365Tenant ?? '', 'xxxxxxxx-xxxx-… or contoso.onmicrosoft.com');
      const [idLabel, idInput] = field('m365-client-id', 'Application (client) ID', getSettings().m365ClientId ?? '', 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx');
      const go = el('button', 'btn primary', 'Connect Microsoft 365');
      go.type = 'button';
      const note = el('span', 'm365-note', message);
      const row = el('div', 'm365-row');
      row.append(go, note);
      nodes.push(steps(), tenantLabel, idLabel, row);
      const refresh = () => {
        const t = tenantInput.value.trim();
        const c = idInput.value.trim();
        go.disabled = !valid(t, c);
        // The rule for each box, once something is typed that breaks it.
        if (!message) note.textContent = t && !GUID.test(t) && !DOMAIN.test(t) ? 'The tenant ID is a GUID or a domain like contoso.onmicrosoft.com.' : c && !GUID.test(c) ? 'The client ID is a GUID, like 1b2c3d4e-0000-4a5b-8c9d-0123456789ab.' : '';
      };
      for (const input of [tenantInput, idInput]) {
        input.addEventListener('input', () => { message = ''; refresh(); });
        input.addEventListener('change', () => saveSettings({ m365Tenant: tenantInput.value.trim(), m365ClientId: idInput.value.trim() }));
      }
      go.addEventListener('click', async () => {
        await saveSettings({ m365Tenant: tenantInput.value.trim(), m365ClientId: idInput.value.trim() });
        try { await makeAuth().signIn(); } catch (e) { note.textContent = `Couldn't connect: ${e.message}`; }
      });
      refresh();
    }
    box.replaceChildren(...nodes);
  }

  function disconnect() {
    auth?.signOut();
    if (menuItem) menuItem.hidden = true;
    draw();
    onChange();
  }

  // ---- the tools ----

  async function search(args, signal) {
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('no query given');
    const kinds = args.kinds == null ? Object.keys(KINDS) : args.kinds;
    if (!Array.isArray(kinds) || !kinds.length || kinds.some((k) => !KINDS[k])) throw new Error(`kinds is a list of ${Object.keys(KINDS).map((k) => `"${k}"`).join(', ')}`);
    const size = args.size ?? PAGE;
    const from = args.from ?? 0;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) throw new Error(`size is a whole number from 1 to ${MAX_PAGE}`);
    if (!Number.isInteger(from) || from < 0) throw new Error('from is a whole number, 0 or more');
    // Microsoft Search takes one kind at a time for mail and chats, so each kind is its own request, all at once.
    const parts = await Promise.all(kinds.map(async (kind) => {
      try {
        const answer = await graph('/search/query', { signal, body: { requests: [{ entityTypes: [KINDS[kind]], query: { queryString: query }, from, size }] } });
        const box = answer.value?.[0]?.hitsContainers?.[0] ?? {};
        const hits = box.hits ?? [];
        const head = `${kind === 'mail' ? 'Mail' : kind === 'chats' ? 'Teams messages' : 'Files'}: ${hits.length ? `${from + 1}–${from + hits.length}` : 'none'}${box.moreResultsAvailable ? ', more with from' : ''}`;
        return [head, ...hits.map((hit) => item(kind, hit))].join('\n');
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        return `${kind}: Error: ${e.name === 'TimeoutError' ? `Microsoft 365 didn't answer within ${WAIT} seconds` : e.message}`;
      }
    }));
    return { label: `Searched Microsoft 365 for "${query}"`, result: parts.join('\n\n') };
  }

  // One search result: "[id] when · who · subject", then its snippet.
  function item(kind, hit) {
    const r = hit.resource ?? {};
    const quote = snippet(hit.summary || r.bodyPreview);
    let line;
    if (kind === 'mail') {
      line = `[mail/${encodeURIComponent(r.id ?? hit.hitId)}] ${when(r.receivedDateTime ?? r.sentDateTime)} · ${person(r.from?.emailAddress)} · ${r.subject || '(no subject)'}${r.hasAttachments ? ' · has attachments' : ''}`;
    } else if (kind === 'chats') {
      const ch = r.channelIdentity ?? {};
      const id = ch.teamId && ch.channelId ? `channel/${ids(ch.teamId, ch.channelId, r.id)}` : `chat/${ids(r.chatId, r.id)}`;
      line = `[${id}] ${when(r.createdDateTime)} · ${person(r.from?.emailAddress)}${ch.teamId ? ' · in a channel' : ''}${r.subject ? ` · ${r.subject}` : ''}`;
    } else {
      const by = r.lastModifiedBy?.user?.displayName;
      line = `[file/${ids(r.parentReference?.driveId ?? '', r.id ?? hit.hitId)}] ${when(r.lastModifiedDateTime)} · ${r.name ?? '(no name)'}${by ? ` · last changed by ${by}` : ''}${r.webUrl ? ` · ${r.webUrl}` : ''}`;
    }
    return `${line}${quote ? `\n  ${quote}` : ''}`;
  }

  // An id from m365_search: its kind and parts, or an error that shows the form.
  function parseId(id) {
    const [kind, ...rest] = String(id ?? '').split('/');
    const want = { mail: 1, chat: 2, channel: 3, file: 2 }[kind];
    let parts = [];
    try { parts = rest.map(decodeURIComponent); } catch { parts = []; }
    if (!want || parts.length !== want || parts.some((p) => !p)) throw new Error('give an id exactly as m365_search showed it, like "mail/AAMk…" or "file/b!x…/01AB…"');
    return [kind, parts];
  }

  // A Teams message as one line: "[when] Name: text", with ▶ before the one that was asked for.
  const teamsLine = (m, mark) => {
    const who = m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'Someone';
    const text = m.deletedDateTime ? '(deleted)' : teamsText(m.body) || '(no text)';
    return `${mark ? '▶ ' : ''}[${when(m.createdDateTime)}] ${who}: ${text}`;
  };
  const shown = (m) => m.messageType === undefined || m.messageType === 'message';

  async function read(args, signal) {
    const [kind, parts] = parseId(args.id);
    let label;
    let head = '';
    let text;
    if (kind === 'mail') {
      const m = await graph(`/me/messages/${encodeURIComponent(parts[0])}?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,webLink`, { signal });
      const list = (rs) => (rs ?? []).map((r) => person(r.emailAddress)).join(', ');
      const body = args.full ? { text: m.body?.contentType === 'html' ? htmlToText(m.body.content) : String(m.body?.content ?? ''), cut: false } : cleanMail(m.body?.content, m.body?.contentType);
      head = [`Subject: ${m.subject || '(no subject)'}`, `From: ${person(m.from?.emailAddress)}`, `To: ${list(m.toRecipients)}`, ...(m.ccRecipients?.length ? [`Cc: ${list(m.ccRecipients)}`] : []),
        `Date: ${when(m.receivedDateTime)}`, ...(m.hasAttachments ? ['Attachments: yes'] : []), ...(m.webLink ? [`Link: ${m.webLink}`] : [])].join('\n');
      text = (body.text || '(no text)') + (body.cut ? '\n\n(Quoted earlier messages and the signature were left out; read with full: true for the whole email.)' : '');
      label = `Read email "${m.subject || '(no subject)'}"`;
    } else if (kind === 'chat') {
      const [chat, id] = parts.map(encodeURIComponent);
      const hit = await graph(`/chats/${chat}/messages/${id}`, { signal });
      const before = await graph(`/chats/${chat}/messages?$top=${CHAT_BEFORE}&$orderby=${encodeURIComponent('createdDateTime desc')}&$filter=${encodeURIComponent(`createdDateTime lt ${hit.createdDateTime}`)}`, { signal });
      const earlier = (before.value ?? []).filter(shown).reverse();
      head = `Teams chat${hit.webUrl ? `\nLink: ${hit.webUrl}` : ''}\n(${earlier.length ? `the ${earlier.length} messages before it, then ` : ''}the message, marked ▶; later messages aren't shown)`;
      text = [...earlier.map((m) => teamsLine(m, false)), teamsLine(hit, true)].join('\n');
      label = `Read a Teams chat message from ${hit.from?.user?.displayName ?? 'someone'}`;
    } else if (kind === 'channel') {
      const [team, channel, id] = parts.map(encodeURIComponent);
      const base = `/teams/${team}/channels/${channel}/messages`;
      const hit = await graph(`${base}/${id}`, { signal });
      const root = hit.replyToId ? await graph(`${base}/${encodeURIComponent(hit.replyToId)}`, { signal }) : hit;
      const replies = (await graph(`${base}/${encodeURIComponent(root.id)}/replies?$top=50`, { signal })).value ?? [];
      const thread = [root, ...replies.filter(shown).sort((a, b) => String(a.createdDateTime).localeCompare(String(b.createdDateTime)))];
      head = `Teams channel thread${root.subject ? `: ${root.subject}` : ''}${root.webUrl ? `\nLink: ${root.webUrl}` : ''}\n(the first message and its replies, oldest first; the one found is marked ▶)`;
      text = thread.map((m) => teamsLine(m, m.id === hit.id)).join('\n');
      label = `Read a Teams channel thread${root.subject ? ` "${root.subject}"` : ''}`;
    } else {
      const [drive, id] = parts.map(encodeURIComponent);
      const f = await graph(`/drives/${drive}/items/${id}`, { signal });
      if (!f.file) throw new Error(`${f.name ?? 'that'} is a folder, not a file`);
      head = [`File: ${f.name}`, `Changed: ${when(f.lastModifiedDateTime)}${f.lastModifiedBy?.user?.displayName ? ` by ${f.lastModifiedBy.user.displayName}` : ''}`, ...(f.webUrl ? [`Link: ${f.webUrl}`] : [])].join('\n');
      label = `Read ${f.name}`;
      const office = OFFICE.test(f.name);
      if (!office && !TEXT_FILE.test(f.name)) throw new Error(`${f.name} can't be read here: only Word, PowerPoint, Excel and text files. Its link: ${f.webUrl ?? '(none)'}`);
      if (f.size > MAX_BYTES) throw new Error(`${f.name} is larger than 20 MB`);
      const url = f['@microsoft.graph.downloadUrl'];
      if (!/^https:\/\//.test(url ?? '')) throw new Error(`Microsoft 365 gave no download address for ${f.name}`);
      const res = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(WAIT * 1000), ...(signal ? [signal] : [])]) });
      if (!res.ok) throw new Error(`the download answered HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      text = office ? await officeText(bytes, f.name) : new TextDecoder().decode(bytes);
      if (/\.html?$/i.test(f.name)) text = htmlToText(text);
      if (!office && text.includes('\0')) throw new Error(`${f.name} is not a text file`);
      text ||= '(no text)';
    }
    const lines = splitLines(text);
    const ranged = args.start_line != null || args.end_line != null;
    if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) return { label, result: `${head}\n\n${text}` };
    const { from, last, text: part } = numberedRange(lines, args.start_line, args.end_line);
    return { label: `${label}${ranged ? `:${from}–${last}` : ''}`, result: `${head}\n\n${part}` };
  }

  async function run(name, argsJson, signal) {
    try {
      const args = JSON.parse(argsJson || '{}');
      if (name === 'm365_search') return await search(args, signal);
      if (name === 'm365_read') return await read(args, signal);
      throw new Error(`unknown tool ${name}`);
    } catch (e) {
      if (e.name === 'AbortError') throw e; // Stop
      if (e.name === 'TimeoutError') e = new Error(`Microsoft 365 didn't answer within ${WAIT} seconds`);
      return { label: `Couldn't ${name.replace('m365_', '')} in Microsoft 365`, result: `Error: ${e.message}` };
    }
  }

  return {
    connected: () => Boolean(auth?.signedIn()),
    user: () => auth?.user() ?? '',
    // At start: set up from Settings, and finish a connect that's coming back from Microsoft.
    async start() {
      makeAuth();
      const message = auth ? await auth.handleCallback() : '';
      if (menuItem) menuItem.hidden = !auth?.signedIn();
      draw(message);
      return message;
    },
    draw: (message) => { if (menuItem) menuItem.hidden = !auth?.signedIn(); draw(message); },
    disconnect,
    run,
  };
}

// Waits `ms`, or rejects at once when `signal` (Stop) fires.
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}
