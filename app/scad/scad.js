import { el } from '../dom.js';
import { readStl, showModel } from './viewer.js';

// 3D models (optional add-on, off by default): with its switch on in Settings, the model is told it can
// write OpenSCAD (BOSL2 included) in an ```openscad block. A finished reply's block shows as a 3D preview
// you can turn, a Download STL button, and the code in a fold. If OpenSCAD can't build it, its errors show
// instead, and you ask the model for a fix.
//
// Nothing is kept: the STL is built in the browser (worker.js) from the code in the chat, again after a
// reload, and lives only in memory. No tool, so it costs what any code block costs.
//
// To remove it: delete app/scad/ and tests/suites/scad.mjs, and every line tagged "scad" (main.js,
// index.html, eslint.config.js, tests/run.mjs, tests/servers.mjs), then take 'wasm-unsafe-eval' out of
// index.html's security policy.

const LANGS = ['openscad', 'scad'];

export const scadPrompt =
  'You can make 3D-printable parts. Write the whole model in OpenSCAD in one ```openscad block; the chat ' +
  'shows it as a 3D preview with a Download STL button. BOSL2 is installed (include <BOSL2/std.scad>), so ' +
  'use it for rounded edges, chamfers and attachments. Units are millimetres; the part sits on z = 0 the way ' +
  'it prints. To change a model, write the whole changed model again in a new block. text() doesn\'t work ' +
  'here: no fonts are installed.';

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

export function createScad({ box, getSettings, saveSettings, onChange }) {
  // ---- its part of Settings ----
  const draw = () => {
    const label = el('label', 'check');
    const input = el('input');
    input.type = 'checkbox';
    input.id = 'set-scad';
    input.checked = Boolean(getSettings().scad);
    // Redrawn after the switch so the chat's blocks turn into previews, or back into code, at once.
    input.addEventListener('change', async () => {
      await saveSettings({ scad: input.checked });
      onChange();
    });
    label.append(
      input,
      ' 3D models',
      el('span', null, 'Lets the model make printable parts in OpenSCAD, with BOSL2. A part shows as a 3D '
        + 'preview with a Download STL button. The engine (about 11 MB) downloads the first time one shows.'),
    );
    box.replaceChildren(label);
  };

  // ---- a finished reply's openscad block ----
  const block = (lang, text) => {
    if (!getSettings().scad || !LANGS.includes(lang)) return null;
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
        // OpenSCAD's own ERROR and WARNING lines say what's wrong; without any, its last lines do.
        let lines = result.log.filter((l) => /^(ERROR|WARNING|TRACE)/.test(l));
        if (!lines.length) lines = result.log.slice(-8);
        log.textContent = [result.error, ...lines].join('\n');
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
  };

  return { draw, block };
}
