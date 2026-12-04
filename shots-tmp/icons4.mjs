// Temporary: fourth icon sheet, the real MCP logo at icon size. Not part of slop.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true });

const P = [
  'M25 97.8528L92.8823 29.9706C102.255 20.598 117.451 20.598 126.823 29.9706V29.9706C136.196 39.3431 136.196 54.5391 126.823 63.9117L75.5581 115.177',
  'M76.2653 114.47L126.823 63.9117C136.196 54.5391 151.392 54.5391 160.765 63.9117L161.118 64.2652C170.491 73.6378 170.491 88.8338 161.118 98.2063L99.7248 159.6C96.6006 162.724 96.6006 167.789 99.7248 170.913L112.331 183.52',
  'M109.853 46.9411L59.6482 97.1457C50.2757 106.518 50.2757 121.714 59.6482 131.087V131.087C69.0208 140.459 84.2168 140.459 93.5894 131.087L143.794 80.8822',
];
const K = 21 / 172; // logo units to icon units
const paths = P.map((d) => `<path d="${d}"/>`).join('');
const logo = (iconStroke) => `<g transform="translate(12 12) scale(${K}) translate(-93 -105)" style="stroke-width:${iconStroke / K}">${paths}</g>`;
const outline = (outer, inner) => `<g transform="translate(12 12) scale(${K}) translate(-93 -105)"><g style="stroke-width:${outer / K}">${paths}</g><g class="cut" style="stroke-width:${inner / K}">${paths}</g></g>`;
const PLUG = '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>';
const OPTS = [
  ['Plug (now)', PLUG],
  ['MCP logo, its own weight', logo(12 * K)],
  ['MCP logo, slop weight', logo(1.8)],
  ['MCP logo, bolder', logo(2.2)],
  ['MCP logo, outline', outline(3.6, 1.5)],
];
const svg = (inside) => `<svg viewBox="0 0 24 24">${inside}</svg>`;
const cells = OPTS.map(([name, inside], i) => `<div class="cell"><div class="big">${svg(inside)}</div><div class="small">${svg(inside)}</div><div class="name"><b>${i + 1}.</b> ${name}</div></div>`).join('');
const menu = (cls) => `<div class="menu ${cls}">${OPTS.map(([, inside], i) => `<div>${svg(inside)}${i + 1}. Demo Things</div>`).join('')}</div>`;
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:28px 32px;font:14px Inter,system-ui,sans-serif;color:#222;background:#fff}
h2{font-size:16px;margin:0 0 10px}.row{display:flex;gap:14px;flex-wrap:wrap}
.cell{width:128px;border:1px solid #e3e3e3;border-radius:10px;padding:12px 8px 10px;text-align:center}
.big svg{width:44px;height:44px}.small{margin-top:6px;color:#666}.small svg{width:20px;height:20px}
svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;overflow:visible}
.cut{stroke:#fff}.dark .cut{stroke:#1e1e1e}
.name{margin-top:6px;font-size:12.5px;line-height:1.3}
.menus{margin-top:22px;display:flex;gap:18px}
.menu{display:inline-flex;flex-direction:column;border:1px solid #e3e3e3;border-radius:10px;padding:6px}
.menu.dark{background:#1e1e1e;color:#e8e8e8;border-color:#333}
.menu div{display:flex;align-items:center;gap:10px;padding:6px 10px;font-size:14px}.menu svg{width:20px;height:20px}
.ref{margin-top:22px;display:flex;align-items:center;gap:14px;color:#666;font-size:12.5px}.ref svg{width:120px;height:120px;color:#000}
</style><h2>MCP icon, from the real logo</h2><div class="row">${cells}</div>
<div class="menus">${menu('')}${menu('dark')}</div>
<div class="ref"><svg viewBox="0 0 195 195" style="stroke-width:12">${paths}</svg>The logo itself, for comparison</div>`;
writeFileSync(join(out, 'icons-4.html'), html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 760, height: 600 }, deviceScaleFactor: 2 });
await page.setContent(html);
await page.screenshot({ path: join(out, 'icons-4.png'), fullPage: true });
await browser.close();
console.log('icons-4 done');
