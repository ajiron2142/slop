# meep: ready-to-use browser files

This branch holds only the finished files another web app needs to run meep, a tiny text-to-speech
model that runs in the browser on WebGPU. The source and training code are on the `main` branch:
https://gitlab.com/goblindo/meep. Each update replaces this branch's single commit, so it never
piles up old voice files.

| File | What it is |
|---|---|
| `meep.js`, `g2p.js`, `shaders/` | the runtime: plain JS modules and WGSL shaders, no build step |
| `meep.json` | the voice list, sizes and pronunciation dictionary |
| `heart.safetensors`, `lady_maria.safetensors` | one complete voice each (fp16, ~39 MB); a page downloads only the voice it uses |
| `LICENSE`, `NOTICE`, `CMUDICT-LICENSE` | Apache-2.0, credits (Kokoro, Lady Maria of LibriVox, CMUdict) and the dictionary's license: keep them with the files |
| `VERSION`, `SHA256SUMS` | the meep commit these came from, and checksums |

## Use

Copy every file into one folder of your app, e.g. `vendor/meep/`:

```sh
git clone --depth 1 --branch dist https://gitlab.com/goblindo/meep.git /tmp/meep-dist
mkdir -p vendor/meep && cp -r /tmp/meep-dist/* vendor/meep/   # everything but .git
```

```js
import { load, speakStream } from "./vendor/meep/meep.js";
const tts = await load("./", "lady_maria");  // "./" is relative to meep.js; or "heart"
const speech = speakStream(tts);               // speaks text as it arrives, sentence by sentence
speech.push("Hello there. ");
await speech.end();                            // speech.stop() cuts it off
```

`synthesize(tts, tokenIds(tts, phonemize(tts, text).phonemes))` returns `{ wav }` (Float32Array, 24 kHz)
for one-shot use. Needs a browser with WebGPU and a secure context (https or localhost). A
Content-Security-Policy must allow the page to fetch its own files: `connect-src 'self'`.
