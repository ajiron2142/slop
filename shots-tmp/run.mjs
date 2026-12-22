import { chromium } from 'playwright';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { startSite, startMock } from '../tests/servers.mjs';
import { openApp, send, idle } from '../tests/helpers.mjs';

const OUT = 'shots-tmp/out';
// PART picks one slice, so slices run side by side: "tour:<sizes>", "atour:<sizes>", "audit:<suites>", "shots:<suites>".
const [PART, LIST = ''] = (process.env.PART ?? '').split(':'); const NAMES = LIST.split(',');
rmSync(OUT, { recursive: true, force: true }); mkdirSync(`${OUT}/tour`, { recursive: true }); mkdirSync(`${OUT}/auto`, { recursive: true });
// ---- the audited copy of the app ----
const SITE = '/tmp/hl-site'; rmSync(SITE, { recursive: true, force: true }); mkdirSync(SITE);
for (const d of ['app', 'styles', 'fonts', 'vendor', 'index.html']) cpSync(d, join(SITE, d), { recursive: true });
const plain = join('/tmp/hl-plain'); rmSync(plain, { recursive: true, force: true }); cpSync(SITE, plain, { recursive: true });
const pseudo = (t) => t.replace(/:focus-visible/g, ':is(:focus-visible,.zv)').replace(/:focus(?!-)/g, ':is(:focus,.zf)').replace(/(?<!is\():hover/g, ':is(:hover,.zh)').replace(/:active(?![\w-])/g, ':is(:active,.za)');
cpSync('shots-tmp/old.css', join(SITE, 'styles/themes/old.css'));
(function walk(d) { for (const f of readdirSync(d, { withFileTypes: true })) { const p = join(d, f.name); if (f.isDirectory()) walk(p); else if (p.endsWith('.css') && !p.includes('fonts')) writeFileSync(p, pseudo(readFileSync(p, 'utf8'))); } }(SITE));
const force = (root) => { const f = join(root, 'app/theme.js'); writeFileSync(f, readFileSync(f, 'utf8').replace('export function applyTheme(id) {', "export function applyTheme(id) {\n  if (!id) id = 'highlight';")); };
force(SITE); force(plain);
const ix = join(SITE, 'index.html'); writeFileSync(ix, readFileSync(ix, 'utf8').replace(/(<link[^>]*data-theme="highlight"[^>]*>)/, '$1\n  <link rel="stylesheet" href="styles/themes/old.css" data-old>'));
const css = readFileSync(join(SITE, 'styles/themes/highlight.css'), 'utf8');

const browser = await chromium.launch();
const mock = await startMock();
const auditSite = await startSite(SITE); const plainSite = await startSite(plain);
const live = new Set(); const match = new Set(); const bad = new Set(); const diffs = new Map(); let count = 0;
const auditJs = readFileSync('shots-tmp/audit.js', 'utf8'); const lookJs = readFileSync('shots-tmp/look.js', 'utf8').replace(/^\/\/.*\n/, '');
const issues = new Map(); let where = '';
const log = [];
async function look(page, label) {
  try { for (const i of await page.evaluate(`(${lookJs.trim().replace(/;$/, '')})()`)) { const k = i; if (!issues.has(k)) issues.set(k, label); } } catch (e) { log.push(`look ${label}: ${e.message.split('\n')[0]}`); }
}

async function setupAudit(ctx) {
  await ctx.exposeBinding('__audit', (_, d) => {
    if (d.kind === 'live') live.add(d.id); if (d.kind === 'match') match.add(d.s); if (d.kind === 'bad') bad.add(d.text); if (d.kind === 'count') count += d.n;
    if (d.kind === 'diff') for (const x of d.diffs) { const k = `${x.el} [${x.v}] ${x.shown ? '' : '(not shown)'}`; if (!diffs.has(k)) diffs.set(k, { n: x.n, d: x.d, where, w: x.w }); }
  });
  await ctx.exposeBinding('__known', () => ({ live: [...live], match: [...match], css }));
  await ctx.addInitScript(auditJs);
}
const wrap = (hook) => new Proxy(browser, { get(t, k) { if (k !== 'newContext') { const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } return async (o) => { const ctx = await t.newContext(o); return hook(ctx, o); }; } });

// ---- the tour: main screens at each size ----
const RICH = `Here is what I found in **route-service**. The pod restarts because \`READ_TIMEOUT_MS\` is lower than the probe's own limit, and [the docs](https://example.com) say so too.

## What to change

1. Raise \`timeoutSeconds\` in \`deploy/deployment.yaml\`
2. Restart the rollout:
   - one pod at a time
   - watch the *events*

### A smaller heading

> A quoted line from the runbook, long enough that it has to wrap on a phone and still look like a quote.

| Setting | Now | Should be | Notes |
|---|---|---|---|
| timeoutSeconds | 1 | 5 | the probe gives up too early |
| \`failureThreshold\` | 3 | 3 | fine as it is |

\`\`\`yaml
livenessProbe:
  httpGet:
    path: /healthz   # the slow one
    port: 8080
  timeoutSeconds: 5
  enabled: true
\`\`\`

---

\`\`\`csharp
public async Task<Route> GetRoute(int id) {
    // a deliberately long line, so the block has to scroll sideways instead of making the page wider than the window
    return await _db.Routes.FirstOrDefaultAsync(r => r.Id == id) ?? throw new KeyNotFoundException("no route " + id);
}
\`\`\`

\`\`\`diff
- timeout: 30s
+ timeout: 60s
\`\`\`

That should do it.`;
const picker = `async () => { const root = await navigator.storage.getDirectory(); const dir = await root.getDirectoryHandle('route-service', { create: true }); const w = await (await dir.getFileHandle('README.md', { create: true })).createWritable(); await w.write('# Proj'); await w.close(); return dir; }`;
const SIZES = { desktop: [1440, 900], half: [960, 900], 'at-761': [761, 900], 'at-760': [760, 900], narrow: [640, 900], phone: [390, 844] };
async function tour(name, audit, reduced) {
  const [width, height] = SIZES[name]; const phone = name === 'phone';
  const shot = async (page, label) => { if (audit) { await page.waitForTimeout(150); await page.evaluate(() => window.__auditNow?.()).catch(() => {}); return; } await page.waitForTimeout(260); await page.screenshot({ path: `${OUT}/tour/${name}-${label}.jpg`, type: 'jpeg', quality: 72 }); await look(page, `${name} ${label}`); };
  let src = browser; if (audit) src = wrap(async (ctx) => { await setupAudit(ctx); return ctx; });
  where = `tour ${name}`;
  const { page: p, context } = await openApp({ browser: src, site: (audit ? auditSite : plainSite).url, mock }, { viewport: { width, height }, phone, connect: false, init: `window.showDirectoryPicker = ${picker};` });
  p.setDefaultTimeout(5000);
  if (reduced) await p.emulateMedia({ reducedMotion: 'reduce' });
  const step = async (label, fn) => { try { await fn(); await shot(p, label); } catch (e) { log.push(`${name} ${label}: ${e.message.split('\n')[0]}`); } };
  const narrow = width <= 760;
  const side = async (open) => { if (narrow && open !== await p.evaluate(() => document.getElementById('app').classList.contains('sidebar-open'))) { if (open) await p.click('#menu-btn'); else await p.click('#collapse-btn'); await p.waitForTimeout(250); } };
  await step('01-settings-first', async () => {});
  await step('02-settings-connected', async () => { await p.fill('#set-base-url', mock.url); await p.fill('#set-api-key', 'sk-test'); await p.locator('#set-api-key').blur(); await p.waitForSelector('#model-picker .model:not([disabled])'); });
  await step('03-settings-mid', async () => { await p.click('#set-stats'); await p.$$eval('#settings details', (d) => d.forEach((x) => { x.open = true; })); await p.$eval('#settings', (d) => { d.scrollTop = 420; }); });
  await step('04-settings-end', async () => { await p.$eval('#settings', (d) => { d.scrollTop = d.scrollHeight; }); });
  await step('05-theme-picker', async () => { await p.$$eval('#settings details:not(#own-server)', (d) => d.forEach((x) => { x.open = false; })); await p.click('#theme-picker .model'); });
  await step('06-empty', async () => { await p.keyboard.press('Escape'); if (await p.isVisible('#close-settings')) await p.click('#close-settings'); });
  await p.evaluate(async (rich) => { const s = await import('./app/storage.js'); const t = Date.now(); for (let i = 0; i < 6; i++) await s.saveChat({ id: 'c' + i, title: ['Why is route-service restarting', 'Helm values for non-prod', 'A very long chat name that will not fit in the panel at all', 'SQL index question', 'Argo sync order', 'C# null checks'][i], created: t - i * 1e6, updated: t - i * 1e6, titled: true, model: 'claude-haiku' }, [{ role: 'user', content: 'Why does **route-service** keep restarting? The log says `READ_TIMEOUT_MS`.', ts: t }, { role: 'assistant', content: rich, ts: t }]); }, RICH);
  await p.reload(); await p.waitForSelector('#model-picker .model:not([disabled])'); await p.waitForTimeout(300);
  await step('07-side-open', async () => { await side(true); });
  await step('08-chat-top', async () => { await p.click('#chat-list li:first-child .chat-open'); await p.waitForSelector('.msg.assistant .body table'); await p.waitForTimeout(400); await p.$eval('#messages', (m) => { m.scrollTop = 0; }); });
  await step('09-chat-mid', async () => { await p.$eval('#messages', (m) => { m.scrollTop = 620; }); });
  await step('10-chat-end', async () => { await p.$eval('#messages', (m) => { m.scrollTop = m.scrollHeight; }); });
  await step('11-side-again', async () => { await side(true); });
  await step('12-side-shut', async () => { if (narrow) await side(false); else await p.click('#collapse-btn'); });
  if (!narrow) await p.click('#collapse-btn');
  await step('13-model-menu', async () => { await p.click('#model-picker .model'); });
  await step('14-model-search', async () => { await p.keyboard.type('haiku'); });
  await step('15-meter', async () => { await p.keyboard.press('Enter'); await p.click('#chat-list li:first-child .chat-open', { timeout: 1500 }).catch(() => {}); await p.waitForTimeout(500); await send(p, 'a real question'); await p.click('#meter-btn'); });
  await step('16-stats', async () => { await p.click('.msg.assistant:last-of-type .stats-btn'); await p.$eval('#messages', (m) => { m.scrollTop = m.scrollHeight; }); });
  await step('17-plus-menu', async () => { await p.click('#attach-btn'); });
  await step('18-chips', async () => { await p.click('#attach-menu [data-action="folder"]'); await p.waitForSelector('.tray-chip.folder'); await p.setInputFiles('#file-input', [{ name: 'notes-on-the-restart.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') }, { name: 'screen.png', mimeType: 'image/png', buffer: await p.screenshot({ clip: { x: 0, y: 0, width: 320, height: 200 } }) }]); await p.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', Array.from({ length: 700 }, (_, i) => i === 600 ? 'ERROR line' : 'line ' + i).join('\n')); document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }); await p.waitForSelector('.tray-chip.paste'); });
  await step('19-typed', async () => { await p.fill('#input', 'flow: look around, this is a longer message\nwith a second line\nand a third'); });
  await step('20-running', async () => { await p.fill('#input', 'flow: look around'); await p.press('#input', 'Enter'); await p.waitForFunction(() => document.querySelectorAll('.msg.assistant:last-of-type .act-step').length >= 3); await p.click('.msg.assistant:last-of-type .act-head'); });
  await step('21-tree', async () => { await idle(p); await p.waitForTimeout(300); await p.click('.msg.assistant:last-of-type .act-step >> nth=1'); await p.$eval('#messages', (m) => { m.scrollTop = m.scrollHeight; }); });
  await step('22-think', async () => { await p.click('.msg.assistant:last-of-type .act-step >> nth=0'); });
  await step('23-image', async () => { await p.click('.msg.user .file-thumb'); });
  await step('24-edit', async () => { await p.keyboard.press('Escape'); await p.waitForTimeout(100); const u = p.locator('.msg.user').last(); await u.hover(); await u.locator('.edit-btn').click(); });
  await step('25-patch', async () => { await p.locator('.edit-buttons .btn').first().click(); await send(p, 'patch: show me'); await p.click('.patch-row >> nth=1'); await p.$eval('#messages', (m) => { m.scrollTop = m.scrollHeight; }); });
  await step('26-error', async () => { await send(p, 'pastefail: broken'); await p.$eval('#messages', (m) => { m.scrollTop = m.scrollHeight; }); });
  await step('27-busy', async () => { await p.fill('#input', 'busyforever hello'); await p.press('#input', 'Enter'); await p.waitForTimeout(500); });
  await step('28-drop', async () => { await idle(p).catch(() => {}); await p.evaluate(() => { document.getElementById('drop').hidden = false; }); });
  await p.evaluate(() => { document.getElementById('drop').hidden = true; });
  // States that pass too fast, or need another setup: running calls, a renamed file, a changed default, a refused key.
  await step('29-states', async () => { await p.evaluate(() => {
    const SVG = '<svg viewBox="0 0 10 10"><circle class="flow-track" cx="5" cy="5" r="4"/><circle class="flow-fill" cx="5" cy="5" r="4"/></svg>';
    const box = document.querySelector('.flow-kids .flow-box'); box.className = 'flow-box on'; const mk = box.querySelector('.flow-mk'); mk.className = 'flow-mk run'; mk.innerHTML = SVG;
    const other = document.querySelectorAll('.flow-kids .flow-box')[1]; if (other) other.className = 'flow-box stopped'; document.querySelector('.flow-wires path')?.setAttribute('class', 'on');
    document.querySelectorAll('.flow-dim').forEach((x) => x.classList.remove('flow-dim'));
    const tag = document.querySelector('.patch-tag.deleted'); if (tag) { tag.className = 'patch-tag renamed'; tag.textContent = 'renamed'; }
    box.scrollIntoView({ block: 'center' });
  }); });
  await step('30-settings-states', async () => { await side(true); await p.click('#settings-btn'); await p.evaluate(() => { const s = document.getElementById('settings-status'); s.className = 'settings-status bad'; s.textContent = 'LiteLLM turned the key down: token expired'; const n = document.createElement('span'); n.className = 'default-note'; n.innerHTML = '<button type="button" class="default-reset">Reset to default</button>'; document.querySelector('#set-base-url').after(n); }); });
  await p.click('#close-settings').catch(() => {}); await side(false);
  // Hover and keyboard focus.
  if (!phone) {
    for (const [l, s] of [['copy', '.reply-btn'], ['gear', '#settings-btn'], ['panel', '#collapse-btn'], ['new', '#new-chat'], ['row', '#chat-list li:nth-child(3)'], ['meter', '#meter-btn'], ['send', '#send-btn'], ['model', '#model-picker .model']]) await step(`40-hover-${l}`, async () => { if (/collapse|new-chat|chat-list|settings/.test(s)) await side(true); else await side(false); await p.locator(s).last().hover({ timeout: 1500 }); });
    await p.mouse.move(700, 500);
    for (const [l, s] of [['panel', '#collapse-btn'], ['menu', '#menu-btn'], ['new', '#new-chat'], ['chat', '#chat-list li .chat-open'], ['gear', '#settings-btn'], ['model', '#model-picker .model'], ['meter', '#meter-btn'], ['send', '#send-btn'], ['copy', '.reply-btn'], ['patch', '.patch-row']]) await step(`41-focus-${l}`, async () => { if (/collapse|new-chat|chat-list|settings/.test(s)) await side(true); else await side(false); await p.keyboard.press('Tab'); await p.locator(s).last().focus({ timeout: 1500 }); });
  }
  await context.close();
}
// ---- the panel icon: one, at every width, open and shut, by mouse and by keyboard ----
async function icon() {
  const { page: p, context } = await openApp({ browser, site: plainSite.url, mock }, { viewport: { width: 1440, height: 900 } });
  const lines = [];
  const state = () => p.evaluate(() => { const one = (id) => { const b = document.getElementById(id), r = b.getBoundingClientRect(); const x = r.left + r.width / 2, y = r.top + r.height / 2; const top = document.elementFromPoint(x, y); const seen = r.width > 0 && x > 0 && (top === b || b.contains(top)); const cs = getComputedStyle(b, '::before'); return { seen, lines: seen && getComputedStyle(b.querySelector('.icon')).display !== 'none', drawn: seen && cs.content !== 'none' && (cs.maskImage || cs.webkitMaskImage).includes('rect'), at: seen ? `${Math.round(x)},${Math.round(y)}` : '-' }; }; const c = one('collapse-btn'), m = one('menu-btn'); return { icons: [c, m].filter((x) => x.drawn).length, slopLines: c.lines || m.lines, which: c.seen ? 'panel ' + c.at : m.seen ? 'header ' + m.at : 'none', app: document.getElementById('app').className, side: Math.round(document.querySelector('.sidebar').getBoundingClientRect().right), chatTop: Math.round(document.getElementById('chat').getBoundingClientRect().top) }; });
  const W = [1440, 1100, 960, 900, 800, 762, 761, 760, 759, 720, 640, 520, 390, 320];
  const note = async (l) => { await p.waitForTimeout(330); lines.push(l.padEnd(44) + JSON.stringify(await state())); };
  for (const start of ['open', 'shut']) {
    await p.setViewportSize({ width: 1440, height: 900 }); await p.waitForTimeout(250);
    if ((await p.evaluate(() => document.getElementById('app').classList.contains('collapsed'))) !== (start === 'shut')) await p.click('#collapse-btn');
    for (const w of [...W, ...[...W].reverse()]) { await p.setViewportSize({ width: w, height: 900 }); await note(`resizing, panel left ${start}, ${w}`); }
    for (const w of [760, 720, 390]) { await p.setViewportSize({ width: w, height: 900 }); await p.waitForTimeout(250); await p.focus('#menu-btn'); await p.keyboard.press('Enter'); await note(`${w} opened with Enter (left ${start})`); if (start === 'open') await p.screenshot({ path: `${OUT}/tour/icon-${w}-open.jpg`, type: 'jpeg', quality: 80 }); await p.setViewportSize({ width: 1000, height: 900 }); await note(`  then widened to 1000`); await p.setViewportSize({ width: w, height: 900 }); await note(`  and back to ${w}`); await p.focus('#collapse-btn'); await p.keyboard.press('Space'); await note(`${w} shut with Space`); if (start === 'open') await p.screenshot({ path: `${OUT}/tour/icon-${w}-shut.jpg`, type: 'jpeg', quality: 80 }); }
  }
  writeFileSync(`${OUT}/icon.txt`, lines.join('\n') + '\n'); await context.close();
}
// ---- themes: Highlight leaves nothing behind ----
async function switching() {
  const { page: p, context } = await openApp({ browser, site: plainSite.url, mock }, {}); await send(p, 'hello');
  const out = await p.evaluate(async () => {
    const T = await import('./app/theme.js'); const wait = () => new Promise((r) => setTimeout(r, 400));
    const snap = () => [...document.querySelectorAll('body *')].map((e) => ['', '::before', '::after'].map((q) => { const cs = getComputedStyle(e, q || null); return [...cs].map((k) => cs.getPropertyValue(k)).join('|'); }).join('~'));
    const res = []; const others = T.listThemes().map((t) => t.id).filter((x) => x && x !== 'highlight'); const first = {};
    for (const t of others) { T.applyTheme(t); await wait(); first[t] = snap(); }
    for (const t of others) { T.applyTheme('highlight'); await wait(); T.applyTheme(t); await wait(); const s = snap(); res.push(`${t}: ${s.filter((x, i) => x !== first[t][i]).length} of ${s.length} elements differ after Highlight`); }
    return res;
  });
  writeFileSync(`${OUT}/switching.txt`, out.join('\n') + '\n'); await context.close();
}
const t0 = Date.now(); const time = (l) => console.log(l, Math.round((Date.now() - t0) / 1000) + 's');
if (PART === 'icon') { await icon(); await switching(); }
if (PART === 'tour') for (const n of NAMES) await tour(n, false);
if (PART === 'atour') for (const n of NAMES) await tour(n.replace('*', ''), true, n.endsWith('*'));
time('tours');
// ---- the suites, audited, then pictured at three sizes ----
for (const mode of ['audit', 'shots'].filter((m) => m === PART)) for (const s of NAMES) {
  where = s; const suite = (await import(`../tests/suites/${s}.mjs`)).default; let n = 0; const seen = new Set();
  const src = wrap(async (ctx) => {
    if (mode === 'audit') { await setupAudit(ctx); return ctx; }
    const make = ctx.newPage.bind(ctx);
    ctx.newPage = async () => {
      const p = await make();
      const after = async () => {
        if (n > 40 || p.isClosed()) return;
        try {
          const key = await p.evaluate(() => [...document.querySelectorAll('.themed, .themed *, dialog, dialog *')].filter((e) => e.getClientRects().length).map((e) => e.tagName + e.id + '.' + e.className + (e.getAttribute('aria-expanded') || '')).filter((x, i, a) => a.indexOf(x) === i).sort().join('\n'));
          const fresh = key.split('\n').filter((k) => !seen.has(k)); if (fresh.length < 2) return; key.split('\n').forEach((k) => seen.add(k)); n++;
          const was = p.viewportSize(); const id = `${s}-${String(n).padStart(2, '0')}`;
          const pop = await p.evaluate(() => [...document.querySelectorAll('.picker-pop, .attach-menu, .gitlab-picker.branches')].some((e) => e.getClientRects().length)); let sizes = [[1280, 800, 'd'], [720, 800, 'h'], [390, 844, 'p']]; if (pop) sizes = [[was.width, was.height, 'x']];
          for (const [w, h, l] of sizes) { if (!pop) await p.setViewportSize({ width: w, height: h }); await p.waitForTimeout(280); await p.screenshot({ path: `${OUT}/auto/${id}-${l}.jpg`, type: 'jpeg', quality: 60 }); await look(p, id + '-' + l); }
          if (!pop) { await p.setViewportSize(was); await p.waitForTimeout(250); }
        } catch (e) { log.push(`auto ${s}: ${e.message.split('\n')[0]}`); }
      };
      for (const k of ['click', 'press', 'waitForSelector', 'waitForFunction']) { const o = p[k].bind(p); p[k] = async (...a) => { const r = await o(...a); await after(); return r; }; }
      return p;
    };
    return ctx;
  });
  let site = plainSite.url; if (mode === 'audit') site = auditSite.url;
  let failed = 0, total = 0;
  try { await Promise.race([suite({ browser: src, site, mock, check: (_, ok) => { total++; if (!ok) failed++; } }), new Promise((_, no) => setTimeout(() => no(new Error('took over 100 s')), 100000))]); } catch (e) { log.push(`${mode} ${s} stopped: ${e.message.split('\n')[0]}`); }
  for (const c of browser.contexts()) await c.close().catch(() => {});
  time(`${mode} ${s}: ${total - failed}/${total}, ${n} pictures`);
}
// ---- kept for merge.mjs ----
writeFileSync(`${OUT}/part.json`, JSON.stringify({ part: process.env.PART, css, live: [...live], match: [...match], diffs: [...diffs], issues: [...issues], log: [...log, ...bad], count }));
console.log(`${count} compared, ${diffs.size} differ, ${issues.size} issues`); console.log([...log, ...bad].join('\n'));
process.exit(0);
