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

// The 8-bit model (about 90 MB), on the processor: the only one slop carries. Kokoro's smaller models
// don't run on a graphics card (WebGPU), and the full-size one that does is about 330 MB.
async function load() {
  transformersEnv.customCache = await caches.open(CACHE);
  let shown = -1;
  return KokoroTTS.from_pretrained(MODEL, {
    device: 'wasm',
    dtype: 'q8',
    progress_callback: (p) => {
      // Only the model file is big enough to be worth a percentage.
      if (p.status !== 'progress' || !p.file.endsWith('.onnx')) return;
      const percent = Math.floor(p.progress);
      if (percent === shown) return;
      shown = percent;
      // Sent as the reading that's waiting now, which may not be the one that started the load.
      postMessage({ id: current, loading: percent });
    },
  });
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
