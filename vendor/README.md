# Vendored libraries

ESM builds copied from the npm packages, with `sourceMappingURL` comments removed (the maps are not vendored).

| File | Package | Source |
|---|---|---|
| `marked.esm.js` | marked | https://www.npmjs.com/package/marked (`lib/marked.esm.js`) |
| `purify.es.js` | dompurify | https://www.npmjs.com/package/dompurify (`dist/purify.es.mjs`, renamed to `.js` so any static server sends a JavaScript MIME type) |
| `idb-keyval.js` | idb-keyval | https://www.npmjs.com/package/idb-keyval (`dist/index.js`) |
| `meep/` (every file) | meep (Apache 2.0) | The `dist` branch of https://gitlab.com/goblindo/meep, at the meep commit in `meep/VERSION`, copied whole except the second voice, `heart.safetensors` (and its line in `SHA256SUMS`): slop uses one voice, Lady Maria. Checked against `meep/SHA256SUMS`. `LICENSE`, `NOTICE` and `CMUDICT-LICENSE` stay with it. For Read aloud (`app/speak/`). Not an npm package, so Dependabot doesn't update it: to update, copy the branch again and run `npm test`. |
| `highlight/core.min.js`, `highlight/languages/*.min.js` | @highlightjs/cdn-assets | https://www.npmjs.com/package/@highlightjs/cdn-assets (`es/core.min.js` and `es/languages/<name>.min.js`; only the languages imported in `app/highlight.js`) |

The versions are the ones in `package.json` (development only), so `npm audit` and GitHub's Dependabot alerts warn when one has a known security problem.

To update: bump the version in `package.json`, run `npm install`, then `npm run vendor` (copies the same files and drops the `sourceMappingURL` line), and run `npm test`. Dependabot does this for you: it opens a weekly pull request for newer versions, and the Vendor workflow (`.github/workflows/vendor.yml`) adds the copied files to it once the tests pass.
