// OpenAPI specs, read-only (optional add-on, on top of the MCP add-on). Each person adds an API by the
// address of its OpenAPI spec in Settings (under the MCP servers), and from then on it works like an MCP
// server: a switch in the + menu, per chat, and a tool for each of its GET operations.
//
// Rules, all fixed:
// - Only GET operations become tools. Every other method is counted as hidden and never called: the
//   tools it makes are marked read-only only for GET, the MCP add-on offers only those, and every
//   request this file makes is a GET.
// - The spec must be JSON, OpenAPI 3 ("openapi": "3…") or Swagger 2 ("swagger": "2.0"). YAML is refused.
// - The API's address is the spec's first server (OpenAPI 3; a relative one is read from the spec's
//   address, a {variable} takes its default) or host, basePath and scheme (Swagger 2; https when listed).
//   It must be https (http only while slop itself is on http, as in development).
// - A tool's name is the operation's operationId when a model can take it (letters, digits, _ and -,
//   50 at most), otherwise "get_" and the path's words; a name already taken gets _2, _3, ….
// - Its inputs are the operation's path and query parameters only (headers, cookies and bodies aren't
//   sent). An argument the operation doesn't list is refused; a missing path parameter too.
// - "Use my browser sign-in" makes every request carry the browser's own credentials (cookies, and
//   the Windows/Kerberos sign-in where the browser is set up for that site). slop never sees them. Off,
//   requests carry none. There's no token: requests stay plain GETs, so the browser needs no CORS
//   preflight. Either way the API has to allow this page's address (CORS); with sign-in on it has to
//   name the address (not *) and allow credentials.
// - A result is the answer's text (JSON indented); the MCP add-on cuts it to one read. Answers over
//   MAX_BYTES, and ones that aren't text, aren't shown.
//
// To remove it: delete app/openapi/ and tests/suites/openapi.mjs, and every line tagged "openapi"
// (components/composer.js, app/mcp/mcp.css, index.html, tests/run.mjs). In app/mcp/mcp.js, delete the import
// and the addSpec, specs and box.append(specs) lines, and keep only the MCP half of each
// "kind === 'openapi'" choice (mcpRows then lists every server). The rest (what, more, hiddenNote's
// write) can stay: with no OpenAPI servers it changes nothing.

import { el } from '../dom.js';

// Seconds per request.
const WAIT = 30;
// Per answer, the spec included.
const MAX_BYTES = 4 * 1024 * 1024;
// Characters of a tool's description.
const MAX_DESCRIPTION = 2000;
const TOOL_NAME = /^[A-Za-z0-9_-]{1,50}$/;
const METHODS = [
  'get',
  'put',
  'post',
  'delete',
  'options',
  'head',
  'patch',
  'trace',
];
const TYPES = [
  'string',
  'integer',
  'number',
  'boolean',
  'array',
];

// Curly braces around three dots, { • • • }, close to Swagger's own mark, in the line style of slop's
// other icons. The dots are round line ends drawn a little heavier, so they stay crisp when small.
export const ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H7a2 2 0 0 0-2 2v3.5a2.5 2.5 0 0 1-2.5 2.5 2.5 2.5 0 0 1 2.5 2.5V18a2 2 0 0 0 2 2h1M16 4h1a2 2 0 0 1 2 2v3.5a2.5 2.5 0 0 0 2.5 2.5 2.5 2.5 0 0 0-2.5 2.5V18a2 2 0 0 1-2 2h-1"/><path stroke-width="2.2" d="M8.5 12h.01M12 12h.01M15.5 12h.01"/></svg>';

const plain = (value, max) => String(value ?? '').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '').slice(0, max);
const origin = () => globalThis.location?.origin ?? 'this page\'s address';

const unreachable = (url, signIn) => {
  let withSignIn = '';
  if (signIn) {
    withSignIn = ', or not with credentials (it has to name this address, not *, and allow credentials), ' +
      'or the browser\'s sign-in didn\'t get through';
  }
  return `Couldn't reach ${url}. If the address is right, ` +
    `the API most likely doesn't allow requests from ${origin()} (CORS)` + withSignIn + '.';
};

// A local $ref ("#/components/parameters/limit") followed to what it names, a few hops at most.
function follow(spec, node) {
  for (let i = 0; i < 5 && typeof node?.$ref === 'string' && node.$ref.startsWith('#/'); i++) {
    node = node.$ref
      .slice(2)
      .split('/')
      .reduce((at, part) => at?.[part.replace(/~1/g, '/').replace(/~0/g, '~')], spec);
  }
  return node;
}

// The API's base address, from the spec and the address it was loaded from (see the rules above).
function baseOf(spec, specUrl) {
  if (spec.swagger) {
    let schemes = [];
    if (Array.isArray(spec.schemes)) {
      schemes = spec.schemes;
    }
    let scheme;
    if (schemes.includes('https')) {
      scheme = 'https';
    } else {
      scheme = schemes[0] ?? new URL(specUrl).protocol.slice(0, -1);
    }
    return new URL(`${scheme}://${spec.host ?? new URL(specUrl).host}${spec.basePath ?? ''}`).href;
  }
  let server = null;
  if (Array.isArray(spec.servers)) {
    server = spec.servers[0];
  }
  const url = String(server?.url ?? '/').replace(
    /\{([^}]+)\}/g,
    (_, name) => String(server?.variables?.[name]?.default ?? ''),
  );
  return new URL(url, specUrl).href;
}

// One parameter's schema, as a model takes it: a plain type, its description and choices.
function paramSchema(spec, p) {
  // OpenAPI 3 keeps it in schema; Swagger 2 on the parameter itself.
  const s = follow(spec, p.schema) ?? p;
  let type;
  if (TYPES.includes(s?.type)) {
    type = s.type;
  } else {
    type = 'string';
  }
  const out = { type };
  if (p.description) out.description = plain(p.description, 500);
  if (Array.isArray(s?.enum)) out.enum = s.enum.slice(0, 50);
  if (type === 'array') {
    let itemType;
    if (TYPES.includes(follow(spec, s.items)?.type)) {
      itemType = follow(spec, s.items).type;
    } else {
      itemType = 'string';
    }
    out.items = { type: itemType };
  }
  return out;
}

// Every operation in the spec as a tool, in the MCP add-on's shape, marked read-only only when it's a
// GET; and, for calling them, each GET tool's path and parameters by name.
export function specTools(spec) {
  const tools = [];
  const ops = new Map();
  const taken = new Set();
  for (const [path, item] of Object.entries(spec?.paths ?? {})) {
    if (!item || typeof item !== 'object') continue;
    for (const method of METHODS) {
      const op = item[method];
      if (!op || typeof op !== 'object') continue;

      // ---- its parameters ----
      // Parameters of the path and of the operation; the operation's win, by name and place.
      const params = new Map();
      let pathParams = [];
      if (Array.isArray(item.parameters)) {
        pathParams = item.parameters;
      }
      let opParams = [];
      if (Array.isArray(op.parameters)) {
        opParams = op.parameters;
      }
      for (const raw of [...pathParams, ...opParams]) {
        const p = follow(spec, raw);
        if ((p?.in === 'path' || p?.in === 'query') && typeof p.name === 'string') {
          params.set(`${p.in} ${p.name}`, p);
        }
      }

      // ---- its name ----
      const words = path.replace(/[{}]/g, '').replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      let first;
      if (TOOL_NAME.test(op.operationId ?? '')) {
        first = op.operationId;
      } else {
        first = `${method}_${words}`.slice(0, 50).replace(/_+$/, '');
      }
      let name = first;
      for (let n = 2; taken.has(name); n++) {
        name = `${first.slice(0, 46)}_${n}`;
      }
      taken.add(name);

      // ---- the tool ----
      const properties = {};
      const required = [];
      for (const p of params.values()) {
        properties[p.name] = paramSchema(spec, p);
        if (p.required || p.in === 'path') required.push(p.name);
      }
      const about = [op.summary, op.description]
        .filter(Boolean)
        .map((t) => plain(t, MAX_DESCRIPTION))
        .join(' ');
      let aboutText = '';
      if (about) {
        aboutText = `: ${about}`;
      }
      tools.push({
        name,
        description: `${method.toUpperCase()} ${path}${aboutText}`.slice(0, MAX_DESCRIPTION),
        inputSchema: {
          type: 'object',
          properties,
          ...(required.length && { required }),
        },
        annotations: { readOnlyHint: method === 'get' },
      });
      if (method === 'get') {
        const opParamsByName = [...params.values()].map((p) => ({ name: p.name, in: p.in }));
        ops.set(name, { path, params: opParamsByName });
      }
    }
  }
  return { tools, ops };
}

// The address of one call: the base, the path with its parameters filled in, then the query.
export function callUrl(base, op, args) {
  const known = new Set(op.params.map((p) => p.name));
  const extra = Object.keys(args).filter((k) => !known.has(k));
  if (extra.length) {
    const takes = [...known].join(', ') || 'none';
    throw new Error(`${extra.join(', ')} isn't a parameter of ${op.path}; it takes ${takes}`);
  }
  let path = op.path;
  const query = new URLSearchParams();
  for (const p of op.params) {
    const value = args[p.name];
    if (p.in === 'path') {
      if (value == null || value === '') throw new Error(`the path parameter ${p.name} is required`);
      path = path.split(`{${p.name}}`).join(encodeURIComponent(String(value)));
    } else if (value != null) {
      let values;
      if (Array.isArray(value)) {
        values = value;
      } else {
        values = [value];
      }
      for (const v of values) query.append(p.name, String(v));
    }
  }
  const url = new URL(base.replace(/\/+$/, '') + path);
  url.search = query.toString();
  return url.href;
}

// The rule for the API's address: https, or http while slop itself is on http.
function checkBase(base) {
  const u = new URL(base);
  const devHttp = u.protocol === 'http:' && globalThis.location?.protocol === 'http:';
  if (u.protocol !== 'https:' && !devHttp) {
    throw new Error(`the spec says the API is at ${base}, and slop only calls https:// addresses`);
  }
}

// One GET, with the time limit, Stop and the sign-in choice. Returns the answer and its text.
async function get(url, signIn, signal) {
  // WAIT seconds, or sooner if Stop is pressed.
  const signals = [AbortSignal.timeout(WAIT * 1000), signal].filter(Boolean);
  const limit = AbortSignal.any(signals);
  let credentials;
  if (signIn) {
    credentials = 'include';
  } else {
    credentials = 'omit';
  }
  let res;
  try {
    res = await fetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json, text/plain;q=0.9, */*;q=0.5' },
      credentials,
      signal: limit,
    });
  } catch (e) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw e;
    // The browser gives no reason, by design: CORS or the network.
    throw new Error(unreachable(url, signIn));
  }
  const type = res.headers.get('content-type') ?? '';
  const size = Number(res.headers.get('content-length') ?? 0);
  if (size > MAX_BYTES) {
    res.body?.cancel();
    return { res, type, text: null, note: `the answer is ${size.toLocaleString('en-US')} bytes, more than 4 MB` };
  }
  if (type && !/json|text|xml|yaml|javascript/.test(type)) {
    res.body?.cancel();
    return { res, type, text: null, note: `the answer is ${plain(type, 80)}, not text` };
  }
  const text = await res.text();
  if (text.length > MAX_BYTES) return { res, type, text: null, note: 'the answer is more than 4 MB' };
  return { res, type, text };
}

// One spec: the same shape as the MCP add-on's client (connect, call, close), so it rides on that
// add-on's list, switches and tool calls. `connect` loads the spec again; `call` loads it first if needed.
export function openapiClient(url, { signIn = false } = {}) {
  // { base, ops }
  let loaded = null;

  async function load(signal) {
    const { res, text, note } = await get(url, signIn, signal);
    if (res.status === 401 || res.status === 403) {
      if (signIn) {
        throw new Error(`the API wants you to sign in (HTTP ${res.status}), ` +
          'and the browser\'s sign-in didn\'t get through');
      }
      throw new Error(`the API wants you to sign in (HTTP ${res.status}). ` +
        'Add it again with "Use my browser sign-in" on');
    }
    if (!res.ok) throw new Error(`the spec's address answered HTTP ${res.status}`);
    if (text == null) throw new Error(note);
    let spec;
    try {
      spec = JSON.parse(text);
    } catch {
      throw new Error('the spec isn\'t JSON. slop reads JSON specs only; most APIs serve one too, ' +
        'often at /openapi.json, /swagger/v1/swagger.json or /v3/api-docs');
    }
    if (!(/^3\./.test(spec?.openapi) || spec?.swagger === '2.0')) {
      throw new Error('that isn\'t an OpenAPI 3 or Swagger 2 spec');
    }
    const base = baseOf(spec, url);
    checkBase(base);
    const { tools, ops } = specTools(spec);
    loaded = { base, ops };
    return { name: plain(spec.info?.title, 60), tools };
  }

  return {
    connect: (signal) => load(signal),
    async call(name, args, signal) {
      if (!loaded) await load(signal);
      const op = loaded.ops.get(name);
      if (!op) throw new Error(`${name} isn't a GET operation of this spec, so it wasn't run`);
      const target = callUrl(loaded.base, op, args);
      const { res, type, text, note } = await get(target, signIn, signal);
      let body = text ?? `(${note})`;
      if (text && type.includes('json')) {
        try {
          body = JSON.stringify(JSON.parse(text), null, 1);
        } catch {
          // Not JSON after all: it's passed on as it came.
        }
      }
      if (res.ok) return { content: [{ type: 'text', text: body }] };
      let why = '';
      if (res.status === 401 || res.status === 403) {
        if (signIn) {
          why = ' (the API wants you to sign in; the browser\'s sign-in didn\'t get through)';
        } else {
          why = ' (the API wants you to sign in; add it again with "Use my browser sign-in" on)';
        }
      }
      let shown = '';
      if (text) {
        shown = `:\n${body}`;
      }
      return { isError: true, content: [{ type: 'text', text: `the API answered HTTP ${res.status}${why}${shown}` }] };
    },
    close() {
      loaded = null;
    },
  };
}

// The "OpenAPI specs" part of the MCP add-on's Settings: the APIs connected (`rows`, drawn by that
// add-on), then an address, the sign-in choice and Connect. `add(url, signIn)` connects it (and redraws
// Settings) or throws with the reason.
export function specForm(add, rows = []) {
  const box = el('div', 'openapi-form');
  const urlInput = el('input');
  Object.assign(urlInput, {
    id: 'openapi-url',
    type: 'url',
    placeholder: 'https://example.com/swagger/v1/swagger.json',
    spellcheck: false,
    autocomplete: 'off',
  });
  const urlLabel = el('label', '', 'OpenAPI spec address (JSON)');
  urlLabel.append(urlInput);
  const signIn = el('input');
  Object.assign(signIn, { id: 'openapi-signin', type: 'checkbox' });
  const signInLabel = el('label', 'check');
  signInLabel.append(
    signIn,
    'Use my browser sign-in (Kerberos, cookies)',
    el('span', '', 'The browser adds whatever sign-in it has for the API\'s site; slop never sees it.'),
  );
  const go = el('button', 'btn', 'Connect API');
  go.type = 'button';
  go.disabled = true;
  const note = el('span', 'mcp-note');
  const row = el('div', 'mcp-row');
  row.append(go, note);
  const hint = el('p', 'mcp-hint', 'Each GET operation becomes a read-only tool; other methods are never called. The API has to allow this page\'s address (CORS).');
  urlInput.addEventListener('input', () => {
    go.disabled = !urlInput.value.trim();
  });
  // Named: both the button and Enter in the address box call it.
  const submit = async () => {
    go.disabled = true;
    note.textContent = 'Loading the spec…';
    try {
      await add(urlInput.value.trim(), signIn.checked);
    } catch (e) {
      let why;
      if (e.name === 'TimeoutError') {
        why = `it didn't answer within ${WAIT} seconds`;
      } else {
        why = e.message;
      }
      note.textContent = `Couldn't add it: ${why}`;
      go.disabled = !urlInput.value.trim();
    }
  };
  go.addEventListener('click', submit);
  urlInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !go.disabled) {
      e.preventDefault();
      submit();
    }
  });
  box.append(
    el('div', 'mcp-head', 'OpenAPI specs'),
    ...rows,
    urlLabel,
    signInLabel,
    row,
    hint,
  );
  return box;
}
