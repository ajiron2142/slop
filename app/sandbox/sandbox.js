// Sandbox (optional add-on): the model can run a short piece of JavaScript to work something out
// exactly, and draw SVG pictures with show(). The code runs in a Worker inside a hidden, sandboxed
// iframe (app/sandbox/sandbox.html): it can't reach the network, this page, your files or your storage,
// and it's stopped after 5 seconds. See docs/plans/sandbox.md.
//
// It's turned on per chat from the + menu (a Sandbox chip shows it's on); only then is run_js offered.
// Pictures are saved with the reply (msg.pictures), shown under its text as images, so nothing in
// them can run, and never sent back to the model.
//
// To remove it: delete app/sandbox/ and tests/suites/sandbox.mjs, and every line tagged "sandbox" (main.js,
// components/messages.js, components/composer.js, index.html, nginx.conf, tests/servers.mjs, tests/run.mjs).

import { el } from '../dom.js';
import { svgUrl, pictureCard } from '../picture.js';

const FRAME_URL = 'app/sandbox/sandbox.html';
// In ms. The sandbox itself stops code at 5 s, so this only trips if it never loaded.
const NO_ANSWER = 10000;

// ---- the tool the model is offered ----

export const SANDBOX_TOOLS = [{
  type: 'function',
  function: {
    name: 'run_js',
    description: 'Run JavaScript in a sandbox with no network, page or storage, to work something out exactly (maths, dates, parsing, reshaping data). ' +
      'Plain browser JavaScript: no require or import. ' +
      'Returns what console.log printed, then the value of the last expression, cut at 20,000 characters. Stopped after 5 seconds. ' +
      'show(svgText) shows an SVG picture in your reply (at most 3 per run, 200 KB each), on a white background; the user already sees it, so don\'t repeat it in your text. ' +
      'Helpers: chart.bar(rows, options) and chart.line(rows, options) return a chart for show(); rows are like [[\'Mon\', 3], [\'Tue\', 5]], ' +
      'or [[\'Mon\', 3, 4], …] with options.names for up to 5 series; options.title, width, height. ' +
      'svg(width, height, ...children) and el(tag, attrs, ...children) build your own picture (text is escaped). ' +
      'table(rows) returns a markdown table (first row the header, or objects); print it and use it in your reply. ' +
      'random(seed) gives repeatable random numbers. ' +
      'reads holds what the other tools returned in the earlier rounds of this reply, oldest first, as [{ tool, args, text }]. ' +
      'files holds the text files and pastes the user attached in this chat, oldest first, as [{ name, text }] (a paste is named "paste <id>"), whole even when you were only shown part. ' +
      'Use reads and files to work on that data as is instead of copying it into your code.',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: 'The JavaScript to run.',
        },
      },
      required: ['code'],
    },
  },
}];

export const isSandboxTool = (name) => name === 'run_js';

// ---- the hidden frame ----

// Made on first use.
let frame = null;
// Resolves once the frame's runner is listening.
let ready = null;
// ready's resolve.
let isReady = () => {};
// Job id -> resolve.
const waiting = new Map();

addEventListener('message', (e) => {
  // Only the iframe's own window can answer, and only for a job it was given.
  if (!frame || e.source !== frame.contentWindow) return;
  if (e.data?.ready) return isReady();
  const done = waiting.get(e.data?.id);
  if (!done) return;
  waiting.delete(e.data.id);
  let out = '';
  if (typeof e.data.out === 'string') {
    out = e.data.out;
  }
  let pictures = [];
  if (Array.isArray(e.data.pictures)) {
    pictures = e.data.pictures.filter((p) => typeof p === 'string');
  }
  let error = '';
  if (typeof e.data.error === 'string') {
    error = e.data.error;
  }
  done({ out, pictures, error });
});

function open() {
  if (frame) return ready;
  ready = new Promise((resolve) => { isReady = resolve; });
  frame = document.createElement('iframe');
  // No allow-same-origin: an opaque origin.
  frame.sandbox = 'allow-scripts';
  frame.src = FRAME_URL;
  frame.hidden = true;
  frame.title = 'Sandbox';
  document.body.append(frame);
  return ready;
}

// ---- running code ----

// Runs the code and resolves to { out, pictures, error }. The code also sees `reads`, what the other tools
// returned in this reply ([{ tool, args, text }]), and `files`, the text attached in this chat
// ([{ name, text }]). Where they came from isn't the sandbox's business.
export function runJs(code, { reads = [], files = [] } = {}) {
  const id = crypto.randomUUID();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      resolve({ out: '', pictures: [], error: `Error: the sandbox didn't answer within ${NO_ANSWER / 1000} s.` });
    }, NO_ANSWER);
    waiting.set(id, (run) => {
      clearTimeout(timer);
      resolve(run);
    });
    open().then(() => {
      if (waiting.has(id)) {
        // An opaque origin can only be addressed as '*'.
        frame.contentWindow.postMessage({ id, code: String(code), reads, files }, '*');
      }
    });
  });
}

// What the model gets back: the output, then any error, then the pictures shown.
export function sandboxResult({ out, pictures, error }) {
  const kb = (svg) => Math.max(1, Math.round(new TextEncoder().encode(svg).length / 1024));
  const parts = [];
  if (out) parts.push(out.replace(/\n$/, ''));
  if (error) parts.push(error);
  if (pictures.length) {
    let plural = 's';
    if (pictures.length === 1) {
      plural = '';
    }
    const sizes = pictures.map((p) => `${kb(p)} KB`).join(', ');
    parts.push(`Showed ${pictures.length} picture${plural} (${sizes})`);
  }
  return parts.join('\n') || '(no output)';
}

// For the tool loop: { label, result, pictures }. A run that ends in an error is a failed step.
export async function runSandboxTool(argsJson, inputs = {}) {
  let code;
  try {
    code = JSON.parse(argsJson || '{}').code;
  } catch {
    code = undefined;
  }
  if (typeof code !== 'string' || !code.trim()) {
    return {
      label: "Couldn't run code",
      result: 'Error: run_js needs { "code": "…" } with the JavaScript to run.',
      pictures: [],
    };
  }
  const run = await runJs(code, inputs);
  if (run.error) {
    return {
      label: 'Ran code (failed)',
      result: `Error: the run failed.\n${sandboxResult(run)}`,
      pictures: run.pictures,
    };
  }
  return { label: 'Ran code', result: sandboxResult(run), pictures: run.pictures };
}

// ---- showing and copying pictures ----

// A reply's pictures, under its text, each with the card every picture has (picture.js).
export function picturesNode(msg) {
  if (!msg.pictures?.length) return null;
  const list = el('div', 'pictures');
  msg.pictures.forEach((svg, i) => list.append(pictureCard(svg, i + 1)));
  return list;
}

// What Copy reply copies, by one fixed rule: the text as written, a line per picture, and the
// pictures themselves as reference definitions at the very bottom, so the text stays readable.
export function replyMarkdown(msg) {
  const pics = msg.pictures ?? [];
  if (!pics.length) return msg.content;
  const lines = pics.map((_, i) => `![Picture ${i + 1}][picture-${i + 1}]`).join('\n\n');
  const defs = pics.map((svg, i) => `[picture-${i + 1}]: ${svgUrl(svg)}`).join('\n');
  return [msg.content, lines, defs].filter(Boolean).join('\n\n');
}
