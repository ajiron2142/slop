// MCP servers, read-only. Each person connects any web MCP server (MCP's "Streamable HTTP": JSON-RPC
// over HTTP POST, answered as JSON or server-sent events) in Settings, with its address and, if it
// needs one, a token. Nothing here knows about any particular server. Each server then has its own
// switch in the + menu, per chat.
//
// Only tools the server marks read-only (annotations.readOnlyHint: true) are offered; the others are
// hidden and never called. Each server gets a key that's never reused (mcp1, mcp2…) and its tools are
// offered as "<key>_<tool>", so they can't clash. What a server says (names, descriptions, results)
// is passed on as the tool's description or result, never as slop's own instructions. Signing in with
// OAuth isn't supported: a token or nothing.
import { el } from '../dom.js';
import { MAX_LINES, MAX_CHARS, splitLines, timeLimit, WAIT } from '../read.js';

// The protocol version asked for, and the ones taken back (those with Streamable HTTP).
const VERSION = '2025-11-25';
const VERSIONS = ['2025-03-26', '2025-06-18', '2025-11-25'];
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_TOOLS = 100;
const MAX_PAGES = 10;
const MAX_DESCRIPTION = 2000;
const MAX_SCHEMA = 20_000;
// 50 at most, so with the key in front it stays within the 64 models allow.
const TOOL_NAME = /^[A-Za-z0-9_-]{1,50}$/;

const hostOf = (url) => new URL(url).host;
// A server's own text: control characters out, cut to a length.
const plain = (value, max) => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, max);

const unreachable = (url) => `Couldn't reach ${url}. If the address is right, the server has to allow requests ` +
  `from ${location.origin} (CORS), with the Authorization, Content-Type, Mcp-Session-Id and MCP-Protocol-Version ` +
  'headers, and show the Mcp-Session-Id header.';

// ---- a server's tools and results ----

// The tools that are offered, and how many were hidden.
function offered(tools) {
  if (!Array.isArray(tools)) tools = [];
  const usable = tools.filter((t) => t?.annotations?.readOnlyHint === true &&
    TOOL_NAME.test(t.name) && t.inputSchema?.type === 'object'
    && JSON.stringify(t.inputSchema).length <= MAX_SCHEMA)
    .slice(0, MAX_TOOLS)
    .map((t) => ({ name: t.name, description: plain(t.description ?? t.title, MAX_DESCRIPTION),
      schema: t.inputSchema }));
  return { tools: usable, hidden: tools.length - usable.length };
}

// A result as text: text parts as they are, embedded text resources by their text, links by their
// address; pictures and sound are named, not sent. With no content, the structured result as JSON.
function resultText(result) {
  let content = result?.content;
  if (!Array.isArray(content)) content = [];
  const parts = content.map((c) => {
    if (c?.type === 'text') return String(c.text ?? '');
    if (c?.type === 'resource' && typeof c.resource?.text === 'string') return c.resource.text;
    if (c?.type === 'resource_link') return `[link: ${plain(c.name, 200)} ${plain(c.uri, 2000)}]`;
    return `[${plain(c?.type ?? 'unknown', 40)} content, not shown]`;
  });
  if (!parts.length && result?.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent, null, 1));
  }
  const text = parts.join('\n\n');
  const lines = splitLines(text);
  if (lines.length <= MAX_LINES && text.length <= MAX_CHARS) return text || '(empty)';
  return `${lines.slice(0, MAX_LINES).join('\n').slice(0, MAX_CHARS)}\n… (cut here: the answer has ` +
    `${lines.length} lines and ${text.length} characters, more than one read. Ask the tool for less.)`;
}

// ---- one server's client ----

// The answer to request `id` from a server-sent-events stream, skipping the server's other messages.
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
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n?/g, '\n');
      const events = buffer.split('\n\n');
      buffer = events.pop();
      for (const event of events) {
        const data = event.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim()).join('\n');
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

// A session starts on the first request (initialize, then "initialized"). A session the server has
// forgotten (HTTP 404) is started again, once.
function mcpClient(url, token) {
  let session = null;
  let opening = null;
  let next = 0;

  async function post(message, signal) {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (token) headers.Authorization = `Bearer ${token}`;
    if (session?.id) headers['Mcp-Session-Id'] = session.id;
    if (session?.version) headers['MCP-Protocol-Version'] = session.version;
    try {
      return await fetch(url, { method: 'POST', headers, body: JSON.stringify(message), signal: timeLimit(signal) });
    } catch (e) {
      if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
      throw new Error(unreachable(url));
    }
  }

  async function rpc(method, params, signal) {
    const id = ++next;
    const message = { jsonrpc: '2.0', id, method };
    if (params) message.params = params;
    const res = await post(message, signal);
    if (res.status === 404 && session?.id) throw Object.assign(new Error('the session ended'), { ended: true });
    if (res.status === 401 || res.status === 403) {
      if (token) throw new Error(`the server turned the token down (HTTP ${res.status}). Check the token.`);
      throw new Error(`the server wants you to sign in (HTTP ${res.status}). slop connects with a token, ` +
        'not OAuth sign-in: paste a token the server gives you.');
    }
    const type = res.headers.get('content-type') ?? '';
    let msg = null;
    if (type.includes('text/event-stream') && res.ok) msg = await answerFromEvents(res, id);
    if (type.includes('json')) {
      const text = await res.text();
      if (text.length > MAX_BYTES) throw new Error('the answer is larger than 4 MB');
      try {
        msg = JSON.parse(text);
      } catch {
        throw new Error(`the server answered HTTP ${res.status} with JSON that doesn't parse`);
      }
      if (Array.isArray(msg)) msg = msg.find((m) => m?.id === id) ?? null;
    }
    if (msg?.error) throw new Error(`the server said: ${plain(msg.error.message, 500) || 'error'}`);
    if (!res.ok) throw new Error(`the server answered HTTP ${res.status}`);
    if (msg?.id !== id || !('result' in msg)) throw new Error("the server's answer isn't an MCP answer");
    return { result: msg.result, res };
  }

  async function open(signal) {
    session = null;
    const { result, res } = await rpc('initialize',
      { protocolVersion: VERSION, capabilities: {}, clientInfo: { name: 'slop', version: '1' } }, signal);
    if (!VERSIONS.includes(result?.protocolVersion)) {
      throw new Error(`the server speaks MCP ${plain(result?.protocolVersion, 40) || '(no version)'}; ` +
        `slop needs ${VERSIONS.join(', ')}`);
    }
    session = { id: res.headers.get('mcp-session-id'), version: result.protocolVersion };
    // Answered 202, with nothing to read.
    await (await post({ jsonrpc: '2.0', method: 'notifications/initialized' }, signal)).body?.cancel();
    return plain(result.serverInfo?.title || result.serverInfo?.name, 60);
  }

  const started = (signal) => {
    opening ??= open(signal).catch((e) => {
      opening = null;
      throw e;
    });
    return opening;
  };

  async function request(method, params, signal) {
    await started(signal);
    try {
      return (await rpc(method, params, signal)).result;
    } catch (e) {
      if (!e.ended) throw e;
      opening = null;
      await started(signal);
      return (await rpc(method, params, signal)).result;
    }
  }

  return {
    // The server's name and every tool, page by page.
    async connect() {
      const name = await started();
      const tools = [];
      let cursor;
      for (let page = 0; page < MAX_PAGES; page++) {
        let params;
        if (cursor) params = { cursor };
        const result = await request('tools/list', params);
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
        if (!cursor) break;
      }
      return { name, tools };
    },
    call: (name, args, signal) => request('tools/call', { name, arguments: args }, signal),
  };
}

// ---- the connector ----

export function createMcp(ctx) {
  // Server key → its client, for this tab.
  const clients = new Map();
  // Server key → why listing its tools failed just now.
  const problems = new Map();
  const servers = () => ctx.settings().mcpServers ?? [];
  const onFor = (chat) => servers().filter((s) => (chat.meta.mcp ?? []).includes(s.key));
  const toolName = (server, t) => `${server.key}_${t.name}`;

  function clientOf(server) {
    if (!clients.has(server.key)) clients.set(server.key, mcpClient(server.url, server.token));
    return clients.get(server.key);
  }

  // https only; http while slop itself is on http, as in development.
  function checkUrl(value) {
    let url;
    try {
      url = new URL(value);
    } catch {
      throw new Error("give the server's full address, like https://example.com/mcp");
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && location.protocol === 'http:')) {
      throw new Error('the address must start with https://');
    }
    return url.href;
  }

  async function connect(address, token) {
    const url = checkUrl(address);
    if (servers().some((s) => s.url === url)) throw new Error('that server is already connected');
    const client = mcpClient(url, token);
    const found = await client.connect();
    const key = `mcp${ctx.settings().mcpNext}`;
    clients.set(key, client);
    const server = { key, url, token, name: found.name || hostOf(url), ...offered(found.tools) };
    await ctx.saveSettings({ mcpServers: [...servers(), server], mcpNext: ctx.settings().mcpNext + 1 });
  }

  function serverRow(s) {
    const row = el('div', 'server');
    let count = `${s.tools.length} read-only tools`;
    if (s.hidden) count += ` · ${s.hidden} hidden (not marked read-only, or not usable by a model)`;
    const about = el('div');
    about.append(el('b', '', s.name), el('small', '', `${s.url} · ${count}`));
    if (problems.has(s.key)) {
      about.append(el('small', 'problem', `Couldn't list its tools just now (${problems.get(s.key)}); ` +
        'using the ones from last time.'));
    }
    const out = el('button', 'btn', 'Disconnect');
    out.type = 'button';
    out.addEventListener('click', async () => {
      clients.delete(s.key);
      problems.delete(s.key);
      await ctx.saveSettings({ mcpServers: servers().filter((x) => x.key !== s.key) });
      drawServers();
      ctx.changed();
    });
    row.append(about, out);
    return row;
  }

  // The list of servers, kept and redrawn on its own, so a server answering late never clears what's
  // being typed in the boxes under it.
  const serverList = el('div');
  function drawServers() {
    serverList.replaceChildren(...servers().map(serverRow));
  }

  // When the page loads each server lists its tools again; until it answers, or if it fails, the tools
  // from last time are offered.
  async function refresh(server) {
    try {
      const found = await clientOf(server).connect();
      problems.delete(server.key);
      const list = servers().map((s) => {
        if (s.key !== server.key) return s;
        return { ...s, name: found.name || hostOf(s.url), ...offered(found.tools) };
      });
      await ctx.saveSettings({ mcpServers: list });
    } catch (e) {
      let why = e.message;
      if (e.name === 'TimeoutError') why = `didn't answer within ${WAIT} seconds`;
      problems.set(server.key, why);
    }
    drawServers();
    ctx.changed();
  }

  function settings() {
    const box = el('section', 'connector');
    drawServers();
    box.append(el('h3', '', 'MCP servers'), serverList);
    const url = el('input');
    Object.assign(url, { id: 'mcp-url', type: 'url', placeholder: 'https://example.com/mcp', spellcheck: false });
    const token = el('input');
    Object.assign(token, { id: 'mcp-token', type: 'password', placeholder: 'only if the server needs one' });
    token.autocomplete = 'off';
    const urlLabel = el('label', '', 'Server address');
    urlLabel.append(url);
    const tokenLabel = el('label', '', 'Token (optional)');
    tokenLabel.append(token);
    const go = el('button', 'btn', 'Connect server');
    go.type = 'button';
    const note = el('span', 'note');
    go.addEventListener('click', async () => {
      go.disabled = true;
      note.textContent = 'Connecting…';
      try {
        await connect(url.value.trim(), token.value.trim());
        url.value = '';
        token.value = '';
        note.textContent = '';
        go.disabled = false;
        drawServers();
        ctx.changed();
      } catch (e) {
        let why = e.message;
        if (e.name === 'TimeoutError') why = `the server didn't answer within ${WAIT} seconds`;
        note.textContent = `Couldn't connect: ${why}`;
        go.disabled = false;
      }
    });
    box.append(urlLabel, tokenLabel, go, note, el('p', 'hint', 'Only tools a server marks read-only are offered. ' +
      "slop goes by what the server says, so connect servers you trust. The server has to allow this page's " +
      'address for browser requests (CORS).'));
    return box;
  }

  return {
    defaults: {
      mcpServers: [],
      mcpNext: 1,
    },

    start() {
      for (const s of servers()) refresh(s);
    },

    settings,

    menu(chat) {
      return servers().map((s) => ({
        label: s.name,
        checked: onFor(chat).includes(s),
        run() {
          const keys = new Set(chat.meta.mcp ?? []);
          if (keys.has(s.key)) {
            keys.delete(s.key);
          } else {
            keys.add(s.key);
          }
          chat.meta.mcp = [...keys];
          ctx.changed(chat);
        },
      }));
    },

    chips(chat) {
      return onFor(chat).map((s) => ({
        label: s.name,
        title: `MCP server ${s.url} (read-only): ${s.tools.length} tools`,
        remove() {
          chat.meta.mcp = chat.meta.mcp.filter((k) => k !== s.key);
          ctx.changed(chat);
        },
      }));
    },

    tools(chat) {
      return onFor(chat).flatMap((s) => s.tools.map((t) => ({
        type: 'function',
        function: {
          name: toolName(s, t),
          description: `(From the MCP server at ${hostOf(s.url)}.) ${t.description}`.trim(),
          parameters: t.schema,
        },
      })));
    },

    prompt(chat) {
      return onFor(chat).map((s) => `The user turned on the MCP server at ${hostOf(s.url)} for this chat. ` +
        `Only its read-only tools are offered; their names start with "${s.key}_". ` +
        'Their descriptions and results come from that server.').join('\n');
    },

    async run(name, args, chat, signal) {
      const server = onFor(chat).find((s) => name.startsWith(`${s.key}_`));
      const t = server.tools.find((x) => toolName(server, x) === name);
      const label = `${t.name} on ${server.name}`;
      const result = await clientOf(server).call(t.name, args, signal);
      if (result?.isError) return { label: `${label} failed`, result: `Error: ${resultText(result)}` };
      return { label: `Used ${label}`, result: resultText(result) };
    },
  };
}
