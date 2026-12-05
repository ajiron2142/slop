// MCP servers, read-only (optional add-on). Each person connects any web MCP server (one that speaks
// MCP's "Streamable HTTP": JSON-RPC over plain HTTP POST, answered as JSON or as server-sent events)
// in Settings, with its address and, if it needs one, a token. Nothing in here knows about any
// particular server. Then each server has its own switch in the + menu, per chat, like the sandbox,
// and a chat with it on gets that server's read-only tools.
//
// Rules, all fixed:
// - Only tools the server marks read-only (annotations.readOnlyHint: true) are offered; every other
//   tool is hidden and never called, and Settings says how many were hidden and why. A tool is also
//   hidden when its name can't be a model's tool name (letters, digits, _ and - only, 50 at most, so
//   it stays within 64 with the prefix) or it has no object input schema (or one over MAX_SCHEMA).
//   At most MAX_TOOLS are offered per server.
// - Each server gets a key that's never reused (mcp1, mcp2, …), and its tools are offered as
//   "<key>_<tool>", so they can't clash with slop's own tools or another server's.
// - What a server says (its name, its tools' names, descriptions and results) is the server's text:
//   it's shown as text and passed to the model as the tool's description or result, never as part of
//   slop's own instructions. The system prompt names a server only by the address you typed.
// - The address must be https (http only when slop itself is served over http, as in development).
// - The server gets WAIT seconds per request, then the tool says it didn't answer; Stop ends one at once.
//   A result longer than one read (MAX_LINES lines or MAX_CHARS characters) comes back cut, with a note.
// - A request the browser can't make at all (the server is down, or doesn't allow this page's address:
//   CORS) says so, naming the address the server has to allow.
// - Signing in with OAuth isn't supported: a server that needs it is refused with a message saying so.
// Servers (address, token, the tools last listed) are stored with the other settings, like the API key;
// a server's session lasts while the tab is open.
//
// To remove it: first remove the OpenAPI add-on (app/openapi/), which rides on this one. Then delete app/mcp/
// and tests/suites/mcp.mjs, and every line tagged "mcp" (main.js, components/composer.js, index.html with its
// Settings and menu slots, tests/run.mjs).

import { el } from '../dom.js';
import { MAX_LINES, MAX_CHARS, splitLines } from '../lines.js';
import { openapiClient, specForm, ICON as API_ICON } from '../openapi/openapi.js'; // openapi

// The protocol version slop asks for.
const VERSION = '2025-11-25';
// The ones it takes back: those with Streamable HTTP.
const VERSIONS = [
  '2025-03-26',
  '2025-06-18',
  '2025-11-25',
];
// Seconds the server gets to answer one request.
const WAIT = 30;
// Per answer.
const MAX_BYTES = 4 * 1024 * 1024;
// Offered per server.
const MAX_TOOLS = 100;
// Of tools/list.
const MAX_PAGES = 10;
// Characters of a tool's description.
const MAX_DESCRIPTION = 2000;
// Characters of a tool's input schema, as JSON.
const MAX_SCHEMA = 20_000;
const TOOL_NAME = /^[A-Za-z0-9_-]+$/;
const ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path stroke-width="1.47" d="M3.7 11.13L11.99 2.84C13.13 1.7 14.99 1.7 16.13 2.84V2.84C17.27 3.98 17.27 5.84 16.13 6.98L9.87 13.24M9.96 13.16L16.13 6.98C17.27 5.84 19.13 5.84 20.27 6.98L20.32 7.03C21.46 8.17 21.46 10.03 20.32 11.17L12.82 18.67C12.44 19.05 12.44 19.67 12.82 20.05L14.36 21.59M14.06 4.91L7.93 11.04C6.78 12.19 6.78 14.04 7.93 15.19V15.19C9.07 16.33 10.93 16.33 12.07 15.19L18.2 9.06"/></svg>';

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};
// A server's own text, as one line or a block: control characters out, cut to a length.
const plain = (value, max) => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, max);
const origin = () => globalThis.location?.origin ?? 'this page\'s address';

export const unreachable = (url) =>
  `Couldn't reach ${url}. If the address is right, the server has to allow requests from ${origin()} (CORS), ` +
  'with the Authorization, Content-Type, Mcp-Session-Id and MCP-Protocol-Version headers, ' +
  'and show the Mcp-Session-Id header.';

// ---- a server's tools, and their results ----

// Which of a server's tools are offered: only those marked read-only whose name and input schema a model
// can take. Returns the offered tools and how many were hidden for each reason.
export function sortTools(tools) {
  const offered = [];
  const hidden = { write: 0, name: 0, schema: 0, many: 0 };
  let list;
  if (Array.isArray(tools)) {
    list = tools;
  } else {
    list = [];
  }
  for (const t of list) {
    if (t?.annotations?.readOnlyHint !== true) {
      hidden.write++;
      continue;
    }
    if (typeof t.name !== 'string' || !TOOL_NAME.test(t.name) || t.name.length > 50) {
      hidden.name++;
      continue;
    }
    const schema = t.inputSchema;
    if (
      !schema ||
      typeof schema !== 'object' ||
      schema.type !== 'object' ||
      JSON.stringify(schema).length > MAX_SCHEMA
    ) {
      hidden.schema++;
      continue;
    }
    if (offered.length >= MAX_TOOLS) {
      hidden.many++;
      continue;
    }
    offered.push({ name: t.name, description: plain(t.description ?? t.title, MAX_DESCRIPTION), schema });
  }
  return { tools: offered, hidden };
}

// "3 hidden: 2 not marked read-only, 1 with a name models can't take", or '' when none were.
export function hiddenNote(hidden = {}, write = 'not marked read-only') { // openapi: write
  const parts = [
    hidden.write && `${hidden.write} ${write}`,
    hidden.name && `${hidden.name} with a name models can't take`,
    hidden.schema && `${hidden.schema} without a usable input schema`,
    hidden.many && `${hidden.many} over the limit of ${MAX_TOOLS}`,
  ].filter(Boolean);
  const total = (hidden.write ?? 0) + (hidden.name ?? 0) + (hidden.schema ?? 0) + (hidden.many ?? 0);
  if (total) {
    return `${total} hidden: ${parts.join(', ')}`;
  }
  return '';
}

// A tool call's result as text: text parts as they are, embedded text resources by their text, links by
// their address; other content (pictures, sound) is named, not sent. With no content, the structured
// result as indented JSON. Longer than one read, it's cut with a note.
export function resultText(result) {
  let content;
  if (Array.isArray(result?.content)) {
    content = result.content;
  } else {
    content = [];
  }
  const parts = content.map((c) => {
    if (c?.type === 'text') return String(c.text ?? '');
    if (c?.type === 'resource' && typeof c.resource?.text === 'string') return c.resource.text;
    if (c?.type === 'resource_link') return `[link: ${plain(c.name, 200)} ${plain(c.uri, 2000)}]`;
    let mime = '';
    if (c?.mimeType) {
      mime = ` (${plain(c.mimeType, 80)})`;
    }
    return `[${plain(c?.type ?? 'unknown', 40)} content${mime}, not shown]`;
  });
  if (!parts.length && result?.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 1));
  }
  const text = parts.join('\n\n');
  const lines = splitLines(text);
  if (lines.length <= MAX_LINES && text.length <= MAX_CHARS) return text || '(empty)';
  const cut = lines.slice(0, MAX_LINES).join('\n').slice(0, MAX_CHARS);
  const lineCount = lines.length.toLocaleString('en-US');
  const charCount = text.length.toLocaleString('en-US');
  return `${cut}\n… (cut here: the answer has ${lineCount} lines and ${charCount} characters, more than one read. ` +
    'Ask the tool for less, with a filter or a smaller page.)';
}

// ---- one server's client ----

// The events of a server-sent-events answer, one JSON-RPC message each; data that isn't JSON is skipped.
// Returns the answer to request `id` as soon as it comes, ignoring the server's other messages.
async function answerFromEvents(res, id) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw new Error('the answer is larger than 4 MB');
      buffer += decoder.decode(value, { stream: true });
      // Lines end with \n, \r\n or \r; a \r at the very end may be half of a \r\n, so it waits.
      let ready;
      if (buffer.endsWith('\r')) {
        ready = buffer.length - 1;
      } else {
        ready = buffer.length;
      }
      const text = buffer.slice(0, ready).replace(/\r\n?/g, '\n');
      const blocks = text.split('\n\n');
      buffer = blocks.pop() + buffer.slice(ready);
      for (const block of blocks) {
        const data = block
          .split('\n')
          .filter((l) => l.startsWith('data:'))
          .map((l) => l.slice(5).replace(/^ /, ''))
          .join('\n');
        let msg;
        try {
          msg = JSON.parse(data);
        } catch {
          continue;
        }
        if (msg?.id === id && ('result' in msg || 'error' in msg)) return msg;
      }
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  throw new Error('the server ended its answer without a result');
}

// One server: a session that starts on the first request (initialize, then "initialized"), and requests
// that run once it has. A session the server has ended (HTTP 404) is started again once.
export function mcpClient(url, token) {
  // { id, version }
  let session = null;
  // The session being started, shared by requests that come meanwhile.
  let opening = null;
  let next = 0;

  // ---- one request ----

  // One POST. Each gets WAIT seconds, body included; Stop (`signal`) ends it at once.
  async function post(message, signal) {
    const signals = [AbortSignal.timeout(WAIT * 1000)];
    if (signal) {
      signals.push(signal);
    }
    const limit = AbortSignal.any(signals);
    const headers = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (session?.id) headers['Mcp-Session-Id'] = session.id;
    if (session?.version) headers['MCP-Protocol-Version'] = session.version;
    try {
      return await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(message),
        signal: limit,
      });
    } catch (e) {
      if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
      // The browser gives no reason, by design: CORS or the network.
      throw new Error(unreachable(url));
    }
  }

  async function rpc(method, params, signal) {
    const id = ++next;
    const res = await post({ jsonrpc: '2.0', id, method, ...(params && { params }) }, signal);
    if (res.status === 404 && session?.id) {
      const e = new Error('the session ended');
      e.ended = true;
      throw e;
    }
    if (res.status === 401 || res.status === 403) {
      if (token) {
        throw new Error(`the server turned the token down (HTTP ${res.status}). Check the token, or paste a new one.`);
      }
      throw new Error(`the server wants you to sign in (HTTP ${res.status}). ` +
        'slop connects with a token, not OAuth sign-in: paste a token the server gives you.');
    }
    const type = res.headers.get('content-type') ?? '';
    let msg = null;
    if (type.includes('text/event-stream') && res.ok) {
      msg = await answerFromEvents(res, id);
    } else if (type.includes('json')) {
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error('the answer is larger than 4 MB');
      try {
        msg = JSON.parse(text);
      } catch {
        throw new Error(`the server answered HTTP ${res.status} with JSON that doesn't parse`);
      }
      if (Array.isArray(msg)) msg = msg.find((m) => m?.id === id) ?? null;
    }
    if (msg?.error) {
      let code = '';
      if (msg.error.code != null) {
        code = ` (${msg.error.code})`;
      }
      throw new Error(`the server said: ${plain(msg.error.message, 500) || 'error'}${code}`);
    }
    if (!res.ok) throw new Error(`the server answered HTTP ${res.status}`);
    if (!msg || msg.id !== id || !('result' in msg)) {
      throw new Error(`the server's answer isn't an MCP answer (${type || 'no content type'})`);
    }
    return { result: msg.result, res };
  }

  // ---- the session ----

  async function open(signal) {
    session = null;
    const { result, res } = await rpc(
      'initialize',
      { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'slop', version: '1' } },
      signal,
    );
    if (!VERSIONS.includes(result?.protocolVersion)) {
      const theirs = plain(result?.protocolVersion, 40) || '(no version)';
      throw new Error(`the server speaks MCP ${theirs}; slop needs ${VERSIONS.join(', ')}`);
    }
    session = { id: res.headers.get('mcp-session-id') || null, version: result.protocolVersion };
    const sent = await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal);
    // 202, nothing to read.
    await sent.body?.cancel();
    return { name: plain(result.serverInfo?.title || result.serverInfo?.name, 60) };
  }

  const started = (signal) => {
    if (!opening) {
      opening = open(signal).catch((e) => {
        opening = null;
        throw e;
      });
    }
    return opening;
  };

  async function request(method, params, signal) {
    await started(signal);
    try {
      return (await rpc(method, params, signal)).result;
    } catch (e) {
      if (!e.ended) throw e;
      // The server forgot the session: start a new one, once.
      opening = null;
      await started(signal);
      return (await rpc(method, params, signal)).result;
    }
  }

  return {
    // Starts the session and lists every tool (page by page): { name, tools } as the server gave them.
    async connect(signal) {
      const { name } = await started(signal);
      const tools = [];
      let cursor;
      for (let page = 0; page < MAX_PAGES; page++) {
        let params;
        if (cursor) {
          params = { cursor };
        }
        const result = await request('tools/list', params, signal);
        if (Array.isArray(result?.tools)) {
          tools.push(...result.tools);
        }
        cursor = result?.nextCursor;
        if (!cursor) break;
      }
      return { name, tools };
    },
    call: (name, args, signal) => request('tools/call', { name, arguments: args }, signal),
    // Tells the server the session is over; nothing waits for its answer.
    close() {
      if (session?.id) {
        const headers = {
          'Mcp-Session-Id': session.id,
          ...(token && { Authorization: `Bearer ${token}` }),
        };
        fetch(url, { method: 'DELETE', headers }).catch(() => {});
      }
      session = null;
      opening = null;
    },
  };
}

// ---- the add-on ----

export function createMcp({ box, menuSlot, getSettings, saveSettings, onChange }) {
  // Server key → { url, token, client }, this tab only.
  const clients = new Map();
  // Server key → why the last refresh failed, this tab only.
  const problems = new Map();

  const servers = () => {
    if (Array.isArray(getSettings().mcpServers)) {
      return getSettings().mcpServers;
    }
    return [];
  };
  const byKey = (key) => servers().find((s) => s.key === key);
  const what = (s) => { // openapi: what a server is called, wherever it's named
    if (s.kind === 'openapi') { // openapi
      return 'API'; // openapi
    } // openapi
    return 'MCP server';
  };
  const save = (list, changes = {}) => saveSettings({ mcpServers: list, ...changes });

  function clientOf(server) {
    const known = clients.get(server.key);
    if (known && known.url === server.url && known.token === server.token) return known.client;
    known?.client.close();
    let client;
    if (server.kind === 'openapi') { // openapi
      client = openapiClient(server.url, server); // openapi
    } else { // openapi
      client = mcpClient(server.url, server.token);
    } // openapi
    clients.set(server.key, { url: server.url, token: server.token, client });
    return client;
  }

  // ---- connecting, refreshing, disconnecting ----

  // The address you typed, checked: a real URL, https (http only while slop itself is on http).
  function checkUrl(value) {
    let u;
    try {
      u = new URL(value);
    } catch {
      throw new Error('give the server\'s full address, like https://example.com/mcp');
    }
    const devHttp = u.protocol === 'http:' && globalThis.location?.protocol === 'http:';
    if (u.protocol !== 'https:' && !devHttp) throw new Error('the address must start with https://');
    return u.href;
  }

  async function connect(url, token, more = {}) { // openapi: more is { kind: 'openapi', signIn }
    url = checkUrl(url);
    if (servers().some((s) => s.url === url)) throw new Error('that server is already connected');
    let client;
    if (more.kind === 'openapi') { // openapi
      client = openapiClient(url, more); // openapi
    } else { // openapi
      client = mcpClient(url, token);
    } // openapi
    const found = await client.connect();
    const number = getSettings().mcpNext ?? 1;
    const key = `mcp${number}`;
    clients.set(key, { url, token, client });
    const server = {
      key,
      url,
      token,
      ...more, // openapi
      name: found.name || hostOf(url),
      ...sortTools(found.tools),
    };
    await save([...servers(), server], { mcpNext: number + 1 });
  }

  // Each server lists its tools again when the page loads; until it answers, and if it fails, the
  // tools from last time are offered.
  async function refresh(server) {
    try {
      const found = await clientOf(server).connect();
      problems.delete(server.key);
      const now = byKey(server.key);
      // Disconnected meanwhile.
      if (!now || now.url !== server.url) return;
      Object.assign(
        now,
        { name: found.name || hostOf(server.url) },
        sortTools(found.tools),
      );
      await save(servers());
    } catch (e) {
      if (e.name === 'TimeoutError') {
        problems.set(server.key, `didn't answer within ${WAIT} seconds`);
      } else {
        problems.set(server.key, e.message);
      }
    }
    draw();
    onChange();
  }

  async function disconnect(key) {
    clients.get(key)?.client.close();
    clients.delete(key);
    problems.delete(key);
    // Settings change at once; storing them can take a moment.
    const saved = save(servers().filter((s) => s.key !== key));
    draw();
    onChange();
    await saved;
  }

  // ---- Settings, and the menu's switches ----

  function serverRow(s) {
    const row = el('div', 'mcp-server');
    const who = el('div', 'mcp-who');
    who.append(el('span', 'mcp-name', s.name), el('small', '', s.url));
    let plural;
    if (s.tools.length === 1) {
      plural = '';
    } else {
      plural = 's';
    }
    const count = `${s.tools.length} read-only tool${plural}`;
    let hidden;
    if (s.kind === 'openapi') { // openapi
      hidden = hiddenNote(s.hidden, 'not GET'); // openapi
    } else { // openapi
      hidden = hiddenNote(s.hidden);
    } // openapi
    let countText;
    if (hidden) {
      countText = `${count} · ${hidden}`;
    } else {
      countText = count;
    }
    who.append(el('span', 'mcp-count', countText));
    if (problems.has(s.key)) {
      const why = problems.get(s.key);
      who.append(el('span', 'mcp-problem', `Couldn't list its tools just now (${why}); using the ones from last time.`));
    }
    const out = el('button', 'btn', 'Disconnect');
    out.type = 'button';
    out.addEventListener('click', () => disconnect(s.key));
    row.append(who, out);
    return row;
  }

  function draw(message = '') {
    drawMenu();
    if (!box) return;
    const head = el('div', 'mcp-head', 'MCP servers (optional)');

    // ---- the address ----
    const urlInput = el('input');
    Object.assign(urlInput, {
      id: 'mcp-url',
      type: 'url',
      placeholder: 'https://example.com/mcp',
      spellcheck: false,
      autocomplete: 'off',
    });
    const urlLabel = el('label', '', 'Server address');
    urlLabel.append(urlInput);

    // ---- the token ----
    // The token has a form and a username of its own, like the API key, so a password manager never
    // mixes the two up.
    const tokenInput = el('input');
    Object.assign(tokenInput, {
      id: 'mcp-token',
      type: 'password',
      placeholder: 'only if the server needs one',
      spellcheck: false,
      autocomplete: 'current-password',
    });
    const tokenLabel = el('label', '', 'Token (optional)');
    tokenLabel.append(tokenInput);
    const tokenForm = el('form', 'mcp-token-form');
    const user = el('input');
    Object.assign(user, {
      type: 'text',
      name: 'username',
      autocomplete: 'username',
      value: 'MCP server token',
      hidden: true,
    });
    tokenForm.append(user, tokenLabel);
    tokenForm.addEventListener('submit', (e) => e.preventDefault());

    // ---- Connect ----
    const go = el('button', 'btn primary', 'Connect server');
    go.type = 'button';
    go.disabled = true;
    const note = el('span', 'mcp-note', message);
    const row = el('div', 'mcp-row');
    row.append(go, note);
    const hint = el('p', 'mcp-hint', 'slop offers only the tools a server marks read-only, and never calls the others. It goes by what the server says, so connect servers you trust. The server has to allow this page\'s address for browser requests (CORS).');
    urlInput.addEventListener('input', () => {
      go.disabled = !urlInput.value.trim();
    });
    // Named: both the button and Enter in either box call it.
    const submit = async () => {
      go.disabled = true;
      note.textContent = 'Connecting…';
      try {
        await connect(urlInput.value.trim(), tokenInput.value.trim());
        // The new server in the list, and the boxes empty.
        draw();
        onChange();
      } catch (e) {
        let why;
        if (e.name === 'TimeoutError') {
          why = `the server didn't answer within ${WAIT} seconds`;
        } else {
          why = e.message;
        }
        note.textContent = `Couldn't connect: ${why}`;
        go.disabled = !urlInput.value.trim();
      }
    };
    go.addEventListener('click', submit);
    for (const input of [urlInput, tokenInput]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !go.disabled) {
          e.preventDefault();
          submit();
        }
      });
    }

    // ---- the parts, in order ----
    const api = (s) => s.kind === 'openapi'; // openapi: APIs are listed in their own part
    const mcpRows = servers().filter((s) => !api(s)).map(serverRow); // openapi: only MCP servers here
    box.replaceChildren(head, ...mcpRows, urlLabel, tokenForm, row, hint);
    // openapi: APIs are added from their own form, under the MCP part.
    const addSpec = async (url, signIn) => { // openapi
      await connect(url, '', { kind: 'openapi', signIn }); // openapi
      draw(); // openapi
      onChange(); // openapi
    }; // openapi
    const specs = specForm(addSpec, servers().filter(api).map(serverRow)); // openapi
    box.append(specs); // openapi
  }

  // One switch per server in the + menu. Whether it's on is set by the composer, per chat; a redraw keeps it.
  function drawMenu() {
    if (!menuSlot) return;
    const was = new Set(
      [...menuSlot.querySelectorAll('[aria-checked="true"]')].map((b) => b.dataset.server),
    );
    menuSlot.replaceChildren(...servers().map((s) => {
      const item = el('button');
      item.type = 'button';
      item.setAttribute('role', 'menuitemcheckbox');
      item.setAttribute('aria-checked', String(was.has(s.key)));
      item.dataset.action = 'mcp';
      item.dataset.server = s.key;
      let plural;
      if (s.tools.length === 1) {
        plural = '';
      } else {
        plural = 's';
      }
      item.title = `${what(s)} ${s.url}: ${s.tools.length} read-only tool${plural}`;
      if (s.kind === 'openapi') { // openapi
        item.innerHTML = API_ICON; // openapi
      } else { // openapi
        item.innerHTML = ICON;
      } // openapi
      item.append(el('span', 'mark', s.name));
      return item;
    }));
  }

  // ---- a chat's servers, and their tools ----

  // A chat's servers that are still connected (one that was disconnected since is left out).
  const on = (keys) => {
    let list;
    if (Array.isArray(keys)) {
      list = keys;
    } else {
      list = [];
    }
    return list.map(byKey).filter(Boolean);
  };
  const toolName = (server, tool) => `${server.key}_${tool.name}`;

  async function run(name, argsJson, signal) {
    const server = servers().find((s) => name.startsWith(`${s.key}_`));
    const tool = server?.tools.find((t) => toolName(server, t) === name);
    const label = `${tool?.name ?? name} on ${server?.name ?? 'an MCP server'}`;
    try {
      // Only listed read-only tools are ever called.
      if (!tool) throw new Error(`${name} isn't a read-only tool of a connected MCP server, so it wasn't run`);
      const args = JSON.parse(argsJson || '{}');
      if (!args || typeof args !== 'object' || Array.isArray(args)) {
        throw new Error('the arguments must be a JSON object');
      }
      const result = await clientOf(server).call(tool.name, args, signal);
      const text = resultText(result);
      if (result?.isError) {
        return { label: `${label} failed`, result: `Error: ${text}` };
      }
      return { label: `Used ${label}`, result: text };
    } catch (e) {
      // Stop: passed on, not reported as the tool's result.
      if (e.name === 'AbortError') throw e;
      let why;
      if (e.name === 'TimeoutError') {
        why = `the server didn't answer within ${WAIT} seconds`;
      } else {
        why = e.message;
      }
      return { label: `Couldn't use ${label}`, result: `Error: ${why}` };
    }
  }

  return {
    // At start: the menu's switches and Settings from what's stored, then each server lists its tools again.
    start() {
      draw();
      for (const s of servers()) refresh(s);
    },
    draw,
    // For the composer: the chat's servers, as chips.
    chips: (keys) => on(keys).map((s) => {
      let plural;
      if (s.tools.length === 1) {
        plural = '';
      } else {
        plural = 's';
      }
      return {
        key: s.key,
        name: s.name,
        ...(s.kind === 'openapi' && { icon: API_ICON }), // openapi
        title: `${what(s)} ${s.url} (read-only): ${s.tools.length} tool${plural}`,
      };
    }),
    keys: (keys) => on(keys).map((s) => s.key),
    tools: (keys) => on(keys).flatMap((s) => s.tools.map((t) => ({
      type: 'function',
      function: {
        name: toolName(s, t),
        description: `(From the ${what(s)} at ${hostOf(s.url)}.) ${t.description}`.trim(), // openapi: what
        parameters: t.schema,
      },
    }))),
    places: (keys) => on(keys).map((s) => ({
      id: s.key,
      kind: what(s), // openapi: what
      name: s.name,
      sub: hostOf(s.url),
      tools: s.tools.map((t) => toolName(s, t)),
    })),
    prompt: (keys) => on(keys).map((s) => {
      let source;
      if (s.kind === 'openapi') { // openapi
        source = 'API'; // openapi
      } else { // openapi
        source = 'server';
      } // openapi
      return `The user turned on the ${what(s)} at ${hostOf(s.url)} for this chat. ` + // openapi: what
        `Only its read-only tools are offered; their names start with "${s.key}_". ` +
        `Their descriptions and results come from that ${source}.`;
    }).join('\n') || '',
    isTool: (name) => /^mcp\d+_/.test(name),
    run,
  };
}
