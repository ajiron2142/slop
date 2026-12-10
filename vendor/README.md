# Vendored libraries

ESM builds copied from the npm packages, with `sourceMappingURL` comments removed (the maps are not vendored).

| File | Package | Source |
|---|---|---|
| `marked.esm.js` | marked | https://www.npmjs.com/package/marked (`lib/marked.esm.js`) |
| `purify.es.js` | dompurify | https://www.npmjs.com/package/dompurify (`dist/purify.es.mjs`, renamed to `.js` so any static server sends a JavaScript MIME type) |
| `idb-keyval.js` | idb-keyval | https://www.npmjs.com/package/idb-keyval (`dist/index.js`) |
| `kokoro/kokoro.web.js`, `kokoro/ort-wasm-simd-threaded.jsep.js`, `kokoro/ort-wasm-simd-threaded.jsep.wasm`, `kokoro/LICENSE` | kokoro-js, @huggingface/transformers | https://www.npmjs.com/package/kokoro-js (`dist/kokoro.web.js`, which has Transformers.js and the ONNX runtime inside it) and https://www.npmjs.com/package/@huggingface/transformers (`dist/ort-wasm-simd-threaded.jsep.mjs`, renamed to `.js`, and its `.wasm`). For Read aloud (`app/speak/`). |
| `highlight/core.min.js`, `highlight/languages/*.min.js` | @highlightjs/cdn-assets | https://www.npmjs.com/package/@highlightjs/cdn-assets (`es/core.min.js` and `es/languages/<name>.min.js`; only the languages imported in `app/highlight.js`) |

The versions are the ones in `package.json` (development only), so `npm audit` and GitHub's Dependabot alerts warn when one has a known security problem.

Read aloud: `@huggingface/transformers` must stay at the version kokoro-js was built with (`npm run vendor` stops with a message when they differ), so Dependabot leaves it alone; when kokoro-js moves, set it by hand.

To update: bump the version in `package.json`, run `npm install`, then `npm run vendor` (copies the same files and drops the `sourceMappingURL` line), and run `npm test`. Dependabot does this for you: it opens a weekly pull request for newer versions, and the Vendor workflow (`.github/workflows/vendor.yml`) adds the copied files to it once the tests pass.
