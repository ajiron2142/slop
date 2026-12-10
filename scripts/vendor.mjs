// npm run vendor: copies the libraries listed in package.json into vendor/, exactly as vendor/README.md
// describes. To update one: bump its version in package.json, run `npm install`, then `npm run vendor`,
// and run `npm test`. Development only; never deployed.
import { readFileSync, writeFileSync, readdirSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const from = (...p) => join(root, 'node_modules', ...p);
const to = (...p) => join(root, 'vendor', ...p);

// The source map comment points at a file that isn't vendored, so it goes.
const copy = (src, dest) => writeFileSync(dest, readFileSync(src, 'utf8').replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, '\n'));

copy(from('marked', 'lib', 'marked.esm.js'), to('marked.esm.js'));
copy(from('dompurify', 'dist', 'purify.es.mjs'), to('purify.es.js'));
copy(from('idb-keyval', 'dist', 'index.js'), to('idb-keyval.js'));
copy(from('@highlightjs', 'cdn-assets', 'es', 'core.min.js'), to('highlight', 'core.min.js'));
copyFileSync(from('@highlightjs', 'cdn-assets', 'LICENSE'), to('highlight', 'LICENSE'));
// Only the languages already vendored (the ones app/highlight.js lists).
for (const file of readdirSync(to('highlight', 'languages'))) copy(from('@highlightjs', 'cdn-assets', 'es', 'languages', file), to('highlight', 'languages', file));

// speak: kokoro-js's web build has Transformers.js and its ONNX runtime inside it, and loads the runtime's
// WebAssembly from the Transformers.js version it was built with, so those two files must come from that
// exact version (package.json pins it to match). The .mjs becomes .js so any static server sends a
// JavaScript MIME type.
const kokoro = readFileSync(from('kokoro-js', 'dist', 'kokoro.web.js'), 'utf8'); // speak
const built = kokoro.match(/version:"(\d+\.\d+\.\d+)"/)[1]; // speak
const pinned = JSON.parse(readFileSync(from('@huggingface', 'transformers', 'package.json'), 'utf8')).version; // speak
if (built !== pinned) { // speak
  throw new Error(`kokoro-js was built with @huggingface/transformers ${built}; pin that version in package.json (it has ${pinned}).`); // speak
} // speak
// speak: kokoro-js fetches each voice from Hugging Face; slop carries them (scripts/kokoro-files.sh), so the
// copy fetches them from vendor/kokoro/voices/ beside it instead, and keeps them in Read aloud's own browser
// cache (speak-worker.js). These are the only edits to a vendored file.
const VOICES_AT = 'https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/voices/'; // speak
const VOICES_CACHE = 'caches.open("kokoro-voices")'; // speak
if (kokoro.split(VOICES_AT).length !== 2 || kokoro.split(VOICES_CACHE).length !== 2) throw new Error('kokoro-js no longer loads its voices the way vendor.mjs expects; check how it does.'); // speak
// speak: kokoro-js only exports wasmPaths of Transformers.js's settings, and in a browser those settings never
// look for local files, so the copy also exports the whole object as transformersEnv, for the worker to point
// at vendor/kokoro/ and nowhere else.
const SETTINGS = [...kokoro.matchAll(/,([\w$]+)=[\w$]+\.env,/g)]; // speak
const EXPORTS = kokoro.match(/export\{[^}]*\}/g); // speak
if (SETTINGS.length !== 1 || EXPORTS?.length !== 1) throw new Error('kokoro-js no longer holds Transformers.js\'s settings the way vendor.mjs expects; check how it does.'); // speak
writeFileSync(to('kokoro', 'kokoro.web.js'), kokoro.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, '\n') // speak
  .replace(VOICES_AT, () => '${new URL("voices/",import.meta.url).href}') // speak
  .replace(VOICES_CACHE, () => 'caches.open("slop-read-aloud")') // speak
  .replace(EXPORTS[0], () => `${EXPORTS[0].slice(0, -1)},${SETTINGS[0][1]} as transformersEnv}`)); // speak
copy(from('@huggingface', 'transformers', 'dist', 'ort-wasm-simd-threaded.jsep.mjs'), to('kokoro', 'ort-wasm-simd-threaded.jsep.js')); // speak
copyFileSync(from('@huggingface', 'transformers', 'dist', 'ort-wasm-simd-threaded.jsep.wasm'), to('kokoro', 'ort-wasm-simd-threaded.jsep.wasm')); // speak
copyFileSync(from('kokoro-js', 'LICENSE'), to('kokoro', 'LICENSE')); // speak

console.log('Copied into vendor/. Now run npm test.');
