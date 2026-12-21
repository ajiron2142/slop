// Microsoft 365, mail and Teams chats: connecting through Entra ID with a token that may only read, the
// switch per chat in the + menu, the two read-only tools and how they clean what they read, and
// Microsoft's errors. Runs against a fake Microsoft 365 answered inside the browser (fakeMicrosoft).
import { fakeMicrosoft } from '../servers.mjs';
import { openApp, send, until } from '../helpers.mjs';

const TENANT = 'contoso.onmicrosoft.com';
const CLIENT = '1b2c3d4e-0000-4a5b-8c9d-0123456789ab';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const ms = await fakeMicrosoft(context);
  ms.scope = 'Mail.Read Chat.Read User.Read openid profile email';
  const results = () => JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').map((m) => m.content);
  const openSettings = async () => {
    if (!(await p.isVisible('#settings[open]'))) await p.click('#settings-btn');
  };

  await p.click('#attach-btn');
  check('no Microsoft 365 item in the + menu until connected', !(await p.isVisible('#attach-menu button:has-text("Microsoft 365")')));
  await p.keyboard.press('Escape');

  await p.click('#settings-btn');
  await p.click('#connectors summary:text-is("Microsoft 365")');
  await p.fill('#set-m365Tenant', TENANT);
  await p.fill('#set-m365ClientId', CLIENT);
  await p.click('#connectors button:text-is("Connect Microsoft 365")');
  // Signing in goes to Microsoft and back; done once the page has traded its code for a token.
  await until(() => ms.grants.length > 0, 10000);
  await p.waitForSelector('#model option[value]:not([value=""])', { state: 'attached' });
  check('sign-in asks only for mail and chats', ms.authorize[0]?.scope === 'openid profile offline_access Mail.Read Chat.Read');
  await openSettings();
  check('connecting comes back connected, as who', await until(async () => (await p.textContent('#connectors')).includes('Connected as rebel@contoso.com')));
  await p.click('#close-settings');

  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("Microsoft 365")');
  check('turning it on for the chat shows a chip', await until(async () => (await p.textContent('#tray')).includes('Microsoft 365')));

  await send(p, 'm365 tools');
  const sent = mock.requests.at(-1);
  check('the chat gets search and read, and says the account', sent.toolNames.join() === 'm365_search,m365_read' && sent.system.includes('(rebel@contoso.com)'));
  const [search, mail, full, plain, chat] = results();
  check('search finds mail and chats, with ids to read', search.includes('Q4 budget') && search.includes('mail/') && search.includes('Q4 planning'));
  check('a mail is read as plain text, without its styles', mail.includes('The Q4 budget is $1.2M') && !mail.includes('color: red'));
  check('full: true reads it whole', full.length >= mail.length);
  check('a plain mail leaves out quoted lines and the signature', plain.includes('Budget looks fine to me.') && !plain.includes('old quoted line'));
  check('a chat message comes with who wrote it', chat.includes('Sam Lee') && chat.includes('Can we push the'));
  check('a kind that isn\'t offered says so', results().some((r) => r.startsWith('Error:')));

  await send(p, 'm365 trouble');
  const trouble = results().join('\n');
  check('a refused request names the permission it needs', /permission|Mail\.Read|Chat\.Read/i.test(trouble));
  check('the calendar isn\'t offered, so asking for it is refused', trouble.includes('m365_calendar'));

  await p.click('#tray .remove');
  await send(p, 'echo m365 gone');
  check('taking the chip off takes the tools away', mock.requests.at(-1).hasTools === false);

  const unexpected = errors.filter((e) => !/status of (403|404|429|503)/.test(e));
  check('no errors on the page', unexpected.length === 0);
  if (unexpected.length) console.log(unexpected);
  await context.close();
}
