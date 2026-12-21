// Web pages from an allow list: saving the list in Settings (a bad pattern refused with the right form),
// the switch per chat in the + menu, "*.example.com" covering hosts under it but not example.com, pages
// read as plain text without their scripts and menus, finding lines, reading a long page a part at a
// time, and refusing what isn't allowed: another host, plain http, a redirect off the list, a site
// without CORS, a file that isn't text. Runs against fake sites answered inside the browser.
import { openApp, send, stepsLine, until } from '../helpers.mjs';

const GUIDE = '<!doctype html><html><head><title>Install guide</title><style>.x{color:red}</style></head><body>' +
  '<nav><a href="/">MENU-LINK</a></nav><h1>Install</h1><p>Run   <b>npm ci</b> to install.</p>' +
  '<script>window.__web = 1; "SECRET-SCRIPT"</script><ul><li>Node 22</li><li>Chromium</li></ul>' +
  '<p>See <a href="/next">the next page</a>.</p><footer>FOOTER-TEXT</footer></body></html>';
const LONG = Array.from({ length: 500 }, (_, i) => `line ${i + 1}`).join('\n');

// Fake sites: docs.example.com allows browser requests; api.example.com doesn't; example.com and
// evil.com count every request, so a check can see one was never made.
async function fakeSites(context) {
  const hits = { 'example.com': 0, 'evil.com': 0 };
  const cors = { 'Access-Control-Allow-Origin': '*' };
  await context.route('https://docs.example.com/**', (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/guide') return route.fulfill({ contentType: 'text/html; charset=utf-8', headers: cors, body: GUIDE });
    if (path === '/long') return route.fulfill({ contentType: 'text/plain', headers: cors, body: LONG });
    if (path === '/hop') return route.fulfill({ status: 302, headers: { ...cors, Location: 'https://evil.com/x' } });
    if (path === '/pic.png') return route.fulfill({ contentType: 'image/png', headers: cors, body: 'PNG' });
    return route.fulfill({ status: 404, headers: cors, body: 'no' });
  });
  await context.route('https://api.example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: 'NOCORS' }));
  for (const host of Object.keys(hits)) {
    await context.route(`https://${host}/**`, (route) => {
      hits[host]++;
      return route.fulfill({ contentType: 'text/plain', headers: cors, body: `PAGE FROM ${host}` });
    });
  }
  return hits;
}

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const hits = await fakeSites(context);
  // What the last tool call gave the model, as it was sent.
  const got = async () => JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').at(-1).content;
  const read = (url, more = '') => send(p, `rogue web_read {"url":"${url}"${more}}`);
  const note = () => p.textContent('#connectors .connector:last-child .note');

  await p.click('#attach-btn');
  check('no Web item in the + menu until sites are listed', !(await p.isVisible('#attach-menu button:has-text("Web")')));
  await p.keyboard.press('Escape');

  await p.click('#settings-btn');
  await p.click('#connectors summary:text-is("Web")');
  await p.fill('#set-webAllow', '*');
  await p.click('#connectors button:text-is("Save sites")');
  check('a pattern that isn\'t a site is refused with the right form', (await note()).includes('*.example.com'));
  await p.fill('#set-webAllow', '*.Example.com\n127.0.0.1');
  await p.click('#connectors button:text-is("Save sites")');
  check('the list is saved tidied', await until(async () => (await p.inputValue('#set-webAllow')) === '*.example.com, 127.0.0.1'));
  await p.click('#close-settings');

  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("Web")');
  check('turning it on for the chat shows a chip', await until(async () => (await p.textContent('#tray')).includes('Web')));

  await read('https://docs.example.com/guide');
  const sent = mock.requests.at(-1);
  check('the chat gets find and read, and is told the allowed sites', sent.toolNames.join() === 'web_find,web_read' && sent.system.includes('*.example.com'));
  const guide = await got();
  check('a page is read as plain text, title first', guide.includes('Title: Install guide') && guide.includes('# Install') && guide.includes('Run npm ci to install.') && guide.includes('- Node 22'));
  check('scripts, styles, menus and footers are left out', !guide.includes('SECRET-SCRIPT') && !guide.includes('color:red') && !guide.includes('MENU-LINK') && !guide.includes('FOOTER-TEXT'));
  check('a page\'s script never runs', !(await p.evaluate(() => window.__web)));
  check('a relative link is given in full', guide.includes('(https://docs.example.com/next)'));
  check('the step names the page', (await stepsLine(p)).startsWith('Read https://docs.example.com/guide'));

  await send(p, 'rogue web_find {"url":"https://docs.example.com/long","query":"^line 4[0-9]{2}$"}');
  const found = await got();
  check('find gives numbered matching lines, capped, with the count', found.includes('400\tline 400') && found.includes('100 lines match; showing 50') && !found.includes('line 399'));
  await read('https://docs.example.com/long');
  const first = await got();
  check('a long page comes a part at a time, saying where the next starts', first.includes('200\tline 200') && !first.includes('line 250') && first.includes('next: start_line 201'));
  await read('https://docs.example.com/long', ',"start_line":450');
  check('start_line reads a later part', (await got()).includes('450\tline 450'));

  await read('https://example.com/');
  check('*.example.com doesn\'t cover example.com itself', (await got()).includes('isn\'t on the allow list') && hits['example.com'] === 0);
  await read('https://evil.com/');
  check('a host off the list is never asked', (await got()).includes('isn\'t on the allow list') && hits['evil.com'] === 0);
  await read('http://docs.example.com/guide');
  check('plain http is refused', (await got()).includes('only https'));
  await read('https://docs.example.com/hop');
  check('a redirect off the list is refused', (await got()).includes('evil.com isn\'t on the allow list') && !(await got()).includes('PAGE FROM evil.com'));
  const expected = errors.length;
  await read('https://api.example.com/page');
  check('a site that blocks browser requests says so', (await got()).includes('CORS') && !(await got()).includes('NOCORS'));
  await read('https://docs.example.com/pic.png');
  check('a file that isn\'t text is refused', (await got()).includes('image/png, not text'));
  await read('docs.example.com/guide');
  check('an address that isn\'t full shows the right form', (await got()).includes('https://docs.example.com/page'));

  await p.click('#tray .remove');
  await send(p, 'echo web gone');
  check('taking the chip off takes the tools away', mock.requests.at(-1).hasTools === false);

  // Blocking the site without CORS logs its own error in the console.
  const unexpected = errors.slice(expected).filter((e) => !/CORS|Access-Control|Failed to load|302/.test(e));
  check('no errors on the page', errors.slice(0, expected).length === 0 && unexpected.length === 0);
  if (unexpected.length) console.log(unexpected);
  await context.close();
}
