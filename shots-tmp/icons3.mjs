// Temporary: third icon sheet, MCP-logo-style marks drawn from geometry. Not part of slop.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const out = join(dirname(fileURLToPath(import.meta.url)), 'out');
mkdirSync(out, { recursive: true });
const f = (n) => +n.toFixed(2);

// Two U-shaped hooks facing each other. u runs along the hooks, v across them.
// A: outer leg v=-1.5s, inner leg v=0.5s, turning at u=+t. B: the same turned around.
// mode 'zip': inner legs stop inside the other hook (no crossings).
// mode 'chain': inner legs run past the other hook's turn and cross it, drawn over-under with gaps.
function hooks({ angle = -45, s = 3.4, L = 7, t = 2, cx = 12, cy = 12, mode = 'zip', inner = 2.6 }) {
  const a = (angle * Math.PI) / 180;
  const U = [Math.cos(a), Math.sin(a)], V = [-Math.sin(a), Math.cos(a)];
  const P = (u, v) => [cx + u * U[0] + v * V[0], cy + u * U[1] + v * V[1]];
  const pt = (p) => `${f(p[0])} ${f(p[1])}`;
  const arc = (c, r, from, to, bulge) => { // pick the sweep that passes through bulge
    const ang = (p) => Math.atan2(p[1] - c[1], p[0] - c[0]);
    const d = ((ang(bulge) - ang(from)) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
    return `A${f(r)} ${f(r)} 0 0 ${d < Math.PI ? 1 : 0} ${pt(to)}`;
  };
  const hook = (sign, endInner) => { // sign +1: A, -1: B (turned around)
    const o = -1.5 * s * sign, i = 0.5 * s * sign, c = -0.5 * s * sign, tu = t * sign;
    return `M${pt(P(-L * sign, o))}L${pt(P(tu, o))}${arc(P(tu, c), s, P(tu, o), P(tu, i), P(tu + s * sign, c))}L${pt(P(endInner * sign, i))}`;
  };
  if (mode === 'zip') return `<path d="${hook(1, -inner)}"/><path d="${hook(-1, -inner)}"/>`;
  // chain: inner legs run the full length, so each crosses the other hook's turn once
  const A = hook(1, -L), B = hook(-1, -L);
  const crossA = P(-(t + s), 0.5 * s); // where A's inner leg crosses B's turn
  const seg = (p, back) => { const q = [p[0] - 1.2 * U[0], p[1] - 1.2 * U[1]], r = [p[0] + 1.2 * U[0], p[1] + 1.2 * U[1]]; return `M${pt(q)}L${pt(r)}`; };
  const halo = (d) => `<path d="${d}" class="halo"/><path d="${d}"/>`;
  return `<path d="${A}"/>${halo(B)}${halo(seg(crossA))}`;
}
const PLUG = '<path d="M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4"/>';
const badge = (inside) => `<rect x="2.5" y="2.5" width="19" height="19" rx="5"/><g transform="translate(12 12) scale(.62) translate(-12 -12)">${inside}</g>`;
const OPTS = [
  ['Plug (now)', PLUG],
  ['Hooks, diagonal', hooks({})],
  ['Hooks, shorter', hooks({ L: 5.6, t: 1.6, inner: 2.2 })],
  ['Hooks, wider apart', hooks({ s: 3.8, L: 6.2, t: 1.4, inner: 2.4 })],
  ['Hooks, level', hooks({ angle: 0, s: 3.2, L: 7.5, t: 2.2, inner: 2.6 })],
  ['Hooks, other diagonal', hooks({ angle: 45 })],
  ['Hooks, bolder', `<g style="stroke-width:2.3">${hooks({ s: 3.9, L: 6.4, t: 1.6, inner: 2.3 })}</g>`],
  ['Hooks in a badge', badge(hooks({ s: 3.8, L: 7, t: 2, inner: 2.6 }))],
];
const cells = OPTS.map(([name, inside], i) => `<div class="cell"><div class="big"><svg viewBox="0 0 24 24">${inside}</svg></div><div class="small"><svg viewBox="0 0 24 24">${inside}</svg></div><div class="name"><b>${i + 1}.</b> ${name}</div></div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><style>
:root{--bg:#fff}body{margin:0;padding:28px 32px;font:14px Inter,system-ui,sans-serif;color:#222;background:var(--bg)}
h2{font-size:16px;margin:0 0 10px}.row{display:flex;gap:14px;flex-wrap:wrap}
.cell{width:118px;border:1px solid #e3e3e3;border-radius:10px;padding:12px 8px 10px;text-align:center}
.big svg{width:44px;height:44px}.small{margin-top:6px;color:#666}.small svg{width:20px;height:20px}
svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;overflow:visible}
.halo{stroke:var(--bg);stroke-width:4.6;stroke-linecap:butt}
.name{margin-top:6px;font-size:12.5px;line-height:1.3}
.menu{margin-top:22px;display:inline-flex;flex-direction:column;border:1px solid #e3e3e3;border-radius:10px;padding:6px}
.menu div{display:flex;align-items:center;gap:10px;padding:6px 10px;font-size:14px}.menu svg{width:20px;height:20px}
</style><h2>MCP logo-style options</h2><div class="row">${cells}</div>
<div class="menu">${OPTS.map(([n, inside], i) => `<div><svg viewBox="0 0 24 24">${inside}</svg>${i + 1}. Demo Things</div>`).join('')}</div>`;
writeFileSync(join(out, 'icons-3.html'), html);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1060, height: 600 }, deviceScaleFactor: 2 });
await page.setContent(html);
await page.screenshot({ path: join(out, 'icons-3.png'), fullPage: true });
await browser.close();
console.log('icons-3 done');
