// Sign-in (optional add-on): with no config.json nothing changes; with one, Sign in goes to the
// identity provider and back, models load with the token, a pasted key takes its place until cleared
// (no reload either way), it refreshes on its own and after a 401,
// a refusal after a fresh token shows LiteLLM's own reason, and Sign out goes back to Sign in.
// The provider is a fake one (startIdp in servers.mjs).
import { startIdp } from '../servers.mjs';
import { openApp, send, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  // Without config.json: no sign-in anywhere.
  {
    const { page: p, context } = await openApp({ browser, site, mock });
    await p.click('#settings-btn');
    check('without config.json there is no sign-in', await p.isHidden('#signin'));
    await context.close();
  }

  const idp = await startIdp();
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, bypassCSP: true });
  const config = { baseUrl: mock.url, oidc: { issuer: idp.url, clientId: 'slop-test', scope: 'openid profile offline_access api' } };
  await context.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(config) }));
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const bearer = () => mock.auths.at(-1);

  await p.goto(site);
  await p.waitForSelector('#settings[open]');
  check('config.json fills in the base URL', (await p.inputValue('#set-base-url')) === mock.url);
  check('the welcome asks you to sign in', (await p.textContent('#settings-status')).includes('Sign in to start') && (await p.textContent('#signin button')) === 'Sign in');
  // With sign-in set up the URL and key are optional, so they fold away under one title.
  const folded = () => p.$eval('#own-server', (d) => !d.open);
  check('the URL and key fold away, under a title that says they\'re optional', await folded() && (await p.textContent('#own-server summary')) === 'Use my own server or key optional');
  check('Sign in stands alone, with no "or use a key" beside it', (await p.textContent('#signin')) === 'Sign in');

  await p.click('#signin button');
  await until(() => bearer() === 'Bearer at-1', 5000); // to the provider and back
  await p.waitForSelector('#model-picker .model:not([disabled])');
  check('signing in goes to the provider and back, and models load with the token', bearer() === 'Bearer at-1' && idp.grants.join() === 'authorization_code');
  check('the address no longer has the code in it', !p.url().includes('code=') && !p.url().includes('state='));
  await p.click('#settings-btn');
  check('Settings says who is signed in', (await p.textContent('#signin')).includes('Signed in as alice') && (await p.textContent('#signin button')) === 'Sign out');
  await p.click('#close-settings');

  await send(p, 'echo hello');
  check('chatting works while signed in', (await p.textContent('.msg.assistant:last-of-type .body')).startsWith('Got 0 image') && bearer() === 'Bearer at-1');

  // A pasted key stands in for the sign-in at once, and clearing it goes back, with no reload either way.
  await p.click('#settings-btn');
  check('signed in with no key, Settings doesn\'t mention a key in use', !(await p.textContent('#signin')).includes('in use'));
  check('signed in, the fold stays closed', await folded());
  mock.rejected.add('sk-wrong');
  await p.click('#own-server summary');
  await p.fill('#set-api-key', 'sk-wrong');
  await p.press('#set-api-key', 'Enter');
  check('a key LiteLLM turns down says so in Settings, where it was typed', await until(async () => (await p.textContent('#settings-status')) === 'Could not load models: HTTP 401: token expired'));
  check('a turned-down key isn\'t swapped for the sign-in behind your back', bearer() === 'Bearer sk-wrong');
  await p.fill('#set-api-key', 'sk-mine');
  await p.locator('#set-api-key').blur();
  check('a pasted key wins over the sign-in straight away', await until(async () => (await p.textContent('#settings-status')) === 'Connected with your API key (40 models).') && bearer() === 'Bearer sk-mine');
  check('Settings says the key is in use, and how to go back', (await p.textContent('#signin')).includes('Signed in as alice') && (await p.textContent('#signin')).includes('The API key below is in use. Clear it to use your sign-in.'));
  await p.click('#close-settings');
  await send(p, 'echo with my key');
  check('chatting uses the pasted key while signed in', bearer() === 'Bearer sk-mine');
  await p.click('#settings-btn');
  await p.$eval('#own-server', (d) => { d.open = false; }); // so the check below sees Settings open it
  await p.click('#close-settings');
  await p.click('#settings-btn');
  check('with a key in use, Settings opens with the fold open', !(await folded()));
  await p.fill('#set-api-key', '');
  await p.keyboard.press('Escape');
  check('closing with Escape still saves what was typed', await until(() => bearer() === 'Bearer at-1'));
  await send(p, 'echo back to sign-in');
  check('clearing the key goes back to the sign-in, with no reload', bearer() === 'Bearer at-1' && idp.grants.join() === 'authorization_code');
  await p.click('#settings-btn');
  check('with the key cleared, Settings no longer mentions it', !(await p.textContent('#signin')).includes('in use') && (await p.inputValue('#set-api-key')) === '');
  check('and the fold is closed again', await folded());
  await p.click('#close-settings');

  // After a 401: one fresh token, and the same request again.
  mock.rejected.add('at-1');
  await send(p, 'echo after a 401');
  check('a 401 gets one fresh token and the request goes through', (await p.textContent('.msg.assistant:last-of-type .body')).startsWith('Got 0 image') && mock.auths.includes('Bearer at-2') && idp.grants.join() === 'authorization_code,refresh_token');

  // A token within a minute of expiring is refreshed before it's used; refresh tokens rotate.
  idp.expiresIn = 30; // the next token (at-3) lasts 30 seconds, so the one after replaces it before use
  mock.rejected.add('at-2');
  await send(p, 'echo near expiry');
  // The 401 above handed out at-3; the next request finds it close to expiring.
  await send(p, 'echo after near expiry');
  check('a token close to expiring is refreshed on its own, with the new refresh token', mock.auths.at(-1) !== 'Bearer at-3' && mock.auths.includes('Bearer at-4') && idp.grants.slice(2).every((g) => g === 'refresh_token'));
  idp.expiresIn = 3600;

  const seen = mock.auths.length;
  await p.reload();
  await until(() => mock.auths.length !== seen, 5000);
  check('a reload keeps you signed in (this tab only)', mock.auths.at(-1).startsWith('Bearer at-') && await p.isHidden('#settings[open]'));

  // When LiteLLM turns down the fresh token too, its own reason is shown, like any other error.
  mock.rejected.add(bearer().slice('Bearer '.length));
  mock.rejected.add(`at-${idp.grants.length + 1}`);
  await send(p, 'echo refused twice');
  check('a sign-in LiteLLM refuses twice shows LiteLLM\'s own reason', (await p.textContent('.msg.error')).includes('HTTP 401: token expired') && idp.grants.at(-1) === 'refresh_token');

  await p.click('#settings-btn');
  await p.click('#signin button:text-is("Sign out")');
  check('Sign out goes back to Sign in', (await p.textContent('#signin button')) === 'Sign in' && !(await p.evaluate(() => sessionStorage.getItem('oidc-tokens'))));
  await p.click('#close-settings');

  // A refusal for the sign-in this tab started (its state matches) says why.
  await p.evaluate(() => sessionStorage.setItem('oidc-pending', JSON.stringify({ state: 'oidc.x', verifier: 'v', nonce: 'n' })));
  await p.goto(`${site}?error=access_denied&error_description=The+user+declined&state=oidc.x`);
  await p.waitForSelector('#settings[open]');
  check('a refused sign-in says why, and tidies the address', (await p.textContent('#settings-status')) === 'Sign-in failed: The user declined' && !p.url().includes('error='));
  // A link that only looks like a sign-in return can't put its own text on the page.
  await p.goto(`${site}?error=access_denied&error_description=Call+this+number&state=oidc.y`);
  await p.waitForSelector('#settings[open]');
  check('a refusal this tab didn\'t ask for shows a fixed message, not the link\'s text', (await p.textContent('#settings-status')) === "Sign-in failed: the reply didn't match this sign-in. Try again.");

  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.join('\n     '));
  await context.close();
  idp.close();
}
