// config.json defaults: a setting it gives fills in until you change it, your own value wins, Reset goes
// back to it, only your own changes are saved (so an edit to config.json reaches everyone who hasn't
// changed that setting), and keys it may not hold, like an API key, are refused with a message.
import { openApp, until } from '../helpers.mjs';

// What this browser has saved as settings, straight from IndexedDB.
const saved = (p) => p.evaluate(() => new Promise((res) => {
  const r = indexedDB.open('keyval-store');
  r.onsuccess = () => { const q = r.result.transaction('keyval').objectStore('keyval').get('settings'); q.onsuccess = () => res(q.result ?? {}); };
}));
const noteText = (p, sel) => p.$eval(sel, (input) => {
  const n = input.parentElement.querySelector('.default-note');
  if (n && !n.hidden) return n.textContent;
  return '';
});

export default async function ({ browser, site, mock, check }) {
  // Without config.json: no notes anywhere.
  {
    const { page: p, context } = await openApp({ browser, site, mock });
    await p.click('#settings-btn');
    check('without config.json no setting has a default note', (await p.$$eval('.settings .default-note', (ns) => ns.every((n) => n.hidden))));
    await context.close();
  }

  let config = { baseUrl: mock.url, systemPrompt: 'Be brief.', theme: 'linen', apiKey: 'sk-leak', colour: 'red' };
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, bypassCSP: true });
  await context.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(config) }));
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));

  await p.goto(site);
  await p.waitForSelector('#settings[open]');
  const status = await p.textContent('#settings-status');
  check('an API key in config.json is refused, and says why', status.includes('"apiKey" isn\'t allowed'));
  check('an unknown key is refused, naming the ones it can set', status.includes('"colour" isn\'t a setting') && status.includes('baseUrl'));
  check('the rest of config.json still applies', (await p.inputValue('#set-base-url')) === mock.url && (await p.inputValue('#set-system')) === 'Be brief.');
  check('the refused API key is never used', (await p.inputValue('#set-api-key')) === '');
  check('a default theme is applied', await p.$eval('#settings', (d) => d.classList.contains('theme-linen')));
  check('a setting at its default says so', (await noteText(p, '#set-base-url')) === 'Default' && (await noteText(p, '#set-system')) === 'Default');

  await p.fill('#set-api-key', 'sk-test');
  await p.fill('#set-system', 'Be long.');
  check('changing it offers Reset to default', (await noteText(p, '#set-system')) === 'Reset to default');
  await p.locator('#set-system').blur();
  await p.waitForSelector('#model-picker .model:not([disabled])');
  let s = await saved(p);
  check('only your own changes are saved, not the defaults', s.systemPrompt === 'Be long.' && s.apiKey === 'sk-test' && !('baseUrl' in s) && !('theme' in s));

  // The deployment changes config.json: settings you didn't change follow it, yours stay.
  config = { ...config, systemPrompt: 'Be kind.', theme: 'bauhaus' };
  await p.reload();
  await p.waitForSelector('#model-picker .model:not([disabled])');
  check('a changed default reaches you when you never changed that setting', await p.$eval('#settings', (d) => d.classList.contains('theme-bauhaus')));
  await p.click('#settings-btn');
  check('your own value wins over a changed default', (await p.inputValue('#set-system')) === 'Be long.' && (await noteText(p, '#set-system')) === 'Reset to default');

  await p.click('#set-system + .default-note .default-reset');
  check('Reset puts the default back and forgets your value', await until(async () => {
    s = await saved(p);
    return (await p.inputValue('#set-system')) === 'Be kind.' && (await noteText(p, '#set-system')) === 'Default' && !('systemPrompt' in s);
  }));

  // Typing the default yourself is the same as never changing it.
  await p.fill('#set-system', 'Be kind.');
  await p.locator('#set-system').blur();
  // Kept: Reset already left nothing saved, so this proves saving does NOT store it again; it has to wait.
  await p.waitForTimeout(200);
  check('a value equal to the default isn\'t kept, so it follows the default', !('systemPrompt' in (await saved(p))));

  // Delete all with Settings open: the form shows the fresh settings, so nothing old is saved back.
  await p.fill('#set-system', 'Be mine.');
  await p.locator('#set-system').blur();
  p.once('dialog', (d) => d.accept());
  await p.click('#delete-all');
  await p.waitForFunction(() => document.getElementById('settings-status').textContent === 'All local data deleted.');
  check('after Delete all the open form shows the defaults again', (await p.inputValue('#set-system')) === 'Be kind.' && (await noteText(p, '#set-system')) === 'Default' && (await p.inputValue('#set-api-key')) === '');

  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.join('\n     '));
  await context.close();

  // With the app's real security policy on (the checks above turn it off to reach the fake LiteLLM over
  // http): served over plain http on your own computer, like python3 -m http.server, config.json still
  // loads and a server on this computer can be reached.
  const strict = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await strict.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ systemPrompt: 'Be local.' }) }));
  const sp = await strict.newPage();
  await sp.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await sp.goto(site);
  await sp.waitForSelector('#settings[open]');
  check('served over http with the real security policy, config.json still applies', (await sp.inputValue('#set-system')) === 'Be local.');
  await sp.evaluate((url) => fetch(`${url}/v1/models`).catch(() => {}), mock.url);
  await sp.waitForTimeout(100); // violations are reported a moment later
  const broken = await sp.evaluate(() => window.__violations);
  check('served over http, the security policy lets the app reach a server on this computer', broken.length === 0);
  if (broken.length) console.log('    ', broken.join('\n     '));
  await strict.close();
}
