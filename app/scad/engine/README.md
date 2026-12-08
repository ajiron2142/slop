# OpenSCAD engine

Copied unchanged from the npm package `openscad-playground` 2.4.0, so slop needs no download or build step:

- `openscad.js`, `openscad.wasm`: from `dist/wasm/`. OpenSCAD compiled to WebAssembly with Emscripten.
  Licence: GPL-2.0-or-later (https://openscad.org).
- `BOSL2.zip`: from `dist/libraries/`. The BOSL2 library, unpacked into the engine's `/libraries` when
  the first model builds. Licence: BSD-2-Clause (https://github.com/BelfrySCAD/BOSL2).

To update, copy the same files from a newer `openscad-playground` and run `npm test`.
The whole folder is about 11 MB; the browser only fetches it once the 3D models switch is on and a model shows.
