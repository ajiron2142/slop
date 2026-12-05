// g5-preview branch only: pictures of bold text in Linen and Bauhaus, before and after.
import { openApp, send } from '../helpers.mjs';

const SAMPLE = '<h3>Release plan</h3><p>Plain words, then <strong>these words are bold</strong>, then plain again.</p>' +
  '<ul><li><strong>Branch:</strong> release/2.4</li><li><strong>Tests:</strong> 549 passed</li></ul>';

export default async function ({ browser, site, mock, check }) {
  if (!process.env.PREVIEW) return;
  const { page: p, context } = await openApp({ browser, site, mock });
  for (const theme of ['linen', 'bauhaus']) {
    await p.evaluate(async (theme) => {
      const store = await import('./app/storage.js');
      await store.saveSettings({ ...(await store.loadSettings()), theme });
    }, theme);
    await p.reload();
    await p.waitForSelector('#model-picker .model:not([disabled])');
    await send(p, 'echo hi');
    await p.evaluate((html) => { document.querySelector('.msg.assistant:last-of-type .body').innerHTML = html; }, SAMPLE);
    await p.evaluate(() => document.fonts.ready);
    await p.waitForTimeout(300);
    await p.locator('.msg.assistant:last-of-type').screenshot({ path: `preview/${process.env.PREVIEW}-bold-${theme}.png` });
    check(`pictured ${theme}`, true);
  }
  await context.close();
}
