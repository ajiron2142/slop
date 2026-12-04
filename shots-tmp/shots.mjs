// Temporary: screenshots of the MCP connector (with Microsoft 365 alongside) and an icon sheet. Not part of slop.
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { startSite, startMock, fakeMicrosoft } from '../tests/servers.mjs';
import { openApp, send, idle } from '../tests/helpers.mjs';
import { startMcp } from '../tests/suites/mcp.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const root = dirname(here);
const site = await startSite(root);
const mock = await startMock();
const browser = await chromium.launch();

async function run(tag, opts) {
  const mcp = await startMcp();
  const { page: p, context } = await openApp({ browser, site: site.url, mock }, opts);
  const ms = await fakeMicrosoft(context);
  const shot = (name, o = {}) => p.screenshot({ path: join(out, `${tag}-${name}.png`), ...o });
  const openSettings = async () => {
    if (await p.$('#settings[open]')) return;
    if (await p.isVisible('.menu-btn')) { await p.click('.menu-btn'); await p.waitForTimeout(400); }
    await p.click('#settings-btn');
    await p.waitForSelector('#settings[open]');
  };
  await openSettings();
  // Microsoft 365 connected, so both show.
  await p.fill('#m365-tenant', 'contoso.onmicrosoft.com');
  await p.fill('#m365-client-id', '1b2c3d4e-0000-4a5b-8c9d-0123456789ab');
  await p.click('#m365-settings button:text-is("Connect Microsoft 365")');
  await p.waitForFunction(() => document.querySelector('#m365-settings')?.textContent.includes('Connected as'));
  await p.waitForTimeout(500);
  await openSettings();
  // MCP: one that fails, then one that connects.
  await p.fill('#mcp-url', `${mcp.url}/nocors/mcp`);
  await p.click('#mcp-settings button:text-is("Connect server")');
  await p.waitForFunction(() => document.querySelector('#mcp-settings .mcp-note')?.textContent.startsWith("Couldn't"));
  await p.locator('#mcp-settings').scrollIntoViewIfNeeded();
  await shot('1-settings-cant-reach');
  await p.fill('#mcp-url', `${mcp.url}/mcp`);
  await p.fill('#mcp-token', 'tok-1');
  await p.click('#mcp-settings button:text-is("Connect server")');
  await p.waitForSelector('#mcp-settings .mcp-server');
  await p.locator('#mcp-settings').scrollIntoViewIfNeeded();
  await shot('2-settings-connected');
  await p.locator('#mcp-settings').screenshot({ path: join(out, `${tag}-2b-settings-mcp-part.png`) });
  await p.click('#close-settings');
  if (await p.evaluate(() => document.getElementById('app').classList.contains('sidebar-open'))) { await p.click('.menu-btn').catch(() => p.keyboard.press('Escape')); await p.waitForTimeout(400); }
  // The + menu with both switches; MCP turned on.
  await p.click('#attach-btn');
  await p.click('#attach-menu [data-action="m365"]');
  await p.click('#attach-menu [data-action="mcp"]');
  await p.waitForTimeout(300);
  await shot('3-plus-menu');
  await p.keyboard.press('Escape');
  // A tool call in a chat (the test model calls the tool and repeats what came back).
  await send(p, 'rogue mcp1_get_status {"id":"pump-7"}');
  await idle(p);
  await p.waitForTimeout(300);
  await shot('4-chat-tool-call');
  await p.click('.msg.assistant:last-of-type >> text=/^1 step/').catch((e) => console.log('steps:', e.message.split('\n')[0]));
  await p.waitForTimeout(300);
  await shot('5-chat-steps-open');
  await context.close();
  mcp.close();
}

await run('desktop', { viewport: { width: 1280, height: 800 } });
await run('phone', { viewport: { width: 390, height: 844 }, phone: true });

// The icon sheet.
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true">${extra}${d.startsWith('<') ? d : `<path d="${d}"/>`}</svg>`;
const NOW = [
  ['Attach files', 'M7 3h7l5 5v13H7zM14 3v5h5'],
  ['Folder', 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  ['GitLab', 'M12 21l-9-7 3-10 3 7h6l3-7 3 10z'],
  ['Microsoft 365', 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  ['MCP server', 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4'],
  ['Sandbox', 'M5 9h14v11H5zM4 6h16v3H4zM10 13h4'],
  ['Git branch', '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10M18 9c0 5-6 4-11.2 8.2"/>'],
];
const MCP = [
  ['Plug (now)', 'M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4'],
  ['Puzzle piece', 'M6 6h4V5a2 2 0 0 1 4 0v1h4v4h-1a2 2 0 0 0 0 4h1v4h-4v-1a2 2 0 0 0-4 0v1H6v-4h1a2 2 0 0 0 0-4H6z'],
  ['Server', 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01'],
  ['Hub', '<circle cx="12" cy="12" r="2.5"/><circle cx="5" cy="5" r="2"/><circle cx="19" cy="5" r="2"/><circle cx="12" cy="20" r="2"/><path d="M6.5 6.5l3.6 3.6M17.5 6.5l-3.6 3.6M12 14.5V18"/>'],
  ['Chain link', 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  ['Two-way arrows', 'M4 9h15l-3-3M20 15H5l3 3'],
  ['Box', 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9'],
];
const M365 = [
  ['Four squares (now)', 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z'],
  ['Rounded squares', '<rect x="4" y="4" width="7" height="7" rx="1.8"/><rect x="13" y="4" width="7" height="7" rx="1.8"/><rect x="4" y="13" width="7" height="7" rx="1.8"/><rect x="13" y="13" width="7" height="7" rx="1.8"/>'],
  ['Envelope', 'M3 6h18v12H3zM3 7l9 6 9-6'],
  ['Mail + chat', 'M3 5h12v8H3zM3 5l6 4.5L15 5M13 15h8v5h-3l-2 2v-2h-3z'],
  ['Chat bubble', 'M4 5h16v11H9l-5 4z'],
  ['Inbox tray', 'M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z'],
  ['Office building', 'M5 21V4h10v17M15 9h4v12M3 21h18M9 8h2M9 12h2M9 16h2'],
];
const cells = (list, numbered) => list.map(([name, d], i) => `<div class="cell"><div class="big">${svg(d)}</div><div class="small">${svg(d)}</div><div class="name">${numbered ? `<b>${i + 1}.</b> ` : ''}${name}</div></div>`).join('');
const html = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;padding:28px 32px;font:14px system-ui,sans-serif;color:#222;background:#fff}
h2{font-size:16px;margin:22px 0 10px}h2:first-child{margin-top:0}
.row{display:flex;gap:14px;flex-wrap:wrap}
.cell{width:118px;border:1px solid #e3e3e3;border-radius:10px;padding:12px 8px 10px;text-align:center}
.big svg{width:44px;height:44px}.small{margin-top:6px;color:#666}.small svg{width:20px;height:20px}
svg{fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.big svg{stroke-width:1.6}.name{margin-top:6px;font-size:12.5px;line-height:1.3}
</style><h2>In use now</h2><div class="row">${cells(NOW, false)}</div>
<h2>MCP server options</h2><div class="row">${cells(MCP, true)}</div>
<h2>Microsoft 365 options</h2><div class="row">${cells(M365, true)}</div>`;
writeFileSync(join(out, 'icons.html'), html);
const page = await browser.newPage({ viewport: { width: 1000, height: 600 }, deviceScaleFactor: 2 });
await page.setContent(html);
await page.screenshot({ path: join(out, 'icons.png'), fullPage: true });

await browser.close();
site.close();
mock.close();
console.log('shots done');
