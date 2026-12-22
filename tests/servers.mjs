// The servers for the tests, using only Node's built-ins: the app's files, a fake LiteLLM that streams
// canned replies, and fake sign-in, GitLab and Microsoft 365 servers.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';

const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.png': 'image/png',
};

const listen = (server) => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));

// Serves the repository folder, like nginx does in production.
export async function startSite(root) {
  const server = http.createServer(async (req, res) => {
    const path = normalize(join(root, decodeURIComponent(new URL(req.url, 'http://x').pathname)));
    let file = path;
    if (path.endsWith(sep)) file = join(path, 'index.html');
    if (!file.startsWith(root)) return res.writeHead(403).end();
    try {
      const body = await readFile(file);
      res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  return { url: await listen(server), close: () => server.close() };
}

const MODELS = ['claude-sonnet-4', 'claude-haiku', 'gpt-4o', 'gpt-4o-mini', 'llama-3.1-70b', 'mistral-large', 'gemini-pro', 'deepseek-v3'];
// Context limits and prices, as LiteLLM's /v2/model/info reports them: in pages of 2, like newer
// LiteLLM (which pages it), so claude-haiku is on page 2. llama is free (prices of 0); models not
// listed here have no price, so their cost is unknown.
const INFO = [
  { model_name: 'gpt-4o-mini', model_info: { max_input_tokens: 128000, input_cost_per_token: 0.15e-6, output_cost_per_token: 0.6e-6 } },
  { model_name: 'llama-3.1-70b', model_info: { max_input_tokens: 32768, input_cost_per_token: 0, output_cost_per_token: 0 } },
  { model_name: 'mistral-large', model_info: { max_input_tokens: 128000 } }, // known, but no price given
  { model_name: 'claude-haiku', model_info: { max_input_tokens: 200000, max_output_tokens: 8192, input_cost_per_token: 0.8e-6, output_cost_per_token: 4e-6, cache_read_input_token_cost: 0.08e-6 } },
];
const INFO_PAGE = 2;

// A reply with the awkward markdown: nested code in a list, a table, a long line, a long block.
const LONG_REPLY = `Here's a tricky reply.

## A heading

1. First item with \`inline code\`
2. Second item with a nested block:

   \`\`\`python
   def hello(name):
       return f"Hello, {name}! This line is deliberately long so it has to scroll sideways inside the code block instead of wrapping."
   \`\`\`

3. Third item

| Model | Context | Notes |
|---|---|---|
| sonnet | 200k | good |
| gpt-4o | 128k | fine |

> A quote with a [link](https://example.com).

\`\`\`js
${Array.from({ length: 60 }, (_, i) => `const line${i} = ${i};`).join('\n')}
\`\`\`

Done.`;

// What the fake LiteLLM answers, by how the last user message starts:
//   "echo …"     a one-line summary of what it received (images, inlined files)
//   "cut …"      the long reply, marked as cut off at the length limit
//   "folder …"   (with tools) lists the folder, reads two files, then reports what it saw
//   "paste …"    (with paste tools) searches the pasted text for ERROR, reads lines 600–602, reports both;
//                with "think" in it, also sends reasoning before the search and before the answer
//   "patch …"    replies with a git patch in a diff block (two edits, a new file, a deleted file);
//                "patchbad …" with a diff block that isn't a valid patch, "patchmarker …" with one that
//                contains the end-marker line, "patchctrl …" with one that has a control character in it;
//   "patchplain …" replies with PLAIN_PATCH in a four-backtick diff block
//   "gitlab …"   (with GitLab tools) uses every GitLab tool once (and one path without the project), then reports
//   "m365 <scenario>" (with Microsoft 365 tools) calls the tools M365_CALLS lists for it, then reports
//   "rogue <tool> <json>" calls that tool with that JSON, offered or not, then reports what came back
//   "dropped …"  stops mid-reply with no word of how it ended (a lost connection)
//   "notools …"  (with tools) the error LiteLLM gives for a model without tool support
//   "pasteloop …" (with a paste) searches it every round until asked to answer (tool_choice none)
//   "badjson …"  (with tools) a tool call whose arguments are cut off, then reports what came back;
//                any request carrying broken tool-call JSON is refused with 400, as strict providers do
//   "xss …"      a reply full of ways to run code from model output
//   "filtered …" stopped by the provider's content filter before any text
//   "thinkonly …" sends only reasoning, then finishes
//   "busy1 …"    turned down as busy (529) the first time this text is sent, then answered normally;
//                "busyforever …" always busy, saying to retry after 0 s (so the test doesn't wait)
//   anything else: the long reply
// A patch with no "diff --git" lines, as plain `diff -u` prints it, against PLAIN_BASE: an edit to a
// README whose ``` lines would end a three-backtick block, an edit, a new file and a deleted file.
export const PLAIN_BASE = {
  'README.md': '# Proj\n\n```sh\nnpm i\n```\n',
  'src/a.js': 'export const a = 1;\n',
  'old.txt': 'bye\n',
};
const PLAIN_PATCH = `--- a/README.md
+++ b/README.md
@@ -2,4 +2,4 @@
 
 \`\`\`sh
-npm i
+npm ci
 \`\`\`
--- a/src/a.js
+++ b/src/a.js
@@ -1 +1 @@
-export const a = 1;
+export const a = 2;
--- /dev/null
+++ b/src/b.js
@@ -0,0 +1 @@
+export const b = 3;
--- a/old.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
`;

// The patch the "patch …" replies carry: as `git diff` prints it, against PATCH_BASE below.
export const PATCH_BASE = {
  'config/route.yaml': 'service: route\nroute:\n  timeout: 30s\n',
  'src/client.js': 'export const TIMEOUT_MS = 30_000;\nexport function post(url) {\n  if (!url) throw new Error("no url!");\n\treturn fetch(url);\n}\n',
  'docs/old.md': '# Old\nGone soon.\n',
};
export const PATCH = `diff --git a/config/route.yaml b/config/route.yaml
--- a/config/route.yaml
+++ b/config/route.yaml
@@ -1,3 +1,3 @@
 service: route
 route:
-  timeout: 30s
+  timeout: 60s
diff --git a/src/client.js b/src/client.js
--- a/src/client.js
+++ b/src/client.js
@@ -1,2 +1,3 @@
-export const TIMEOUT_MS = 30_000;
+import { withRetry } from "./retry.js";
+export const TIMEOUT_MS = 60_000;
 export function post(url) {
diff --git a/src/retry.js b/src/retry.js
new file mode 100644
--- /dev/null
+++ b/src/retry.js
@@ -0,0 +1,2 @@
+// Tries again once; it's \`$HOME\`-safe and !important.
+export const withRetry = (fn) => fn().catch(() => fn());
diff --git a/docs/old.md b/docs/old.md
deleted file mode 100644
--- a/docs/old.md
+++ /dev/null
@@ -1,2 +0,0 @@
-# Old
-Gone soon.
`;

// A message as it was before its cache mark: the mark left out (on the message, or on a part), and
// text that was put in a one-part list to carry it read as plain text again.
function unmarked(message) {
  const m = { ...message };
  delete m.cache_control;
  if (!Array.isArray(m.content)) return m;
  const parts = m.content.map((part) => {
    const copy = { ...part };
    delete copy.cache_control;
    return copy;
  });
  if (parts.length === 1 && parts[0].type === 'text') return { ...m, content: parts[0].text };
  return { ...m, content: parts };
}
// How a canned round ends: with its answer, or with tool calls for the app to run first.
function finishReason(done) {
  if (done) return 'stop';
  return 'tool_calls';
}

export async function startMock() {
  const requests = []; // every chat request received, newest last
  const sse = (res, data) => res.write(`data: ${JSON.stringify(data)}\n\n`);
  const usage = (body, text) => {
    const prompt = Math.ceil(JSON.stringify(body.messages).length / 4);
    let cached = 0;
    if (body.messages.length > 2) cached = Math.floor(prompt / 2);
    return {
      choices: [],
      usage: {
        prompt_tokens: prompt,
        completion_tokens: Math.ceil(text.length / 4),
        prompt_tokens_details: { cached_tokens: cached },
      },
    };
  };

  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') return res.end();
    if (req.url === '/v1/models') {
      const data = Array.from({ length: 40 }, (_, i) => {
        let version = '';
        if (i >= 8) version = `-v${Math.floor(i / 8)}`;
        return { id: MODELS[i % 8] + version };
      });
      return res.end(JSON.stringify({ data }));
    }
    // Like the deployments where only the v2 endpoint has the data.
    if (req.url.split('?')[0] === '/v2/model/info') {
      const q = new URL(req.url, 'http://x').searchParams;
      const page = Number(q.get('page') ?? 1);
      const size = Number(q.get('size') ?? INFO_PAGE);
      return res.end(JSON.stringify({
        data: INFO.slice((page - 1) * size, page * size),
        total_count: INFO.length,
        current_page: page,
        size,
        total_pages: Math.ceil(INFO.length / size),
      }));
    }
    if (req.url === '/model/info') return res.end(JSON.stringify({ data: [] }));
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end();

    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      const body = JSON.parse(raw);
      // Cache marks, as LiteLLM takes them: every message is read as if it had none.
      body.messages = body.messages.map(unmarked);
      // A chat-title request: "Mock chat title".
      if (String(body.messages[0]?.content).startsWith('Write a title')) {
        const answer = '"Mock chat title."';
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        sse(res, { choices: [{ delta: { content: answer } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, answer));
        return res.end('data: [DONE]\n\n');
      }
      const last = body.messages.filter((m) => m.role === 'user').at(-1);
      let parts = [{ type: 'text', text: last.content }];
      if (Array.isArray(last.content)) parts = last.content;
      const text = parts.find((p) => p.type === 'text')?.text ?? ''; // an image sent on its own has no text part
      let system = '';
      if (body.messages[0].role === 'system') system = body.messages[0].content;
      requests.push({
        model: body.model,
        text,
        hasTools: Boolean(body.tools),
        toolNames: (body.tools ?? []).map((t) => t.function.name),
        sent: JSON.stringify(body.messages),
        roles: body.messages.map((m) => m.role),
        system,
        images: parts.filter((p) => p.type === 'image_url').length,
        hasFile: parts.some((p) => p.type === 'text' && p.text.includes('<file name=')),
      });

      if (text.startsWith('busy')) { // the provider is overloaded: 529, before anything streams
        const tries = requests.filter((r) => r.text === text).length;
        if (text.startsWith('busyforever') || tries <= 1) {
          return res.writeHead(529, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'Overloaded' } }));
        }
      }

      // "dropped …" stops mid-reply with no word of how it ended, like a lost connection.
      if (text.startsWith('dropped')) {
        sse(res, { choices: [{ delta: { content: 'The first half of the answer' } }] });
        return res.end();
      }

      if (text.startsWith('rogue ')) { // calls the named tool whether or not it was offered, then reports what came back
        const [, name, args] = text.split("\n")[0].match(/^rogue (\S+) ?(.*)$/);
        const results = body.messages.filter((m) => m.role === 'tool');
        if (!results.length) sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'r1', type: 'function', function: { name, arguments: args || '{}' } }] } }] });
        else sse(res, { choices: [{ delta: { content: `GOT[${results[0].content}]` } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(results.length > 0) }] });
        return res.end('data: [DONE]\n\n');
      }
      if (body.tools && text.startsWith('notools')) {
        return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'litellm.UnsupportedParamsError: tools is not supported' } }));
      }
      // Like strict providers: a request carrying a tool call with broken JSON arguments is refused.
      const broken = body.messages.flatMap((m) => m.tool_calls ?? []).find((c) => {
        try {
          JSON.parse(c.function.arguments);
          return false;
        } catch {
          return true;
        }
      });
      if (broken) {
        return res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: { message: 'Unterminated string starting at: line 1' } }));
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      // The tool results of the reply being written (after the last message you sent).
      const replyResults = body.messages.slice(body.messages.findLastIndex((m) => m.role === 'user')).filter((m) => m.role === 'tool');

      // "pasteloop …" searches the paste again every round until it's asked to answer (tool_choice none).
      if (body.tools && text.startsWith('pasteloop')) {
        const id = JSON.stringify(body.messages).match(/pasted id=\\"(\w+)\\"/)?.[1];
        const answer = body.tool_choice === 'none';
        if (answer) sse(res, { choices: [{ delta: { content: `ANSWERED after ${replyResults.length} results` } }] });
        else sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: `l${replyResults.length}`, type: 'function', function: { name: 'search_paste', arguments: JSON.stringify({ id, query: 'ERROR' }) } }] } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(answer) }] });
        return res.end('data: [DONE]\n\n');
      }

      // "badjson …" sends a tool call whose arguments are cut off, then reports the first line it got back.
      if (body.tools && text.startsWith('badjson')) {
        if (!replyResults.length) sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'b1', type: 'function', function: { name: 'search_paste', arguments: '{"id": "x", "query": "ERR' } }] } }] });
        else sse(res, { choices: [{ delta: { content: `GOT[${replyResults[0].content.split('\n')[0]}]` } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(replyResults.length > 0) }] });
        return res.end('data: [DONE]\n\n');
      }

      if (body.tools && text.startsWith('paste')) {
        const results = body.messages.filter((m) => m.role === 'tool');
        const id = JSON.stringify(body.messages).match(/pasted id=\\"(\w+)\\"/)?.[1];
        const call = (name, args) => ({ index: 0, id: `c${results.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
        if (text.includes('think') && results.length !== 1) {
          let thought = 'I should search for errors first.';
          if (results.length) thought = 'Line 601 has the error.';
          sse(res, { choices: [{ delta: { reasoning_content: thought } }] });
        }
        if (results.length === 0) sse(res, { choices: [{ delta: { tool_calls: [call('search_paste', { id, query: 'ERROR' })] } }] });
        else if (results.length === 1) sse(res, { choices: [{ delta: { tool_calls: [call('read_paste', { id, start_line: 600, end_line: 602 })] } }] });
        else sse(res, { choices: [{ delta: { content: `SEARCH[${results[0].content.split('\n').slice(0, 2).join(' | ')}] READ[${results[1].content.replace(/\n/g, ' | ')}]` } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(results.length >= 2) }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, 'x'.repeat(100)));
        return res.end('data: [DONE]\n\n');
      }

      // m365: "m365 <scenario>" calls the Microsoft 365 tools that scenario lists in M365_CALLS, all at
      // once, then answers with their results joined by " || ".
      if (body.tools && M365_CALLS[text.split(':')[0]]) {
        const results = body.messages.filter((m) => m.role === 'tool');
        if (results.length === 0) {
          sse(res, { choices: [{ delta: { tool_calls: M365_CALLS[text.split(':')[0]].map(([name, args], i) => ({ index: i, id: `ms${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })) } }] });
        } else {
          sse(res, { choices: [{ delta: { content: results.map((r) => r.content).join(' || ') } }] });
        }
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(results.length > 0) }] });
        return res.end('data: [DONE]\n\n');
      }

      if (body.tools && text.startsWith('gitlab')) {
        const results = body.messages.filter((m) => m.role === 'tool');
        const call = (i, name, args) => ({ index: i, id: `gl${i}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
        if (results.length === 0) {
          sse(res, { choices: [{ delta: { tool_calls: [
            call(0, 'gitlab_api', { path: 'pipelines?ref=main&per_page=1' }),
            call(1, 'gitlab_api', { path: 'jobs/502/trace', start_line: 240 }),
            call(2, 'gitlab_read', { path: 'platform/route-service/src/handler.js' }),
            call(3, 'gitlab_search', { query: 'timeout' }),
            call(4, 'gitlab_list', { path: 'platform/route-service/src' }),
            call(5, 'gitlab_read', { path: 'src/handler.js' }),
            call(6, 'gitlab_api', { path: '../../users' }),
            call(7, 'gitlab_api', { path: 'jobs/%2E%2e/%2e%2e/users' }),
            call(8, 'gitlab_api', { path: '' }),
            call(9, 'gitlab_api', { path: '?statistics=true' }),
            call(10, 'gitlab_api', { path: 'jobs/503/trace' }),
            call(11, 'gitlab_list', { pattern: 'last.yaml' }),
            call(12, 'gitlab_list', {}),
            call(13, 'gitlab_search', { query: 'everywhere' }),
            call(14, 'gitlab_search', { query: 'values' }),
            call(15, 'gitlab_search', { query: 'nowhere' }),
            call(16, 'gitlab_search', { query: '$.Values' }),
          ] } }] });
        } else {
          sse(res, { choices: [{ delta: { content: results.map((r) => r.content).join(' || ') } }] });
        }
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(results.length > 0) }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, 'x'.repeat(100)));
        return res.end('data: [DONE]\n\n');
      }

      if (body.tools && text.startsWith('folder')) {
        const results = body.messages.filter((m) => m.role === 'tool');
        if (results.length === 0) {
          sse(res, { choices: [{ delta: { content: 'Let me look.' } }] });
          // Tool calls arrive in pieces, like real providers send them.
          sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'list_files', arguments: '' } }] } }] });
          sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"pa' } }] } }] });
          sse(res, { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'th":""}' } }] } }] });
        } else if (results.length === 1) {
          sse(res, { choices: [{ delta: { tool_calls: [
            { index: 0, id: 'c2', type: 'function', function: { name: 'read_file', arguments: '{"path":"project/src/app.js"}' } },
            { index: 1, id: 'c3', type: 'function', function: { name: 'read_file', arguments: '{"path":"project/../secret.txt"}' } },
          ] } }] });
        } else {
          sse(res, { choices: [{ delta: { content: `FILES[${results[0].content.replace(/\n/g, ',')}] APP[${results[1].content}] ESCAPE[${results[2].content.slice(0, 60)}]` } }] });
        }
        sse(res, { choices: [{ delta: {}, finish_reason: finishReason(results.length >= 2) }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, 'x'.repeat(200)));
        return res.end('data: [DONE]\n\n');
      }

      if (text.startsWith('xss')) { // a reply full of ways to run code from model output; none may work
        const reply = [
          'Some **bold** text and a [safe link](https://example.com).',
          '<img src="data:image/png;base64,AAAA" onerror="window.__xss = (window.__xss || 0) + 1">', // a broken image, so onerror would fire
          '<script>window.__xss = (window.__xss || 0) + 1</script>',
          '[click me](javascript:window.__xss=1)',
          '<a href="https://example.com" onclick="window.__xss=1">styled</a>',
          '<svg><g onload="window.__xss=1"></g></svg>',
          '<iframe src="https://example.com"></iframe>',
          '<div style="background:url(javascript:alert(1))">styled</div>',
          '<details open ontoggle="window.__xss=1"><summary>x</summary></details>',
        ].join('\n\n');
        sse(res, { choices: [{ delta: { content: reply } }] });
        sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
        return res.end('data: [DONE]\n\n');
      }

      if (text.startsWith('patch')) { // a reply carrying a diff block, streamed in pieces like any reply
        let block = PATCH;
        if (text.startsWith('patchbad')) {
          block = PATCH.replace('@@ -1,3 +1,3 @@', 'this line is not part of a patch');
        } else if (text.startsWith('patchmarker')) {
          block = PATCH.replace(' service: route', ' service: route\nEND_OF_PATCH');
        } else if (text.startsWith('patchctrl')) {
          block = PATCH.replace('+  timeout: 60s', '+  timeout: 60s\x1b[201~');
        } else if (text.startsWith('patchplain')) {
          block = PLAIN_PATCH;
        }
        let fence = '```';
        if (text.startsWith('patchplain')) fence = '````';
        const reply = `Here is the change:\n\n${fence}diff\n${block}${fence}\n\nPaste it in your repo.`;
        for (let i = 0; i < reply.length; i += 40) {
          sse(res, { choices: [{ delta: { content: reply.slice(i, i + 40) } }] });
        }
        sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, reply));
        return res.end('data: [DONE]\n\n');
      }

      if (text.startsWith('filtered')) { // the provider's content filter stops the reply before any text
        sse(res, { choices: [{ delta: {}, finish_reason: 'content_filter' }] });
        return res.end('data: [DONE]\n\n');
      }

      if (text.startsWith('thinkonly')) { // finishes without writing an answer
        sse(res, { choices: [{ delta: { reasoning_content: 'I should search the repository first.' } }] });
        await new Promise((r) => setTimeout(r, 300)); // thinks a while before finishing
        sse(res, { choices: [{ delta: {}, finish_reason: 'stop' }] });
        if (body.stream_options?.include_usage) sse(res, usage(body, 'x'.repeat(40)));
        return res.end('data: [DONE]\n\n');
      }

      const { images, hasFile } = requests.at(-1);
      let reply = LONG_REPLY;
      if (text.startsWith('echo')) reply = `Got ${images} image(s), file: ${hasFile}`;
      for (let i = 0; i < reply.length; i += 7) {
        if (res.destroyed) return;
        sse(res, { choices: [{ delta: { content: reply.slice(i, i + 7) } }] });
        let gap = 4;
        if (text.startsWith('slow')) gap = 25; // "slow…": about 2 s, to send into
        await new Promise((r) => setTimeout(r, gap));
      }
      let finish = 'stop';
      if (text.startsWith('cut')) finish = 'length';
      sse(res, { choices: [{ delta: {}, finish_reason: finish }] });
      if (body.stream_options?.include_usage) sse(res, usage(body, reply));
      res.end('data: [DONE]\n\n');
    });
  });
  return { url: await listen(server), requests, close: () => server.close() };
}

// A fake OpenID Connect provider for the sign-in tests: discovery, an authorize page that signs
// "alice" in straight away, and a token endpoint that checks PKCE and rotates refresh tokens.
// Access tokens are at-1, at-2, …; `expiresIn` sets how long the next ones last (seconds).
// `scope` is what token responses say they grant; `api(req, res, url)` can answer other paths.
async function startIdp({ scope, api } = {}) {
  const crypto = await import('node:crypto');
  const codes = new Map(); // code -> { challenge, nonce, redirect }
  let n = 0;
  let refresh = null; // the only refresh token that still works
  const idp = { url: '', expiresIn: 3600, grants: [], scope };
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const tokens = (nonce) => {
    n++;
    refresh = `rt-${n}`;
    const idToken = `${b64({ alg: 'none' })}.${b64({ iss: idp.url, sub: 'u1', preferred_username: 'alice', nonce, exp: Math.floor(Date.now() / 1000) + idp.expiresIn })}.`;
    return { access_token: `at-${n}`, id_token: idToken, refresh_token: refresh, expires_in: idp.expiresIn, token_type: 'Bearer', ...(idp.scope && { scope: idp.scope }) };
  };
  const server = http.createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    if (req.method === 'OPTIONS') return res.end();
    const url = new URL(req.url, idp.url);
    if (url.pathname === '/.well-known/openid-configuration') {
      return res.end(JSON.stringify({ issuer: idp.url, authorization_endpoint: `${idp.url}/authorize`, token_endpoint: `${idp.url}/token` }));
    }
    if (url.pathname === '/authorize') {
      const p = url.searchParams;
      if (p.get('code_challenge_method') !== 'S256' || p.get('response_type') !== 'code') return res.writeHead(400).end('bad request');
      const code = `code-${codes.size + 1}`;
      codes.set(code, { challenge: p.get('code_challenge'), nonce: p.get('nonce'), redirect: p.get('redirect_uri') });
      const back = new URL(p.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', p.get('state'));
      return res.writeHead(302, { Location: back.href }).end();
    }
    if (url.pathname === '/token' && req.method === 'POST') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const p = new URLSearchParams(raw);
        idp.grants.push(p.get('grant_type'));
        const fail = (error) => res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error }));
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code'));
          codes.delete(p.get('code'));
          const hash = c && crypto.createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
          if (!c || hash !== c.challenge || p.get('redirect_uri') !== c.redirect) return fail('invalid_grant');
          return res.end(JSON.stringify(tokens(c.nonce)));
        }
        if (p.get('grant_type') === 'refresh_token') {
          if (p.get('refresh_token') !== refresh) return fail('invalid_grant');
          return res.end(JSON.stringify(tokens(undefined)));
        }
        fail('unsupported_grant_type');
      });
      return;
    }
    if (api?.(req, res, url)) return;
    res.writeHead(404).end();
  });
  idp.url = await listen(server);
  idp.close = () => server.close();
  return idp;
}

// A fake GitLab: sign-in (startIdp, granting "openid read_api") plus a small read-only API with one
// project. `gitlab.methods` lists the HTTP method of every API request, to check they're all reads.
export async function startGitlab() {
  const projects = [
    { id: 7, path_with_namespace: 'platform/route-service', default_branch: 'main', last_activity_at: '2026-10-09T10:00:00Z' },
    { id: 8, path_with_namespace: 'alice/notes', default_branch: 'master', last_activity_at: '2026-10-01T10:00:00Z' },
    { id: 9, path_with_namespace: 'alice/empty', last_activity_at: '2026-09-01T10:00:00Z' }, // no branches yet
    { id: 10, path_with_namespace: 'data-engineering/pipelines/nightly/warehouse-ingest-and-reconciliation', default_branch: 'main', last_activity_at: '2026-08-01T10:00:00Z' },
  ];
  const hoursAgo = (h) => ({ committed_date: new Date(Date.now() - h * 3600_000).toISOString() });
  const branches = [ // by name, as GitLab gives them unless asked to sort
    { name: 'feat/sso', commit: hoursAgo(50) }, { name: 'main', default: true, commit: hoursAgo(2) }, { name: 'release/2.4', commit: hoursAgo(5) },
  ];
  const tree = [
    { type: 'blob', path: 'README.md' }, { type: 'tree', path: 'src' }, { type: 'blob', path: 'src/handler.js' },
    { type: 'tree', path: 'deploy' }, { type: 'blob', path: 'deploy/route.yaml' },
    ...Array.from({ length: 120 }, (_, i) => ({ type: 'tree', path: `many/${i}` })),
    ...Array.from({ length: 520 }, (_, i) => ({ type: 'blob', path: `many/${i % 120}/${i}.txt` })),
    { type: 'blob', path: 'zz/last.yaml' },
  ].sort((a, b) => (b.type === 'tree') - (a.type === 'tree')); // every folder first, like GitLab
  const files = { 'src/handler.js': 'export function handle() {\n  const timeout = 30_000;\n  return timeout;\n}\n', 'README.md': '# Route service\n' };
  const log = Array.from({ length: 250 }, (_, i) => {
    if (i === 249) return '\x1b[31mFAIL handler.test.js: expected 30000, got 120000\x1b[0m';
    return `\x1b[32mstep ${i + 1}\x1b[0m`;
  }).join('\n');
  // a job log past one read
  const longLog = Array.from({ length: 3000 }, (_, i) => {
    if (i === 2999) return 'FAIL at the end';
    return `long step ${i + 1}`;
  }).join('\n');
  const gitlab = { methods: [] };
  const json = (res, body) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(body));
  const api = (req, res, url) => {
    if (!url.pathname.startsWith('/api/v4/')) return false;
    gitlab.methods.push(req.method);
    if (!/^Bearer at-\d+$/.test(req.headers.authorization ?? '')) { res.writeHead(401).end(JSON.stringify({ message: '401 Unauthorized' })); return true; }
    const p = url.pathname.slice(7);
    const q = url.searchParams;
    if (p === '/projects') return json(res, projects.filter((x) => x.path_with_namespace.includes(q.get('search') ?? ''))), true;
    // Looked up by its path, as typed in the app.
    if (p === '/projects/platform%2Froute-service') return json(res, { ...projects[0] }), true;
    if (p === '/projects/7') return json(res, { id: 7, path_with_namespace: 'platform/route-service', created_at: '2024-03-01T09:00:00Z', ...(q.get('statistics') && { statistics: { commit_count: 412 } }) }), true;
    if (p === '/projects/7/repository/branches') {
      const found = branches.filter((b) => b.name.includes(q.get('search') ?? ''));
      if (q.get('sort') === 'updated_desc') found.sort((x, y) => y.commit.committed_date.localeCompare(x.commit.committed_date));
      return json(res, found), true;
    }
    const one = p.match(/^\/projects\/7\/repository\/branches\/(.+)$/);
    if (one) {
      const b = branches.find((x) => x.name === decodeURIComponent(one[1]));
      if (b) return json(res, b), true;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ message: '404 Branch Not Found' })), true;
    }
    if (p === '/projects/7/repository/tree') {
      const under = q.get('path');
      const found = tree.filter((t) => !under || t.path.startsWith(`${under}/`));
      if (q.get('pagination') === 'none') return json(res, found), true;
      const size = Math.min(q.get('per_page') ?? 20, 100);
      const start = ((q.get('page') ?? 1) - 1) * size;
      return json(res, found.slice(start, start + size)), true;
    }
    const file = p.match(/^\/projects\/7\/repository\/files\/(.+)\/raw$/);
    if (file) {
      const text = files[decodeURIComponent(file[1])];
      if (text == null) { res.writeHead(404).end(JSON.stringify({ message: '404 File Not Found' })); return true; }
      return res.end(text), true;
    }
    if (p === '/projects/7/search') {
      let found = [];
      if (q.get('search') === 'timeout') {
        found = [{ path: 'src/handler.js', startline: 1, data: 'export function handle() {\n  const timeout = 30_000;\n' }];
      }
      // Only the basic search takes this as text; the others read a pattern, which no line matches.
      if (q.get('search') === '$.Values' && q.get('search_type') === 'basic') {
        found = [{ path: 'deploy/route.yaml', startline: 1, data: 'host: {{ $.Values.host }}\n' }];
      }
      const page = (hit) => Array.from({ length: Number(q.get('per_page')) }, (_, i) => hit(i));
      if (q.get('search') === 'everywhere') { // more places than one search asks for
        found = page((i) => ({ path: `src/${i}.js`, startline: 1, data: 'everywhere();\n' }));
      }
      if (q.get('search') === 'values') { // files found by their name come first, and fill the page
        found = page((i) => ({ path: `${i}/values.yaml`, startline: 1, data: 'replicas: 1\n' }));
      }
      return json(res, found), true;
    }
    if (p === '/projects/7/pipelines') return json(res, [{ id: 99, status: 'failed', sha: 'abcdef1234567', web_url: 'https://gitlab.example/platform/route-service/-/pipelines/99' }]), true;
    if (p === '/projects/7/jobs/502/trace') return res.end(log), true;
    if (p === '/projects/7/jobs/503/trace') return res.end(longLog), true;
    res.writeHead(404).end(JSON.stringify({ message: '404 Not Found' }));
    return true;
  };
  const idp = await startIdp({ scope: 'openid read_api', api });
  return Object.assign(idp, gitlab);
}

// ---- m365: a fake Microsoft 365 ----

// What the fake LiteLLM calls for each "m365 …" message (see startMock).
const MAIL_ID = 'AAMk/abc+1=';
const M365_CALLS = {
  'm365 tools': [
    ['m365_search', { query: 'budget' }],
    ['m365_read', { id: `mail/${encodeURIComponent(MAIL_ID)}` }],
    ['m365_read', { id: `mail/${encodeURIComponent(MAIL_ID)}`, full: true }],
    ['m365_read', { id: 'mail/plain1' }],
    ['m365_read', { id: `chat/${encodeURIComponent('19:abc@thread.v2')}/1700000000002` }],
    ['m365_read', { id: 'mail' }],
    ['m365_read', { id: 'event' }],
    ['m365_search', { query: 'budget', kind: 'events' }],
    ['m365_read', { id: 'mail/plain1', start_line: 2, end_line: 3 }],
    ['m365_search', { query: 'from:dana draft', kind: 'chats' }],
    ['m365_search', { query: 'budget', kind: 'chats', size: 1, from: 1 }],
    ['m365_search', { query: 'received>=2026-11-01', kind: 'chats' }],
  ],
  'm365 trouble': [
    ['m365_search', { query: 'nothing', kind: 'mail' }],
    ['m365_search', { query: 'throttle', kind: 'mail' }],
    ['m365_search', { query: 'slowdown', kind: 'mail' }],
    ['m365_search', { query: 'forbidden', kind: 'all' }],
    ['m365_search', { query: 'bad:(', kind: 'mail' }],
    ['m365_calendar', { start: '2026-06-01', end: '2026-06-01' }],
  ],
};

// The email the fake Microsoft 365 holds, with styles, a signature and a quoted earlier email.
const M365_MAIL_HTML = '<html><head><style>p { color: red; }</style></head><body><div>Hi team,</div><div>The Q4 budget is <b>$1.2M</b>, see <a href="https://contoso.sharepoint.com/budget.xlsx">the sheet</a>.</div>'
  + '<div id="Signature"><p>Dana Wu<br>Finance Lead | Contoso<br>+1 555 0100</p></div><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>From:</b> Sam Lee<br><b>Sent:</b> Monday</div><div>Earlier question QUOTED-OLD</div></body></html>';

// A fake Microsoft 365 for one browser context: Entra ID sign-in (discovery, an authorize page that
// signs "rebel@contoso.com" in at once, a token endpoint that checks PKCE and rotates refresh
// tokens) and the Graph endpoints the add-on reads, all answered by routes in the browser, at
// Microsoft's real addresses. `ms.authorize` keeps each sign-in's query; `ms.grants`, each token
// request's grant type.
export async function fakeMicrosoft(context) {
  const crypto = await import('node:crypto');
  const LOGIN = 'https://login.microsoftonline.com/contoso.onmicrosoft.com';
  const ms = { grants: [], authorize: [], scope: 'Mail.Read Chat.Read User.Read openid profile email', throttled: new Set() };
  const codes = new Map();
  let n = 0;
  let refresh = null;
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const tokens = (nonce) => {
    n++;
    refresh = `mrt-${n}`;
    const idToken = `${b64({ alg: 'none' })}.${b64({ iss: `${LOGIN}/v2.0`, preferred_username: 'rebel@contoso.com', nonce, exp: Math.floor(Date.now() / 1000) + 3600 })}.`;
    return { access_token: `graph-${n}`, id_token: idToken, refresh_token: refresh, expires_in: 3600, token_type: 'Bearer', scope: ms.scope };
  };
  const json = (route, body, status = 200, headers = {}) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*', 'Access-Control-Expose-Headers': 'Retry-After', ...headers }, body: JSON.stringify(body) });
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };

  await context.route(`${LOGIN}/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (url.pathname.endsWith('/v2.0/.well-known/openid-configuration')) {
      return json(route, { issuer: `${LOGIN}/v2.0`, authorization_endpoint: `${LOGIN}/oauth2/v2.0/authorize`, token_endpoint: `${LOGIN}/oauth2/v2.0/token` });
    }
    if (url.pathname.endsWith('/oauth2/v2.0/authorize')) {
      const p = url.searchParams;
      ms.authorize.push(Object.fromEntries(p));
      const code = `mcode-${codes.size + 1}`;
      codes.set(code, { challenge: p.get('code_challenge'), nonce: p.get('nonce'), redirect: p.get('redirect_uri') });
      const back = new URL(p.get('redirect_uri'));
      back.searchParams.set('code', code);
      back.searchParams.set('state', p.get('state'));
      back.searchParams.set('session_state', 'abc');
      return route.fulfill({ status: 302, headers: { Location: back.href } });
    }
    if (url.pathname.endsWith('/oauth2/v2.0/token')) {
      const p = new URLSearchParams(req.postData() ?? '');
      ms.grants.push(p.get('grant_type'));
      const fail = () => json(route, { error: 'invalid_grant', error_description: 'AADSTS70000: bad grant' }, 400);
      if (p.get('grant_type') === 'authorization_code') {
        const c = codes.get(p.get('code'));
        codes.delete(p.get('code'));
        const hash = c && crypto.createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
        if (!c || hash !== c.challenge || p.get('redirect_uri') !== c.redirect) return fail();
        return json(route, tokens(c.nonce));
      }
      if (p.get('grant_type') === 'refresh_token' && p.get('refresh_token') === refresh) return json(route, tokens(undefined));
      return fail();
    }
    return route.fulfill({ status: 404 });
  });

  const hits = {
    message: [
      { hitId: MAIL_ID, summary: 'The Q4 <c0>budget</c0> is $1.2M <ddd/>', resource: { '@odata.type': '#microsoft.graph.message', id: MAIL_ID, subject: 'Q4 budget', receivedDateTime: '2026-12-01T14:03:00Z', hasAttachments: true, from: { emailAddress: { name: 'Dana Wu', address: 'dana@contoso.com' } } } },
      { hitId: 'plain1', summary: 'Budget looks fine', resource: { '@odata.type': '#microsoft.graph.message', subject: 'Re: budget', receivedDateTime: '2026-11-30T09:00:00Z', from: { emailAddress: { name: 'Sam Lee', address: 'sam@contoso.com' } } } },
    ],
  };

  await context.route('https://graph.microsoft.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    const token = req.headers().authorization?.slice(7);
    if (!/^graph-\d+$/.test(token ?? '')) return json(route, { error: { code: 'InvalidAuthenticationToken', message: 'Access token has expired.' } }, 401);
    if (url.pathname === '/v1.0/search/query') {
      const r = JSON.parse(req.postData()).requests[0];
      const q = r.query.queryString;
      const type = r.entityTypes[0];
      if (q === 'throttle' && !ms.throttled.has(type)) { ms.throttled.add(type); return json(route, { error: { code: 'TooManyRequests', message: 'Slow down' } }, 429, { 'Retry-After': '1' }); }
      if (q === 'slowdown') return json(route, { error: { code: 'TooManyRequests' } }, 429, { 'Retry-After': '60' });
      if (q === 'forbidden') return json(route, { error: { code: 'Forbidden', message: 'Access is denied' } }, 403);
      if (q.includes('(')) return json(route, { error: { code: 'BadRequest', message: 'Syntax error in the query' } }, 400);
      let found = [];
      if (q !== 'nothing') found = (hits[type] ?? []).slice(r.from, r.from + r.size);
      return json(route, { value: [{ searchTerms: [q], hitsContainers: [{ hits: found, total: found.length, moreResultsAvailable: type === 'message' && q !== 'nothing' }] }] });
    }
    const p = url.pathname.replace(/^\/v1\.0/, '');
    if (p === `/me/messages/${encodeURIComponent(MAIL_ID)}`) return json(route, { subject: 'Q4 budget', from: { emailAddress: { name: 'Dana Wu', address: 'dana@contoso.com' } }, toRecipients: [{ emailAddress: { name: 'Rebel', address: 'rebel@contoso.com' } }], receivedDateTime: '2026-12-01T14:03:00Z', hasAttachments: true, webLink: 'https://outlook.office365.com/owa/?ItemID=x', body: { contentType: 'html', content: M365_MAIL_HTML } });
    if (p === '/me/messages/plain1') return json(route, { subject: 'Re: budget', from: { emailAddress: { name: 'Sam Lee', address: 'sam@contoso.com' } }, toRecipients: [], receivedDateTime: '2026-11-30T09:00:00Z', body: { contentType: 'text', content: 'Budget looks fine to me.\r\n> old quoted line\r\n\r\nSam\r\n-- \r\nSam Lee, Platform\r\n' } });
    const chatMsg = (id, t, who, html) => ({ id, messageType: 'message', createdDateTime: t, from: { user: { displayName: who } }, body: { contentType: 'html', content: html }, webUrl: `https://teams.microsoft.com/l/message/${id}` });
    if (p === `/chats/${encodeURIComponent('19:abc@thread.v2')}/messages/1700000000002`) return json(route, chatMsg('1700000000002', '2026-12-02T10:00:00Z', 'Sam Lee', '<p>Can we push the <at id="0">Dana</at> review?</p><attachment id="x"></attachment>'));
    // The chats, latest first, and each one's latest messages.
    if (p === '/me/chats') {
      if (url.searchParams.get('$orderby') !== 'lastMessagePreview/createdDateTime desc' || url.searchParams.get('$top') !== '20') return json(route, { error: { message: 'unexpected query' } }, 400);
      return json(route, { value: [{ id: '19:plan@thread.v2', topic: 'Q4 planning', chatType: 'group' }, { id: '19:abc@thread.v2', topic: null, chatType: 'oneOnOne' }, { id: '19:gone@thread.v2', topic: null, chatType: 'oneOnOne' }] });
    }
    const latest = url.searchParams.get('$orderby') === 'createdDateTime desc' && !url.searchParams.get('$filter') && url.searchParams.get('$top') === '50';
    if (latest && p === `/chats/${encodeURIComponent('19:plan@thread.v2')}/messages`) {
      return json(route, { value: [chatMsg('p3', '2026-12-02T12:00:00Z', 'Ana Ruiz', 'Who owns the <b>budget</b> review?'), { ...chatMsg('p2', '2026-12-02T11:30:00Z', 'Sam Lee', ''), deletedDateTime: '2026-12-02T11:31:00Z' }, chatMsg('p1', '2026-12-01T08:00:00Z', 'Dana Wu', 'Kickoff notes')] });
    }
    if (latest && p === `/chats/${encodeURIComponent('19:abc@thread.v2')}/messages`) {
      return json(route, { value: [chatMsg('1700000000002', '2026-12-02T10:00:00Z', 'Sam Lee', '<p>Can we push the <at id="0">Dana</at> review?</p>'), chatMsg('1700000000001', '2026-12-02T09:58:00Z', 'Dana Wu', 'Budget <b>draft</b> is up'), { id: 'sys', messageType: 'systemEventMessage', createdDateTime: '2026-12-02T09:00:00Z', body: { content: 'budget' } }] });
    }
    if (latest && p === `/chats/${encodeURIComponent('19:gone@thread.v2')}/messages`) return json(route, { error: { code: 'Forbidden', message: 'not a member' } }, 403);
    if (p === `/chats/${encodeURIComponent('19:abc@thread.v2')}/messages`) {
      const f = url.searchParams.get('$filter');
      if (f !== 'createdDateTime lt 2026-12-02T10:00:00Z' || url.searchParams.get('$orderby') !== 'createdDateTime desc') return json(route, { error: { message: `unexpected ${f}` } }, 400);
      return json(route, { value: [chatMsg('1700000000001', '2026-12-02T09:58:00Z', 'Dana Wu', 'Budget <b>draft</b> is up'), { id: 'sys', messageType: 'systemEventMessage', createdDateTime: '2026-12-02T09:00:00Z', body: { content: '<systemEventMessage/>' } }] });
    }
    return json(route, { error: { code: 'itemNotFound', message: 'Not found' } }, 404);
  });
  return ms;
}
