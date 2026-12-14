// meep in the browser: text -> phonemes -> acoustic model -> vocoder -> 24 kHz audio.
// Plain JS + WebGPU. Weights and the dictionary come from exports/ (python -m meep.export).
// Activations are row-major (time, channels) f32 GPU buffers; each op is one WGSL shader.

import { arpabetToKokoro, predict } from "./g2p.js";

const SHADERS = ["linear", "conv1d", "layernorm", "gelu", "add", "add_row", "attention",
  "istft_frames", "overlap_add"];

// ---------------------------------------------------------------- loading

// base: the folder with meep.json and the voices' <voice>.safetensors, relative to this file, so
// a page that copies meep.js and its files into one folder (load("./")) works wherever that
// folder is. voice: one of meta.voices (default: the first). Only that voice's file is fetched.
export async function load(base = "../exports/", voice) {
  base = new URL(base, import.meta.url);
  const meta = await fetch(new URL("meep.json", base)).then((r) => r.json());
  voice ??= meta.voices[0];
  if (!meta.voices.includes(voice)) throw new Error(`no voice ${voice}: ${meta.voices.join(", ")}`);
  const adapter = await navigator.gpu?.requestAdapter();
  if (!adapter) throw new Error("WebGPU is not available in this browser");
  const device = await adapter.requestDevice({
    requiredLimits: { maxStorageBufferBindingSize: adapter.limits.maxStorageBufferBindingSize,
      maxBufferSize: adapter.limits.maxBufferSize },
  });
  const [raw, pipes] = await Promise.all([
    fetch(new URL(`${voice}.safetensors`, base)).then((r) => r.arrayBuffer()),
    Promise.all(SHADERS.map(async (name) => {
      const code = await (await fetch(new URL(`shaders/${name}.wgsl`, import.meta.url))).text();
      const module = device.createShaderModule({ code });
      return [name, device.createComputePipeline({ layout: "auto", compute: { module } })];
    })),
  ]);
  const w = {};
  const n = Number(new DataView(raw).getBigUint64(0, true));
  const header = JSON.parse(new TextDecoder().decode(new Uint8Array(raw, 8, n)));
  for (const [name, t] of Object.entries(header)) {
    if (name === "__metadata__") continue;
    const [a, b] = t.data_offsets;
    const data = Float32Array.from(new Float16Array(raw, 8 + n + a, (b - a) / 2));
    w[name] = { shape: t.shape, data };
    if (name.startsWith("g2p.")) continue;  // the G2P model runs on the CPU
    w[name].buf = device.createBuffer({ size: data.byteLength,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(w[name].buf, 0, data);
  }
  return { device, meta, voice, w, pipes: Object.fromEntries(pipes),
    lexicon: new Map(Object.entries(meta.lexicon)), guessed: new Map(),
    verbCues: new Set(meta.verb_cues), determiners: new Set(meta.determiners) };
}

// ---------------------------------------------------------------- text

const ABBREV = [["Mr.", "Mister"], ["Mrs.", "Missus"], ["Ms.", "Miz"], ["Dr.", "Doctor"],
  ["St.", "Saint"], ["vs.", "versus"], ["etc.", "etcetera"], ["e.g.", "for example"],
  ["i.e.", "that is"], ["&", " and "], ["%", " percent"], ["+", " plus "], ["@", " at "],
  ["C#", "C sharp"], ["F#", "F sharp"], [".NET", " dot net"], ["k8s", "kates"],
  ["k3s", "K threes"]];
const ONES = ("zero one two three four five six seven eight nine ten eleven twelve thirteen " +
  "fourteen fifteen sixteen seventeen eighteen nineteen").split(" ");
const TENS = "_ _ twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const SCALES = [[1e12, "trillion"], [1e9, "billion"], [1e6, "million"], [1e3, "thousand"]];
const IRREGULAR = { one: "first", two: "second", three: "third", five: "fifth",
  eight: "eighth", nine: "ninth", twelve: "twelfth" };
const PUNCT = new Set(",.!?;:");

function numberWords(n) {
  if (n < 20) return ONES[n];
  if (n < 100) return TENS[Math.floor(n / 10)] + (n % 10 ? "-" + ONES[n % 10] : "");
  if (n < 1000) {
    return ONES[Math.floor(n / 100)] + " hundred" + (n % 100 ? " " + numberWords(n % 100) : "");
  }
  for (const [size, name] of SCALES) {
    if (n >= size) {
      const rest = n % size;
      return `${numberWords(Math.floor(n / size))} ${name}` + (rest ? " " + numberWords(rest) : "");
    }
  }
}

function ordinalWords(n) {
  const [, head, last] = numberWords(n).match(/(.*?)([a-z]+)$/);
  if (IRREGULAR[last]) return head + IRREGULAR[last];
  return head + (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th");
}

function number(m, whole, frac, suffix) {
  const digits = whole.replaceAll(",", "");
  const n = Number(digits);
  if (suffix) return ordinalWords(n);
  if (frac) return numberWords(n) + " point " + [...frac].map((d) => ONES[d]).join(" ");
  if (digits.length === 4 && !whole.includes(",") &&
      ((n >= 1100 && n <= 1999) || (n >= 2010 && n <= 2099))) {
    return numberWords(Math.floor(n / 100)) + " " +
      (n % 100 ? (n % 100 < 10 ? "oh " : "") + numberWords(n % 100) : "hundred");
  }
  return numberWords(n);
}

function money(m, dollars, cents) {
  let out = `${dollars} dollar${dollars === "1" ? "" : "s"}`;
  if (cents && Number(cents)) out += ` and ${Number(cents)} cent${Number(cents) === 1 ? "" : "s"}`;
  return out;
}

function time(m, h, mm) {
  [h, mm] = [Number(h), Number(mm)];
  if (mm === 0) return `${h} o'clock`;
  return mm < 10 ? `${h} oh ${mm}` : `${h} ${mm}`;
}

const STREET = { St: "Street", Dr: "Drive" };

export function normalize(text) {
  text = text.replaceAll("’", "'");
  // A dash is a pause: "came—a gentle sorrow—but". Not --flags, not ranges like 1–5.
  text = text.replace(/\s*(?:—|(?<=\w)--|--(?=\s)|\s–\s)\s*/g, ", ");
  // After a name and not before one, St. and Dr. are streets: "Elm St. near", "Oak Dr."
  text = text.replace(/\b([A-Z][a-z]+) (St|Dr)\.(?! [A-Z])/g, (m, name, abbr, at, all) =>
    `${name} ${STREET[abbr]}${all.slice(at + m.length).trim() ? "" : "."}`);
  for (const [k, v] of ABBREV) text = text.replaceAll(k, v);
  text = text.replace(/(?<=[A-Za-z])(?=\d)/g, " ");  // S3 -> S 3, EC2 -> EC 2
  text = text.replace(/\$(\d+(?:,\d{3})*)(?:\.(\d\d))?(?!\.?\d)/g, money);
  text = text.replace(/\$(\d+(?:,\d{3})*(?:\.\d+)?)/g, "$1 dollars");
  text = text.replace(/\b(\d{1,2}):(\d\d)\b/g, time);
  return text.replace(/(\d+(?:,\d{3})*)(?:\.(\d+))?(st|nd|rd|th)?\b/g, number);
}

// A homograph's reading from the word before it: "a record" / "to record", "the refuse".
function homograph(model, word, prev) {
  const h = model.meta.homographs[word];
  if (!h) return undefined;
  const cues = h[2] === "verb" ? model.verbCues : model.determiners;
  return h[cues.has(prev) ? 1 : 0];
}

// Letter names for an acronym, main stress on the last letter: GPU -> G P U.
function spell(model, word) {
  const letters = [...word.toLowerCase()].map((c) => (c === "a" ? "ˈA" : model.lexicon.get(c)));
  return letters.map((ps, i) => (i < letters.length - 1 ? ps.replaceAll("ˈ", "ˌ") : ps)).join("");
}

// Phonemes for a word missing from the dictionary, guessed by the G2P model (cached).
export function guess(model, word) {
  if (!model.guessed.has(word)) {
    const phones = predict(sub(model.w, "g2p"), model.meta.g2p, word);
    model.guessed.set(word, arpabetToKokoro(model.meta.g2p, phones));
  }
  return model.guessed.get(word);
}

// Returns { phonemes, unknown }: unknown lists the words the G2P model had to guess.
export function phonemize(model, text) {
  const lex = model.lexicon;
  const out = [];
  const unknown = [];
  let prev = null;
  for (const w of normalize(text).match(/[A-Za-z']+|[,.!?;:]/g) ?? []) {
    if (PUNCT.has(w)) { out.push(w); prev = null; continue; }
    const parts = lex.has(w.toLowerCase()) ? [w]
      : (w.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z][a-z']*/g) ?? [w]);
    for (const part of parts) {
      const lower = part.toLowerCase();
      let ps = homograph(model, lower, prev) ?? lex.get(lower);
      prev = lower;
      if (ps === undefined && part.length > 1 && part === part.toUpperCase()) {
        ps = spell(model, part);
      } else if (ps === undefined) {
        unknown.push(part);
        ps = guess(model, lower);
      }
      out.push(" " + ps);
    }
  }
  return { phonemes: out.join("").trim(), unknown };
}

export function tokenIds(model, phonemes) {
  const v = model.meta.vocab;
  return [0, ...[...phonemes].filter((c) => c in v).map((c) => v[c]), 0];
}

// ---------------------------------------------------------------- GPU ops

// One inference = one command encoder. Every op makes a fresh output buffer, freed at the end.
function session(model) {
  const { device, pipes } = model;
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  const temps = [];
  const buffer = (floats, usage = 0) => {
    const b = device.createBuffer({ size: Math.max(16, floats * 4),
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST | usage });
    temps.push(b);
    return b;
  };
  const run = (name, params, inputs, outFloats, groups) => {
    const u = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    device.queue.writeBuffer(u, 0, new Uint32Array([...params, 0, 0, 0, 0, 0, 0, 0, 0].slice(0, 8)));
    temps.push(u);
    const out = buffer(outFloats);
    const pipe = pipes[name];
    pass.setPipeline(pipe);
    pass.setBindGroup(0, device.createBindGroup({ layout: pipe.getBindGroupLayout(0),
      entries: [u, ...inputs, out].map((buffer, binding) => ({ binding, resource: { buffer } })) }));
    pass.dispatchWorkgroups(...groups);
    return out;
  };
  const flat = (n) => {
    const g = Math.ceil(n / 64);
    return g <= 65535 ? [g, 1] : [65535, Math.ceil(g / 65535)];
  };
  return {
    upload(data) {
      const b = buffer(data.length);
      device.queue.writeBuffer(b, 0, data);
      return b;
    },
    linear: (x, rows, p) => {
      const [cout, cin] = p.weight.shape;
      return run("linear", [rows, cin, cout], [x, p.weight.buf, p.bias.buf], rows * cout,
        [Math.ceil(cout / 64), rows]);
    },
    conv1d: (x, rows, p, groups = 1) => {
      const [cout, per, k] = p.weight.shape;
      return run("conv1d", [rows, per * groups, cout, k, groups], [x, p.weight.buf, p.bias.buf],
        rows * cout, [Math.ceil(cout / 64), rows]);
    },
    layernorm: (x, rows, p) => run("layernorm", [rows, p.weight.shape[0]],
      [x, p.weight.buf, p.bias.buf], rows * p.weight.shape[0], [Math.ceil(rows / 64)]),
    gelu: (x, n) => run("gelu", [n], [x], n, flat(n)),
    add: (a, b, n) => run("add", [n], [a, b], n, flat(n)),
    addRow: (x, r, n, c) => run("add_row", [n, c], [x, r], n, flat(n)),
    attention: (qkv, rows, heads, hd) => run("attention", [rows, heads, hd], [qkv],
      rows * heads * hd, [Math.ceil(rows / 64), heads]),
    istftFrames: (spec, frames, n, rot) => run("istft_frames", [frames, n, rot], [spec],
      frames * n, [Math.ceil(n / 64), frames]),
    overlapAdd: (x, frames, n, hop) => {
      const len = hop * (frames - 1);
      return run("overlap_add", [frames, n, hop, len], [x], len, flat(len));
    },
    // Submit everything recorded so far and copy the given buffers back to the CPU.
    async read(...bufs) {
      pass.end();
      const staging = bufs.map((b) => {
        const s = device.createBuffer({ size: b.size,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
        enc.copyBufferToBuffer(b, 0, s, 0, b.size);
        return s;
      });
      device.queue.submit([enc.finish()]);
      const out = await Promise.all(staging.map(async (s) => {
        await s.mapAsync(GPUMapMode.READ);
        const data = new Float32Array(s.getMappedRange().slice(0));
        s.destroy();
        return data;
      }));
      for (const b of temps) b.destroy();
      return out;
    },
  };
}

// ---------------------------------------------------------------- the model

// sub(w, "acoustic").encoder[0].qkv.weight -> w["acoustic.encoder.0.qkv.weight"]
const sub = (w, prefix) => new Proxy({}, { get: (_, k) => w[`${prefix}.${k}`] ??
  sub(w, `${prefix}.${k}`) });

function sinusoids(rows, d, x) {  // adds [sin | cos] position codes, as model.sinusoids
  const half = d / 2;
  for (let t = 0; t < rows; t++) {
    for (let i = 0; i < half; i++) {
      const a = t * Math.exp(-(2 * i) * Math.log(10000) / d);
      x[t * d + i] += Math.sin(a);
      x[t * d + half + i] += Math.cos(a);
    }
  }
  return x;
}

function fftBlock(s, x, rows, p, heads) {
  const d = p.norm2.weight.shape[0];
  if ("data" in p.qkv.weight) {  // the last decoder block has no attention
    const a = s.attention(s.linear(s.layernorm(x, rows, p.norm1), rows, p.qkv), rows, heads, d / heads);
    x = s.add(x, s.linear(a, rows, p.proj), rows * d);
  }
  const h = s.conv1d(s.gelu(s.conv1d(s.layernorm(x, rows, p.norm2), rows, p.conv1),
    rows * p.conv1.weight.shape[0]), rows, p.conv2);
  return s.add(x, h, rows * d);
}

// A phase-fix vocoder (model.py) takes 4 more input channels: the frame number mod 4, one-hot.
// The first conv is linear, so their part of its output is made here and added to the mel's.
// index: those channels' weights (cout, 4, k), the one-hot's height folded in by export.py.
function frameIndexPart(index, rows) {
  const [cout, , k] = index.shape;
  const out = new Float32Array(rows * cout);
  for (let t = 0; t < rows; t++) {
    for (let j = 0; j < k; j++) {
      const src = t + j - (k >> 1);
      if (src < 0 || src >= rows) continue;
      for (let o = 0; o < cout; o++) out[t * cout + o] += index.data[(o * 4 + src % 4) * k + j];
    }
  }
  return out;
}

// ids -> { frames, mel (rows x n_mels), wav }; times in ms for each stage.
export async function synthesize(model, ids, { speed = 1, voice = 0 } = {}) {
  const { w, meta } = model;
  const A = sub(w, "acoustic");
  const V = sub(w, "vocoder");
  const d = A.emb.weight.shape[1];
  const T = ids.length;
  const times = {};
  let t0 = performance.now();

  // Encoder: embeddings + positions on the CPU, the blocks on the GPU.
  let s = session(model);
  const emb = A.emb.weight.data;
  const x0 = new Float32Array(T * d);
  ids.forEach((id, t) => x0.set(emb.subarray(id * d, (id + 1) * d), t * d));
  let x = s.upload(sinusoids(T, d, x0));
  for (let i = 0; i < meta.encoder_layers; i++) x = fftBlock(s, x, T, A.encoder[i], meta.heads);
  const vw = A.voice.weight.data;
  const vv = w["acoustic.voices.weight"].data.subarray(voice * meta.voice_dim);
  const vproj = Float32Array.from(A.voice.bias.data);
  for (let o = 0; o < d; o++) {
    for (let i = 0; i < meta.voice_dim; i++) vproj[o] += vw[o * meta.voice_dim + i] * vv[i];
  }
  x = s.addRow(x, s.upload(vproj), T * d, d);
  const predict = (p) => s.conv1d(s.gelu(s.conv1d(s.gelu(s.conv1d(x, T, p[0]), T * d), T, p[2]),
    T * d), T, p[4]);  // conv-gelu-conv-gelu-conv: one number per phoneme
  const pitch = predict(A.pitch);
  const logDurBuf = predict(A.dur);
  x = s.add(x, s.conv1d(pitch, T, A.pitch_emb), T * d);
  const [enc, logDur] = await s.read(x, logDurBuf);
  times.encoder = performance.now() - t0;

  // Durations -> repeat each phoneme's vector for its frames (on the CPU: it is tiny).
  t0 = performance.now();
  const frames = Array.from(logDur.subarray(0, T),
    (l) => Math.max(0, Math.round((Math.exp(l) - 1) / speed)));
  const rows = frames.reduce((a, b) => a + b, 0);
  const up = new Float32Array(rows * d);
  let r = 0;
  frames.forEach((f, t) => {
    for (let j = 0; j < f; j++, r++) up.set(enc.subarray(t * d, (t + 1) * d), r * d);
  });
  s = session(model);
  let h = s.upload(sinusoids(rows, d, up));
  for (let i = 0; i < meta.decoder_layers; i++) h = fftBlock(s, h, rows, A.decoder[i], meta.heads);
  const mel = s.linear(h, rows, A.out);

  // Vocoder: ConvNeXt blocks -> log magnitude + phase -> inverse STFT.
  // Frames count from 0 in every call. To vocode one utterance in pieces, both phase-fix
  // steps (frameIndexPart, the istft's turn) would need the piece's first frame number.
  const dim = V.embed.weight.shape[0];
  const index = w["vocoder.embed.index"];  // only a phase-fix vocoder's export has it
  let v = s.conv1d(mel, rows, V.embed);
  if (index) v = s.add(v, s.upload(frameIndexPart(index, rows)), rows * dim);
  v = s.layernorm(v, rows, V.norm);
  for (let i = 0; i < meta.vocoder_layers; i++) {
    const b = V.blocks[i];
    const hidden = b.pw1.weight.shape[0];
    let g = s.layernorm(s.conv1d(v, rows, b.dw, dim), rows, b.norm);
    g = s.linear(s.gelu(s.linear(g, rows, b.pw1), rows * hidden), rows, b.pw2);
    v = s.add(v, g, rows * dim);
  }
  const spec = s.linear(s.layernorm(v, rows, V.final), rows, V.head);
  const wavBuf = s.overlapAdd(s.istftFrames(spec, rows, meta.n_fft, index ? 1 : 0), rows,
    meta.n_fft, meta.hop);
  const [melOut, wav] = await s.read(mel, wavBuf);
  times.decoder_vocoder = performance.now() - t0;
  return { frames, mel: melOut.subarray(0, rows * meta.n_mels),
    wav: wav.subarray(0, meta.hop * (rows - 1)), times };
}

// ---------------------------------------------------------------- streaming

// Text that arrives in pieces (a chat reply) -> speech that starts as soon as the first sentence
// is complete. Each sentence is made while the one before it plays. Call speakStream inside the
// click or key press that sends the message: browsers only start audio from a user gesture.
//   const speech = speakStream(model);  speech.push(piece) ...  await speech.end();  speech.stop();
export function speakStream(model, { speed = 1, context } = {}) {
  const sr = model.meta.sample_rate;
  const ctx = context ?? new AudioContext({ sampleRate: sr });
  const playing = new Set();
  let text = "";
  let queue = Promise.resolve();
  let at = 0;  // when the queued audio ends, in ctx time
  let stopped = false;

  const say = (sentence) => {
    queue = queue.then(async () => {
      const { phonemes } = phonemize(model, sentence);
      if (stopped || !phonemes.trim()) return;
      const { wav } = await synthesize(model, tokenIds(model, phonemes), { speed });
      if (stopped) return;
      const buf = ctx.createBuffer(1, wav.length, sr);
      buf.copyToChannel(wav, 0);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(ctx.destination);
      at = Math.max(at, ctx.currentTime + 0.05);
      src.start(at);
      at += buf.duration;
      playing.add(src);
      src.onended = () => playing.delete(src);
    }).catch((e) => console.error("meep:", e));  // one bad sentence doesn't end the stream
  };

  // A sentence ends at . ! or ? followed by a space (but not after Mr. Dr. etc.), or at a line
  // break. Text with no end for 300 characters is cut at its last comma or space.
  const flush = (all) => {
    for (;;) {
      let cut = -1;
      for (const m of text.matchAll(/[.!?]+["')\]]*\s+|\n+/g)) {
        const word = text.slice(0, m.index + 1).split(/\s/).pop();
        if (!ABBREV.some(([k]) => k === word)) { cut = m.index + m[0].length; break; }
      }
      if (cut < 0 && text.length > 300) {
        const head = text.slice(0, 300);
        cut = Math.max(head.lastIndexOf(", ") + 2, head.lastIndexOf(" ") + 1);
        if (cut <= 0) cut = 300;
      }
      if (cut < 0) break;
      say(text.slice(0, cut));
      text = text.slice(cut);
    }
    if (all && text.trim()) say(text);
    if (all) text = "";
  };

  return {
    push(piece) { if (!stopped) { text += piece; flush(false); } },
    // Speaks what is left; resolves when the last sentence has finished playing.
    async end() {
      flush(true);
      await queue;
      const left = at - ctx.currentTime;
      if (!stopped && left > 0) await new Promise((r) => setTimeout(r, left * 1000));
    },
    stop() {
      stopped = true;
      text = "";
      for (const src of playing) src.stop();
      playing.clear();
    },
  };
}
