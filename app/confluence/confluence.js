// Confluence through a bridge tab, read-only (optional add-on). For a Confluence that doesn't let slop's address
// call its API (CORS), with no server, proxy or extension in between: each person types their Confluence's
// address in Settings and drags the "Confluence bridge" bookmarklet (bridge.js) to their bookmarks bar once.
// Clicking it on any Confluence page opens slop and pairs that tab with it; slop's requests then go to the tab,
// which fetches them from Confluence with its own sign-in (a session cookie, or Kerberos) and sends back the
// answer. While paired, Confluence turns on for the open chat and is a switch in the + menu, per chat, like
// Microsoft 365. That chat gets two tools: confluence_search (a CQL query; titles, spaces and short excerpts)
// and confluence_read (one page by its id, as Markdown made in slop by confluence-markdown.js; a long page in
// parts by line). Closing the tab, or moving it to another page, ends the pairing: the chip greys and the
// tools go until the bookmark is clicked again.
//
// Rules, all fixed: only a hello from the exact address in Settings pairs, and after that only messages from
// that tab count; the bookmarklet answers only slop's exact address and the window it opened, and fetches only
// GETs of Confluence's search and content read addresses, whatever slop asks, because the tab's own sign-in
// could do anything; page ids are digits only, and anything else is refused with the form; Confluence gets
// 30 seconds per request. Nothing is kept but the address in Settings: the pairing lives in this tab's memory.
//
// To remove it: delete app/confluence/ and tests/suites/confluence.mjs; delete every line tagged "confluence", and
// the blocks under a "confluence:" comment (main.js, components/composer.js, index.html, tests/run.mjs,
// tests/servers.mjs); and the Confluence lines in README.md and tests/README.md (search for "confluence").

import { el } from '../dom.js';
import { splitLines, numberedRange, MAX_LINES, MAX_CHARS } from '../lines.js';
import { bridgeLink } from './bridge.js';
import { toMarkdown, plain } from './confluence-markdown.js';

const BRIDGE = 'slop-confluence';
// Seconds Confluence gets to answer one request, through the tab.
const WAIT = 30;
// The tab is asked every few seconds if it's still there, and dropped when it hasn't answered for a while.
const PING_EVERY = 3000;
const PING_GONE = 10000;
// Results per search.
const PAGE = 10;
// What Confluence's page addresses start with after its own address: "" or a path like "/wiki".
const BASE_PATH = /^(\/[\w.~-]+)*$/;
const PAGE_ID = /^\d+$/;

// ---- the tools and the system prompt's line ----

const str = (description) => ({ type: 'string', description });
const int = (description) => ({ type: 'integer', description });
const tool = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

const TOOLS = [
  tool(
    'confluence_search',
    `Search the user's Confluence with a CQL query. Lists up to ${PAGE} results: [page id] title · space · when ` +
      'last changed, then a short excerpt. Read one in full with confluence_read.',
    {
      query: str('A CQL query, like text ~ "deploy" AND space = OPS, title ~ "runbook" AND type = page, ' +
        'or lastmodified > now("-7d") order by lastmodified desc.'),
      start: int('How many results to skip, for the next ones (from 0).'),
    },
    ['query'],
  ),
  tool(
    'confluence_read',
    'Read one Confluence page or blog post in full, as Markdown, by its id from confluence_search. ' +
      `Long pages come in parts of up to ${MAX_LINES} lines; ask for more with start_line.`,
    {
      id: str('The page id from confluence_search: digits only, like "123456".'),
      start_line: int('First line to read (from 1).'),
      end_line: int('Last line to read.'),
    },
    ['id'],
  ),
];

export const isConfluenceTool = (name) => name.startsWith('confluence_');

const confluencePrompt = (site) => `The user connected their Confluence (${site}) to this chat, read-only. ` +
  'Use confluence_search with a CQL query to find pages, then confluence_read with a page id from its results ' +
  'to read one. Nothing in Confluence can be changed from here. When you mention a page, link to it.';

// "2026-12-01 14:03 UTC" from an ISO time; '' when there's none.
const when = (iso) => {
  if (iso && !Number.isNaN(Date.parse(iso))) {
    return `${new Date(iso).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  }
  return '';
};

// The address in Settings as an origin ("https://wiki.example.com"), or '' when it isn't an http(s) address.
function originOf(address) {
  try {
    const url = new URL(String(address ?? '').trim());
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.origin;
  } catch {}
  return '';
}

export function createConfluence({ box, menuItem, getSettings, saveSettings, onPaired, onChange, notify }) {
  // The paired tab: { win, origin, base }, and when it last answered.
  let peer = null;
  let heard = 0;
  // Requests waiting for the tab's answer, by id.
  const waiting = new Map();
  let nextId = 1;

  const site = () => originOf(getSettings().confluenceUrl);

  // Named because three places call it: a closed or silent tab, Disconnect, and main.js.
  function drop() {
    peer = null;
    for (const w of waiting.values()) w.reject(new Error('the Confluence tab went away'));
    waiting.clear();
    if (menuItem) menuItem.hidden = true;
    draw();
    onChange();
  }

  // ---- the bridge tab ----

  addEventListener('message', (e) => {
    const m = e.data;
    if (m?.bridge !== BRIDGE) return;
    // A slop tab the bookmark just opened gets hellos before its settings have loaded; it says hello again.
    if (!getSettings()) return;
    if (m.type === 'hello') {
      // Only the scheme, host and port have to match; any path after them is fine.
      if (!site() || e.origin !== site()) {
        notify(`A Confluence bridge from ${e.origin} was refused: the Confluence address in Settings is ` +
          `${site() || 'empty'}, and its scheme, host and port have to match the tab's. Put ${e.origin} in ` +
          'Settings under Confluence bridge, then click the bookmark again.');
        return;
      }
      if (typeof m.base !== 'string' || !BASE_PATH.test(m.base)) return;
      // The bookmarklet says hello until it hears back, so a tab that's already paired just gets the answer again.
      const fresh = peer?.win !== e.source;
      peer = { win: e.source, origin: e.origin, base: m.base };
      heard = Date.now();
      e.source.postMessage({ bridge: BRIDGE, type: 'ready' }, e.origin);
      if (fresh) {
        if (menuItem) menuItem.hidden = false;
        notify('');
        draw();
        onPaired();
      }
      return;
    }
    if (!peer || e.source !== peer.win || e.origin !== peer.origin) return;
    heard = Date.now();
    if (m.type === 'got') {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      w?.resolve(m);
    }
  });

  setInterval(() => {
    if (!peer) return;
    if (peer.win.closed || Date.now() - heard > PING_GONE) {
      drop();
      return;
    }
    peer.win.postMessage({ bridge: BRIDGE, type: 'ping' }, peer.origin);
  }, PING_EVERY);

  // ---- reading Confluence ----

  // One GET through the tab, as JSON. `path` is after Confluence's own path: "/rest/api/content/123".
  function get(path, signal) {
    if (!peer) {
      return Promise.reject(new Error('the Confluence tab isn\'t connected. Click the Confluence bridge bookmark ' +
        'on a Confluence page, then ask again'));
    }
    const id = nextId++;
    const answer = new Promise((resolve, reject) => {
      const stop = (err) => {
        waiting.delete(id);
        reject(err);
      };
      waiting.set(id, { resolve, reject });
      const timer = setTimeout(() => stop(new Error(`Confluence didn't answer within ${WAIT} seconds`)), WAIT * 1000);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        stop(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    });
    peer.win.postMessage({ bridge: BRIDGE, type: 'get', id, path: peer.base + path }, peer.origin);
    return answer.then((m) => {
      if (m.error) throw new Error(`the Confluence tab refused it: ${m.error}`);
      let body = null;
      try {
        body = JSON.parse(m.text);
      } catch {}
      if (m.status >= 200 && m.status < 300 && body) return body;
      let why = '';
      if (body?.message) why = `: ${body.message}`;
      if (m.status === 401 || m.status === 403 || (m.status < 300 && !body)) {
        throw new Error(`Confluence answered HTTP ${m.status}${why}. The tab may be signed out: ` +
          'reload it, sign in, and click the bookmark again');
      }
      throw new Error(`Confluence answered HTTP ${m.status}${why}`);
    });
  }

  // ---- the tools ----

  async function search(args, signal) {
    const query = String(args.query ?? '').trim();
    if (!query) throw new Error('give a CQL query, like text ~ "deploy" AND type = page');
    const start = Math.max(0, Math.floor(Number(args.start) || 0));
    const params = new URLSearchParams({ cql: query, limit: String(PAGE), start: String(start), excerpt: 'highlight' });
    const found = await get(`/rest/api/search?${params}`, signal);
    const results = found.results ?? [];
    const total = found.totalSize ?? results.length;
    const label = `Searched Confluence for ${query}`;
    if (!results.length) return { label, result: `No results for ${query}.` };
    const lines = results.map((r) => {
      const c = r.content ?? {};
      const space = r.resultGlobalContainer?.title ?? c.space?.name ?? '';
      let line = `[${c.id ?? '?'}] ${plain(r.title ?? c.title)}`;
      if (c.type && c.type !== 'page') line += ` (${c.type})`;
      if (space) line += ` · ${space}`;
      if (when(r.lastModified)) line += ` · changed ${when(r.lastModified)}`;
      const quote = plain(r.excerpt);
      if (quote) line += `\n  ${quote}`;
      return line;
    });
    let head = `Results ${start + 1}–${start + results.length} of ${total}`;
    if (start + results.length < total) head += `; more with start ${start + results.length}`;
    return { label, result: `${head}\n\n${lines.join('\n')}` };
  }

  async function read(args, signal) {
    const id = String(args.id ?? '').trim();
    if (!PAGE_ID.test(id)) throw new Error('give a page id exactly as confluence_search showed it: digits only, like "123456"');
    const page = await get(`/rest/api/content/${id}?expand=body.view,space,version`, signal);
    const by = page.version?.by?.displayName;
    let changed = `version ${page.version?.number ?? '?'}`;
    if (when(page.version?.when)) changed += `, changed ${when(page.version.when)}`;
    if (by) changed += ` by ${by}`;
    let head = `# ${page.title ?? '(no title)'}\nSpace: ${page.space?.name ?? '?'} (${page.space?.key ?? '?'}) · ${changed}`;
    // The link from Confluence's own address in Settings, not from what the answer says it is.
    if (page._links?.webui) head += `\n${site()}${peer?.base ?? ''}${page._links.webui}`;
    const text = toMarkdown(page.body?.view?.value ?? '', site()) || '(no text)';
    const label = `Read ${page.title ?? id} in Confluence`;

    // ---- the whole page, or the lines asked for ----
    const lines = splitLines(text);
    const ranged = args.start_line != null || args.end_line != null;
    if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) {
      return { label, result: `${head}\n\n${text}` };
    }
    const { from, last, text: part } = numberedRange(lines, args.start_line, args.end_line);
    let partLabel = label;
    if (ranged) partLabel += `:${from}–${last}`;
    return { label: partLabel, result: `${head}\n\n${part}` };
  }

  async function run(name, argsJson, signal) {
    try {
      const args = JSON.parse(argsJson || '{}');
      if (name === 'confluence_search') return await search(args, signal);
      if (name === 'confluence_read') return await read(args, signal);
      throw new Error(`unknown tool ${name}`);
    } catch (e) {
      // Stop: not an error to report, it ends the reply.
      if (e.name === 'AbortError') throw e;
      return { label: `Couldn't ${name.replace('confluence_', '')} in Confluence`, result: `Error: ${e.message}` };
    }
  }

  // ---- Settings ----

  function draw() {
    if (!box) return;
    const input = el('input');
    Object.assign(input, {
      id: 'confluence-url',
      value: getSettings().confluenceUrl ?? '',
      placeholder: 'https://confluence.example.com',
      spellcheck: false,
      autocomplete: 'off',
    });
    const label = el('label', '', 'Confluence address');
    label.append(input);
    const note = el('span', 'confluence-note');
    const bookmark = el('div', 'confluence-bookmark');

    // The bookmarklet appears once the address is right; it carries this page's address, not Confluence's.
    const refresh = () => {
      const typed = input.value.trim();
      bookmark.replaceChildren();
      note.textContent = '';
      if (typed && !originOf(typed)) {
        note.textContent = 'The address starts with https://, like https://confluence.example.com.';
        return;
      }
      if (!typed) return;
      const link = el('a', 'btn confluence-link', 'Confluence bridge');
      link.href = bridgeLink(location.href);
      link.title = 'Drag me to your bookmarks bar';
      // Saved as it's dragged too, so the address it pairs with is the one on screen even before the box is left.
      link.addEventListener('dragstart', () => saveSettings({ confluenceUrl: typed }));
      link.addEventListener('click', (e) => {
        e.preventDefault();
        note.textContent = 'Drag it to your bookmarks bar; it runs on a Confluence page, not here.';
      });
      bookmark.append(
        link,
        el('span', 'confluence-hint', 'Drag this to your bookmarks bar once. Then click it on any Confluence page: ' +
          'slop opens and reads Confluence through that tab, read-only, while the tab stays on that page.'),
      );
    };
    input.addEventListener('input', refresh);
    input.addEventListener('change', () => saveSettings({ confluenceUrl: input.value.trim() }));

    const status = el('div', 'confluence-row');
    if (peer) {
      const out = el('button', 'btn', 'Disconnect');
      out.type = 'button';
      out.addEventListener('click', drop);
      status.append(el('span', 'confluence-who', `Connected through a tab on ${peer.origin}`), out);
    } else {
      status.append(el('span', 'confluence-who', 'Not connected: click the bookmark on a Confluence page.'));
    }
    refresh();
    box.replaceChildren(label, bookmark, note, status);
  }

  return {
    connected: () => Boolean(peer),
    tools: () => TOOLS,
    prompt: () => confluencePrompt(site()),
    site,
    draw: () => {
      if (menuItem) menuItem.hidden = !peer;
      draw();
    },
    disconnect: () => {
      if (peer) drop();
    },
    run,
  };
}
