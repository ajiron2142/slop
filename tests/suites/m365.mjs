// Microsoft 365 (optional add-on), mail, Teams chats, calendar and files: the setup in Settings (the two IDs and their
// rules), connecting through Entra ID, also under the page's real security policy on a plain-http
// local address, the per-chat switch in the + menu, the three read-only tools and how they clean what
// they read, Microsoft's errors, and refusing a token that could do more than read. Runs against a
// fake Microsoft 365 answered inside the browser (fakeMicrosoft).
import { fakeMicrosoft } from '../servers.mjs';
import { openApp, send, idle, stepsLine, until, unfold } from '../helpers.mjs';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '1b2c3d4e-0000-4a5b-8c9d-0123456789ab';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock }, { timezoneId: 'America/Denver' }); // calendar times in the user's own zone
  const ms = await fakeMicrosoft(context);
  const box = () => p.textContent('#m365-settings');
  const row = '#attach-menu [data-action="m365"]';
  const chip = '#tray .tray-chip.m365';
  // What the tools answered in the last request, in call order.
  const results = () => JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').map((m) => m.content);

  check('no Microsoft 365 item in the + menu until connected', await p.isHidden(row));

  // Settings: what to ask IT for, then the two IDs.
  await p.click('#settings-btn');
  check('Settings has Microsoft 365 in a fold of its own, marked optional', (await unfold(p, '#m365-settings')) === 'Microsoft 365 optional');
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
  check('calendar and files are switches, off, each with the permission it adds', !(await p.isChecked('#m365-calendar')) && !(await p.isChecked('#m365-files'))
    && (await box()).includes('CalendarCalendars.Read') && (await box()).includes('OneDrive and SharePoint filesFiles.Read.All'));

  // Connecting, in an organization that keeps Calendars.Read and Files.Read.All for admins.
  ms.adminOnly = ['Calendars.Read', 'Files.Read.All'];
  await p.click(connect);
  await p.waitForFunction(() => document.querySelector('#m365-settings')?.textContent.includes('Connected as'));
  check('with the switches off, sign-in asks only for Mail.Read and Chat.Read, so it needs no admin', ms.authorize[0]?.scope === 'openid profile offline_access Mail.Read Chat.Read' && ms.authorize[0]?.client_id === CLIENT);
  await p.click('#settings-btn');
  check('connecting comes back connected, with who, and says it only reads', (await box()).includes('Connected as rebel@contoso.com') && (await box()).includes('Read-only: mail, Teams chats'));
  check('the switches can\'t be changed while connected', !(await p.$('#m365-calendar')) && !(await p.$('#m365-files')));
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
  check('the chat gets search and read, no calendar, and a line about the account without calendar or files', ['m365_search', 'm365_read'].every((t) => sent.toolNames.includes(t)) && !sent.toolNames.includes('m365_calendar')
    && sent.system.includes('Microsoft 365 account (rebel@contoso.com) to this chat, read-only: mail, Teams chats. ') && !sent.system.includes('m365_calendar'));
  const [found, mail, mailFull, plain, chat, badId, noEventId, badKinds, ranged, fromDana, paged, noWords] = results();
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
  check('an id with a part missing is refused', noEventId.startsWith('Error: give an id exactly as m365_search showed it'));
  check('with files off, only mail and chats can be searched', badKinds === 'Error: kind is one of "mail", "chats", "all"; it was "events"' && !found.includes('Files'));
  check('any lines of an email can be read', ranged.includes('3\tSam') && /\(lines 2–3 of \d+/.test(ranged));
  check('the reply shows what was read', (await stepsLine(p)).startsWith('Searched Microsoft 365 for "budget" · Read email "Q4 budget"'));
  await send(p, 'rogue m365_search {"query":"budget","kind":["mail"]}');
  check('kind is one plain word: a list is refused with the right form and what was sent', (await p.textContent('.msg.assistant:last-of-type .body')).trim() === 'GOT[Error: kind is one of "mail", "chats", "all"; it was ["mail"]]');
  check('every Graph request was a read; only the search query is a POST', ms.requests.length >= 7 && ms.requests.every((r) => r.startsWith('GET ') || r === 'POST /search/query'));

  // Calendar and files while they're off: a clear refusal, and no request to Microsoft.
  const before = ms.requests.length;
  await send(p, 'm365 off');
  const [calOff, fileOff, filesOff] = results();
  const offNote = (what, perm) => `Error: ${what} off; its switch is under Microsoft 365 in Settings, while disconnected (it needs ${perm}, which may need an admin's approval)`;
  check('with calendar and files off, the calendar tool isn\'t there, and files say how to turn them on, asking Microsoft nothing', calOff.startsWith('Error: m365_calendar isn\'t available in this chat')
    && fileOff === offNote('OneDrive and SharePoint files are', 'Files.Read.All') && filesOff === fileOff && ms.requests.length === before);

  // Turning both on: disconnect, switch them on, connect again.
  await p.click('#settings-btn');
  await unfold(p, '#m365-settings'); // closed again after the sign-in's reload
  await p.click('#m365-settings button:text-is("Disconnect")');
  await p.check('#m365-calendar');
  await p.check('#m365-files');
  await p.click(connect);
  await p.waitForSelector('#settings[open]');
  await p.waitForFunction(() => document.getElementById('settings-status').textContent.includes('Sign-in failed'));
  check('before an admin approves them, sign-in says Microsoft\'s reason', (await p.textContent('#settings-status')).includes('Sign-in failed: AADSTS65004') && !(await box()).includes('Connected as'));
  ms.adminOnly = []; // the admin approved them
  await unfold(p, '#m365-settings'); // closed again after the sign-in's reload
  await p.click(connect);
  await p.waitForFunction(() => document.querySelector('#m365-settings')?.textContent.includes('Connected as'));
  check('with both switches on, sign-in also asks for Calendars.Read and Files.Read.All', ms.authorize.at(-1)?.scope === 'openid profile offline_access Mail.Read Chat.Read Calendars.Read Files.Read.All');
  await p.click('#settings-btn');
  check('and Settings says it reads them too', (await box()).includes('Read-only: mail, Teams chats, calendar, OneDrive and SharePoint files'));
  await p.click('#close-settings');
  if (!(await p.isVisible(chip))) { await p.click('#attach-btn'); await p.click(row); await p.keyboard.press('Escape'); } // after the sign-in's reload, in whichever chat opened

  // Microsoft's trouble, said plainly.
  await send(p, 'm365 trouble');
  const [nothing, throttled, slow, forbidden, syntax, noCalendar] = results();
  check('no results says none', nothing === 'Mail: none');
  check('a short "slow down" is waited out once', throttled.startsWith('Mail: 1–2'));
  check('a long one is an error saying when to try', slow === 'mail: Error: Microsoft 365 is busy (HTTP 429). Try again in 60 seconds.');
  check('a 403 names the permissions, and the other kind still answers', forbidden.includes('mail: Error: Microsoft 365 refused this (HTTP 403: Access is denied). It needs the delegated permission Mail.Read, granted to the app registration with consent.') && forbidden.includes('Teams chats: none')
    && forbidden.includes('files: Error: Microsoft 365 refused this (HTTP 403: Access is denied). It needs the delegated permission Files.Read.All'));
  check('a calendar 403 names Calendars.Read', noCalendar === 'Error: Microsoft 365 refused this (HTTP 403: Access is denied. Check credentials and try again.). It needs the delegated permission Calendars.Read, granted to the app registration with consent.');
  check('a bad query gives Microsoft\'s reason', syntax === 'mail: Error: Microsoft 365 answered HTTP 400: Syntax error in the query');

  // The calendar, in the user's time zone, and files.
  const calls = ms.calendar.length; // calendar requests before this message
  await send(p, 'm365 more');
  check('with both on, the chat gets the calendar tool too, and search looks in files', mock.requests.at(-1).toolNames.includes('m365_calendar') && mock.requests.at(-1).system.includes('calendar, OneDrive and SharePoint files'));
  const cal = ms.calendar.slice(calls);
  const [
    week,
    withSam,
    today,
    backwards,
    tooLong,
    tooMany,
    event,
    files,
    doc,
    xls,
    ppt,
    pdf,
    folder,
    long,
    notes,
  ] = results();
  check('the calendar lists the days asked for, in the user\'s time zone, oldest first', week.startsWith('Calendar, Mon 2026-12-07 to Tue 2026-12-08 (America/Denver, UTC-07:00): 3 events\n')
    && cal[0]?.start === '2026-12-07T07:00:00.000Z' && cal[0]?.end === '2026-12-09T07:00:00.000Z'
    && week.includes('[event/ev3] Mon 2026-12-07 08:00–08:15 · Standup · by Sam Lee · Teams meeting · cancelled · you said maybe\n[event/ev1] Mon 2026-12-07 09:00–10:00 · Q4 budget review · Room 4 · by Dana Wu · Teams meeting\n'));
  check('an all-day event shows its day, and an unanswered invite says so', week.endsWith('[event/ev2] Tue 2026-12-08, all day · Team offsite · by Ana Ruiz · you haven\'t answered'));
  check('words keep only the events that have them, attendees included', withSam.includes('2 events with "sam"') && withSam.includes('[event/ev1]') && withSam.includes('[event/ev3]') && !withSam.includes('[event/ev2]'));
  const span = cal[2] && (Date.parse(cal[2].end) - Date.parse(cal[2].start)) / 864e5;
  const denver = (iso, o) => new Date(iso).toLocaleString('en-CA', { timeZone: 'America/Denver', ...o });
  const startsToday = cal[2] && denver(cal[2].start, { dateStyle: 'short' }) === denver(Date.now(), { dateStyle: 'short' }) && denver(cal[2].start, { timeStyle: 'short', hourCycle: 'h23' }) === '00:00';
  check('with no days given, it\'s the 7 days from the user\'s midnight today', today.startsWith('Calendar, ') && today.includes(': none') && Math.abs(span - 7) <= 1 / 24 && startsToday);
  check('days the wrong way round, or too many, are refused', backwards === 'Error: end is before start' && tooLong === 'Error: at most 62 days at a time');
  check('more events than one answer holds says to ask for fewer days', tooMany.includes('there are more than 100, so ask for fewer days'));
  check('an event reads with its attendees and description, without the Teams joining details', event.startsWith('Event: Q4 budget review\nWhen: Mon 2026-12-07 09:00–10:00 (America/Denver)\nWhere: Room 4\nOrganizer: Dana Wu <dana@contoso.com>\nYour answer: accepted\n'
    + 'Attendees (2): Sam Lee <sam@contoso.com> (accepted); Ana Ruiz <ana@contoso.com>, optional (maybe)\nTeams meeting: yes\nLink: https://outlook.office365.com/owa/?itemid=ev1\n\nAgenda: numbers for Q4\nBring the sheet.')
    && event.endsWith('(The Teams joining details were left out.)') && !event.includes('Meeting ID') && !event.includes('meetup-join'));
  check('files are found with Microsoft Search, with who changed them and a link', files.startsWith('Files: 1–1\n[file/b!drive/doc1] 2026-11-28 16:20 UTC · Budget.docx · last changed by Dana Wu · https://contoso.sharepoint.com/sites/fin/Budget.docx\n  Q4 budget plan')
    && ms.searches.includes('driveItem'));
  check('a Word file is read as text', doc.includes('File: Budget.docx') && doc.includes('Q4 budget plan\nTotal: $1.2M\tapproved'));
  check('an Excel file is read sheet by sheet, cells in their columns', xls.includes('Sheet: Summary\nTeam\tCost\nPlatform\t\t4200'));
  check('a PowerPoint file is read slide by slide, in order (10 after 2)', ppt.endsWith('Slide 1\nKickoff\n\nSlide 2\nSecond slide\n\nSlide 3\nTenth slide'));
  check('a text file is read as it is', notes.endsWith('# Notes\nShip it Friday.'));
  check('a PDF is refused with its link', pdf.startsWith('Error: Report.pdf can\'t be read here') && pdf.includes('https://contoso.sharepoint.com/sites/fin/Report.pdf'));
  check('a folder is refused', folder === 'Error: Finance is a folder, not a file');
  check('a long file can be read from any line', long.includes('1500\tline 1500') && /\(lines 1500–\d+ of 2000\)/.test(long));
  check('the reply shows the calendar and files read', (await stepsLine(p)).includes('Read the calendar, Mon 2026-12-07 to Tue 2026-12-08') && (await stepsLine(p)).includes('Read Budget.docx'));
  check('still only reads: Graph GETs, the search POST, and file downloads', ms.requests.every((r) => r.startsWith('GET ') || r === 'POST /search/query'));

  // An expired token is renewed once, without asking.
  ms.rejectNext = true;
  await send(p, 'm365 tools');
  check('a token Microsoft turns down is renewed and the request tried again', ms.grants.includes('refresh_token') && results()[0].includes('Mail: 1–2'));

  // Stop ends a search that never answers.
  await p.fill('#input', 'm365 hang');
  await p.press('#input', 'Enter');
  await until(() => ms.hold.length, 5000); // the search has reached the fake Microsoft and hangs there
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
  await unfold(p, '#m365-settings'); // closed again after the sign-in's reload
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
  await unfold(s, '#m365-settings');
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
