// OpenAPI specs (optional add-on, on top of the MCP add-on): adding an API by its spec in Settings (JSON
// only, OpenAPI 3 or Swagger 2, with plain messages for YAML, a file that isn't a spec, CORS and sign-in),
// only GET operations offered and every other method hidden and never sent, path and query parameters
// filled in, errors and answers that aren't text, and the browser's own sign-in (a cookie here, standing
// in for Kerberos) sent only when asked. Runs against a fake API (startApi, below) that knows nothing of slop.
import http from 'node:http';
import { openApp, send, unfold } from '../helpers.mjs';

const thingsSpec = (base) => ({
  openapi: '3.0.3',
  info: { title: 'Things API', version: '1' },
  servers: [{ url: base }],
  components: { parameters: { limit: { name: 'limit', in: 'query', description: 'How many.', schema: { type: 'integer' } } } },
  paths: {
    '/things': {
      get: { operationId: 'listThings', summary: 'Every thing.', parameters: [{ $ref: '#/components/parameters/limit' }, { name: 'tags', in: 'query', schema: { type: 'array', items: { type: 'string' } } }, { name: 'X-Trace', in: 'header', schema: { type: 'string' } }] },
      post: { operationId: 'createThing', summary: 'Makes a thing.' },
    },
    '/things/{id}': {
      parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
      get: { operationId: 'getThing', summary: 'One thing.' },
      put: { operationId: 'replaceThing' },
      delete: { operationId: 'deleteThing' },
    },
    '/big': { get: { summary: 'A long list.' } }, // no operationId: named from its path
    '/fails': { get: { operationId: 'fails' } },
    '/pic': { get: { operationId: 'pic' } },
  },
});

// A fake API. /open/… allows any page (*); /auth/… only this page's address with credentials, and wants
// the cookie sid=ok (the browser's own sign-in); /nocors/… sends no CORS headers, so the browser blocks it.
// `api.requests` has every request: method, path, query and whether the cookie came.
export async function startApi() {
  const api = { requests: [] };
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const zone = url.pathname.split('/')[1];
    if (zone === 'open') res.setHeader('Access-Control-Allow-Origin', '*');
    if (zone === 'auth') { res.setHeader('Access-Control-Allow-Origin', req.headers.origin ?? ''); res.setHeader('Access-Control-Allow-Credentials', 'true'); }
    const cookie = /(^|;\s*)sid=ok(;|$)/.test(req.headers.cookie ?? '');
    api.requests.push({ method: req.method, path: url.pathname, query: url.search, cookie });
    const json = (status, body) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
    if (zone === 'auth' && !cookie) return json(401, { error: 'sign in' });
    const p = url.pathname.replace(/^\/(open|auth|nocors)/, '');
    if (p === '/spec.json') {
      if (zone === 'auth') {
        return json(200, {
          openapi: '3.1.0',
          info: { title: 'Signed-in API' },
          servers: [{ url: '/auth/api' }],
          paths: { '/me': { get: { operationId: 'getMe' } } },
        });
      }
      return json(200, thingsSpec(`/${zone}/api`));
    }
    if (p === '/swagger.json') return json(200, { swagger: '2.0', info: { title: 'Old Things' }, host: api.host, basePath: '/open/v1', schemes: ['http'], paths: { '/things': { get: { operationId: 'oldThings', parameters: [{ name: 'q', in: 'query', type: 'string' }] }, delete: {} } } });
    if (p === '/spec.yaml') return res.writeHead(200, { 'Content-Type': 'application/yaml' }).end('openapi: 3.0.0\n');
    if (p === '/hello.json') return json(200, { hello: 'world' });
    if (p === '/api/things') return json(200, [{ id: 'pump-7' }, { id: 'valve-2' }]);
    if (p.startsWith('/api/things/')) return json(200, { id: decodeURIComponent(p.slice(12)), temp: 42 });
    if (p === '/api/big') return json(200, Array.from({ length: 3000 }, (_, i) => `item ${i + 1}`));
    if (p === '/api/fails') return json(500, { error: 'sensor offline' });
    if (p === '/api/pic') return res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.alloc(10));
    if (p === '/api/me') return json(200, { user: 'rebel' });
    if (p === '/v1/things') return json(200, { found: url.searchParams.get('q') });
    return json(404, { error: 'not found' });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  api.host = `127.0.0.1:${server.address().port}`;
  api.url = `http://${api.host}`;
  api.close = () => { server.closeAllConnections(); server.close(); };
  return api;
}

const GOT = async (p) => (await p.textContent('.msg.assistant:last-of-type .body')).trim();

export default async function ({ browser, site, mock, check }) {
  const api = await startApi();
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  // The browser's own sign-in for the fake API: a cookie for its host (ports don't count for cookies).
  await context.addCookies([{ name: 'sid', value: 'ok', domain: '127.0.0.1', path: '/' }]);
  const note = () => p.textContent('#mcp-settings .openapi-form .mcp-note');
  const add = async (url, signIn = false) => {
    await p.fill('#openapi-url', url);
    await p.setChecked('#openapi-signin', signIn);
    await p.click('#mcp-settings button:text-is("Connect API")');
    await p.waitForFunction(() => !document.querySelector('#mcp-settings .openapi-form .mcp-note')?.textContent.startsWith('Loading'));
  };
  let expected = 0; // console errors the browser logs for the failures checked on purpose

  // The rules on their own, straight from the module.
  const unit = await p.evaluate(async (spec) => {
    const { specTools, callUrl } = await import('/app/openapi/openapi.js');
    const { tools, ops } = specTools(spec);
    const dup = specTools({ paths: { '/a': { get: { operationId: 'same' } }, '/b': { get: { operationId: 'same' } } } }).tools.map((t) => t.name);
    let refused = '';
    try { callUrl('http://x/api', ops.get('getThing'), {}); } catch (e) { refused = e.message; }
    return {
      writes: tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name),
      callable: [...ops.keys()],
      dup,
      url: callUrl('http://x/api/', ops.get('listThings'), { limit: 2, tags: ['a', 'b c'] }),
      refused,
      schema: tools.find((t) => t.name === 'listThings').inputSchema,
    };
  }, thingsSpec('/api'));
  check('only GET operations are marked read-only, and only they can be called', unit.writes.join() === 'listThings,getThing,get_big,fails,pic' && unit.callable.join() === unit.writes.join());
  check('a name already taken gets _2', unit.dup.join() === 'same,same_2');
  check('query parameters are filled in, a list as the same name again', unit.url === 'http://x/api/things?limit=2&tags=a&tags=b+c');
  check('a missing path parameter is refused', unit.refused === 'the path parameter id is required');
  check('only path and query parameters become inputs, a $ref one included', JSON.stringify(unit.schema) === JSON.stringify({ type: 'object', properties: { limit: { type: 'integer', description: 'How many.' }, tags: { type: 'array', items: { type: 'string' } } } }));

  await p.click('#settings-btn');
  await unfold(p, '#mcp-settings');
  check('Settings has an OpenAPI part under the MCP servers', (await p.textContent('#mcp-settings .openapi-form')).includes('OpenAPI specs'));
  check('Add waits for an address', await p.isDisabled('#mcp-settings button:text-is("Connect API")'));
  check('the browser\'s sign-in is off until you tick it', !(await p.isChecked('#openapi-signin')) && (await p.textContent('.openapi-form label.check')).startsWith('Use my browser sign-in (Kerberos, cookies)'));

  await add(`${api.url}/open/spec.yaml`);
  check('a YAML spec is refused, pointing to the JSON one', (await note()).includes('slop reads JSON specs only'));
  await add(`${api.url}/open/hello.json`);
  check('JSON that isn\'t a spec is refused', (await note()).includes('isn\'t an OpenAPI 3 or Swagger 2 spec'));
  await add(`${api.url}/nocors/spec.json`);
  check('an API that doesn\'t allow slop\'s address says it\'s probably CORS', (await note()).includes(`doesn't allow requests from ${site} (CORS)`));
  await add(`${api.url}/auth/spec.json`);
  check('an API that wants sign-in says to add it with the browser\'s sign-in on', (await note()).includes('wants you to sign in (HTTP 401). Add it again with "Use my browser sign-in" on'));
  check('and without sign-in on, the browser\'s cookie wasn\'t sent', !api.requests.find((r) => r.path === '/auth/spec.json').cookie);
  check('nothing failed is kept', !(await p.$('#mcp-settings .mcp-server')));
  expected = errors.length;

  await add(`${api.url}/open/spec.json`);
  await p.waitForSelector('#mcp-settings .mcp-server');
  check('the API is listed by its spec\'s title, with the spec\'s address', (await p.textContent('.mcp-server .mcp-name')) === 'Things API' && (await p.textContent('.mcp-server small')) === `${api.url}/open/spec.json`);
  check('Settings counts the GET tools, and the other methods as hidden', (await p.textContent('.mcp-server .mcp-count')) === '5 read-only tools · 3 hidden: 3 not GET');
  check('the box empties for the next one', (await p.inputValue('#openapi-url')) === '');
  await add(`${api.url}/open/swagger.json`);
  await p.waitForFunction(() => document.querySelectorAll('#mcp-settings .mcp-server').length === 2);
  await add(`${api.url}/auth/spec.json`, true);
  await p.waitForFunction(() => document.querySelectorAll('#mcp-settings .mcp-server').length === 3);
  check('APIs are listed under OpenAPI specs, not with the MCP servers', (await p.$$('#mcp-settings .openapi-form .mcp-server')).length === 3 && (await p.$$('#mcp-settings > .mcp-servers > .mcp-server')).length === 0);
  check('with the browser\'s sign-in on, the spec loads with it', api.requests.filter((r) => r.path === '/auth/spec.json').at(-1).cookie);
  await p.click('#close-settings');

  // The + menu's switches, all three on for one chat.
  await p.click('#attach-btn');
  for (const key of ['mcp1', 'mcp2', 'mcp3']) await p.click(`#attach-menu [data-action="mcp"][data-server="${key}"]`);
  const sw = '#attach-menu [data-server="mcp1"]';
  check('each API gets its switch, named by its title alone', (await p.textContent(sw)) === 'Things API');
  const ICON = await p.evaluate(() => import('/app/openapi/openapi.js').then((m) => new DOMParser().parseFromString(m.ICON, 'text/html').querySelector('path').getAttribute('d')));
  check('with the OpenAPI icon, not the MCP one', (await p.$eval(`${sw} svg`, (e) => e.querySelector('path').getAttribute('d'))) === ICON);
  await p.keyboard.press('Escape');

  const asked = p.waitForRequest((r) => r.url().endsWith('/v1/chat/completions'));
  await send(p, 'rogue mcp1_getThing {"id":"pump 7"}');
  const sentTools = JSON.parse((await asked).postData()).tools;
  const sent = mock.requests.at(-1);
  const host = new URL(api.url).host;
  check('only GET operations are offered', sent.toolNames.filter((t) => t.startsWith('mcp')).join() === 'mcp1_listThings,mcp1_getThing,mcp1_get_big,mcp1_fails,mcp1_pic,mcp2_oldThings,mcp3_getMe');
  check('a tool says which API it comes from, then its method, path and summary', sentTools.find((t) => t.function.name === 'mcp1_getThing').function.description === `(From the API at ${host}.) GET /things/{id}: One thing.`);
  check('the system prompt names the API by its address', sent.system.includes(`API at ${host}`) && !sent.system.includes('Things API'));
  check('the chat\'s chip has the OpenAPI icon too', (await p.$eval('.tray-chip.mcp svg', (e) => e.querySelector('path').getAttribute('d'))) === ICON);
  check('a call fills in the path parameter, escaped, at the spec\'s server', api.requests.at(-1).path === '/open/api/things/pump%207');
  check('the JSON answer comes back as text', (await GOT(p)).startsWith('GOT[{') && (await GOT(p)).includes('"id": "pump 7"'));

  await send(p, 'rogue mcp1_listThings {"limit":1,"tags":["x","y"]}');
  check('query parameters reach the API', api.requests.at(-1).query === '?limit=1&tags=x&tags=y');
  await send(p, 'rogue mcp1_listThings {"nope":1}');
  check('an argument the operation doesn\'t take is refused', (await GOT(p)).includes('nope isn\'t a parameter of /things; it takes limit, tags'));
  await send(p, 'rogue mcp1_get_big {}');
  const big = await GOT(p);
  check('a long answer comes back cut to one read, with a note', big.includes('"item 999"') && !big.includes('"item 1000"') && big.includes('cut here: the answer has 3,002 lines'));
  await send(p, 'rogue mcp1_fails {}');
  check('an error answer comes back as an error, with its status', (await GOT(p)).startsWith('GOT[Error: the API answered HTTP 500'));
  expected = errors.length; // the 500 the browser logs
  await send(p, 'rogue mcp1_pic {}');
  check('an answer that isn\'t text isn\'t shown', (await GOT(p)) === 'GOT[(the answer is image/png, not text)]');
  await send(p, 'rogue mcp2_oldThings {"q":"pump"}');
  check('a Swagger 2 spec works, at its host and basePath', api.requests.at(-1).path === '/open/v1/things' && (await GOT(p)).includes('"found": "pump"'));
  await send(p, 'rogue mcp3_getMe {}');
  check('with the browser\'s sign-in on, calls carry it', api.requests.at(-1).path === '/auth/api/me' && api.requests.at(-1).cookie && (await GOT(p)).includes('"user": "rebel"'));
  check('without it, calls carry none', !api.requests.some((r) => r.path.startsWith('/open/api') && r.cookie));

  for (const hidden of ['mcp1_createThing', 'mcp1_replaceThing', 'mcp1_deleteThing']) {
    await send(p, `rogue ${hidden} {"id":"pump-7"}`);
    check(`a hidden operation (${hidden}) is never run`, (await GOT(p)).startsWith(`GOT[Error: ${hidden} isn't available in this chat`));
  }
  check('the API never got anything but GET', api.requests.every((r) => r.method === 'GET'));

  check('no other errors in the browser console', errors.length === expected);
  if (errors.length > expected) console.log('    ', errors.slice(expected).join('\n     '));
  await context.close();
  api.close();
}
