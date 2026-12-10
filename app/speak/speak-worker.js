import { KokoroTTS, TextSplitterStream, env, transformersEnv } from '../../vendor/kokoro/kokoro.web.js';

// Read aloud's voice engine, in a worker so the page never stalls while it speaks. Kokoro-82M runs here,
// on this computer: the text never leaves it. Messages in: { id, text, voice, speed } to read, { stop }.
// Messages out, each with the id it belongs to: { loading: percent }, { audio, rate } per sentence,
// { done }, { error }.

// The model and its voices come with slop (vendor/kokoro/model/ and voices/), so nothing loads from
// anywhere else: Transformers.js may only look here, and vendor.mjs points kokoro-js's voices here too.
// (transformersEnv is Transformers.js's own settings, which vendor.mjs exports; in a browser they skip
// local files unless told otherwise.)
transformersEnv.allowLocalModels = true;
transformersEnv.allowRemoteModels = false;
transformersEnv.localModelPath = new URL('../../vendor/kokoro/', import.meta.url).href;
const MODEL = 'model';

// The browser keeps the model and voices in one cache of Read aloud's own, so they load once. Its name is
// in speak.js too (the voices use it through vendor.mjs's edit), for removing Read aloud.
const CACHE = 'slop-read-aloud';
transformersEnv.useBrowserCache = false;
transformersEnv.useCustomCache = true;

// The ONNX runtime's WebAssembly is vendored, so nothing loads from a CDN (the page's policy only runs
// its own scripts anyway).
env.wasmPaths = {
  mjs: new URL('../../vendor/kokoro/ort-wasm-simd-threaded.jsep.js', import.meta.url).href,
  wasm: new URL('../../vendor/kokoro/ort-wasm-simd-threaded.jsep.wasm', import.meta.url).href,
};

// The reading going on now; a newer id (or a stop) makes an older one quit at its next sentence.
let current = 0;
let engine = null;

// ---- load ----

// Where the full-size model's parts are. GitHub takes no file over 100 MB, so slop carries it in parts
// (scripts/kokoro-files.sh) and joins them here into the cache, under the name Transformers.js looks for.
const ONNX = new URL('../../vendor/kokoro/model/onnx/', import.meta.url).href;
const FULL = `${ONNX}model.onnx`;

async function fetchOk(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  return res;
}

// Whether this browser can run the model on the graphics card (WebGPU).
async function hasGpu() {
  try {
    return Boolean(await navigator.gpu?.requestAdapter());
  } catch {
    return false;
  }
}

// Joins the full-size model's parts into the cache once; after that the cache has it.
async function joinFull(cache, loading) {
  if (await cache.match(FULL)) return;
  const names = (await (await fetchOk(`${ONNX}model.onnx.parts`)).text()).split('\n').filter(Boolean);
  const parts = [];
  for (const name of names) {
    parts.push(await (await fetchOk(ONNX + name)).blob());
    loading(Math.floor((parts.length / names.length) * 100));
  }
  const whole = new Blob(parts);
  await cache.put(FULL, new Response(whole, { headers: { 'Content-Length': String(whole.size) } }));
}

// On a graphics card, the full-size model (about 330 MB, downloaded once), which is much faster there.
// Without one, or if it fails to start, the 8-bit model (about 90 MB) on the processor; Kokoro's smaller
// models don't run properly on a graphics card.
async function load() {
  const cache = await caches.open(CACHE);
  transformersEnv.customCache = cache;
  let shown = -1;
  // Sent as the reading that's waiting now, which may not be the one that started the load.
  const loading = (percent) => {
    if (percent === shown) return;
    shown = percent;
    postMessage({ id: current, loading: percent });
  };
  // Only the model file is big enough to be worth a percentage.
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.file.endsWith('.onnx')) loading(Math.floor(p.progress));
  };
  if (await hasGpu()) {
    try {
      await joinFull(cache, loading);
      return await KokoroTTS.from_pretrained(MODEL, { device: 'webgpu', dtype: 'fp32', progress_callback });
    } catch (e) {
      console.warn('Read aloud: the graphics card did not work, so the processor reads instead.', e);
    }
  }
  return KokoroTTS.from_pretrained(MODEL, { device: 'wasm', dtype: 'q8', progress_callback });
}

// ---- read ----

// One reading at a time: the model can't run two at once, so a new one waits for the old one to quit.
let line = Promise.resolve();

addEventListener('message', ({ data }) => {
  if (data.stop) {
    current = 0;
    return;
  }
  current = data.id;
  line = line.then(() => read(data));
});

async function read({ id, text, voice, speed }) {
  if (current !== id) return;
  try {
    // A failed load is forgotten, so the next try starts again (after a lost connection, say).
    if (!engine) {
      engine = load().catch((e) => {
        engine = null;
        throw e;
      });
    }
    const tts = await engine;
    // Closed straight away: a stream left open waits for more text and never reads its last sentence.
    const sentences = new TextSplitterStream();
    sentences.push(text);
    sentences.close();
    for await (const { audio } of tts.stream(sentences, { voice, speed })) {
      if (current !== id) return;
      postMessage({ id, audio: audio.audio, rate: audio.sampling_rate }, [audio.audio.buffer]);
    }
    postMessage({ id, done: true });
  } catch (e) {
    postMessage({ id, error: e.message });
  }
}
