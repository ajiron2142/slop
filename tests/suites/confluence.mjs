// Confluence through a bridge tab (optional add-on): the address and the bookmarklet in Settings, pairing a
// Confluence tab by running the bookmarklet there (it opens slop), the per-chat switch and chip, the two read-only
// tools and the Markdown a page becomes, the rules the bookmarklet keeps (only slop, only GETs of the search and
// content read addresses), a tab that goes away, Stop, and a bridge from another address being refused. Runs
// against a fake Confluence answered inside the browser (fakeConfluence).
import { fakeConfluence, CONFLUENCE_SITE } from '../servers.mjs';
import { openApp, send, idle, until, unfold } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const wiki = await fakeConfluence(context);
  await fakeConfluence(context, 'https://other.example.test');
  const row = '#attach-menu [data-action="confluence"]';
  const chip = '#tray .tray-chip.confluence';
  // What the tools answered in the last request, in call order.
  const results = () => JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').map((m) => m.content);

  check('no Confluence item in the + menu until a tab is paired', await p.isHidden(row));

  // ---- Settings: the address, then the bookmarklet ----
  await p.click('#settings-btn');
  check('Settings has the Confluence bridge in a fold of its own, marked optional', (await unfold(p, '#confluence-settings')) === 'Confluence bridge optional');
  check('no bookmarklet before there is an address', !(await p.$('.confluence-link')));
  await p.fill('#confluence-url', 'confluence');
  check('an address that isn\'t http(s) shows the rule, and still no bookmarklet', (await p.textContent('.confluence-note')).includes('The address starts with https://') && !(await p.$('.confluence-link')));
  await p.fill('#confluence-url', `${CONFLUENCE_SITE}/wiki/display/OPS/Home`);
  await p.locator('#confluence-url').blur();
  const href = await p.getAttribute('.confluence-link', 'href');
  const code = decodeURIComponent(href.slice('javascript:'.length));
  check('with an address, the bookmarklet is a javascript: link carrying slop\'s address', href.startsWith('javascript:') && code.includes(JSON.stringify(new URL(site).origin)));
  check('the bookmarklet only ever fetches the search and content read addresses, with a plain GET', code.includes("const READ = ['/rest/api/search', '/rest/api/content'];") && !/method|POST|PUT|DELETE/.test(code));
  await p.click('.confluence-link');
  check('clicking it in slop runs nothing and says to drag it', (await p.textContent('.confluence-note')).includes('Drag it to your bookmarks bar') && (await p.url()) === `${site}/`);
  await p.click('#close-settings');

  // ---- pairing: the bookmarklet on a Confluence page opens slop ----
  const tab = await context.newPage();
  await tab.goto(`${CONFLUENCE_SITE}/wiki/display/OPS/Home`);
  const opened = context.waitForEvent('page');
  await tab.evaluate(code);
  const s = await opened;
  s.on('pageerror', (e) => errors.push(e.message));
  await s.waitForSelector(`${chip}:not(.off)`, { timeout: 10000 });
  check('the bookmarklet opens slop, which pairs with the tab and turns Confluence on for the open chat', await s.isVisible(chip) && s.url() === `${site}/#confluence`);
  await s.click('#attach-btn');
  check('the + menu offers Confluence, on', await s.isVisible(row) && (await s.getAttribute(row, 'aria-checked')) === 'true');
  await s.keyboard.press('Escape');
  await s.click('#settings-btn');
  await unfold(s, '#confluence-settings');
  check('Settings says which tab it reads through', (await s.textContent('#confluence-settings')).includes(`Connected through a tab on ${CONFLUENCE_SITE}`));
  await s.click('#close-settings');

  // ---- the tools ----
  // Seen once on CI: this reply never ended. What the fakes saw says where it stuck, if it happens again.
  await send(s, 'confluence tools').catch((e) => {
    throw new Error(`${e.message} Confluence saw: ${wiki.requests.join(', ') || 'nothing'}. `
      + `LiteLLM saw ${mock.requests.length} requests, the last "${mock.requests.at(-1)?.text}"`
      + ` with tools ${mock.requests.at(-1)?.toolNames.join(' ')}.`);
  });
  const sent = mock.requests.at(-1);
  check('the chat gets search and read, and a line about the site', ['confluence_search', 'confluence_read'].every((t) => sent.toolNames.includes(t))
    && sent.system.includes(`The user connected their Confluence (${CONFLUENCE_SITE}) to this chat, read-only.`));
  const [found, next, badCql, none, pageText, badId, missing, long, signedOut] = results();
  check('search lists page ids, titles, the space, when and a clean excerpt, and how to get more', found.startsWith('Results 1–10 of 12; more with start 10')
    && found.includes('[101] Deploy guide 1 · Operations · changed 2026-12-01 14:03 UTC\n  How to deploy & roll back, part 1') && !found.includes('@@@'));
  check('the next results start where asked', next.startsWith('Results 11–12 of 12\n') && next.includes('[111] Deploy guide 11'));
  check('a CQL error shows Confluence\'s own message', badCql === 'Error: Confluence answered HTTP 400: Could not parse cql : text ~ (');
  check('no results says so', none === 'No results for title ~ "nothing".');
  check('a page reads with its title, space, version and a link built from the address in Settings', pageText.startsWith('# Deploying\nSpace: Operations (OPS) · version 7, changed 2026-12-02 09:00 UTC by Dana Wu\n'
    + `${CONFLUENCE_SITE}/wiki/display/OPS/123\n`) && !pageText.includes('evil.example.test'));
  check('headings, bold and links (made whole) become Markdown', pageText.includes('# Deploying\n\nRun the **deploy** job, see [the jobs](https://wiki.example.test/wiki/display/OPS/Jobs) and [this](https://example.com/x).'));
  check('lists, nested ones indented, and numbered lists', pageText.includes('- First\n  - Nested\n- Second') && pageText.includes('1. One\n2. Two'));
  check('a table becomes a Markdown table, a | in a cell escaped', pageText.includes('| Env | Host |\n| --- | --- |\n| prod | a\\|b |'));
  check('a code block keeps its indent and spaces, fenced with its language', pageText.includes('```bash\nif true; then\n    echo  "hi"\nfi\n```'));
  check('quotes and images, and no scripts or styles', pageText.includes('> Careful.') && pageText.includes('[image: diagram]') && !pageText.includes('alert(1)') && !pageText.includes('color: red'));
  check('an id that isn\'t digits is refused with the form, asking Confluence nothing', badId === 'Error: give a page id exactly as confluence_search showed it: digits only, like "123456"');
  check('a missing page shows Confluence\'s message', missing === 'Error: Confluence answered HTTP 404: No content found with id: ContentId{id=999}');
  check('a long page is read from any line', long.includes('1500\tline 1500') && long.endsWith('(lines 1500–2000 of 2000)'));
  check('a sign-in page in place of an answer says the tab may be signed out', signedOut.startsWith('Error: Confluence answered HTTP 200. The tab may be signed out'));
  check('Confluence only saw GETs of the search and content addresses, under its own path', wiki.requests.length === 8
    && wiki.requests.every((r) => /^GET \/wiki\/rest\/api\/(search|content\/\d+)\?/.test(r)));

  // ---- the bookmarklet's own rules, whatever it's asked ----
  // slop's tab asks the Confluence tab directly (it's slop's opener), as a slop with a bug would.
  const ask = (path) => s.evaluate((p) => new Promise((resolve) => {
    addEventListener('message', function answer(e) {
      if (e.data?.type !== 'got' || e.data.id !== 'probe') return;
      removeEventListener('message', answer);
      resolve(e.data);
    });
    opener.postMessage({ bridge: 'slop-confluence', type: 'get', id: 'probe', path: p }, 'https://wiki.example.test');
  }), path);
  const before = wiki.requests.length;
  const other = await ask('/wiki/rest/api/user/current');
  const dots = await ask('/wiki/rest/api/content/../../admin/users');
  const elsewhere = await ask('https://other.example.test/wiki/rest/api/content/123');
  check('the bookmarklet refuses any other address, one that climbs out with .., and another site, fetching nothing', [other, dots, elsewhere].every((a) => a.error === 'not a read address') && wiki.requests.length === before);
  // A message from another page (here the Confluence tab itself, not slop) gets no answer and fetches nothing.
  await tab.evaluate(() => postMessage({ bridge: 'slop-confluence', type: 'get', id: 'x', path: '/wiki/rest/api/content/123' }, '*'));
  await tab.waitForTimeout(300);
  check('it answers nothing but slop\'s window', wiki.requests.length === before);

  // ---- Stop ends a request the tab never answers ----
  await s.fill('#input', 'confluence hang');
  await s.press('#input', 'Enter');
  await until(() => wiki.hold.length, 5000);
  await s.click('#send-btn');
  await idle(s);
  check('Stop ends a Confluence request that never answers', wiki.hold.length === 1 && !(await s.evaluate(() => document.getElementById('send-btn').classList.contains('stop'))));

  // ---- the tab goes away ----
  await tab.close();
  check('closing the Confluence tab greys the chip and hides the menu item', await until(() => s.isVisible(`${chip}.off`), 8000) && await s.isHidden(row));
  await send(s, 'echo hello');
  check('with the tab gone, the chat gets no Confluence tools', !mock.requests.at(-1).toolNames.some((t) => t.startsWith('confluence_')));
  await s.click(`${chip} button`);
  check('× turns it off for the chat', !(await s.$(chip)));

  // ---- a bridge from another address is refused ----
  // The bookmarklet may open another slop tab or reuse this one, as the browser chooses; the refusal shows in it.
  const stranger = await context.newPage();
  await stranger.goto('https://other.example.test/wiki/display/X/Home');
  await stranger.evaluate(code);
  const slops = () => context.pages().filter((t) => t.url().startsWith(site));
  const refused = (t) => t.evaluate(() => document.getElementById('notice').textContent.includes('A Confluence bridge from https://other.example.test was refused: the Confluence address in Settings is https://wiki.example.test, and its scheme, host and port have to match the tab\'s. Put https://other.example.test in Settings'));
  const told = await until(async () => (await Promise.all(slops().map(refused))).some(Boolean), 8000);
  check('a bridge from an address that isn\'t the one in Settings is refused, saying why', told && (await Promise.all(slops().map((t) => t.isHidden(row)))).every(Boolean));
  await stranger.close();

  // ---- other chats ----
  await s.click('#new-chat');
  check('a new chat starts with it off', !(await s.$(chip)));

  check('no errors in the browser console', errors.length === 0);
  for (const r of wiki.hold) await r.abort().catch(() => {});
  await context.close();
}
