import { el } from '../dom.js';
import { readStl, showModel } from './viewer.js';

// 3D models (optional connector, off by default): turned on per chat from the + menu, like the other
// connectors. That chat's model gets one tool, make_3d_model, whose only input is the whole model in
// OpenSCAD (BOSL2 included). slop builds it in the browser (worker.js) and answers only with the size or
// OpenSCAD's errors, so the model fixes its own code. A model that builds goes into the reply as an
// ```openscad block, which shows as a 3D preview you can turn, a Download STL button, and the code in a
// fold. The block is also how the model sees its earlier models, to change one.
//
// Nothing else is kept: the STL is built again from the code after a reload, and lives only in memory.
// The code costs what any code block costs.
//
// To remove it: delete app/scad/ and tests/suites/scad.mjs, and every line tagged "scad" (main.js,
// components/composer.js, index.html, eslint.config.js, tests/run.mjs, tests/servers.mjs), then take
// 'wasm-unsafe-eval' out of index.html's security policy.

const LANGS = ['openscad', 'scad'];
const NAME = 'make_3d_model';

export const scadPrompt =
  `You can make 3D-printable parts: call ${NAME} with the whole model in OpenSCAD. A model that builds `
  + 'shows in your reply as a 3D preview with its code and a Download STL button, so don\'t repeat the code. '
  + `To change a model, call ${NAME} again with the whole changed model.`;

export const SCAD_TOOL = {
  type: 'function',
  function: {
    name: NAME,
    description: 'Builds a 3D-printable part from OpenSCAD code and shows it to the user as a 3D preview '
      + 'with a Download STL button. BOSL2 is installed (include <BOSL2/std.scad>): use it for rounded '
      + 'edges, chamfers and attachments. Units are millimetres; put the part on z = 0 the way it prints. '
      + 'text() doesn\'t work: no fonts are installed. Returns the part\'s size, or OpenSCAD\'s errors to fix.',
    parameters: {
      type: 'object',
      properties: { code: { type: 'string', description: 'The whole model in OpenSCAD.' } },
      required: ['code'],
    },
  },
};

export const isScadTool = (name) => name === NAME;

// ---- the engine, started the first time a model shows ----

let worker = null;
let nextId = 0;
const waiting = new Map();
// The same code builds once per tab: chats redraw often, and building again would give the same STL.
const built = new Map();

function build(code) {
  if (built.has(code)) return built.get(code);
  if (!worker) {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (e) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
  }
  nextId += 1;
  const id = nextId;
  const result = new Promise((resolve) => waiting.set(id, resolve));
  worker.postMessage({ id, code });
  built.set(code, result);
  return result;
}

const mm = (n) => String(Math.round(n * 10) / 10);

// ---- the tool ----

// OpenSCAD's own ERROR and WARNING lines say what's wrong; without any, its last lines do.
const problems = (result) => {
  let lines = result.log.filter((l) => /^(ERROR|WARNING|TRACE)/.test(l));
  if (!lines.length) lines = result.log.slice(-8);
  return [result.error, ...lines].join('\n');
};

// Builds the code; one that builds goes into the reply (msg) as an openscad block. Gives { label, result }.
export async function runScadTool(argsJson, msg) {
  const code = String(JSON.parse(argsJson || '{}').code ?? '').trim();
  if (!code) return { label: 'Made no 3D model', result: 'Error: code is empty. Send the whole model.' };
  const result = await build(code);
  if (!result.stl) {
    return {
      label: 'Couldn\'t build the 3D model',
      result: `Error: OpenSCAD couldn't build it.\n${problems(result)}\nFix the code and call ${NAME} again.`,
    };
  }
  const size = `${readStl(result.stl).size.map(mm).join(' × ')} mm`;
  if (msg.content && !msg.content.endsWith('\n\n')) msg.content += '\n\n';
  msg.content += `\`\`\`openscad\n${code}\n\`\`\``;
  return { label: `Made a 3D model, ${size}`, result: `Built: ${size}. The user sees it now.` };
}

// ---- a finished reply's openscad block ----

// main.js asks only while 3D models is on for the chat, so with it off the blocks are plain code again.
export function scadBlock(lang, text) {
  if (!LANGS.includes(lang)) return null;
  const node = el('div', 'scad');
  const head = el('div', 'scad-head');
  const status = el('span', 'scad-status', 'Building the model…');
  head.append(el('b', null, '3D model'), status);
  const canvas = el('canvas', 'scad-view');
  canvas.setAttribute('aria-label', '3D preview; drag to turn it');
  canvas.hidden = true;
  const foot = el('div', 'scad-foot');
  foot.hidden = true;
  const log = el('pre', 'scad-log');
  log.hidden = true;
  const fold = el('details', 'scad-code');
  fold.append(el('summary', null, 'OpenSCAD code'), el('pre', null, text));
  node.append(head, canvas, foot, log, fold);

  build(text).then((result) => {
    if (!result.stl) {
      status.textContent = 'Couldn\'t build it';
      status.classList.add('bad');
      log.textContent = problems(result);
      log.hidden = false;
      fold.open = true;
      return;
    }
    const model = readStl(result.stl);
    status.textContent = `${model.size.map(mm).join(' × ')} mm`;
    canvas.hidden = false;
    showModel(canvas, model);
    const download = el('button', 'btn primary scad-download', 'Download STL');
    download.type = 'button';
    download.addEventListener('click', () => {
      const link = el('a');
      link.href = URL.createObjectURL(new Blob([result.stl], { type: 'model/stl' }));
      link.download = 'model.stl';
      link.click();
      // Kept a moment: the download starts after this click handler has returned.
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    });
    foot.replaceChildren(download, el('span', 'scad-tris', `${model.count.toLocaleString()} triangles`));
    foot.hidden = false;
  });
  return { node };
}
