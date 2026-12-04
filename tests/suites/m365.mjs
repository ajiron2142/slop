// Microsoft 365 (optional add-on): the setup in Settings (what to ask IT for, the two IDs and their
// rules), connecting through Entra ID, the per-chat switch in the + menu, the two read-only tools and
// how they clean what they read, Microsoft's errors, and refusing a token that could do more than
// read. Runs against a fake Microsoft 365 answered inside the browser (fakeMicrosoft).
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
  check('it says to ask IT for a single-page app with this page as the redirect URI', (await box()).includes('Single-page application') && (await p.textContent('.m365-values')).includes(`${site}/`));
  check('and lists the five read-only permissions', (await p.$$eval('.m365-ticks .tick', (t) => t.map((x) => x.textContent))).join(' ') === 'Mail.Read Chat.Read ChannelMessage.Read.All Files.Read.All Sites.Read.All');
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
  check('sign-in asks Microsoft only for the read permissions', ms.authorize[0]?.scope === 'openid profile offline_access Mail.Read Chat.Read ChannelMessage.Read.All Files.Read.All Sites.Read.All' && ms.authorize[0]?.client_id === CLIENT);
  await p.click('#settings-btn');
  check('connecting comes back connected, with who, and says it only reads', (await box()).includes('Connected as rebel@contoso.com') && (await box()).includes('Read-only'));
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
  const [found, mail, mailFull, plain, chat, channel, doc, xls, ppt, pdf, folder, badId, badKinds, long] = results();
  check('search lists each kind with ids, who, when and a clean snippet', found.includes('Mail: 1–2, more with from')
    && found.includes('[mail/AAMk%2Fabc%2B1%3D] 2026-12-01 14:03 UTC · Dana Wu <dana@contoso.com> · Q4 budget · has attachments\n  The Q4 budget is $1.2M …')
    && found.includes('[chat/19%3Aabc%40thread.v2/1700000000002] 2026-12-02 10:00 UTC · Sam Lee <sam@contoso.com>')
    && found.includes('[channel/t1/19%3Achan%40thread.tacv2/r2]') && found.includes('Files: 1–1')
    && found.includes('[file/b!drive/doc1] 2026-11-28 16:20 UTC · Budget.docx · last changed by Dana Wu · https://contoso.sharepoint.com/sites/fin/Budget.docx') && !found.includes('<c0>'));
  check('an email comes back as its own new text: no HTML, quoted replies or signature', mail.includes('Subject: Q4 budget\nFrom: Dana Wu <dana@contoso.com>') && mail.includes('Hi team,\nThe Q4 budget is $1.2M, see the sheet (https://contoso.sharepoint.com/budget.xlsx).')
    && !mail.includes('QUOTED-OLD') && !mail.includes('Finance Lead') && !mail.includes('color: red') && !/<\/?[a-z]+[ >]/i.test(mail.split('\n\n').slice(1).join('\n\n')) && mail.includes('read with full: true'));
  check('with full, the whole email, quoted part included', mailFull.includes('QUOTED-OLD') && mailFull.includes('Finance Lead') && !mailFull.includes('read with full: true'));
  check('a plain-text email loses its "> " lines and "-- " signature', plain.includes('Budget looks fine to me.') && !plain.includes('old quoted line') && !plain.includes('Sam Lee, Platform'));
  check('a chat message comes with the ones before it, oldest first, without system messages', chat.includes('[2026-12-02 09:58 UTC] Dana Wu: Budget draft is up\n▶ [2026-12-02 10:00 UTC] Sam Lee: Can we push the Dana review?') && !chat.includes('systemEvent'));
  check('a channel message comes with its whole thread', channel.includes('Teams channel thread: Q4 planning') && channel.includes('Dana Wu: Q4 planning kickoff\n▶ [2026-12-02 11:00 UTC] Ana Ruiz: Who owns the budget?\n[2026-12-02 12:00 UTC] Dana Wu: I do.'));
  check('a Word file is read as text', doc.includes('File: Budget.docx') && doc.includes('Q4 budget plan\nTotal: $1.2M\tapproved'));
  check('an Excel file is read sheet by sheet, cells in their columns', xls.includes('Sheet: Summary\nTeam\tCost\nPlatform\t\t4200'));
  check('a PowerPoint file is read slide by slide, in order (10 after 2)', ppt.endsWith('Slide 1\nKickoff\n\nSlide 2\nSecond slide\n\nSlide 3\nTenth slide'));
  check('a PDF is refused with its link', pdf.startsWith('Error: Report.pdf can\'t be read here') && pdf.includes('https://contoso.sharepoint.com/sites/fin/Report.pdf'));
  check('a folder is refused', folder === 'Error: Finance is a folder, not a file');
  check('a made-up id is refused with the form', badId.startsWith('Error: give an id exactly as m365_search showed it'));
  check('an unknown kind is refused with the list', badKinds.startsWith('Error: kinds is a list of "mail", "chats", "files"'));
  check('a long file can be read from any line', long.includes('1500\tline 1500') && /\(lines 1500–\d+ of 2000\)/.test(long));
  check('the reply shows what was read', (await stepsLine(p)).startsWith('Searched Microsoft 365 for "budget" · Read email "Q4 budget"'));
  check('every Graph request was a read; only the search query is a POST', ms.requests.length > 10 && ms.requests.every((r) => r.startsWith('GET ') || r === 'POST /search/query'));

  // Microsoft's trouble, said plainly.
  await send(p, 'm365 trouble');
  const [nothing, throttled, slow, forbidden, syntax] = results();
  check('no results says none', nothing === 'Mail: none');
  check('a short "slow down" is waited out once', throttled.startsWith('Files: 1–1'));
  check('a long one is an error saying when to try', slow === 'mail: Error: Microsoft 365 is busy (HTTP 429). Try again in 60 seconds.');
  check('a 403 names the permissions, and the other kind still answers', forbidden.includes('chats: Error: Microsoft 365 refused this (HTTP 403: Missing scope ChannelMessage.Read.All)') && forbidden.includes('ChannelMessage.Read.All, Files.Read.All') && forbidden.includes('Files: 1–1'));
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
  check('no other errors in the browser console', errors.every((e) => /status of (401|403|429)/.test(e)));
  for (const r of ms.hold) await r.abort().catch(() => {});
  await context.close();
}
