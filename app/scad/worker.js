import OpenSCAD from './engine/openscad.js';

// 3D models (optional add-on): runs OpenSCAD off the page, so a slow model never freezes the chat.
// Gets { id, code }, answers { id, stl } (binary STL bytes) or { id, error, log }. Everything stays in
// memory: the engine, BOSL2 and each model are gone when the tab closes.

const ENGINE = new URL('./engine/openscad.wasm', import.meta.url);
const BOSL2 = new URL('./engine/BOSL2.zip', import.meta.url);

// ---- engine and BOSL2, loaded once ----

// The engine is compiled once; each model gets a fresh instance, because OpenSCAD's main can only run once.
let ready = null;

// BOSL2.zip unpacked by hand, since the browser can inflate but has no zip reader: the central directory
// at the end lists each file, its local header says where its bytes start.
async function unzip(buffer) {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  // The end-of-directory record sits in the last 22 bytes when the zip has no comment.
  let end = bytes.length - 22;
  while (end > 0 && view.getUint32(end, true) !== 0x06054b50) end -= 1;
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = [];
  for (let i = 0; i < count; i += 1) {
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
    at += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    let data = bytes.subarray(start, start + size);
    if (method === 8) {
      const inflated = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(inflated).arrayBuffer());
    }
    files.push({ name, data });
  }
  return files;
}

async function load() {
  const [wasm, zip] = await Promise.all([
    fetch(ENGINE).then((r) => r.arrayBuffer()),
    fetch(BOSL2).then((r) => r.arrayBuffer()),
  ]);
  return { module: await WebAssembly.compile(wasm), bosl2: await unzip(zip) };
}

// ---- one model ----

async function build(code) {
  const { module, bosl2 } = await ready;
  const log = [];
  const engine = await OpenSCAD({
    noInitialRun: true,
    print: (line) => log.push(line),
    printErr: (line) => log.push(line),
    instantiateWasm: (imports, done) => {
      WebAssembly.instantiate(module, imports).then((instance) => done(instance, module));
      return {};
    },
  });
  // /libraries is where this OpenSCAD build looks for libraries, so `include <BOSL2/std.scad>` finds them.
  for (const file of bosl2) {
    const path = `/libraries/BOSL2/${file.name}`;
    engine.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
    engine.FS.writeFile(path, file.data);
  }
  engine.FS.writeFile('/model.scad', code);
  let exit;
  try {
    exit = engine.callMain(['/model.scad', '-o', '/model.stl', '--backend=manifold', '--export-format=binstl']);
  } catch (e) {
    return { error: String(e), log };
  }
  if (exit !== 0 || !engine.FS.analyzePath('/model.stl').exists) {
    return { error: 'OpenSCAD could not build this model.', log };
  }
  return { stl: engine.FS.readFile('/model.stl'), log };
}

self.onmessage = async (e) => {
  const { id, code } = e.data;
  if (!ready) {
    // A failed load is tried again with the next model, instead of failing every model after it.
    ready = load().catch((err) => {
      ready = null;
      throw err;
    });
  }
  try {
    const result = await build(code);
    if (result.stl) {
      self.postMessage({ id, stl: result.stl }, [result.stl.buffer]);
    } else {
      self.postMessage({ id, error: result.error, log: result.log });
    }
  } catch (err) {
    self.postMessage({ id, error: `The 3D engine failed to load: ${err.message}`, log: [] });
  }
};
