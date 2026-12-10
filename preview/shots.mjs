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
  const frames = await page.$$('.frame');
  for (const [i, frame] of frames.entries()) {
    const name = await frame.$eval('h2', (h) => h.textContent.toLowerCase().replace(/[^a-z0-9]+/g, '-'));
    await frame.screenshot({ path: `${root}/shots/gallery-${size.name}-${String(i).padStart(2, '0')}-${name}.png` });
  }
  await context.close();
}

console.log(problems.join('\n') || 'No problems.');
await browser.close();
site.close();
mock.close();
process.exit(0);
