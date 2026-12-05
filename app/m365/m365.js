// Microsoft 365, read-only (optional add-on): mail, Teams chats, calendar, and OneDrive and SharePoint
// files. Each person connects their own Microsoft 365 account in Settings with the tenant ID and client
// ID of an Entra app registration (platform: single-page application; redirect URI: this page's
// address; delegated permissions: Mail.Read and Chat.Read, plus Calendars.Read and Files.Read.All for
// the calendar and files, each a switch in Settings, off by default, because many organizations let
// only an admin approve those two), then turns it on per chat from the + menu. That chat gets three
// tools: m365_search (mail and files: Microsoft Search with a KQL query; chats: plain words, looked for
// in the most recent chats), m365_calendar (the events between two days, in the user's time zone) and
// m365_read (one email, chat message, event or file in full, cleaned by m365-text.js so it costs few
// tokens). Chats aren't searched with Microsoft Search because that needs ChannelMessage.Read.All, even
// for chats alone.
//
// Rules, all fixed: sign-in asks only for Mail.Read, Chat.Read and the permissions of the switches that
// are on, and a token that grants anything not in ALLOWED is refused and never kept; the switches can
// be changed only while disconnected, so the tools always match what sign-in asked for; every request
// is a GET, except the POST that Microsoft Search takes its query in; Microsoft gets 30 seconds per
// request; a "slow down" answer (429, 503, 504) is waited out once, for as long as it asks up to 10
// seconds, and is an error after that; ids between the tools are "mail/…", "chat/…/…", "event/…" or
// "file/…/…", each part URL-encoded, and anything else is refused. Nothing is kept but the settings
// (tenant and client ID, stored with the other settings) and the token, which lives in this tab only,
// like sign-in's.
//
// To remove it: delete app/m365/ and tests/suites/m365.mjs, its part of tests/servers.mjs (marked "m365"),
// and every line tagged "m365" (main.js, components/composer.js, index.html with its menu item and Settings
// slot, tests/run.mjs).

import { el } from '../dom.js';
import { createAuth } from '../oidc.js';
import { defaultNoteFor } from '../components/default-note.js'; // config defaults
import {
  MAX_LINES,
  MAX_CHARS,
  splitLines,
  numberedRange,
} from '../lines.js';
import {
  cleanMail,
  teamsText,
  snippet,
  htmlToText,
  eventText,
  officeText,
  OFFICE,
} from './m365-text.js';

const LOGIN = 'https://login.microsoftonline.com';
const GRAPH = 'https://graph.microsoft.com/v1.0';
const BASE = ['Mail.Read', 'Chat.Read'];
// The optional parts: their switch in Settings (stored setting), and the permission each adds.
const EXTRAS = {
  calendar: { setting: 'm365Calendar', permission: 'Calendars.Read', label: 'Calendar' },
  files: { setting: 'm365Files', permission: 'Files.Read.All', label: 'OneDrive and SharePoint files' },
};
const PERMISSIONS = [...BASE, ...Object.values(EXTRAS).map((x) => x.permission)];
const ALLOWED = ['openid', 'profile', 'email', 'offline_access', 'User.Read', ...PERMISSIONS];
// Seconds Microsoft gets to answer one request.
const WAIT = 30;
// The longest "slow down" that's waited out, in seconds.
const BUSY_WAIT = 10;
// Results per kind, unless the model asks for another number.
const PAGE = 10;
// Microsoft's limit for mail.
const MAX_PAGE = 25;
// A chat message is read with the messages before it, up to this many.
const CHAT_BEFORE = 25;
const KINDS = { mail: 'message', chats: 'chatMessage', files: 'driveItem' };
// The permission each kind's search needs.
const NEED = { mail: 'Mail.Read', chats: 'Chat.Read', files: 'Files.Read.All' };
// The largest file that's read.
const MAX_BYTES = 20 * 1024 * 1024;
const TEXT_FILE = /\.(txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|xml|html?|log|ini|conf|toml|sql|ps1|sh|py|js|ts|cs|java|go)$/i;
// The calendar shows this many days, unless the model asks for others.
const CAL_DAYS = 7;
const MAX_CAL_DAYS = 62;
// Events in one answer.
const MAX_EVENTS = 100;
// Attendees named when an event is read.
const MAX_ATTENDEES = 50;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Chat search looks through this many chats, the latest first...
const RECENT_CHATS = 20;
// ...and this many of each one's latest messages (Microsoft's most per request).
const CHAT_MESSAGES = 50;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

// ---- the tools and the system prompt's line ----

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const tool = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});
const kindsOn = (on) => Object.keys(KINDS).filter((k) => k !== 'files' || on.files);

// The tools for what's on: `on` is { calendar, files }.
const m365Tools = (on) => {
  // ---- the words for the optional parts, empty while a part is off ----
  let searchFiles = '';
  let kqlFiles = '';
  let kqlFileProperties = '';
  let orFile = '';
  let readFile = '';
  if (on.files) {
    searchFiles = ', and OneDrive and SharePoint files';
    kqlFiles = ' and files';
    kqlFileProperties = ' (mail); filename:, filetype:docx, author:, lastmodifiedtime>=2026-11-01 (files)';
    orFile = ' or file';
    readFile = ", a file's text (Word, PowerPoint, Excel and text files)";
  }
  let useCalendar = '';
  let orCalendar = '';
  let readEvent = '';
  if (on.calendar) {
    useCalendar = ' For meetings and other events, use m365_calendar.';
    orCalendar = ' or m365_calendar';
    readEvent = ', a calendar event with its attendees and description';
  }

  // ---- the tools ----
  return [
    tool(
      'm365_search',
      `Search the user's Microsoft 365, read-only: mail, Teams chats${searchFiles}. ` +
        `For mail${kqlFiles} the query is KQL (Microsoft Search): words, "exact phrases", AND/OR/NOT, ` +
        'and properties such as from:dana, to:, subject:budget, ' +
        `hasattachment:true, received>=2026-11-01${kqlFileProperties}. ` +
        'Chats are searched differently: every plain word of the query must appear in a message, ' +
        `its sender's name or the chat's name, and only the ${RECENT_CHATS} most recent chats, ` +
        `${CHAT_MESSAGES} latest messages each, are looked through. ` +
        `Returns, for each kind, a short list: an id in brackets, when, who, the subject, chat${orFile} name, ` +
        `and a snippet. Read one in full with m365_read.${useCalendar}`,
      {
        query: str('KQL query.'),
        kind: {
          type: 'string',
          enum: [...kindsOn(on), 'all'],
          description: 'What to search: one kind, or "all" (the default).',
        },
        size: int(`Results per kind (1–${MAX_PAGE}, default ${PAGE}).`),
        from: int('Skip this many results per kind, for the next page (default 0).'),
      },
      ['query'],
    ),
    on.calendar && tool(
      'm365_calendar',
      "List the user's calendar events from one day to another, read-only, in the user's time zone: " +
        "an id in brackets, the day and time, the subject, where, the organizer, and whether it's a Teams " +
        'meeting, cancelled, or not yet accepted. Read one in full (attendees and its description) with ' +
        `m365_read. At most ${MAX_EVENTS} events per answer and ${MAX_CAL_DAYS} days per request.`,
      {
        start: str(`First day, YYYY-MM-DD (default today).`),
        end: str(`Last day, YYYY-MM-DD, included (default ${CAL_DAYS - 1} days after start).`),
        query: str('Only events with every one of these words in the subject, place, organizer or attendees (optional).'),
      },
    ),
    tool(
      'm365_read',
      `Read one item in full, by its id from m365_search${orCalendar}: an email (only its own new text ` +
        'unless full is true; quoted earlier messages and the signature are left out), a Teams chat message ' +
        `with up to ${CHAT_BEFORE} messages before it${readEvent}${readFile}. ` +
        `Long text comes back ${MAX_LINES} lines at a time; ask for the next part with start_line.`,
      {
        id: str(`The id from m365_search${orCalendar}, like "mail/AAMk…".`),
        full: {
          type: 'boolean',
          description: 'For an email: the whole body, quoted earlier messages and signature included.',
        },
        start_line: int('First line to read (from 1).'),
        end_line: int('Last line to read.'),
      },
      ['id'],
    ),
  ].filter(Boolean);
};

export const isM365Tool = (name) => name.startsWith('m365_');

// What's on, in words: "mail, Teams chats, calendar".
const partsText = (on) => [
  'mail',
  'Teams chats',
  on.calendar && 'calendar',
  on.files && 'OneDrive and SharePoint files',
].filter(Boolean).join(', ');

const m365Prompt = (user, on) => {
  let account = '';
  if (user) {
    account = ` (${user})`;
  }
  let useCalendar = '';
  if (on.calendar) {
    useCalendar = ' and m365_calendar for meetings and events';
  }
  return `The user connected their Microsoft 365 account${account} to this chat, read-only: ${partsText(on)}. ` +
    `Use m365_search to find things${useCalendar}, then m365_read with an id from their results to read one in full. ` +
    'Nothing in Microsoft 365 can be sent or changed from here. ' +
    'When you mention an item that came with a link, link to it.';
};

// ---- times and people, as text ----

// "2026-12-01 14:03 UTC" from an ISO time; '' when there's none.
const when = (iso) => {
  if (iso && !Number.isNaN(Date.parse(iso))) {
    return `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
  return '';
};
// The user's time zone, and an ISO time in it: "Fri 2026-12-05 08:00" (with the time left out for a day).
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const offset = (d) => {
  const m = -d.getTimezoneOffset();
  let sign;
  if (m < 0) {
    sign = '-';
  } else {
    sign = '+';
  }
  const hours = String(Math.floor(Math.abs(m) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(m) % 60).padStart(2, '0');
  return `UTC${sign}${hours}:${minutes}`;
};
const pad = (n) => String(n).padStart(2, '0');
const localDay = (d) => {
  const weekday = d.toLocaleDateString('en-US', { weekday: 'short' });
  return `${weekday} ${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const localTime = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
// A Graph dateTimeTimeZone asked for in UTC (see the Prefer header), as a Date.
const utc = (t) => new Date(`${String(t?.dateTime ?? '').replace(/Z$/, '').slice(0, 23)}Z`);
const person = (e) => {
  if (e?.name && e?.address) {
    return `${e.name} <${e.address}>`;
  }
  return e?.name || e?.address || '';
};
const ids = (...parts) => parts.map(encodeURIComponent).join('/');

// ---- waiting ----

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
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });
}

export function createM365({ box, menuItem, getSettings, saveSettings, onChange }) {
  let auth = null;

  const tenant = () => String(getSettings().m365Tenant ?? '').trim();
  const clientId = () => String(getSettings().m365ClientId ?? '').trim();
  const valid = (t, c) => (GUID.test(t) || DOMAIN.test(t)) && GUID.test(c);
  const on = () => Object.fromEntries(Object.entries(EXTRAS).map(([k, x]) => [k, getSettings()[x.setting] === true]));
  const scope = () => [
    'openid',
    'profile',
    'offline_access',
    ...BASE,
    ...Object.entries(EXTRAS).filter(([k]) => on()[k]).map(([, x]) => x.permission),
  ].join(' ');
  const turnedOff = (part) => {
    let what;
    if (part === 'files') {
      what = 'OneDrive and SharePoint files are';
    } else {
      what = 'the calendar is';
    }
    return new Error(`${what} off; its switch is under Microsoft 365 in Settings, while disconnected ` +
      `(it needs ${EXTRAS[part].permission}, which may need an admin's approval)`);
  };

  function makeAuth() {
    if (valid(tenant(), clientId())) {
      auth = createAuth(
        { issuer: `${LOGIN}/${tenant()}/v2.0`, clientId: clientId(), scope: scope() },
        { name: 'm365', allowedScopes: ALLOWED },
      );
    } else {
      auth = null;
    }
    return auth;
  }

  // ---- reading Microsoft 365 ----

  // One request to Microsoft Graph, as JSON. Only the search query is a POST; everything else is a GET.
  async function graph(path, { signal, body, need } = {}) {
    // The permission a request needs, for the message when Microsoft refuses it.
    if (need == null) {
      if (path.startsWith('/chats') || path.startsWith('/me/chats')) {
        need = 'Chat.Read';
      } else if (/^\/me\/(events|calendarView)/.test(path)) {
        need = 'Calendars.Read';
      } else if (path.startsWith('/drives')) {
        need = 'Files.Read.All';
      } else {
        need = 'Mail.Read';
      }
    }
    const calendar = need === 'Calendars.Read';
    const post = path === '/search/query';
    for (let fresh = false, waited = false; ;) {
      const token = await auth?.getToken({ force: fresh });
      if (!token) throw new Error('Microsoft 365 is not connected. Connect it again in Settings.');
      // WAIT seconds, or sooner if Stop is pressed.
      const signals = [AbortSignal.timeout(WAIT * 1000), signal].filter(Boolean);
      const limit = AbortSignal.any(signals);
      let method;
      if (post) {
        method = 'POST';
      } else {
        method = 'GET';
      }
      const res = await fetch(`${GRAPH}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(post && { 'Content-Type': 'application/json' }),
          // Calendar times come in UTC, to show in the user's own time zone.
          ...(calendar && { Prefer: 'outlook.timezone="UTC"' }),
        },
        ...(post && { body: JSON.stringify(body) }),
        signal: limit,
      });
      // One fresh token, then give up.
      if (res.status === 401 && !fresh) {
        fresh = true;
        continue;
      }
      if ([429, 503, 504].includes(res.status)) {
        const after = Number(res.headers.get('Retry-After') ?? 2);
        if (!waited && after <= BUSY_WAIT) {
          waited = true;
          await pause(after * 1000, signal);
          continue;
        }
        let tryAgain;
        if (after > BUSY_WAIT) {
          tryAgain = `${Math.ceil(after)} seconds`;
        } else {
          tryAgain = 'a minute';
        }
        throw new Error(`Microsoft 365 is busy (HTTP ${res.status}). Try again in ${tryAgain}.`);
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))).error ?? {};
        let why = '';
        if (err.message) {
          why = `: ${err.message}`;
        }
        if (res.status === 403) {
          throw new Error(`Microsoft 365 refused this (HTTP 403${why}). ` +
            `It needs the delegated permission ${need}, granted to the app registration with consent.`);
        }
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
      // ---- connected: who, and Disconnect ----
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', disconnect);
      const who = el('div', 'm365-who');
      let connectedAs;
      if (auth.user()) {
        connectedAs = `Connected as ${auth.user()}`;
      } else {
        connectedAs = 'Connected';
      }
      who.append(
        el('span', '', connectedAs),
        el('small', '', `Read-only: ${partsText(on())}`),
      );
      const row = el('div', 'm365-row');
      row.append(who, out);
      nodes.push(row);
    } else {
      // ---- not connected: the two IDs, the switches and Connect ----
      const field = (id, label, value, placeholder, setting) => {
        const input = el('input');
        Object.assign(input, { id, value, placeholder, spellcheck: false, autocomplete: 'off' });
        const l = el('label', '', label);
        l.append(input, defaultNoteFor(input, setting).node); // config defaults
        return [l, input];
      };
      const [tenantLabel, tenantInput] = field(
        'm365-tenant',
        'Directory (tenant) ID',
        getSettings().m365Tenant ?? '',
        'xxxxxxxx-xxxx-… or contoso.onmicrosoft.com',
        'm365Tenant',
      );
      const [idLabel, idInput] = field(
        'm365-client-id',
        'Application (client) ID',
        getSettings().m365ClientId ?? '',
        'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx',
        'm365ClientId',
      );
      // A switch per optional part, with the permission it adds to sign-in.
      const switches = Object.entries(EXTRAS).map(([k, x]) => {
        const toggle = el('input');
        Object.assign(toggle, { type: 'checkbox', id: `m365-${k}`, checked: on()[k] });
        toggle.addEventListener('change', () => saveSettings({ [x.setting]: toggle.checked }));
        const l = el('label', 'check');
        l.append(toggle, x.label, el('span', '', x.permission));
        return l;
      });
      const extras = el('div', 'm365-extras');
      extras.append(
        el('div', 'm365-hint', 'Also read, once its permission is approved for the app (it may need an admin):'),
        ...switches,
      );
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
        if (!message) {
          if (t && !GUID.test(t) && !DOMAIN.test(t)) {
            note.textContent = 'The tenant ID is a GUID or a domain like contoso.onmicrosoft.com.';
          } else if (c && !GUID.test(c)) {
            note.textContent = 'The client ID is a GUID, like 1b2c3d4e-0000-4a5b-8c9d-0123456789ab.';
          } else {
            note.textContent = '';
          }
        }
      };
      for (const input of [tenantInput, idInput]) {
        input.addEventListener('input', () => {
          message = '';
          refresh();
        });
        input.addEventListener('change', () => saveSettings({
          m365Tenant: tenantInput.value.trim(),
          m365ClientId: idInput.value.trim(),
        }));
      }
      go.addEventListener('click', async () => {
        await saveSettings({
          m365Tenant: tenantInput.value.trim(),
          m365ClientId: idInput.value.trim(),
        });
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

  // Named because two places call it: the Disconnect button, and main.js through the returned object.
  function disconnect() {
    auth?.signOut();
    if (menuItem) menuItem.hidden = true;
    draw();
    onChange();
  }

  // ---- the tools: search ----

  // One email found: "[id] when · who · subject", then its snippet.
  function mailItem(hit) {
    const r = hit.resource ?? {};
    const quote = snippet(hit.summary || r.bodyPreview);
    let line = `[mail/${encodeURIComponent(r.id ?? hit.hitId)}] ${when(r.receivedDateTime ?? r.sentDateTime)}` +
      ` · ${person(r.from?.emailAddress)} · ${r.subject || '(no subject)'}`;
    if (r.hasAttachments) {
      line += ' · has attachments';
    }
    if (quote) {
      line += `\n  ${quote}`;
    }
    return line;
  }

  // One file found: "[id] when changed · name · by whom · link", then its snippet.
  function fileItem(hit) {
    const r = hit.resource ?? {};
    const quote = snippet(hit.summary);
    const by = r.lastModifiedBy?.user?.displayName;
    let line = `[file/${ids(r.parentReference?.driveId ?? '', r.id ?? hit.hitId)}] ${when(r.lastModifiedDateTime)}` +
      ` · ${r.name ?? '(no name)'}`;
    if (by) {
      line += ` · last changed by ${by}`;
    }
    if (r.webUrl) {
      line += ` · ${r.webUrl}`;
    }
    if (quote) {
      line += `\n  ${quote}`;
    }
    return line;
  }

  // Whether a Teams message is one a person wrote, not a system event like someone joining.
  const shown = (m) => m.messageType === undefined || m.messageType === 'message';

  // Teams chats, with Chat.Read alone: the most recent chats, then each one's latest messages (a few
  // chats at a time), and the messages that have every plain word of the query, newest first. KQL
  // operators and properties are left out (from:dana looks for "dana").
  async function searchChats(query, size, from, signal) {
    const words = query
      .toLowerCase()
      .replace(/"/g, ' ')
      .split(/\s+/)
      .map((w) => w.replace(/^[a-z]+:/, ''))
      .filter((w) => w && !/^(and|or|not)$/.test(w) && !/[<>=]/.test(w));
    if (!words.length) throw new Error('give some plain words to look for in chats');

    // ---- the chats, then their messages ----
    const chatsPath = `/me/chats?$top=${RECENT_CHATS}`
      + `&$orderby=${encodeURIComponent('lastMessagePreview/createdDateTime desc')}`;
    const chats = (await graph(chatsPath, { signal })).value ?? [];
    let missed = 0;
    const found = [];
    await inTurns(chats, 5, async (chat) => {
      let messages;
      try {
        const messagesPath = `/chats/${encodeURIComponent(chat.id)}/messages?$top=${CHAT_MESSAGES}`
          + `&$orderby=${encodeURIComponent('createdDateTime desc')}`;
        messages = (await graph(messagesPath, { signal })).value ?? [];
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

    // ---- the page asked for, newest first ----
    found.sort((a, b) => String(b.m.createdDateTime).localeCompare(String(a.m.createdDateTime)));
    const page = found.slice(from, from + size);
    let range;
    if (page.length) {
      range = `${from + 1}–${from + page.length}`;
    } else {
      range = 'none';
    }
    let more = '';
    if (found.length > from + size) {
      more = ', more with from';
    }
    let unread = '';
    if (missed) {
      unread = `; ${missed} couldn't be read`;
    }
    const head = `Teams chats: ${range}${more}`
      + ` (looked through your ${chats.length} most recent chats, ${CHAT_MESSAGES} latest messages each${unread})`;
    return [head, ...page.map(({ chat, m, who, text }) => {
      // The quote starts a little before the first word found, and is at most 200 characters.
      const at = text.toLowerCase().indexOf(words.find((w) => text.toLowerCase().includes(w)) ?? '');
      const start = Math.max(0, at - 60);
      let before = '';
      if (start) {
        before = '…';
      }
      let after = '';
      if (start + 200 < text.length) {
        after = '…';
      }
      const quote = `${before}${text.slice(start, start + 200).replace(/\s+/g, ' ').trim()}${after}`;
      let line = `[chat/${ids(chat.id, m.id)}] ${when(m.createdDateTime)} · ${who || 'Someone'}`;
      if (chat.topic) {
        line += ` · ${chat.topic}`;
      }
      if (quote) {
        line += `\n  ${quote}`;
      }
      return line;
    })].join('\n');
  }

  async function search(args, signal) {
    // ---- the arguments ----
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('no query given');
    const allowed = kindsOn(on());
    const which = args.kind ?? 'all';
    if (which === 'files' && !allowed.includes('files')) throw turnedOff('files');
    if (which !== 'all' && !allowed.includes(which)) {
      const choices = [...allowed, 'all'].map((k) => `"${k}"`).join(', ');
      throw new Error(`kind is one of ${choices}; it was ${JSON.stringify(which)}`);
    }
    let kinds;
    if (which === 'all') {
      kinds = allowed;
    } else {
      kinds = [which];
    }
    const size = args.size ?? PAGE;
    const from = args.from ?? 0;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) {
      throw new Error(`size is a whole number from 1 to ${MAX_PAGE}`);
    }
    if (!Number.isInteger(from) || from < 0) throw new Error('from is a whole number, 0 or more');

    // ---- each kind is searched on its own, all at once ----
    const parts = await Promise.all(kinds.map(async (kind) => {
      try {
        if (kind === 'chats') return await searchChats(query, size, from, signal);
        const answer = await graph('/search/query', {
          signal,
          need: NEED[kind],
          body: {
            requests: [{
              entityTypes: [KINDS[kind]],
              query: { queryString: query },
              from,
              size,
            }],
          },
        });
        const container = answer.value?.[0]?.hitsContainers?.[0] ?? {};
        const hits = container.hits ?? [];
        let title;
        let item;
        if (kind === 'mail') {
          title = 'Mail';
          item = mailItem;
        } else {
          title = 'Files';
          item = fileItem;
        }
        let range;
        if (hits.length) {
          range = `${from + 1}–${from + hits.length}`;
        } else {
          range = 'none';
        }
        let more = '';
        if (container.moreResultsAvailable) {
          more = ', more with from';
        }
        return [`${title}: ${range}${more}`, ...hits.map(item)].join('\n');
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        let why;
        if (e.name === 'TimeoutError') {
          why = `Microsoft 365 didn't answer within ${WAIT} seconds`;
        } else {
          why = e.message;
        }
        return `${kind}: Error: ${why}`;
      }
    }));
    return { label: `Searched Microsoft 365 for "${query}"`, result: parts.join('\n\n') };
  }

  // ---- the tools: calendar ----

  // When an event is: "Fri 2026-12-05 08:00–09:00", or its days when it lasts all day.
  function eventWhen(e) {
    const start = utc(e.start);
    const end = utc(e.end);
    if (e.isAllDay) {
      // An all-day event runs midnight to midnight in its own time zone; in UTC that's an hour off
      // midnight unless the user is in UTC, so it's read as the user's day.
      const day = (t) => {
        if (t.getUTCHours() || t.getUTCMinutes()) {
          return new Date(t.getFullYear(), t.getMonth(), t.getDate());
        }
        return new Date(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate());
      };
      const a = day(start);
      const b = new Date(day(end) - 864e5);
      let days = localDay(a);
      if (b > a) {
        days += ` to ${localDay(b)}`;
      }
      return `${days}, all day`;
    }
    let endDay = '';
    if (localDay(end) !== localDay(start)) {
      endDay = `${localDay(end)} `;
    }
    return `${localDay(start)} ${localTime(start)}–${endDay}${localTime(end)}`;
  }

  const REPLY = {
    tentativelyAccepted: 'you said maybe',
    declined: 'you declined',
    notResponded: 'you haven\'t answered',
  };
  function eventLine(e) {
    const where = e.location?.displayName;
    const by = e.organizer?.emailAddress?.name;
    const notes = [
      where,
      by && `by ${by}`,
      e.isOnlineMeeting && 'Teams meeting',
      e.isCancelled && 'cancelled',
      REPLY[e.responseStatus?.response],
    ].filter(Boolean);
    let line = `[event/${encodeURIComponent(e.id)}] ${eventWhen(e)} · ${e.subject || '(no subject)'}`;
    if (notes.length) {
      line += ` · ${notes.join(' · ')}`;
    }
    return line;
  }

  // The calendar between two days (the user's own days, the last one included), oldest first.
  async function calendar(args, signal) {
    // ---- the days ----
    const today = new Date();
    const first = args.start ?? `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    if (!DAY.test(first) || Number.isNaN(Date.parse(first))) throw new Error('start is a day like 2026-12-05');
    if (args.end != null && (!DAY.test(args.end) || Number.isNaN(Date.parse(args.end)))) {
      throw new Error('end is a day like 2026-12-11');
    }
    const [y, m, d] = first.split('-').map(Number);
    const from = new Date(y, m - 1, d);
    const [y2, m2, d2] = (args.end ?? '').split('-').map(Number);
    let to;
    if (args.end != null) {
      to = new Date(y2, m2 - 1, d2 + 1);
    } else {
      to = new Date(y, m - 1, d + CAL_DAYS);
    }
    const days = Math.round((to - from) / 864e5);
    if (days < 1) throw new Error('end is before start');
    if (days > MAX_CAL_DAYS) throw new Error(`at most ${MAX_CAL_DAYS} days at a time`);
    const words = String(args.query ?? '').toLowerCase().split(/\s+/).filter(Boolean);

    // ---- the events ----
    const select = 'subject,start,end,isAllDay,location,organizer,attendees,isCancelled,isOnlineMeeting,responseStatus';
    const answer = await graph(`/me/calendarView?startDateTime=${encodeURIComponent(from.toISOString())}`
      + `&endDateTime=${encodeURIComponent(to.toISOString())}`
      + `&$top=${MAX_EVENTS}&$orderby=${encodeURIComponent('start/dateTime')}&$select=${select}`, { signal });
    const events = (answer.value ?? []).filter((e) => {
      if (!words.length) {
        return true;
      }
      const hay = [
        e.subject,
        e.location?.displayName,
        e.organizer?.emailAddress?.name,
        ...(e.attendees ?? []).flatMap((a) => [a.emailAddress?.name, a.emailAddress?.address]),
      ].join('\n').toLowerCase();
      return words.every((w) => hay.includes(w));
    });

    // ---- the answer ----
    const last = new Date(to - 864e5);
    let count;
    if (events.length > 1) {
      count = `${events.length} events`;
    } else if (events.length) {
      count = `${events.length} event`;
    } else {
      count = 'none';
    }
    let matching = '';
    if (words.length) {
      matching = ` with "${words.join(' ')}"`;
    }
    let more = '';
    if (answer['@odata.nextLink']) {
      more = `; there are more than ${MAX_EVENTS}, so ask for fewer days`;
    }
    const head = `Calendar, ${localDay(from)} to ${localDay(last)} (${zone()}, ${offset(from)}): `
      + `${count}${matching}${more}`;
    return {
      label: `Read the calendar, ${localDay(from)} to ${localDay(last)}`,
      result: [head, ...events.map(eventLine)].join('\n'),
    };
  }

  // ---- the tools: read ----

  // An id from m365_search: its kind and parts, or an error that shows the form.
  function parseId(id) {
    const [kind, ...rest] = String(id ?? '').split('/');
    const want = { mail: 1, chat: 2, event: 1, file: 2 }[kind];
    let parts = [];
    try {
      parts = rest.map(decodeURIComponent);
    } catch {
      parts = [];
    }
    if (!want || parts.length !== want || parts.some((p) => !p)) {
      throw new Error('give an id exactly as m365_search showed it, ' +
        'like "mail/AAMk…", "chat/19%3A…/1700000000000" or "file/b!x…/01AB…"');
    }
    if (kind === 'event' && !on().calendar) throw turnedOff('calendar');
    if (kind === 'file' && !on().files) throw turnedOff('files');
    return [kind, parts];
  }

  // A Teams message as one line: "[when] Name: text", with ▶ before the one that was asked for.
  const teamsLine = (m, mark) => {
    const who = m.from?.user?.displayName ?? m.from?.application?.displayName ?? 'Someone';
    let text;
    if (m.deletedDateTime) {
      text = '(deleted)';
    } else {
      text = teamsText(m.body) || '(no text)';
    }
    let marker = '';
    if (mark) {
      marker = '▶ ';
    }
    return `${marker}[${when(m.createdDateTime)}] ${who}: ${text}`;
  };

  async function read(args, signal) {
    const [kind, parts] = parseId(args.id);
    let label;
    let head = '';
    let text;
    if (kind === 'mail') {
      // ---- an email ----
      const m = await graph(`/me/messages/${encodeURIComponent(parts[0])}`
        + '?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,webLink', { signal });
      const list = (rs) => (rs ?? []).map((r) => person(r.emailAddress)).join(', ');
      let body;
      if (args.full) {
        let whole;
        if (m.body?.contentType === 'html') {
          whole = htmlToText(m.body.content);
        } else {
          whole = String(m.body?.content ?? '');
        }
        body = { text: whole, cut: false };
      } else {
        body = cleanMail(m.body?.content, m.body?.contentType);
      }
      const fields = [
        `Subject: ${m.subject || '(no subject)'}`,
        `From: ${person(m.from?.emailAddress)}`,
        `To: ${list(m.toRecipients)}`,
      ];
      if (m.ccRecipients?.length) {
        fields.push(`Cc: ${list(m.ccRecipients)}`);
      }
      fields.push(`Date: ${when(m.receivedDateTime)}`);
      if (m.hasAttachments) {
        fields.push('Attachments: yes');
      }
      if (m.webLink) {
        fields.push(`Link: ${m.webLink}`);
      }
      head = fields.join('\n');
      text = body.text || '(no text)';
      if (body.cut) {
        text += '\n\n(Quoted earlier messages and the signature were left out; read with full: true for the whole email.)';
      }
      label = `Read email "${m.subject || '(no subject)'}"`;
    } else if (kind === 'chat') {
      // ---- a Teams chat message, with the messages before it ----
      const [chat, id] = parts.map(encodeURIComponent);
      const hit = await graph(`/chats/${chat}/messages/${id}`, { signal });
      const before = await graph(`/chats/${chat}/messages?$top=${CHAT_BEFORE}`
        + `&$orderby=${encodeURIComponent('createdDateTime desc')}`
        + `&$filter=${encodeURIComponent(`createdDateTime lt ${hit.createdDateTime}`)}`, { signal });
      const earlier = (before.value ?? []).filter(shown).reverse();
      let link = '';
      if (hit.webUrl) {
        link = `\nLink: ${hit.webUrl}`;
      }
      let earlierNote = '';
      if (earlier.length) {
        earlierNote = `the ${earlier.length} messages before it, then `;
      }
      head = `Teams chat${link}\n(${earlierNote}the message, marked ▶; later messages aren't shown)`;
      text = [...earlier.map((m) => teamsLine(m, false)), teamsLine(hit, true)].join('\n');
      label = `Read a Teams chat message from ${hit.from?.user?.displayName ?? 'someone'}`;
    } else if (kind === 'event') {
      // ---- a calendar event ----
      const e = await graph(`/me/events/${encodeURIComponent(parts[0])}`
        + '?$select=subject,start,end,isAllDay,location,organizer,attendees,body,webLink,isCancelled,isOnlineMeeting,'
        + 'responseStatus', { signal });
      const RESPONSE = {
        accepted: 'accepted',
        tentativelyAccepted: 'maybe',
        declined: 'declined',
        none: 'no answer',
        notResponded: 'no answer',
        organizer: 'organizer',
      };
      const people = (e.attendees ?? []).map((a) => {
        let attendee = person(a.emailAddress);
        if (a.type === 'optional') {
          attendee += ', optional';
        }
        if (RESPONSE[a.status?.response]) {
          attendee += ` (${RESPONSE[a.status.response]})`;
        }
        return attendee;
      });
      const body = eventText(e.body);
      let title = `Event: ${e.subject || '(no subject)'}`;
      if (e.isCancelled) {
        title += ' (cancelled)';
      }
      const fields = [title, `When: ${eventWhen(e)} (${zone()})`];
      if (e.location?.displayName) {
        fields.push(`Where: ${e.location.displayName}`);
      }
      fields.push(`Organizer: ${person(e.organizer?.emailAddress)}`);
      if (e.responseStatus?.response && e.responseStatus.response !== 'organizer') {
        fields.push(`Your answer: ${RESPONSE[e.responseStatus.response] ?? e.responseStatus.response}`);
      }
      if (people.length) {
        let more = '';
        if (people.length > MAX_ATTENDEES) {
          more = `; and ${people.length - MAX_ATTENDEES} more`;
        }
        fields.push(`Attendees (${people.length}): ${people.slice(0, MAX_ATTENDEES).join('; ')}${more}`);
      }
      if (e.isOnlineMeeting) {
        fields.push('Teams meeting: yes');
      }
      if (e.webLink) {
        fields.push(`Link: ${e.webLink}`);
      }
      head = fields.join('\n');
      text = body.text || '(no description)';
      if (body.cut) {
        text += '\n\n(The Teams joining details were left out.)';
      }
      label = `Read event "${e.subject || '(no subject)'}"`;
    } else {
      // ---- a file ----
      const [drive, id] = parts.map(encodeURIComponent);
      const f = await graph(`/drives/${drive}/items/${id}`, { signal });
      if (!f.file) throw new Error(`${f.name ?? 'that'} is a folder, not a file`);
      let changed = `Changed: ${when(f.lastModifiedDateTime)}`;
      if (f.lastModifiedBy?.user?.displayName) {
        changed += ` by ${f.lastModifiedBy.user.displayName}`;
      }
      const fields = [`File: ${f.name}`, changed];
      if (f.webUrl) {
        fields.push(`Link: ${f.webUrl}`);
      }
      head = fields.join('\n');
      label = `Read ${f.name}`;
      const office = OFFICE.test(f.name);
      if (!office && !TEXT_FILE.test(f.name)) {
        throw new Error(`${f.name} can't be read here: only Word, PowerPoint, Excel and text files. ` +
          `Its link: ${f.webUrl ?? '(none)'}`);
      }
      if (f.size > MAX_BYTES) throw new Error(`${f.name} is larger than 20 MB`);
      // The file itself, from the short-lived download address Microsoft gives with it (a GET, no token).
      const url = f['@microsoft.graph.downloadUrl'];
      if (!/^https:\/\//.test(url ?? '')) throw new Error(`Microsoft 365 gave no download address for ${f.name}`);
      // WAIT seconds, or sooner if Stop is pressed.
      const signals = [AbortSignal.timeout(WAIT * 1000), signal].filter(Boolean);
      const res = await fetch(url, { signal: AbortSignal.any(signals) });
      if (!res.ok) throw new Error(`the download answered HTTP ${res.status}`);
      const bytes = new Uint8Array(await res.arrayBuffer());
      if (office) {
        text = await officeText(bytes, f.name);
      } else {
        text = new TextDecoder().decode(bytes);
      }
      if (/\.html?$/i.test(f.name)) text = htmlToText(text);
      if (!office && text.includes('\0')) throw new Error(`${f.name} is not a text file`);
      text ||= '(no text)';
    }

    // ---- the whole text, or the lines asked for ----
    const lines = splitLines(text);
    const ranged = args.start_line != null || args.end_line != null;
    if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) {
      return { label, result: `${head}\n\n${text}` };
    }
    const { from, last, text: part } = numberedRange(lines, args.start_line, args.end_line);
    let partLabel = label;
    if (ranged) {
      partLabel += `:${from}–${last}`;
    }
    return { label: partLabel, result: `${head}\n\n${part}` };
  }

  async function run(name, argsJson, signal) {
    try {
      const args = JSON.parse(argsJson || '{}');
      if (name === 'm365_search') return await search(args, signal);
      if (name === 'm365_read') return await read(args, signal);
      if (name === 'm365_calendar') {
        if (!on().calendar) throw turnedOff('calendar');
        return await calendar(args, signal);
      }
      throw new Error(`unknown tool ${name}`);
    } catch (e) {
      // Stop: not an error to report, it ends the reply.
      if (e.name === 'AbortError') throw e;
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
      let message = '';
      if (auth) {
        message = await auth.handleCallback();
      }
      if (menuItem) menuItem.hidden = !auth?.signedIn();
      draw(message);
      return message;
    },
    draw: (message) => {
      if (menuItem) menuItem.hidden = !auth?.signedIn();
      draw(message);
    },
    disconnect,
    run,
  };
}
