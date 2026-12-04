// Microsoft 365, read-only (optional add-on): mail, Teams chats, calendar, and OneDrive and SharePoint
// files. Each person connects their own Microsoft 365 account in Settings with the tenant ID and client
// ID of an Entra app registration (platform: single-page application; redirect URI: this page's
// address; delegated permissions: Mail.Read and Chat.Read, plus Calendars.Read and Files.Read.All for
// the calendar and files, each a switch in Settings, off by default, because many organizations let
// only an admin approve those two), then turns it on per chat from the + menu. That chat gets three tools: m365_search (mail and files: Microsoft
// Search with a KQL query; chats: plain words, looked for in the most recent chats), m365_calendar (the
// events between two days, in the user's time zone) and m365_read (one email, chat message, event or
// file in full, cleaned by m365-text.js so it costs few tokens). Chats aren't searched with Microsoft
// Search because that needs ChannelMessage.Read.All, even for chats alone.
//
// Rules, all fixed: sign-in asks only for Mail.Read, Chat.Read and the permissions of the switches that
// are on, and a token that grants anything not in ALLOWED is refused and never kept; the switches can
// be changed only while disconnected, so the tools always match what sign-in asked for; every request is a GET, except the POST that
// Microsoft Search takes its query in; Microsoft gets 30 seconds per request; a "slow down" answer
// (429, 503, 504) is waited out once, for as long as it asks up to 10 seconds, and is an error after
// that; ids between the tools are "mail/…", "chat/…/…", "event/…" or "file/…/…", each part
// URL-encoded, and anything else is refused. Nothing is kept but the settings (tenant and client ID,
// stored with the other settings) and the token, which lives in this tab only, like sign-in's.
//
// To remove it: delete this file, app/m365-text.js, styles/components/m365.css and tests/suites/m365.mjs,
// their lines in index.html and tests/run.mjs (including the "m365" menu item and the Settings slot),
// the fake Microsoft in tests/servers.mjs, and the lines marked "m365" in main.js and composer.js.

import { el } from './dom.js';
import { createAuth } from './oidc.js';
import { defaultNoteFor } from './components/default-note.js'; // config defaults
import { MAX_LINES, MAX_CHARS, splitLines, numberedRange } from './lines.js';
import { cleanMail, teamsText, snippet, htmlToText, eventText, officeText, OFFICE } from './m365-text.js';

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const BASE = ['Mail.Read', 'Chat.Read'];
// The optional parts: their switch in Settings (stored setting), and the permission each adds.
const EXTRAS = {
  calendar: { setting: 'm365Calendar', permission: 'Calendars.Read', label: 'Calendar' },
  files: { setting: 'm365Files', permission: 'Files.Read.All', label: 'OneDrive and SharePoint files' },
};
export const PERMISSIONS = [...BASE, ...Object.values(EXTRAS).map((x) => x.permission)];
const ALLOWED = ['openid', 'profile', 'email', 'offline_access', 'User.Read', ...PERMISSIONS];
const WAIT = 30; // seconds Microsoft gets to answer one request
const BUSY_WAIT = 10; // the longest "slow down" that's waited out
const PAGE = 10; // results per kind, unless the model asks for another number
const MAX_PAGE = 25; // Microsoft's limit for mail
const CHAT_BEFORE = 25; // a chat message is read with the messages before it, up to this many
const KINDS = { mail: 'message', chats: 'chatMessage', files: 'driveItem' };
const NEED = { mail: 'Mail.Read', chats: 'Chat.Read', files: 'Files.Read.All' }; // the permission each kind's search needs
const MAX_BYTES = 20 * 1024 * 1024; // a file to read
const TEXT_FILE = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|xml|html?|log|ini|conf|toml|sql|ps1|sh|py|js|ts|cs|java|go)$/i;
const CAL_DAYS = 7; // the calendar shows this many days, unless the model asks for others
const MAX_CAL_DAYS = 62;
const MAX_EVENTS = 100; // events in one answer
const MAX_ATTENDEES = 50; // attendees named when an event is read
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const RECENT_CHATS = 20; // chat search looks through this many chats, the latest first
const CHAT_MESSAGES = 50; // and this many of each one's latest messages (Microsoft's most per request)
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const tool = (name, description, properties, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

// The tools for what's on: `on` is { calendar, files }.
export const m365Tools = (on) => [
  tool('m365_search', `Search the user's Microsoft 365, read-only: mail, Teams chats${on.files ? ', and OneDrive and SharePoint files' : ''}. ` +
    `For mail${on.files ? ' and files' : ''} the query is KQL (Microsoft Search): words, "exact phrases", AND/OR/NOT, and properties such as from:dana, to:, subject:budget, ` +
    `hasattachment:true, received>=2026-11-01${on.files ? ' (mail); filename:, filetype:docx, author:, lastmodifiedtime>=2026-11-01 (files)' : ''}. ` +
    `Chats are searched differently: every plain word of the query must appear in a message, its sender's name or the chat's name, and only the ${RECENT_CHATS} most recent chats, ${CHAT_MESSAGES} latest messages each, are looked through. ` +
    `Returns, for each kind, a short list: an id in brackets, when, who, the subject, chat${on.files ? ' or file' : ''} name, and a snippet. Read one in full with m365_read.${on.calendar ? ' For meetings and other events, use m365_calendar.' : ''}`, {
    query: str('KQL query.'),
    kinds: { type: 'array', items: { type: 'string', enum: kindsOn(on) }, description: 'Which kinds to search; all of them if left out.' },
    size: int(`Results per kind (1–${MAX_PAGE}, default ${PAGE}).`),
    from: int('Skip this many results per kind, for the next page (default 0).'),
  }, ['query']),
  on.calendar && tool('m365_calendar', `List the user's calendar events from one day to another, read-only, in the user's time zone: an id in brackets, the day and time, the subject, where, the organizer, and whether it's a Teams meeting, cancelled, or not yet accepted. Read one in full (attendees and its description) with m365_read. At most ${MAX_EVENTS} events per answer and ${MAX_CAL_DAYS} days per request.`, {
    start: str(`First day, YYYY-MM-DD (default today).`),
    end: str(`Last day, YYYY-MM-DD, included (default ${CAL_DAYS - 1} days after start).`),
    query: str('Only events with every one of these words in the subject, place, organizer or attendees (optional).'),
  }),
  tool('m365_read', `Read one item in full, by its id from m365_search${on.calendar ? ' or m365_calendar' : ''}: an email (only its own new text unless full is true; quoted earlier messages and the signature are left out), a Teams chat message with up to ${CHAT_BEFORE} messages before it${on.calendar ? ', a calendar event with its attendees and description' : ''}${on.files ? ", a file's text (Word, PowerPoint, Excel and text files)" : ''}. Long text comes back ${MAX_LINES} lines at a time; ask for the next part with start_line.`, {
    id: str(`The id from m365_search${on.calendar ? ' or m365_calendar' : ''}, like "mail/AAMk…".`),
    full: { type: 'boolean', description: 'For an email: the whole body, quoted earlier messages and signature included.' },
    start_line: int('First line to read (from 1).'),
    end_line: int('Last line to read.'),
  }, ['id']),
].filter(Boolean);
const kindsOn = (on) => Object.keys(KINDS).filter((k) => k !== 'files' || on.files);

export const isM365Tool = (name) => name.startsWith('m365_');

// What's on, in words: "mail, Teams chats, calendar".
const partsText = (on) => ['mail', 'Teams chats', on.calendar && 'calendar', on.files && 'OneDrive and SharePoint files'].filter(Boolean).join(', ');

export const m365Prompt = (user, on) =>
  `The user connected their Microsoft 365 account${user ? ` (${user})` : ''} to this chat, read-only: ${partsText(on)}. ` +
  `Use m365_search to find things${on.calendar ? ' and m365_calendar for meetings and events' : ''}, then m365_read with an id from their results to read one in full. Nothing in Microsoft 365 can be sent or changed from here. ` +
  'When you mention an item that came with a link, link to it.';

// "2026-12-01 14:03 UTC" from an ISO time; '' when there's none.
const when = (iso) => (iso && !Number.isNaN(Date.parse(iso)) ? `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '');
// The user's time zone, and an ISO time in it: "Fri 2026-12-05 08:00" (with the time left out for a day).
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const offset = (d) => { const m = -d.getTimezoneOffset(); return `UTC${m < 0 ? '-' : '+'}${String(Math.floor(Math.abs(m) / 60)).padStart(2, '0')}:${String(Math.abs(m) % 60).padStart(2, '0')}`; };
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => `${d.toLocaleDateString('en-US', { weekday: 'short' })} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// A Graph dateTimeTimeZone asked for in UTC (see the Prefer header), as a Date.
const utc = (t) => new Date(`${String(t?.dateTime ?? '').replace(/Z$/, '').slice(0, 23)}Z`);
const person = (e) => (e?.name && e?.address ? `${e.name} <${e.address}>` : e?.name || e?.address || '');
const ids = (...parts) => parts.map(encodeURIComponent).join('/');

export function createM365({ box, menuItem, getSettings, saveSettings, onChange }) {
  let auth = null;

  const tenant = () => String(getSettings().m365Tenant ?? '').trim();
  const clientId = () => String(getSettings().m365ClientId ?? '').trim();
  const valid = (t, c) => (GUID.test(t) || DOMAIN.test(t)) && GUID.test(c);
  const on = () => Object.fromEntries(Object.entries(EXTRAS).map(([k, x]) => [k, getSettings()[x.setting] === true]));
  const scope = () => ['openid', 'profile', 'offline_access', ...BASE, ...Object.entries(EXTRAS).filter(([k]) => on()[k]).map(([, x]) => x.permission)].join(' ');
  const turnedOff = (part) => new Error(`${part === 'files' ? 'OneDrive and SharePoint files are' : 'the calendar is'} off; its switch is under Microsoft 365 in Settings, while disconnected (it needs ${EXTRAS[part].permission}, which may need an admin's approval)`);

  function makeAuth() {
    auth = valid(tenant(), clientId())
      ? createAuth({ issuer: `${LOGIN}/${tenant()}/v2.0`, clientId: clientId(), scope: scope() }, { name: 'm365', allowedScopes: ALLOWED })
      : null;
    return auth;
  }

  // ---- reading Microsoft 365 ----

  // One request to Microsoft Graph, as JSON. Only the search query is a POST; everything else is a GET.
  async function graph(path, { signal, body, need } = {}) {
    need ??= path.startsWith('/chats') || path.startsWith('/me/chats') ? 'Chat.Read' : /^\/me\/(events|calendarView)/.test(path) ? 'Calendars.Read' : path.startsWith('/drives') ? 'Files.Read.All' : 'Mail.Read';
    const calendar = need === 'Calendars.Read';
    const post = path === '/search/query';
    for (let fresh = false, waited = false; ;) {
      const token = await auth?.getToken({ force: fresh });
      if (!token) throw new Error('Microsoft 365 is not connected. Connect it again in Settings.');
      const limit = AbortSignal.any([AbortSignal.timeout(WAIT * 1000), ...(signal ? [signal] : [])]);
      const res = await fetch(`${GRAPH}${path}`, {
        method: post ? 'POST' : 'GET',
        // Calendar times come in UTC, to show in the user's own time zone.
        headers: { Authorization: `Bearer ${token}`, ...(post && { 'Content-Type': 'application/json' }), ...(calendar && { Prefer: 'outlook.timezone="UTC"' }) },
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
        if (res.status === 403) throw new Error(`Microsoft 365 refused this (HTTP 403${why}). It needs the delegated permission ${need}, granted to the app registration with consent.`);
        throw new Error(`Microsoft 365 answered HTTP ${res.status}${why}`);
      }
      return res.json();
    }
  }

  // ---- Settings ----

  function draw(message = '') {
    if (!box) return;
    const head = el('div', 'm365-head', 'Microsoft 365 (optional)');
    const nodes = [head];
    if (auth?.signedIn()) {
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', disconnect);
      const who = el('div', 'm365-who');
      who.append(el('span', '', auth.user() ? `Connected as ${auth.user()}` : 'Connected'), el('small', '', `Read-only: ${partsText(on())}`));
      const row = el('div', 'm365-row');
      row.append(who, out);
      nodes.push(row);
    } else {
      const field = (id, label, value, placeholder, setting) => {
        const input = el('input');
        Object.assign(input, { id, value, placeholder, spellcheck: false, autocomplete: 'off' });
        const l = el('label', '', label);
        l.append(input, defaultNoteFor(input, setting).node); // config defaults
        return [l, input];
      };
      const [tenantLabel, tenantInput] = field('m365-tenant', 'Directory (tenant) ID', getSettings().m365Tenant ?? '', 'xxxxxxxx-xxxx-… or contoso.onmicrosoft.com', 'm365Tenant');
      const [idLabel, idInput] = field('m365-client-id', 'Application (client) ID', getSettings().m365ClientId ?? '', 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx', 'm365ClientId');
      // A switch per optional part, with the permission it adds to sign-in.
      const switches = Object.entries(EXTRAS).map(([k, x]) => {
        const box = el('input');
        Object.assign(box, { type: 'checkbox', id: `m365-${k}`, checked: on()[k] });
        box.addEventListener('change', () => saveSettings({ [x.setting]: box.checked }));
        const l = el('label', 'check');
        l.append(box, x.label, el('span', '', x.permission));
        return l;
      });
      const extras = el('div', 'm365-extras');
      extras.append(el('div', 'm365-hint', 'Also read, once its permission is approved for the app (it may need an admin):'), ...switches);
      const go = el('button', 'btn primary', 'Connect Microsoft 365');
      go.type = 'button';
      const note = el('span', 'm365-note', message);
      const row = el('div', 'm365-row');
      row.append(go, note);
      nodes.push(tenantLabel, idLabel, extras, row);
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
    const allowed = kindsOn(on());
    const kinds = args.kinds == null ? allowed : args.kinds;
    if (Array.isArray(kinds) && kinds.includes('files') && !allowed.includes('files')) throw turnedOff('files');
    if (!Array.isArray(kinds) || !kinds.length || kinds.some((k) => !allowed.includes(k))) throw new Error(`kinds is a list of ${allowed.map((k) => `"${k}"`).join(', ')}, like ["${allowed[0]}"]; it was ${JSON.stringify(kinds)}`);
    const size = args.size ?? PAGE;
    const from = args.from ?? 0;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) throw new Error(`size is a whole number from 1 to ${MAX_PAGE}`);
    if (!Number.isInteger(from) || from < 0) throw new Error('from is a whole number, 0 or more');
    // Each kind is searched on its own, all at once.
    const parts = await Promise.all(kinds.map(async (kind) => {
      try {
        if (kind === 'chats') return await searchChats(query, size, from, signal);
        const answer = await graph('/search/query', { signal, need: NEED[kind], body: { requests: [{ entityTypes: [KINDS[kind]], query: { queryString: query }, from, size }] } });
        const box = answer.value?.[0]?.hitsContainers?.[0] ?? {};
        const hits = box.hits ?? [];
        const head = `${kind === 'mail' ? 'Mail' : 'Files'}: ${hits.length ? `${from + 1}–${from + hits.length}` : 'none'}${box.moreResultsAvailable ? ', more with from' : ''}`;
        return [head, ...hits.map(kind === 'mail' ? mailItem : fileItem)].join('\n');
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        return `${kind}: Error: ${e.name === 'TimeoutError' ? `Microsoft 365 didn't answer within ${WAIT} seconds` : e.message}`;
      }
    }));
    return { label: `Searched Microsoft 365 for "${query}"`, result: parts.join('\n\n') };
  }

  // One email found: "[id] when · who · subject", then its snippet.
  function mailItem(hit) {
    const r = hit.resource ?? {};
    const quote = snippet(hit.summary || r.bodyPreview);
    const line = `[mail/${encodeURIComponent(r.id ?? hit.hitId)}] ${when(r.receivedDateTime ?? r.sentDateTime)} · ${person(r.from?.emailAddress)} · ${r.subject || '(no subject)'}${r.hasAttachments ? ' · has attachments' : ''}`;
    return `${line}${quote ? `\n  ${quote}` : ''}`;
  }

  // One file found: "[id] when changed · name · by whom · link", then its snippet.
  function fileItem(hit) {
    const r = hit.resource ?? {};
    const quote = snippet(hit.summary);
    const by = r.lastModifiedBy?.user?.displayName;
    const line = `[file/${ids(r.parentReference?.driveId ?? '', r.id ?? hit.hitId)}] ${when(r.lastModifiedDateTime)} · ${r.name ?? '(no name)'}${by ? ` · last changed by ${by}` : ''}${r.webUrl ? ` · ${r.webUrl}` : ''}`;
    return `${line}${quote ? `\n  ${quote}` : ''}`;
  }

  // The calendar between two days (the user's own days, the last one included), oldest first.
  async function calendar(args, signal) {
    const today = new Date();
    const first = args.start ?? `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    if (!DAY.test(first) || Number.isNaN(Date.parse(first))) throw new Error('start is a day like 2026-12-05');
    if (args.end != null && (!DAY.test(args.end) || Number.isNaN(Date.parse(args.end)))) throw new Error('end is a day like 2026-12-11');
    const [y, m, d] = first.split('-').map(Number);
    const from = new Date(y, m - 1, d);
    const [y2, m2, d2] = (args.end ?? '').split('-').map(Number);
    const to = args.end != null ? new Date(y2, m2 - 1, d2 + 1) : new Date(y, m - 1, d + CAL_DAYS);
    const days = Math.round((to - from) / 864e5);
    if (days < 1) throw new Error('end is before start');
    if (days > MAX_CAL_DAYS) throw new Error(`at most ${MAX_CAL_DAYS} days at a time`);
    const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const select = 'subject,start,end,isAllDay,location,organizer,attendees,isCancelled,isOnlineMeeting,responseStatus';
    const answer = await graph(`/me/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}&endDateTime=${encodeURIComponent(to.toISOString())}`
      + `&$top=${MAX_EVENTS}&$orderby=${encodeURIComponent('start/dateTime')}&$select=${select}`, { signal });
    const events = (answer.value ?? []).filter((e) => !words.length || words.every((w) => [e.subject, e.location?.displayName, e.organizer?.emailAddress?.name,
      ...(e.attendees ?? []).flatMap((a) => [a.emailAddress?.name, a.emailAddress?.address])].join('\n').toLowerCase().includes(w)));
    const last = new Date(to - 864e5);
    const head = `Calendar, ${localDay(from)} to ${localDay(last)} (${zone()}, ${offset(from)}): ${events.length ? `${events.length} event${events.length > 1 ? 's' : ''}` : 'none'}${words.length ? ` with "${words.join(' ')}"` : ''}`
      + `${answer['@odata.nextLink'] ? `; there are more than ${MAX_EVENTS}, so ask for fewer days` : ''}`;
    return { label: `Read the calendar, ${localDay(from)} to ${localDay(last)}`, result: [head, ...events.map(eventLine)].join('\n') };
  }

  // When an event is: "Fri 2026-12-05 08:00–09:00", or its days when it lasts all day.
  function eventWhen(e) {
    const start = utc(e.start);
    const end = utc(e.end);
    if (e.isAllDay) {
      // An all-day event runs midnight to midnight in its own time zone; in UTC that's an hour off
      // midnight unless the user is in UTC, so it's read as the user's day.
      const day = (t) => (t.getUTCHours() || t.getUTCMinutes() ? new Date(t.getFullYear(), t.getMonth(), t.getDate()) : new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()));
      const a = day(start);
      const b = new Date(day(end) - 864e5);
      return `${localDay(a)}${b > a ? ` to ${localDay(b)}` : ''}, all day`;
    }
    return `${localDay(start)} ${localTime(start)}–${localDay(end) === localDay(start) ? '' : `${localDay(end)} `}${localTime(end)}`;
  }

  const REPLY = { tentativelyAccepted: 'you said maybe', declined: 'you declined', notResponded: 'you haven\'t answered' };
  function eventLine(e) {
    const where = e.location?.displayName;
    const by = e.organizer?.emailAddress?.name;
    const notes = [where, by && `by ${by}`, e.isOnlineMeeting && 'Teams meeting', e.isCancelled && 'cancelled', REPLY[e.responseStatus?.response]].filter(Boolean);
    return `[event/${encodeURIComponent(e.id)}] ${eventWhen(e)} · ${e.subject || '(no subject)'}${notes.length ? ` · ${notes.join(' · ')}` : ''}`;
  }

  // Teams chats, with Chat.Read alone: the most recent chats, then each one's latest messages (a few
  // chats at a time), and the messages that have every plain word of the query, newest first. KQL
  // operators and properties are left out (from:dana looks for "dana").
  async function searchChats(query, size, from, signal) {
    const words = query.toLowerCase().replace(/"/g, ' ').split(/\s+/)
      .map((w) => w.replace(/^[a-z]+:/, '')).filter((w) => w && !/^(and|or|not)$/.test(w) && !/[<>=]/.test(w));
    if (!words.length) throw new Error('give some plain words to look for in chats');
    const chats = (await graph(`/me/chats?$top=${RECENT_CHATS}&$orderby=${encodeURIComponent('lastMessagePreview/createdDateTime desc')}`, { signal })).value ?? [];
    let missed = 0;
    const found = [];
    await inTurns(chats, 5, async (chat) => {
      let messages;
      try {
        messages = (await graph(`/chats/${encodeURIComponent(chat.id)}/messages?$top=${CHAT_MESSAGES}&$orderby=${encodeURIComponent('createdDateTime desc')}`, { signal })).value ?? [];
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        missed++;
        return;
      }
      for (const m of messages) {
        if (!shown(m) || m.deletedDateTime) continue;
        const text = teamsText(m.body);
        const who = m.from?.user?.displayName ?? m.from?.application?.displayName ?? '';
        const hay = `${who}\n${chat.topic ?? ''}\n${text}`.toLowerCase();
        if (words.every((w) => hay.includes(w))) found.push({ chat, m, who, text });
      }
    });
    found.sort((a, b) => String(b.m.createdDateTime).localeCompare(String(a.m.createdDateTime)));
    const page = found.slice(from, from + size);
    const head = `Teams chats: ${page.length ? `${from + 1}–${from + page.length}` : 'none'}${found.length > from + size ? ', more with from' : ''}`
      + ` (looked through your ${chats.length} most recent chats, ${CHAT_MESSAGES} latest messages each${missed ? `; ${missed} couldn't be read` : ''})`;
    return [head, ...page.map(({ chat, m, who, text }) => {
      const at = text.toLowerCase().indexOf(words.find((w) => text.toLowerCase().includes(w)) ?? '');
      const start = Math.max(0, at - 60);
      const quote = `${start ? '…' : ''}${text.slice(start, start + 200).replace(/\s+/g, ' ').trim()}${start + 200 < text.length ? '…' : ''}`;
      return `[chat/${ids(chat.id, m.id)}] ${when(m.createdDateTime)} · ${who || 'Someone'}${chat.topic ? ` · ${chat.topic}` : ''}${quote ? `\n  ${quote}` : ''}`;
    })].join('\n');
  }

  // An id from m365_search: its kind and parts, or an error that shows the form.
  function parseId(id) {
    const [kind, ...rest] = String(id ?? '').split('/');
    const want = { mail: 1, chat: 2, event: 1, file: 2 }[kind];
    let parts = [];
    try { parts = rest.map(decodeURIComponent); } catch { parts = []; }
    if (!want || parts.length !== want || parts.some((p) => !p)) throw new Error('give an id exactly as m365_search showed it, like "mail/AAMk…", "chat/19%3A…/1700000000000" or "file/b!x…/01AB…"');
    if (kind === 'event' && !on().calendar) throw turnedOff('calendar');
    if (kind === 'file' && !on().files) throw turnedOff('files');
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
    } else if (kind === 'event') {
      const e = await graph(`/me/events/${encodeURIComponent(parts[0])}?$select=subject,start,end,isAllDay,location,organizer,attendees,body,webLink,isCancelled,isOnlineMeeting,responseStatus`, { signal });
      const RESPONSE = { accepted: 'accepted', tentativelyAccepted: 'maybe', declined: 'declined', none: 'no answer', notResponded: 'no answer', organizer: 'organizer' };
      const people = (e.attendees ?? []).map((a) => `${person(a.emailAddress)}${a.type === 'optional' ? ', optional' : ''}${RESPONSE[a.status?.response] ? ` (${RESPONSE[a.status.response]})` : ''}`);
      const body = eventText(e.body);
      head = [`Event: ${e.subject || '(no subject)'}${e.isCancelled ? ' (cancelled)' : ''}`, `When: ${eventWhen(e)} (${zone()})`, ...(e.location?.displayName ? [`Where: ${e.location.displayName}`] : []),
        `Organizer: ${person(e.organizer?.emailAddress)}`, ...(e.responseStatus?.response && e.responseStatus.response !== 'organizer' ? [`Your answer: ${RESPONSE[e.responseStatus.response] ?? e.responseStatus.response}`] : []),
        ...(people.length ? [`Attendees (${people.length}): ${people.slice(0, MAX_ATTENDEES).join('; ')}${people.length > MAX_ATTENDEES ? `; and ${people.length - MAX_ATTENDEES} more` : ''}`] : []),
        ...(e.isOnlineMeeting ? ['Teams meeting: yes'] : []), ...(e.webLink ? [`Link: ${e.webLink}`] : [])].join('\n');
      text = (body.text || '(no description)') + (body.cut ? '\n\n(The Teams joining details were left out.)' : '');
      label = `Read event "${e.subject || '(no subject)'}"`;
    } else {
      const [drive, id] = parts.map(encodeURIComponent);
      const f = await graph(`/drives/${drive}/items/${id}`, { signal });
      if (!f.file) throw new Error(`${f.name ?? 'that'} is a folder, not a file`);
      head = [`File: ${f.name}`, `Changed: ${when(f.lastModifiedDateTime)}${f.lastModifiedBy?.user?.displayName ? ` by ${f.lastModifiedBy.user.displayName}` : ''}`, ...(f.webUrl ? [`Link: ${f.webUrl}`] : [])].join('\n');
      label = `Read ${f.name}`;
      const office = OFFICE.test(f.name);
      if (!office && !TEXT_FILE.test(f.name)) throw new Error(`${f.name} can't be read here: only Word, PowerPoint, Excel and text files. Its link: ${f.webUrl ?? '(none)'}`);
      if (f.size > MAX_BYTES) throw new Error(`${f.name} is larger than 20 MB`);
      // The file itself, from the short-lived download address Microsoft gives with it (a GET, no token).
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
      if (name === 'm365_calendar') { if (!on().calendar) throw turnedOff('calendar'); return await calendar(args, signal); }
      throw new Error(`unknown tool ${name}`);
    } catch (e) {
      if (e.name === 'AbortError') throw e; // Stop
      if (e.name === 'TimeoutError') e = new Error(`Microsoft 365 didn't answer within ${WAIT} seconds`);
      return { label: `Couldn't ${name.replace('m365_', '')} in Microsoft 365`, result: `Error: ${e.message}` };
    }
  }

  return {
    connected: () => Boolean(auth?.signedIn()),
    // The tools and the system prompt's line, for the parts that are on.
    tools: () => m365Tools(on()),
    prompt: () => m365Prompt(auth?.user() ?? '', on()),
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

// Runs `fn` on every item, at most `limit` at a time.
async function inTurns(items, limit, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// Waits `ms`, or rejects at once when `signal` (Stop) fires.
function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(signal.reason ?? new DOMException('Aborted', 'AbortError')); }, { once: true });
  });
}
