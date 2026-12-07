// Sign-in (optional add-on): with no config.json nothing changes; with one, Sign in goes to the
// identity provider and back, models load with the token, it refreshes on its own and after a 401,
// Settings shows the sent token's claims, a refusal after a fresh token shows LiteLLM's own reason, and
// Sign out goes back to Sign in. The provider is a fake one (startIdp in servers.mjs).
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

  await p.click('#signin button');
  await until(() => bearer() === 'Bearer at-1', 5000); // to the provider and back
  await p.waitForSelector('#model-picker .model:not([disabled])');
  check('signing in goes to the provider and back, and models load with the token', bearer() === 'Bearer at-1' && idp.grants.join() === 'authorization_code');
  check('the address no longer has the code in it', !p.url().includes('code=') && !p.url().includes('state='));
  await p.click('#settings-btn');
  check('Settings says who is signed in', (await p.textContent('#signin')).includes('Signed in as alice') && (await p.textContent('#signin button')) === 'Sign out');
  check('a sent token that isn\'t a JWT says it has no claims to show', (await p.textContent('#signin details')).includes('isn\'t a JWT'));
  await p.click('#close-settings');

  await send(p, 'echo hello');
  check('chatting works while signed in', (await p.textContent('.msg.assistant:last-of-type .body')).startsWith('Got 0 image') && bearer() === 'Bearer at-1');

  // After a 401: one fresh token, and the same request again.
  mock.rejected.add('at-1');
  await send(p, 'echo after a 401');
  check('a 401 gets one fresh token and the request goes through', (await p.textContent('.msg.assistant:last-of-type .body')).startsWith('Got 0 image') && mock.auths.includes('Bearer at-2') && idp.grants.join() === 'authorization_code,refresh_token');

  // A token within a minute of expiring is refreshed before it's used; refresh tokens rotate.
  idp.expiresIn = 30; // the next token (at-3) lasts 30 seconds, so the one after replaces it before use
  mock.rejected.add('at-2');
  await send(p, 'echo near expiry');
  check('a token close to expiring is refreshed on its own, with the new refresh token', mock.auths.at(-1) !== 'Bearer at-3' && mock.auths.includes('Bearer at-4') && idp.grants.slice(2).every((g) => g === 'refresh_token'));
  idp.expiresIn = 3600;

  const seen = mock.auths.length;
  await p.reload();
  await until(() => mock.auths.length !== seen, 5000);
  check('a reload keeps you signed in (this tab only)', mock.auths.at(-1).startsWith('Bearer at-') && await p.isHidden('#settings[open]'));

  // Settings shows what the sent token says (its claims, never the token), to check against LiteLLM's setup.
  const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const claims = { iss: 'https://sts.windows.net/t1/', aud: 'api://slop-test', scp: 'access', ver: '1.0', exp: 2000000000 };
  const access = `${b64({ alg: 'none' })}.${b64(claims)}.sig`;
  await p.evaluate((t) => {
    const tokens = JSON.parse(sessionStorage.getItem('oidc-tokens'));
    tokens.access_token = t;
    tokens.expires_at = 2000000000;
    sessionStorage.setItem('oidc-tokens', JSON.stringify(tokens));
  }, access);
  await p.click('#settings-btn');
  const details = await p.textContent('#signin details');
  check('Settings shows the sent token\'s issuer, audience, scopes, version and expiry', details.includes('Access token sent to LiteLLM') && details.includes('iss: https://sts.windows.net/t1/') && details.includes('aud: api://slop-test') && details.includes('scp: access') && details.includes('ver: 1.0') && details.includes('exp: ') && details.includes('2033'));
  check('but never the token itself', !(await p.innerHTML('#signin')).includes(access.split('.')[1]));
  await p.click('#close-settings');

  // When LiteLLM turns down the fresh token too, its own reason is shown (it says what's wrong).
  mock.rejected.add(access);
  mock.rejected.add(`at-${idp.grants.length + 1}`);
  await send(p, 'echo refused twice');
  check('a sign-in LiteLLM refuses twice shows LiteLLM\'s own reason', (await p.textContent('.msg.error')).includes('LiteLLM refused your sign-in (HTTP 401): token expired') && idp.grants.at(-1) === 'refresh_token');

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
