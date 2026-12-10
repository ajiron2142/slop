// Preview only, not part of slop: screenshots of slop in one theme, in a real Chromium, before the theme
// goes into main. Delete preview/ before merging.
//   node preview/shots.mjs bevel      (writes shots/*.png; .github/workflows/shots.yml uploads them)
// Two kinds of picture: the real app at desktop and phone sizes, and every screen of preview/gallery.html.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { startSite, startMock } from '../tests/servers.mjs';
import { openApp, send } from '../tests/helpers.mjs';

const theme = process.argv[2] || 'bevel';
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const site = await startSite(root);
const mock = await startMock();
const browser = await chromium.launch();
await mkdir(`${root}/shots`, { recursive: true });
const problems = [];

// Checks a real browser can make that a picture can't show reliably: text below the contrast floor, boxes
// that stick out past their frame, and fonts that didn't load. Returns one line per problem.
const lookForProblems = (page, frameSelector) => page.evaluate((frameSel) => {
  const found = new Set();
  const parse = (c) => (c.match(/[\d.]+/g) || []).map(Number);
  const lum = ([r, g, b]) => {
    const f = (v) => {
      const x = v / 255;
      if (x <= 0.03928) return x / 12.92;
      return ((x + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
  const name = (el) => {
    const parts = [];
    for (let n = el; n && parts.length < 3 && n !== document.body; n = n.parentElement) {
      const classes = [...n.classList].filter((c) => !c.startsWith('theme-')).map((c) => `.${c}`).join('');
      parts.unshift(n.tagName.toLowerCase() + classes);
    }
    return parts.join(' > ');
  };
  const backgroundOf = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const c = parse(getComputedStyle(n).backgroundColor);
      if (c.length === 3 || (c.length === 4 && c[3] > 0.5)) return c.slice(0, 3);
    }
    return [255, 255, 255];
  };
  for (const el of document.querySelectorAll('body *')) {
    const box = el.getBoundingClientRect();
    if (!box.width || !box.height) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || Number(st.opacity) === 0) continue;
    const ownText = [...el.childNodes].some((t) => t.nodeType === 3 && t.textContent.trim());
    if (ownText && !el.closest('pre, svg, [disabled], .flow-dim')) {
      const r = ratio(parse(st.color).slice(0, 3), backgroundOf(el));
      const size = parseFloat(st.fontSize);
      let floor = 4.5;
      if (size >= 24 || (size >= 18.66 && Number(st.fontWeight) >= 700)) floor = 3;
      if (r < floor) found.add(`contrast ${r.toFixed(2)}: ${name(el)} "${el.textContent.trim().slice(0, 30)}"`);
    }
    const frame = el.closest(frameSel);
    let right = window.innerWidth;
    if (frame) right = frame.getBoundingClientRect().right;
    if (box.right > right + 1 && !el.closest('pre, .act-box, textarea')) {
      found.add(`sticks out ${Math.round(box.right - right)}px: ${name(el)}`);
    }
  }
  for (const font of ['12px "Archivo"', 'bold 12px "Archivo"', '12px "Departure Mono"']) {
    if (!document.fonts.check(font)) found.add(`font not loaded: ${font}`);
  }
  return [...found];
}, frameSelector);

const SIZES = [
  { name: 'desktop-1920', viewport: { width: 1920, height: 1080 } },
  { name: 'desktop-1440', viewport: { width: 1440, height: 900 } },
  { name: 'phone-390', viewport: { width: 390, height: 844 }, phone: true },
];

// ---- the real app ----
for (const size of SIZES) {
  // The theme is saved where boot.js reads it before the first paint.
  const init = `localStorage.setItem('chat-boot', JSON.stringify({ theme: ${JSON.stringify(theme)} }))`;
  const { page, context, errors } = await openApp(
    { browser, site: site.url, mock },
    { viewport: size.viewport, phone: size.phone, init },
  );
  await page.evaluate(async (id) => (await import('./app/theme.js')).applyTheme(id), theme);
  await page.evaluate(() => document.fonts.ready);
  const shot = (what) => page.screenshot({ path: `${root}/shots/app-${size.name}-${what}.png` });
  // Each step is tried on its own, so one that fails still leaves the other pictures.
  const step = async (what, act) => {
    try {
      await act();
      await page.waitForTimeout(250);
      await shot(what);
      problems.push(...(await lookForProblems(page, '.app')).map((p) => `${size.name} ${what}: ${p}`));
    } catch (e) {
      problems.push(`${size.name} ${what}: ${e.message.split('\n')[0]}`);
    }
    await page.keyboard.press('Escape');
    await page.waitForTimeout(100);
  };
  await step('1-empty', async () => {});
  await step('2-chat', () => send(page, 'Why is OpenShift still running the old build after I merged to main?'));
  await step('3-model-picker', () => page.click('#model-picker .model'));
  await step('4-usage', () => page.evaluate(() => document.querySelector('.meter').click()));
  await step('5-plus-menu', () => page.evaluate(() => document.querySelector('.composer .attach').click()));
  await step('6-sidebar', async () => {
    if (size.phone) await page.click('.menu-btn');
  });
  await step('7-settings', () => page.evaluate(() => document.getElementById('settings-btn').click()));
  // A long chat title and model name, in this theme and in Default, to tell a theme problem from a base one.
  for (const id of [theme, '']) {
    await page.evaluate(async (t) => {
      (await import('./app/theme.js')).applyTheme(t);
      document.querySelector('.chat-title').textContent = 'Why is route-service stuck in CrashLoopBackOff on staging';
      document.querySelector('#model-picker .model').textContent = 'bedrock-claude-opus-4-1-20250805';
    }, id);
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${root}/shots/app-${size.name}-8-long-names-${id || 'default'}.png` });
    const found = await lookForProblems(page, '.app');
    problems.push(...found.map((p) => `${size.name} long names, ${id || 'default'}: ${p}`));
  }
  problems.push(...errors.map((e) => `${size.name} page error: ${e}`));
  await context.close();
}

// ---- every screen, from the gallery ----
for (const size of [SIZES[1], SIZES[2]]) {
  const context = await browser.newContext({ viewport: size.viewport, isMobile: Boolean(size.phone) });
  const page = await context.newPage();
  page.on('pageerror', (e) => problems.push(`gallery ${size.name}: ${e.message}`));
  await page.goto(`${site.url}/preview/gallery.html`);
  await page.evaluate(() => document.fonts.ready);
  problems.push(...(await lookForProblems(page, '.piece')).map((p) => `gallery ${size.name}: ${p}`));
  const frames = await page.$$('.frame');
  for (const [i, frame] of frames.entries()) {
    const name = await frame.$eval('h2', (h) => h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    await frame.screenshot({ path: `${root}/shots/gallery-${size.name}-${String(i).padStart(2, '0')}-${name}.png` });
  }
  await context.close();
}

console.log([...new Set(problems)].join('\n') || 'No problems.');
await browser.close();
site.close();
mock.close();
process.exit(0);
