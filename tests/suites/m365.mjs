// Microsoft 365 (optional add-on), mail and Teams chats: the setup in Settings (the two IDs and their
// rules), connecting through Entra ID, also under the page's real security policy on a plain-http
// local address, the per-chat switch in the + menu, the two read-only tools and how they clean what
// they read, Microsoft's errors, and refusing a token that could do more than read. Runs against a
// fake Microsoft 365 answered inside the browser (fakeMicrosoft).
import { fakeMicrosoft } from '../servers.mjs';
import { openApp, send, idle, stepsLine } from '../helpers.mjs';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '1b2c3d4e-0000-4a5b-8c9d-0123456789ab';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const ms = await fakeMicrosoft(context);
  const box = () => p.textContent('#m365-settings');
  const row = '#attach-menu [data-action="m365"]';
  const chip = '#tray .tray-chip.m365';
  // What the tools answered in the last request, in call order.
  const results = () => JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').map((m) => m.content);

  check('no Microsoft 365 item in the + menu until connected', await p.isHidden(row));

  // Settings: what to ask IT for, then the two IDs.
  await p.click('#settings-btn');
  check('Settings has an optional Microsoft 365 part', (await box()).includes('Microsoft 365 (optional)'));
  check('it shows just the two IDs and Connect, no setup steps', await p.isVisible('#m365-tenant') && await p.isVisible('#m365-client-id') && !(await p.$('#m365-settings ol, #m365-settings .m365-ticks')));
  const connect = '#m365-settings button:text-is("Connect Microsoft 365")';
  check('Connect waits for both IDs', await p.isDisabled(connect));
  await p.fill('#m365-tenant', 'not a tenant');
  check('a tenant that isn\'t a GUID or domain shows the rule', (await p.textContent('.m365-note')).includes('The tenant ID is a GUID or a domain'));
  await p.fill('#m365-tenant', TENANT);
  await p.fill('#m365-client-id', 'my-app');
  check('a client ID that isn\'t a GUID shows the rule, and Connect stays off', (await p.textContent('.m365-note')).includes('The client ID is a GUID') && await p.isDisabled(connect));
  await p.fill('#m365-client-id', CLIENT);
  check('with both right, the rule goes and Connect is on', (await p.textContent('.m365-note')) === '' && !(await p.isDisabled(connect)));

  // Connecting.
  await p.click(connect);
  await p.waitForFunction(() => document.querySelector('#m365-settings')?.textContent.includes('Connected as'));
  check('sign-in asks Microsoft only for the read permissions', ms.authorize[0]?.scope === 'openid profile offline_access Mail.Read Chat.Read' && ms.authorize[0]?.client_id === CLIENT);
  await p.click('#settings-btn');
  check('connecting comes back connected, with who, and says it only reads', (await box()).includes('Connected as rebel@contoso.com') && (await box()).includes('Read-only: mail and Teams chats'));
  await p.click('#close-settings');

  // The switch for this chat.
  await p.click('#attach-btn');
  check('the + menu offers Microsoft 365 once connected, off', await p.isVisible(row) && (await p.getAttribute(row, 'aria-checked')) === 'false');
  await p.click(row);
  check('turning it on shows a chip and keeps the menu open', await p.isVisible(chip) && (await p.getAttribute(row, 'aria-checked')) === 'true' && await p.isVisible('#attach-menu'));
  await p.keyboard.press('Escape');

  // Both tools, with every kind of item.
  await send(p, 'm365 tools');
  const sent = mock.requests.at(-1);
  check('the chat gets the two tools and a line about the account', ['m365_search', 'm365_read'].every((t) => sent.toolNames.includes(t)) && sent.system.includes('Microsoft 365 account (rebel@contoso.com)'));
  const [found, mail, mailFull, plain, chat, badId, fileId, badKinds, ranged, fromDana, paged, noWords] = results();
  check('search lists mail with ids, who, when and a clean snippet', found.includes('Mail: 1–2, more with from')
    && found.includes('[mail/AAMk%2Fabc%2B1%3D] 2026-12-01 14:03 UTC · Dana Wu <dana@contoso.com> · Q4 budget · has attachments\n  The Q4 budget is $1.2M …') && !found.includes('<c0>'));
  check('chats are looked for in the recent chats, newest first, with the chat\'s name, never through Microsoft Search', found.includes('Teams chats: 1–2 (looked through your 3 most recent chats, 50 latest messages each; 1 couldn\'t be read)')
    && found.includes('[chat/19%3Aplan%40thread.v2/p3] 2026-12-02 12:00 UTC · Ana Ruiz · Q4 planning\n  Who owns the budget review?')
    && found.indexOf('/p3]') < found.indexOf('/1700000000001]') && !found.includes('systemEvent') && !found.includes('/p2]')
    && !ms.searches.some((t) => t === 'chatMessage'));
  check('every plain word must match, a KQL property counting as its value, the sender\'s name included', fromDana.startsWith('Teams chats: 1–1') && fromDana.includes('/1700000000001] 2026-12-02 09:58 UTC · Dana Wu\n  Budget draft is up'));
  check('chat results page with size and from', paged.startsWith('Teams chats: 2–2 (') && paged.includes('/1700000000001]') && !paged.includes('/p3]'));
  check('a chat search with no plain words says so', noWords === 'chats: Error: give some plain words to look for in chats');
  check('an email comes back as its own new text: no HTML, quoted replies or signature', mail.includes('Subject: Q4 budget\nFrom: Dana Wu <dana@contoso.com>') && mail.includes('Hi team,\nThe Q4 budget is $1.2M, see the sheet (https://contoso.sharepoint.com/budget.xlsx).')
    && !mail.includes('QUOTED-OLD') && !mail.includes('Finance Lead') && !mail.includes('color: red') && !/<\/?[a-z]+[ >]/i.test(mail.split('\n\n').slice(1).join('\n\n')) && mail.includes('read with full: true'));
  check('with full, the whole email, quoted part included', mailFull.includes('QUOTED-OLD') && mailFull.includes('Finance Lead') && !mailFull.includes('read with full: true'));
  check('a plain-text email loses its "> " lines and "-- " signature', plain.includes('Budget looks fine to me.') && !plain.includes('old quoted line') && !plain.includes('Sam Lee, Platform'));
  check('a chat message comes with the ones before it, oldest first, without system messages', chat.includes('[2026-12-02 09:58 UTC] Dana Wu: Budget draft is up\n▶ [2026-12-02 10:00 UTC] Sam Lee: Can we push the Dana review?') && !chat.includes('systemEvent'));
  check('a made-up id is refused with the form', badId.startsWith('Error: give an id exactly as m365_search showed it'));
  check('files aren\'t read', fileId.startsWith('Error: give an id exactly as m365_search showed it'));
  check('only mail and chats can be searched', badKinds === 'Error: kinds is a list of "mail", "chats"');
  check('any lines of an email can be read', ranged.includes('3\tSam') && /\(lines 2–3 of \d+/.test(ranged));
  check('the reply shows what was read', (await stepsLine(p)).startsWith('Searched Microsoft 365 for "budget" · Read email "Q4 budget"'));
  check('every Graph request was a read; only the search query is a POST', ms.requests.length >= 7 && ms.requests.every((r) => r.startsWith('GET ') || r === 'POST /search/query'));

  // Microsoft's trouble, said plainly.
  await send(p, 'm365 trouble');
  const [nothing, throttled, slow, forbidden, syntax] = results();
  check('no results says none', nothing === 'Mail: none');
  check('a short "slow down" is waited out once', throttled.startsWith('Mail: 1–2'));
  check('a long one is an error saying when to try', slow === 'mail: Error: Microsoft 365 is busy (HTTP 429). Try again in 60 seconds.');
  check('a 403 names the permissions, and the other kind still answers', forbidden.includes('mail: Error: Microsoft 365 refused this (HTTP 403: Access is denied). It needs the delegated permission Mail.Read, granted to the app registration with consent.') && forbidden.includes('Teams chats: none'));
  check('a bad query gives Microsoft\'s reason', syntax === 'mail: Error: Microsoft 365 answered HTTP 400: Syntax error in the query');

  // An expired token is renewed once, without asking.
  ms.rejectNext = true;
  await send(p, 'm365 tools');
  check('a token Microsoft turns down is renewed and the request tried again', ms.grants.includes('refresh_token') && results()[0].includes('Mail: 1–2'));

  // Stop ends a search that never answers.
  await p.fill('#input', 'm365 hang');
  await p.press('#input', 'Enter');
  for (let i = 0; i < 100 && !ms.hold.length; i++) await p.waitForTimeout(50);
  await p.click('#send-btn');
  await idle(p);
  check('Stop ends a Microsoft 365 request that never answers', ms.hold.length === 1 && !(await p.evaluate(() => document.getElementById('send-btn').classList.contains('stop'))));

  // Off for other chats.
  await p.click('#new-chat');
  check('a new chat starts with it off', !(await p.isVisible(chip)));
  await send(p, 'echo hello');
  check('a chat without it gets no Microsoft 365 tools', !mock.requests.at(-1).toolNames.some((t) => t.startsWith('m365_')));

  // A token that could do more than read is refused and never kept.
  await p.click('#settings-btn');
  await p.click('#m365-settings button:text-is("Disconnect")');
  check('Disconnect forgets the token and hides the menu item', (await box()).includes('Connect Microsoft 365') && await p.isHidden(row) && !(await p.evaluate(() => sessionStorage.getItem('m365-tokens'))));
  ms.scope += ' Mail.Send';
  await p.click(connect);
  await p.waitForSelector('#settings[open]');
  await p.waitForFunction(() => document.getElementById('settings-status').textContent.includes('more than read'));
  check('a token that can send mail is refused, saying what to change', (await p.textContent('#settings-status')).includes('the token can do more than read (Mail.Send)') && !(await box()).includes('Connected as'));
  check('and it isn\'t kept', !(await p.evaluate(() => sessionStorage.getItem('m365-tokens'))));

  // The browser logs each 401, 403 and 429 above; they're what those checks are for.
  // The real page, with its security policy on, at a plain-http local address like http://localhost:8000.
  const strict = await browser.newContext();
  const ms2 = await fakeMicrosoft(strict);
  const s = await strict.newPage();
  const blocked = [];
  s.on('console', (m) => { if (/Content Security Policy/i.test(m.text()) && !m.text().includes('/config.json')) blocked.push(m.text()); }); // config.json is the sign-in add-on's, unused here
  await s.goto(site);
  await s.waitForSelector('#settings[open]');
  await s.fill('#m365-tenant', TENANT);
  await s.fill('#m365-client-id', CLIENT);
  await s.click(connect);
  await s.waitForFunction(() => document.querySelector('#m365-settings')?.textContent.includes('Connected as'), null, { timeout: 10000 });
  check('with the page\'s security policy on, sign-in works from a plain-http local address, redirect URI being that address', blocked.length === 0 && site.startsWith('http://') && ms2.authorize[0]?.redirect_uri === `${site}/` && ms2.grants.includes('authorization_code'));
  await strict.close();

  check('no other errors in the browser console', errors.every((e) => /status of (401|403|429)/.test(e)));
  for (const r of ms.hold) await r.abort().catch(() => {});
  await context.close();
}
