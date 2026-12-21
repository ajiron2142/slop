// MCP servers: connecting one in Settings (with plain messages when it can't be reached or turns the
// token down), only read-only tools offered and the rest hidden and counted, a switch per server per
// chat, answers as JSON or as events, errors, and a session the server forgot. Runs against a fake MCP
// server (startMcp) that knows nothing of slop.
import http from 'node:http';
import { openApp, send, stepsLine, until } from '../helpers.mjs';

// The fake server's tools: four marked read-only, and four that must stay hidden.
const TOOLS = [
  { name: 'get_status', description: 'Status of one thing by id.', inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }, annotations: { readOnlyHint: true } },
  { name: 'list_things', description: 'Every thing.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'set_value', description: 'Changes a value.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: false } },
  // second page
  { name: 'failing', description: 'Always fails.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'big_report', description: 'A long report.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'delete_thing', description: 'Deletes a thing.', inputSchema: { type: 'object', properties: {} } },
  { name: 'bad.name', description: 'A dot in its name.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } },
  { name: 'no_schema', description: 'No input schema.', annotations: { readOnlyHint: true } },
];

// A fake MCP server over Streamable HTTP: /mcp needs the token "tok-1"; /nocors/mcp answers without
// CORS headers. `forget()` ends every session.
async function startMcp() {
  const server = { calls: [], inits: 0, sessions: new Set() };
  server.forget = () => server.sessions.clear();
  let n = 0;
  const http_ = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith('/nocors')) {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Session-Id, MCP-Protocol-Version');
      res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');
    }
    if (req.method === 'OPTIONS') return res.end();
    const json = (status, body, headers = {}) => res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body));
    if (url.pathname === '/mcp' && req.headers.authorization !== 'Bearer tok-1') return json(401, { error: 'unauthorized' });
    if (req.method !== 'POST') return res.writeHead(405).end();
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const msg = JSON.parse(raw);
      const reply = (result) => json(200, { jsonrpc: '2.0', id: msg.id, result });
      if (msg.method === 'initialize') {
        server.inits++;
        const id = `s-${++n}`;
        server.sessions.add(id);
        return json(200, { jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'demo', title: 'Demo Things', version: '1.0' } } }, { 'Mcp-Session-Id': id });
      }
      const session = req.headers['mcp-session-id'];
      if (!server.sessions.has(session)) return json(404, { jsonrpc: '2.0', id: msg.id ?? null, error: { code: -32001, message: 'session not found' } });
      if (msg.method === 'notifications/initialized') return res.writeHead(202).end();
      if (msg.method === 'tools/list') {
        if (msg.params?.cursor === 'p2') return reply({ tools: TOOLS.slice(3) });
        return reply({ tools: TOOLS.slice(0, 3), nextCursor: 'p2' });
      }
      const { name, arguments: args } = msg.params;
      server.calls.push({ name, args });
      if (name === 'get_status') return reply({ content: [{ type: 'text', text: `${args.id}: running, 42 C` }] });
      if (name === 'list_things') { // answered as events: a progress note, then the answer
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } })}\n\n`);
        res.write(`data: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'pump-7, valve-2' }] } })}\n\n`);
        return res.end();
      }
      if (name === 'failing') return reply({ content: [{ type: 'text', text: 'sensor offline' }], isError: true });
      if (name === 'big_report') return reply({ content: [{ type: 'text', text: Array.from({ length: 3000 }, (_, i) => `report line ${i + 1}`).join('\n') }] });
      return json(200, { jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: `unknown tool ${name}` } });
    });
  });
  await new Promise((resolve) => http_.listen(0, '127.0.0.1', resolve));
  server.url = `http://127.0.0.1:${http_.address().port}`;
  server.close = () => {
    http_.closeAllConnections();
    http_.close();
  };
  return server;
}

export default async function ({ browser, site, mock, check }) {
  const mcp = await startMcp();
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const got = () => p.textContent('.msg.assistant:last-of-type .text');
  const note = () => p.textContent('#connectors .connector:last-child .note');
  const connect = async (url, token = '') => {
    await p.fill('#mcp-url', url);
    await p.fill('#mcp-token', token);
    await p.click('#connectors button:text-is("Connect server")');
    await until(async () => !(await note().catch(() => '')).startsWith('Connecting'), 10000);
  };

  await p.click('#settings-btn');
  await p.click('#connectors summary:text-is("MCP servers")');
  await connect(`${mcp.url}/nocors/mcp`);
  check('a server that blocks browser requests says so', /reach|CORS/i.test(await note()));
  await connect(`${mcp.url}/mcp`, 'wrong');
  check('a token the server turns down says so', (await note()).includes('401'));
  const expected = errors.length;

  await connect(`${mcp.url}/mcp`, 'tok-1');
  await p.waitForSelector('#connectors .server');
  const row = await p.textContent('#connectors .server');
  check('the server is listed by its own name, with what is offered and hidden', row.includes('Demo Things') && row.includes('4 read-only tools') && row.includes('4 hidden'));
  await p.click('#close-settings');

  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("Demo Things")');
  check('turning it on for the chat shows a chip', await until(async () => (await p.textContent('#tray')).includes('Demo Things')));

  await send(p, 'rogue mcp1_get_status {"id":"pump-7"}');
  const names = mock.requests.at(-1).toolNames;
  check('only read-only tools are offered, named after the server', names.join() === 'mcp1_get_status,mcp1_list_things,mcp1_failing,mcp1_big_report');
  check('a call answers', (await got()).includes('pump-7: running, 42 C') && mcp.calls.at(-1).args.id === 'pump-7');
  check('the step names the tool and server', (await stepsLine(p)) === 'Used get_status on Demo Things');
  await send(p, 'rogue mcp1_list_things');
  check('an answer sent as events is read', (await got()).includes('pump-7, valve-2'));
  await send(p, 'rogue mcp1_failing');
  check('a tool error comes back as an error', (await got()).includes('Error: sensor offline'));
  await send(p, 'rogue mcp1_set_value');
  check('a hidden tool can\'t be called', !mcp.calls.some((c) => c.name === 'set_value'));
  await send(p, 'rogue mcp1_big_report');
  check('a long result is cut', !(await got()).includes('report line 3000'));

  mcp.forget();
  const inits = mcp.inits;
  await send(p, 'rogue mcp1_get_status {"id":"valve-2"}');
  check('a session the server forgot is started again once', (await got()).includes('valve-2: running') && mcp.inits === inits + 1);

  await p.click('#tray .remove');
  await send(p, 'echo mcp gone');
  check('taking the chip off takes the tools away', mock.requests.at(-1).hasTools === false);

  const unexpected = errors.slice(expected).filter((e) => !/status of 404/.test(e));
  check('no errors on the page', unexpected.length === 0);
  if (unexpected.length) console.log(unexpected);
  await context.close();
  mcp.close();
}
