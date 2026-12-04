// Temporary: second icon options sheet. Not part of slop.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true });
const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d.startsWith('<') ? d : `<path d="${d}"/>`}</svg>`;
const knock = 'fill="var(--bg)"'; // a shape drawn in front, hiding the lines behind it
const PLUG = 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4';
const MCP = [
  ['Plug (now)', PLUG],
  ['Plug with cord', 'M9 2v4M15 2v4M7 6h10v3a5 5 0 0 1-10 0zM12 14v2a3 3 0 0 1-3 3H7a2 2 0 0 0-2 2'],
  ['Plug, sideways', `<g transform="rotate(90 12 12)"><path d="${PLUG}"/></g>`],
  ['Plug + socket', 'M2 12h3M5 8h3a4 4 0 0 1 0 8H5zM12 10h2M12 14h2M22 12h-3M19 8h-1a4 4 0 0 0 0 8h1z'],
  ['Wall socket', 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM9.5 9v3M14.5 9v3M11 16h2'],
  ['Plug in brackets', 'M5 7l-3 5 3 5M19 7l3 5-3 5M10 5v3M14 5v3M8 8h8v2a4 4 0 0 1-8 0zM12 14v4'],
  ['MCP loops', 'M4 12.5 11.5 5a3.3 3.3 0 0 1 4.7 4.7L10 15.9M8.2 15.5l5-5a3.3 3.3 0 0 1 4.7 4.7l-5.6 5.6a1.2 1.2 0 0 0 0 1.7'],
  ['MCP tag', '<rect x="2.5" y="6" width="19" height="12" rx="3"/><text x="12" y="15.2" text-anchor="middle" font-size="7.4" font-weight="700" font-family="Inter, system-ui, sans-serif" fill="currentColor" stroke="none" letter-spacing=".2">MCP</text>'],
];
const M365 = [
  ['Copilot ribbons', 'M8.5 4H13L8.5 20H5a1.5 1.5 0 0 1-1.4-2zM15.5 20H11l4.5-16H19a1.5 1.5 0 0 1 1.4 2z'],
  ['Copilot swirl', 'M9 4.5h4.5a2 2 0 0 1 1.9 2.6l-3.3 10A4 4 0 0 1 8.3 20H6a2.5 2.5 0 0 1-2.3-3.4L6 9.6A7 7 0 0 1 9 4.5zM15 19.5h-4.5a2 2 0 0 1-1.9-2.6l3.3-10A4 4 0 0 1 15.7 4H18a2.5 2.5 0 0 1 2.3 3.4L18 14.4a7 7 0 0 1-3 5.1z'],
  ['365 loop', '<rect x="5" y="5" width="14" height="14" rx="4.5" transform="rotate(45 12 12)"/><rect x="9" y="9" width="6" height="6" rx="1.8" transform="rotate(45 12 12)"/>'],
  ['Windows, perspective', 'M3 5.8 11 4.6v7H3zM13 4.3l8-1.3v8.6h-8zM3 13.4h8v7l-8-1.2zM13 13.4h8V22l-8-1.3z'],
  ['Windows, waving flag', 'M3 6c2.7-1.2 5.3-1.2 8 0v5.5c-2.7-1.2-5.3-1.2-8 0zM3 13.5c2.7-1.2 5.3-1.2 8 0V19c-2.7-1.2-5.3-1.2-8 0zM13 6c2.7 1.2 5.3 1.2 8 0v5.5c-2.7 1.2-5.3 1.2-8 0zM13 13.5c2.7 1.2 5.3 1.2 8 0V19c-2.7 1.2-5.3 1.2-8 0z'],
  ['App window', 'M3 5h18v14H3zM3 9h18M6 7h.01M8.5 7h.01'],
  ['Mail + chat (first pick)', 'M3 5h12v8H3zM3 5l6 4.5L15 5M13 15h8v5h-3l-2 2v-2h-3z'],
  ['Mail + chat, rounded', 'M4 4h10a1.5 1.5 0 0 1 1.5 1.5v6A1.5 1.5 0 0 1 14 13H4a1.5 1.5 0 0 1-1.5-1.5v-6A1.5 1.5 0 0 1 4 4zM3 5l6 4.5L15 5M14 15h6a1.5 1.5 0 0 1 1.5 1.5v2A1.5 1.5 0 0 1 20 20h-2l-2.5 2v-2H14a1.5 1.5 0 0 1-1.5-1.5v-2A1.5 1.5 0 0 1 14 15z'],
  ['Mail + chat, overlapping', `<path d="M2 4h13v9H2zM2 4l6.5 5L15 4"/><path ${knock} d="M12 11h8a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2l-3 2.5V19h-3a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2z"/>`],
  ['Chat in front of mail', `<path d="M8 3h13v9H8zM8 3l6.5 5L21 3"/><path ${knock} d="M4 11h8a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 12 18H8.5L5 21v-3H4a1.5 1.5 0 0 1-1.5-1.5v-4A1.5 1.5 0 0 1 4 11z"/>`],
  ['Mail with chat badge', `<path d="M3 7h14v11H3zM3 8l7 5 7-5"/><path ${knock} d="M18 2.5a3.5 3.5 0 0 1 0 7h-2.2l-1.8 1.5V8.6A3.5 3.5 0 0 1 18 2.5z"/>`],
  ['Mail inside a chat bubble', 'M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H10l-5 4v-4H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zM7 8h10v6H7zM7 8l5 3.5L17 8'],
];
const cells = (list) => list.map(([name, d], i) => `<div class="cell"><div class="big">${svg(d)}</div><div class="small">${svg(d)}</div><div class="name"><b>${i + 1}.</b> ${name}</div></div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><style>
:root{--bg:#fff}body{margin:0;padding:28px 32px;font:14px Inter,system-ui,sans-serif;color:#222;background:var(--bg)}
h2{font-size:16px;margin:22px 0 10px}h2:first-child{margin-top:0}h3{font-size:13px;color:#777;font-weight:500;margin:14px 0 8px}
.row{display:flex;gap:14px;flex-wrap:wrap}
.cell{width:118px;border:1px solid #e3e3e3;border-radius:10px;padding:12px 8px 10px;text-align:center}
.big svg{width:44px;height:44px}.small{margin-top:6px;color:#666}.small svg{width:20px;height:20px}
svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;overflow:visible}
.big svg{stroke-width:1.6}.name{margin-top:6px;font-size:12.5px;line-height:1.3}
</style><h2>MCP server options</h2><div class="row">${cells(MCP)}</div>
<h2>Microsoft 365 options</h2><div class="row">${cells(M365)}</div>`;
writeFileSync(join(out, 'icons-2.html'), html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1060, height: 600 }, deviceScaleFactor: 2 });
await page.setContent(html);
await page.screenshot({ path: join(out, 'icons-2.png'), fullPage: true });
await browser.close();
console.log('icons-2 done');
