// Microsoft 365, read-only: mail and Teams chats. Each person connects their own account in Settings
// with the tenant and client ID of an Entra app registration (single-page application, redirect URI
// this page's address, delegated Mail.Read and Chat.Read), then turns it on per chat from the + menu.
// That chat gets m365_search and m365_read. Every request is a GET, except the POST that Microsoft
// Search takes its query in. Chats aren't searched with Microsoft Search, which would need an admin's
// ChannelMessage.Read.All: the most recent chats are read and their messages matched here.
import { el } from '../dom.js';
import { createSignIn } from '../signin.js';
import { tool, str, int, RANGE, readResult, timeLimit, WAIT } from '../read.js';

const GRAPH = 'https://graph.microsoft.com/v1.0';
const SCOPE = 'openid profile offline_access Mail.Read Chat.Read';
// A token that can do anything else is refused.
const ALLOWED = ['openid', 'profile', 'email', 'offline_access', 'User.Read', 'Mail.Read', 'Chat.Read'];
// Results per kind, unless the model asks for another number; 25 is Microsoft's most for mail.
const PAGE = 10;
const MAX_PAGE = 25;
// Chat search looks through this many chats, the latest first, and this many messages of each.
const RECENT_CHATS = 20;
const CHAT_MESSAGES = 50;
// A chat message is read with this many messages before it.
const CHAT_BEFORE = 25;
// The longest "slow down" that's waited out, in seconds.
const BUSY_WAIT = 10;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DOMAIN = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

const TOOLS = [
  tool('m365_search', "Search the user's Microsoft 365, read-only: mail and Teams chats. " +
    'For mail the query is KQL (Microsoft Search): words, "exact phrases", AND/OR/NOT, and properties such as ' +
    'from:dana, to:, subject:budget, hasattachment:true, received>=2026-11-01. ' +
    "Chats are searched differently: every plain word must appear in a message, its sender's name or the chat's " +
    `name, and only the ${RECENT_CHATS} most recent chats, ${CHAT_MESSAGES} latest messages each, are looked ` +
    'through. Returns a short list per kind: an id in brackets, when, who, the subject or chat name, and a ' +
    'snippet. Read one in full with m365_read.', {
    query: str('KQL query.'),
    kind: { type: 'string', enum: ['mail', 'chats', 'all'], description: 'What to search (default "all").' },
    size: int(`Results per kind (1–${MAX_PAGE}, default ${PAGE}).`),
    from: int('Skip this many results per kind, for the next page (default 0).'),
  }, ['query']),
  tool('m365_read', 'Read one item in full, by its id from m365_search: an email (only its own new text ' +
    'unless full is true; quoted earlier messages and the signature are left out), or a Teams chat message ' +
    `with up to ${CHAT_BEFORE} messages before it. Long text comes back 1000 lines at a time.`, {
    id: str('The id from m365_search, like "mail/AAMk…".'),
    full: { type: 'boolean', description: 'For an email: the whole body, quotes and signature included.' },
    ...RANGE,
  }, ['id']),
];

// ---- Microsoft's text, cleaned for the model ----

const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'IMG', 'SVG',
  'ATTACHMENT']);
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'H1', 'H2',
  'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'TR', 'PRE', 'BLOCKQUOTE', 'HR', 'DL', 'DT', 'DD', 'FIGURE',
  'ADDRESS', 'CENTER']);
// Where an email's quoted earlier messages start, and its signature, in Outlook, Gmail, Thunderbird
// and Apple Mail.
const QUOTE_START = '#appendonsend, #divRplyFwdMsg, .gmail_quote, .moz-cite-prefix, blockquote[type="cite"]';
const SIGNATURE = '#Signature, #signature, .gmail_signature, #ms-outlook-mobile-signature, blockquote';

// No trailing spaces, at most one empty line in a row, none at either end.
const tidy = (text) => text.split('\n')
  .map((l) => l.replace(/[ \t ]+$/, '').replace(/^ +/, ''))
  .join('\n')
  .replace(/\n{3,}/g, '\n\n')
  .trim();

// Plain text from HTML: blocks on their own lines, list items with "- ", table cells split by " | ",
// a link's address after its text when it's a web address that isn't the text itself.
function walkText(root) {
  let out = '';
  const newLine = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      if (pre) out += node.data;
      if (!pre) out += node.data.replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeType !== 1 || SKIP.has(node.tagName)) return;
    const tag = node.tagName;
    if (tag === 'BR') {
      out += '\n';
      return;
    }
    if (BLOCK.has(tag)) newLine();
    if (tag === 'LI') out += '- ';
    for (const child of node.childNodes) walk(child, pre || tag === 'PRE');
    const href = node.getAttribute('href') ?? '';
    if (tag === 'A' && /^https?:\/\//i.test(href) && href !== node.textContent.trim() && href.length <= 300) {
      out += ` (${href})`;
    }
    if (tag === 'TD' || tag === 'TH') out += ' | ';
    if (BLOCK.has(tag)) newLine();
  };
  walk(root, false);
  return tidy(out.replace(/ \| \n/g, '\n'));
}

const htmlToText = (html) => walkText(new DOMParser().parseFromString(String(html ?? ''), 'text/html').body);

const bodyText = (body) => {
  if (body?.contentType === 'html') return htmlToText(body.content);
  return tidy(String(body?.content ?? '').replace(/\r/g, ''));
};

// A line where the earlier, quoted part of an email starts.
const isCutLine = (lines, i) => {
  const l = lines[i].trim();
  return lines[i] === '-- ' || l === '--' || /^-{3,}\s*Original Message\s*-{3,}$/i.test(l) ||
    /^On .{1,300} wrote:$/.test(l) ||
    (/^From: \S/.test(lines[i]) && lines.slice(i + 1, i + 5).some((x) => /^(Sent|Date): /.test(x)));
};

// An email's own new text: { text, cut }, cut being true when quotes or a signature were left out.
// What was cut is never guessed back; the model can read the whole email with full: true.
export function cleanMail(body) {
  let text;
  let cut = false;
  if (body?.contentType === 'html') {
    const doc = new DOMParser().parseFromString(String(body.content ?? ''), 'text/html').body;
    const start = doc.querySelector(QUOTE_START);
    if (start) {
      // The start of the quote and everything after it, up to the body.
      for (let n = start; n && n.tagName !== 'BODY'; n = n.parentNode) {
        while (n.nextSibling) n.nextSibling.remove();
      }
      start.remove();
      cut = true;
    }
    for (const sig of doc.querySelectorAll(SIGNATURE)) {
      sig.remove();
      cut = true;
    }
    text = walkText(doc);
  } else {
    text = bodyText(body);
  }
  let lines = text.split('\n');
  const at = lines.findIndex((_, i) => isCutLine(lines, i));
  if (at >= 0) {
    lines = lines.slice(0, at);
    cut = true;
  }
  const kept = lines.filter((l) => !l.startsWith('>'));
  if (kept.length !== lines.length) cut = true;
  return { text: tidy(kept.join('\n')), cut };
}

// Microsoft Search's snippet: its highlight tags off, "<ddd/>" as "…", on one line.
const snippet = (summary) => String(summary ?? '')
  .replace(/<ddd\/>/g, '…')
  .replace(/<[^>]*>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

// ---- items as text ----

// "2026-12-01 14:03 UTC"
const when = (iso) => {
  if (!iso || Number.isNaN(Date.parse(iso))) return '';
  return `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
};
const person = (e) => {
  if (e?.name && e?.address) return `${e.name} <${e.address}>`;
  return e?.name || e?.address || '';
};
const sender = (m) => m.from?.user?.displayName ?? m.from?.application?.displayName ?? '';
// Ids between the tools: "mail/…" or "chat/…/…", each part URL-encoded.
const idOf = (...parts) => parts.map(encodeURIComponent).join('/');
// A message a person wrote, not a system event like someone joining.
const written = (m) => (m.messageType === undefined || m.messageType === 'message') && !m.deletedDateTime;

function mailLine(hit) {
  const r = hit.resource ?? {};
  let line = `[mail/${encodeURIComponent(r.id ?? hit.hitId)}] ${when(r.receivedDateTime ?? r.sentDateTime)} · ` +
    `${person(r.from?.emailAddress)} · ${r.subject || '(no subject)'}`;
  if (r.hasAttachments) line += ' · has attachments';
  const quote = snippet(hit.summary || r.bodyPreview);
  if (quote) line += `\n  ${quote}`;
  return line;
}

function chatLine({ chat, m, text, words }) {
  // The quote starts a little before the first word found, and is at most 200 characters.
  const at = Math.max(0, text.toLowerCase().indexOf(words.find((w) => text.toLowerCase().includes(w)) ?? '') - 60);
  let quote = text.slice(at, at + 200).replace(/\s+/g, ' ').trim();
  if (at) quote = `…${quote}`;
  if (at + 200 < text.length) quote += '…';
  let line = `[chat/${idOf(chat.id, m.id)}] ${when(m.createdDateTime)} · ${sender(m) || 'Someone'}`;
  if (chat.topic) line += ` · ${chat.topic}`;
  if (quote) line += `\n  ${quote}`;
  return line;
}

// "1–10, more with from", or "none".
function range(from, count, more) {
  if (!count) return 'none';
  let text = `${from + 1}–${from + count}`;
  if (more) text += ', more with from';
  return text;
}

function pause(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new DOMException('Stopped', 'AbortError'));
    }, { once: true });
  });
}

export function createM365(ctx) {
  let signIn = null;
  const tenant = () => String(ctx.settings().m365Tenant ?? '').trim();
  const clientId = () => String(ctx.settings().m365ClientId ?? '').trim();
  const valid = () => (GUID.test(tenant()) || DOMAIN.test(tenant())) && GUID.test(clientId());
  const connected = () => Boolean(signIn?.signedIn());
  const on = (chat) => connected() && Boolean(chat.meta.m365);

  function setUp() {
    signIn = null;
    if (!valid()) return;
    signIn = createSignIn({
      name: 'm365',
      issuer: `https://login.microsoftonline.com/${tenant()}/v2.0`,
      clientId: clientId(),
      scope: SCOPE,
      allowed: ALLOWED,
    });
  }

  // ---- reading Microsoft Graph ----

  // `need` is the permission the request needs, for the message when Microsoft refuses it.
  async function graph(path, { signal, body, need = 'Mail.Read' } = {}) {
    for (let fresh = false, waited = false; ;) {
      const token = await signIn?.token({ force: fresh });
      if (!token) throw new Error('Microsoft 365 is not connected. Connect it again in Settings.');
      const init = { headers: { Authorization: `Bearer ${token}` }, signal: timeLimit(signal) };
      if (body) {
        init.method = 'POST';
        init.headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      const res = await fetch(GRAPH + path, init);
      // One fresh token, then give up.
      if (res.status === 401 && !fresh) {
        fresh = true;
        continue;
      }
      // "Slow down": waited out once, when it asks for no more than BUSY_WAIT seconds.
      if ([429, 503, 504].includes(res.status)) {
        const after = Number(res.headers.get('Retry-After') ?? 2);
        if (!waited && after <= BUSY_WAIT) {
          waited = true;
          await pause(after * 1000, signal);
          continue;
        }
        throw new Error(`Microsoft 365 is busy (HTTP ${res.status}). Try again in a minute.`);
      }
      if (!res.ok) {
        const message = (await res.json().catch(() => ({}))).error?.message;
        let why = '';
        if (message) why = `: ${message}`;
        if (res.status === 403) {
          throw new Error(`Microsoft 365 refused this (HTTP 403${why}). ` +
            `It needs the delegated permission ${need}, granted to the app registration with consent.`);
        }
        throw new Error(`Microsoft 365 answered HTTP ${res.status}${why}`);
      }
      return res.json();
    }
  }

  // ---- m365_search ----

  async function searchMail(query, size, from, signal) {
    const answer = await graph('/search/query', {
      signal,
      body: { requests: [{ entityTypes: ['message'], query: { queryString: query }, from, size }] },
    });
    const found = answer.value?.[0]?.hitsContainers?.[0] ?? {};
    const hits = found.hits ?? [];
    return [`Mail: ${range(from, hits.length, found.moreResultsAvailable)}`, ...hits.map(mailLine)].join('\n');
  }

  // With Chat.Read alone: the latest chats, then each one's latest messages, and those with every plain
  // word of the query, newest first. KQL operators and properties are dropped (from:dana looks for "dana").
  async function searchChats(query, size, from, signal) {
    const words = query.toLowerCase().replace(/"/g, ' ').split(/\s+/)
      .map((w) => w.replace(/^[a-z]+:/, ''))
      .filter((w) => w && !/^(and|or|not)$/.test(w) && !/[<>=]/.test(w));
    if (!words.length) throw new Error('give some plain words to look for in chats');
    const newest = (field) => `&$orderby=${encodeURIComponent(`${field} desc`)}`;
    const chats = (await graph(`/me/chats?$top=${RECENT_CHATS}${newest('lastMessagePreview/createdDateTime')}`,
      { signal, need: 'Chat.Read' })).value ?? [];
    let missed = 0;
    const found = [];
    await Promise.all(chats.map(async (chat) => {
      let messages;
      try {
        messages = (await graph(`/chats/${encodeURIComponent(chat.id)}/messages?$top=${CHAT_MESSAGES}` +
          newest('createdDateTime'), { signal, need: 'Chat.Read' })).value ?? [];
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        missed++;
        return;
      }
      for (const m of messages.filter(written)) {
        const text = bodyText(m.body);
        const hay = `${sender(m)}\n${chat.topic ?? ''}\n${text}`.toLowerCase();
        if (words.every((w) => hay.includes(w))) found.push({ chat, m, text, words });
      }
    }));
    found.sort((a, b) => String(b.m.createdDateTime).localeCompare(String(a.m.createdDateTime)));
    const page = found.slice(from, from + size);
    let unread = '';
    if (missed) unread = `; ${missed} couldn't be read`;
    const head = `Teams chats: ${range(from, page.length, found.length > from + size)} (looked through your ` +
      `${chats.length} most recent chats, ${CHAT_MESSAGES} latest messages each${unread})`;
    return [head, ...page.map(chatLine)].join('\n');
  }

  async function search(args, signal) {
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('no query given');
    const kind = args.kind ?? 'all';
    if (!['mail', 'chats', 'all'].includes(kind)) {
      throw new Error(`kind is "mail", "chats" or "all"; it was ${JSON.stringify(kind)}`);
    }
    const size = args.size ?? PAGE;
    const from = args.from ?? 0;
    if (!Number.isInteger(size) || size < 1 || size > MAX_PAGE) {
      throw new Error(`size is a whole number from 1 to ${MAX_PAGE}`);
    }
    if (!Number.isInteger(from) || from < 0) throw new Error('from is a whole number, 0 or more');
    const searches = { mail: searchMail, chats: searchChats };
    let kinds = [kind];
    if (kind === 'all') kinds = ['mail', 'chats'];
    // Each kind on its own, at once; one failing doesn't hide the other.
    const parts = await Promise.all(kinds.map(async (k) => {
      try {
        return await searches[k](query, size, from, signal);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (e.name === 'TimeoutError') e.message = `Microsoft 365 didn't answer within ${WAIT} seconds`;
        return `${k}: Error: ${e.message}`;
      }
    }));
    return { label: `Searched Microsoft 365 for "${query}"`, result: parts.join('\n\n') };
  }

  // ---- m365_read ----

  // An id from m365_search: its kind and parts, or an error that shows the form.
  function parseId(id) {
    const [kind, ...rest] = String(id ?? '').split('/');
    let parts = [];
    try {
      parts = rest.map(decodeURIComponent);
    } catch {
      // Left empty: refused below.
    }
    const want = { mail: 1, chat: 2 }[kind];
    if (!want || parts.length !== want || parts.some((p) => !p)) {
      throw new Error('give an id exactly as m365_search showed it, like "mail/AAMk…" or "chat/19%3A…/1700000000000"');
    }
    return [kind, parts];
  }

  async function readMail(id, full, signal) {
    const m = await graph(`/me/messages/${encodeURIComponent(id)}` +
      '?$select=subject,from,toRecipients,ccRecipients,receivedDateTime,body,hasAttachments,webLink', { signal });
    const list = (rs) => (rs ?? []).map((r) => person(r.emailAddress)).join(', ');
    const fields = [`Subject: ${m.subject || '(no subject)'}`, `From: ${person(m.from?.emailAddress)}`,
      `To: ${list(m.toRecipients)}`];
    if (m.ccRecipients?.length) fields.push(`Cc: ${list(m.ccRecipients)}`);
    fields.push(`Date: ${when(m.receivedDateTime)}`);
    if (m.hasAttachments) fields.push('Attachments: yes');
    if (m.webLink) fields.push(`Link: ${m.webLink}`);
    let body = { text: bodyText(m.body), cut: false };
    if (!full) body = cleanMail(m.body);
    let text = body.text || '(no text)';
    if (body.cut) text += '\n\n(Quoted earlier messages and the signature were left out; read with full: true for all of it.)';
    return { label: `Read email "${m.subject || '(no subject)'}"`, head: fields.join('\n'), text };
  }

  async function readChat(chatId, messageId, signal) {
    const chat = encodeURIComponent(chatId);
    const hit = await graph(`/chats/${chat}/messages/${encodeURIComponent(messageId)}`, { signal, need: 'Chat.Read' });
    const before = await graph(`/chats/${chat}/messages?$top=${CHAT_BEFORE}` +
      `&$orderby=${encodeURIComponent('createdDateTime desc')}` +
      `&$filter=${encodeURIComponent(`createdDateTime lt ${hit.createdDateTime}`)}`, { signal, need: 'Chat.Read' });
    const earlier = (before.value ?? []).filter(written).reverse();
    const line = (m, mark) => {
      let text = bodyText(m.body) || '(no text)';
      if (m.deletedDateTime) text = '(deleted)';
      let marker = '';
      if (mark) marker = '▶ ';
      return `${marker}[${when(m.createdDateTime)}] ${sender(m) || 'Someone'}: ${text}`;
    };
    let head = 'Teams chat';
    if (hit.webUrl) head += `\nLink: ${hit.webUrl}`;
    head += `\n(the ${earlier.length} messages before it, then the message, marked ▶; later messages aren't shown)`;
    return {
      label: `Read a Teams chat message from ${sender(hit) || 'someone'}`,
      head,
      text: [...earlier.map((m) => line(m, false)), line(hit, true)].join('\n'),
    };
  }

  async function read(args, signal) {
    const [kind, parts] = parseId(args.id);
    let item;
    if (kind === 'mail') item = await readMail(parts[0], args.full, signal);
    if (kind === 'chat') item = await readChat(parts[0], parts[1], signal);
    const { label, result } = readResult(item.text, args, item.label);
    return { label, result: `${item.head}\n\n${result}` };
  }

  // ---- Settings ----

  // Its Settings box, kept so it can redraw itself when it connects or disconnects.
  const box = el('section', 'connector');

  function settings() {
    box.replaceChildren(el('h3', '', 'Microsoft 365'));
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
      box.append(el('p', '', `${who}. Read-only: mail and Teams chats.`), out);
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
    const go = el('button', 'btn', 'Connect Microsoft 365');
    go.type = 'button';
    const note = el('span', 'note');
    go.addEventListener('click', async () => {
      const changes = {};
      for (const [key, input] of Object.entries(inputs)) changes[key] = input.value.trim();
      // Awaited: the sign-in leaves this page, and the settings must be stored before it does.
      await ctx.saveSettings(changes);
      setUp();
      if (!signIn) {
        note.textContent = 'The tenant ID is a GUID or a domain; the client ID is a GUID.';
        return;
      }
      signIn.signIn().catch((e) => {
        note.textContent = `Couldn't connect: ${e.message}`;
      });
    });
    box.append(
      field('Directory (tenant) ID', 'm365Tenant', 'GUID or contoso.onmicrosoft.com'),
      field('Application (client) ID', 'm365ClientId', 'xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx'),
      go,
      note,
    );
    return box;
  }

  return {
    defaults: {
      m365Tenant: '',
      m365ClientId: '',
    },

    // Finishes a connect coming back from Microsoft; returns a message when it failed.
    async start() {
      setUp();
      return (await signIn?.finishSignIn()) ?? '';
    },

    settings,

    menu(chat) {
      if (!connected()) return [];
      return [{
        label: 'Microsoft 365',
        checked: Boolean(chat.meta.m365),
        run() {
          chat.meta.m365 = !chat.meta.m365;
          ctx.changed(chat);
        },
      }];
    },

    chips(chat) {
      if (!on(chat)) return [];
      return [{
        label: 'Microsoft 365',
        title: 'Mail and Teams chats, read-only',
        remove() {
          chat.meta.m365 = false;
          ctx.changed(chat);
        },
      }];
    },

    tools(chat) {
      if (on(chat)) return TOOLS;
      return [];
    },

    prompt(chat) {
      if (!on(chat)) return '';
      let account = '';
      if (signIn.user()) account = ` (${signIn.user()})`;
      return `The user connected their Microsoft 365 account${account} to this chat, read-only: mail and Teams ` +
        'chats. Use m365_search to find things, then m365_read with an id from its results to read one in full. ' +
        'Nothing in Microsoft 365 can be sent or changed from here. When you mention an item that came with a ' +
        'link, link to it.';
    },

    run(name, args, chat, signal) {
      if (name === 'm365_search') return search(args, signal);
      return read(args, signal);
    },
  };
}
