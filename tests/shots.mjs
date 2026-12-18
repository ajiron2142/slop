// Temporary: screenshots of Consult in Default and Highlight, desktop and phone, for review. Not part of slop.
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { startSite, startMock } from './servers.mjs';
import { openApp, send, until } from './helpers.mjs';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const site = await startSite(root);
const mock = await startMock();
const browser = await chromium.launch();
mkdirSync('shots', { recursive: true });

for (const theme of ['Default', 'Highlight']) {
  for (const [kind, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
    const { page: p, context } = await openApp({ browser, site: site.url, mock }, { viewport, phone: kind === 'phone' });
    await p.click('#settings-btn');
    await p.click('#theme-picker .model');
    await p.keyboard.type(theme);
    await p.keyboard.press('Enter');
    await p.click('#close-settings');
    await send(p, 'echo main question');
    await p.click('#attach-btn');
    await p.click('#attach-menu [data-action="consult"]');
    await p.screenshot({ path: `shots/${theme}-${kind}-1-menu.png` });
    await p.click('#attach-btn');
    await p.click('#tray .consult-picker .model');
    await p.keyboard.type('llama');
    await p.keyboard.press('Enter');
    await p.screenshot({ path: `shots/${theme}-${kind}-2-chip.png` });
    await p.click('#tray .consult-open');
    await p.screenshot({ path: `shots/${theme}-${kind}-3-open.png` });
    await p.fill('.consult-input', 'echo is this right?');
    await p.press('.consult-input', 'Enter');
    await until(() => p.isVisible('.consult-copy'), 10000);
    await p.fill('.consult-input', 'and explain it with code');
    await p.press('.consult-input', 'Enter');
    await until(() => p.$eval('.consult-ask', (b) => b.textContent === 'Ask'), 15000);
    await p.fill('.consult-input', 'busyforever one more');
    await p.press('.consult-input', 'Enter');
    await until(() => p.isVisible('.consult-error'), 15000);
    await p.$eval('.consult-log', (n) => { n.scrollTop = 0; });
    await p.screenshot({ path: `shots/${theme}-${kind}-4-answers-top.png` });
    await p.$eval('.consult-log', (n) => { n.scrollTop = n.scrollHeight; });
    await p.screenshot({ path: `shots/${theme}-${kind}-5-answers-end.png` });
    await context.close();
  }
}
await browser.close();
site.close();
mock.close();
