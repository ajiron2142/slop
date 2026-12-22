// The core: sending and streaming, the steps and endings under a reply, Stop, Retry, Edit, saved chats,
// the model list and usage line, safe markdown, themes, and deleting a chat.
import { openApp, send, idle, pickModel, until, shot } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  p.on('dialog', (d) => d.accept());
  const lastReply = () => p.textContent('.msg.assistant:last-of-type .text');
  const ending = async () => (await p.$('.msg.assistant:last-of-type .ending'))?.textContent() ?? '';

  check('a new chat shows a hint', (await p.textContent('#messages')).includes('Ask anything'));
  check('the model list comes from the proxy', (await p.$$('#model option')).length === 40);

  await send(p, 'hello there');
  check('a reply streams in and renders markdown', (await p.$('.msg.assistant .text h2')) !== null && (await lastReply()).includes('Done.'));
  check('code blocks get a Copy button', (await p.$$('.msg.assistant .code-copy')).length >= 2);
  check('the chat is saved and listed', await until(async () => (await p.$$('#chat-list li .open')).length === 1));
  check('the reply says which model wrote it', (await p.textContent('.msg.assistant .model')) === mock.requests.at(-1).model);

  await pickModel(p, 'gpt-4o-mini');
  await send(p, 'echo priced');
  check('the picked model is used', mock.requests.at(-1).model === 'gpt-4o-mini');
  check('the usage line shows context and cost', await until(async () => /of 128k \(\d+%\) · \$0\.\d\d/.test(await p.textContent('#usage'))));
  check('the chat gets a short title', await until(async () => (await p.textContent('#chat-title')) !== 'hello there'));

  await send(p, 'thinkonly please');
  check('thinking shows as a folded step', (await p.textContent('.msg.assistant:last-of-type .steps summary')) === 'Thinking');
  check('an empty answer says so', (await ending()).includes('answered with nothing'));

  await send(p, 'cut short');
  check('a cut-off reply says so', (await ending()).includes('length limit'));
  await send(p, 'filtered words');
  check('a filtered reply says so', (await ending()).includes('content filter'));
  await send(p, 'dropped midway');
  check('a reply whose connection ended says so', (await ending()).includes('connection ended'));

  await send(p, 'busy1 once');
  check('a busy proxy is tried again', (await lastReply()).includes('Done.'));
  await send(p, 'busyforever now');
  check('an error shows with Retry', await p.isVisible('.msg.error button:text-is("Retry")'));
  await send(p, 'echo after the error');
  check('errors are not sent back to the model', mock.requests.at(-1).roles.every((r) => ['system', 'user', 'assistant'].includes(r)));

  await send(p, 'xss attempt');
  check('nothing in a reply runs code', (await p.evaluate(() => window.__xss)) === undefined && !(await p.$('.msg.assistant script, .msg.assistant iframe')));

  // Stop, Retry, Edit.
  await p.fill('#input', 'slow reply');
  await p.press('#input', 'Enter');
  await p.waitForSelector('.msg.assistant:last-of-type .status');
  await p.waitForSelector('.msg.assistant:last-of-type .text p');
  check('while replying, the button is Stop and a status line shows', (await p.textContent('#send')) === 'Stop');
  await p.click('#send');
  await idle(p);
  check('Stop ends the reply and says so', await until(async () => (await ending()).includes('Stopped by you')));
  const before = mock.requests.length;
  await p.click('.msg.assistant:last-of-type button:text-is("Retry")');
  await idle(p);
  check('Retry asks again', mock.requests.length === before + 1 && (await lastReply()).includes('Done.'));
  await p.hover('.msg.user >> nth=-1');
  await p.click('.msg.user >> nth=-1 >> button:text-is("Edit")');
  await p.press('.msg .edit textarea', 'Escape');
  check('Esc cancels an edit', await until(async () => (await p.$('.msg .edit')) === null));
  await p.hover('.msg.user >> nth=-1');
  await p.click('.msg.user >> nth=-1 >> button:text-is("Edit")');
  await p.fill('.msg .edit textarea', 'echo edited');
  await p.press('.msg .edit textarea', 'Enter');
  await idle(p);
  check('Enter sends the edited text in place', mock.requests.at(-1).text === 'echo edited' && (await lastReply()).startsWith('Got 0 image'));

  // Saved across a reload.
  await p.waitForTimeout(300);
  const count = (await p.$$('.msg')).length;
  await p.reload();
  await p.waitForSelector('#chat-list li .open');
  await p.click('#chat-list li .open');
  check('chats come back after a reload', await until(async () => (await p.$$('.msg')).length === count));

  // Searching: the list keeps to the search while chats change, and says when nothing matches.
  await p.fill('#search', 'nomatchword');
  check('a search with no match says so', await until(async () => (await p.textContent('#chat-list')) === 'No matches'));
  await send(p, 'echo while searching');
  // The list is read again just after the reply is saved; nothing on the page shows when.
  await p.waitForTimeout(300);
  check('a reply keeps the chat list to the search', (await p.textContent('#chat-list')) === 'No matches');
  await p.fill('#search', '');
  check('clearing the search lists every chat again', await until(async () => (await p.$$('#chat-list li .open')).length === 1));

  // Themes, with a picture of each.
  await p.$eval('#messages', (m) => (m.scrollTop = 0));
  await shot(p, '1-default');
  await p.click('#settings-btn');
  check('each connector is folded under its name in Settings', (await p.$$eval('#connectors > details.connector', (folds) =>
    folds.map((f) => `${f.open} ${f.querySelector('summary').textContent}`).join(', '))) === 'false GitLab, false Microsoft 365, false MCP servers');
  await shot(p, '5-settings');
  await p.selectOption('#set-theme', 'linen');
  await p.click('#close-settings');
  await shot(p, '2-linen');
  await p.click('#settings-btn');
  await p.selectOption('#set-theme', 'bauhaus');
  check('a theme applies at once', (await p.getAttribute('html', 'data-theme')) === 'bauhaus');
  // Kept: saving to the browser's storage finishes just after; nothing on the page shows when.
  await p.waitForTimeout(300);
  await p.reload();
  check('and is kept', (await p.getAttribute('html', 'data-theme')) === 'bauhaus');
  await p.click('#chat-list li .open');
  await p.waitForTimeout(200);
  await p.$eval('#messages', (m) => (m.scrollTop = 0));
  await shot(p, '3-bauhaus');
  await p.setViewportSize({ width: 390, height: 800 });
  await shot(p, '6-phone');
  check('on a phone the chat title keeps its room beside the usage and the model',
    (await p.textContent('#usage')) !== '' && (await p.$eval('#chat-title', (t) => t.getBoundingClientRect().width)) > 120);
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click('#settings-btn');
  await p.selectOption('#set-theme', 'highlight');
  check('every theme in the list has its file', await p.$$eval('#set-theme option', (options) => options.every((o) =>
    !o.value || document.querySelector(`link[data-theme="${o.value}"]`))));
  // Its font loads only once the theme is on.
  await p.evaluate(() => document.fonts.ready.then(() => {}));
  await shot(p, '7-highlight-settings');
  // Its title strip and × stay at the top while Settings scrolls.
  await p.$$eval('#connectors details', (folds) => folds.forEach((f) => (f.open = true)));
  await p.$eval('#settings', (d) => (d.scrollTop = d.scrollHeight));
  check('in Highlight, Settings keeps its × at the top while it scrolls', await p.$eval('#settings', (d) =>
    d.scrollTop > 0 && Math.abs(d.querySelector('.close').getBoundingClientRect().top - d.getBoundingClientRect().top) < 10));
  await p.click('#close-settings');
  await p.$eval('#messages', (m) => (m.scrollTop = 0));
  await shot(p, '4-highlight');
  await p.setViewportSize({ width: 390, height: 800 });
  await shot(p, '8-highlight-phone');
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click('#settings-btn');
  await p.selectOption('#set-theme', '');
  await p.click('#close-settings');

  // A saved model that LiteLLM no longer lists gives way to the first one it does.
  await p.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('keyval-store');
    open.onsuccess = () => {
      const tx = open.result.transaction('keyval', 'readwrite');
      const saved = tx.objectStore('keyval').get('settings');
      saved.onsuccess = () => tx.objectStore('keyval').put({ ...saved.result, model: 'gone-model' }, 'settings');
      tx.oncomplete = () => {
        open.result.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  }));
  await p.reload();
  await p.waitForSelector('#model option[value]:not([value=""])', { state: 'attached' });
  const picker = await p.$eval('#model', (s) => ({ value: s.value, names: [...s.options].map((o) => o.value) }));
  check('a saved model LiteLLM no longer lists gives way to its first model',
    picker.value === picker.names[0] && !picker.names.includes('gone-model'));

  // The sidebar: ☰ hides and shows it on a wide screen, and slides it over a narrow one.
  const sidebarShown = () => p.$eval('.sidebar', (s) => s.getBoundingClientRect().width > 0 && s.getBoundingClientRect().right > 1);
  const menuLeft = () => p.$eval('#menu-btn', (b) => b.getBoundingClientRect().left);
  check('the bar runs across the whole top', await p.$eval('.bar', (b) => b.getBoundingClientRect().width === innerWidth));
  check('☰ sits at its far left', (await menuLeft()) < 30);
  await p.click('#menu-btn');
  check('☰ hides the sidebar on a wide screen', !(await sidebarShown()));
  check('and stays where it was', (await menuLeft()) < 30);
  await shot(p, '10-sidebar-hidden');
  await p.click('#menu-btn');
  check('and shows it again', await sidebarShown());
  await p.setViewportSize({ width: 390, height: 800 });
  check('on a narrow screen it starts hidden', await until(async () => !(await sidebarShown())));
  await p.click('#menu-btn');
  check('☰ slides it over a narrow screen', await until(sidebarShown));
  await shot(p, '9-phone-sidebar');
  await p.mouse.click(380, 400);
  check('tapping beside it closes it', await until(async () => !(await sidebarShown())));
  await p.setViewportSize({ width: 1280, height: 800 });

  // Settings closes when you press outside it, but not when a drag that began in a field ends there.
  await p.click('#settings-btn');
  const field = await p.$eval('#set-base-url', (i) => ({ x: i.getBoundingClientRect().x + 20, y: i.getBoundingClientRect().y + 10 }));
  await p.mouse.move(field.x, field.y);
  await p.mouse.down();
  await p.mouse.move(5, 5);
  await p.mouse.up();
  check('a drag out of a Settings field keeps Settings open', await p.isVisible('#settings[open]'));
  await p.mouse.click(5, 5);
  check('pressing outside Settings closes it', await until(async () => !(await p.$('#settings[open]'))));

  // Deleting.
  await p.hover('#chat-list li');
  await p.click('#chat-list li .remove');
  check('a chat can be deleted', await until(async () => (await p.$$('#chat-list li .open')).length === 0));
  check('an empty chat list says so', (await p.textContent('#chat-list')) === 'No chats yet');

  check('no errors on the page', errors.length === 0);
  if (errors.length) console.log(errors);
  await context.close();

  // On a tablet, a tap outside Settings only closes it: here the tap is right on ☰, under the dimmed page.
  const tablet = await browser.newContext({ viewport: { width: 1180, height: 820 }, isMobile: true, hasTouch: true });
  const tp = await tablet.newPage();
  await tp.goto(site);
  await tp.waitForSelector('#settings[open]');
  const menu = await tp.locator('#menu-btn').boundingBox();
  await tp.touchscreen.tap(menu.x + menu.width / 2, menu.y + menu.height / 2);
  check('on a tablet, a tap outside Settings closes it', await until(async () => !(await tp.$('#settings[open]'))));
  await tp.waitForTimeout(300); // kept: proves nothing else happens, so it gives a stray click time to land
  check('and doesn\'t press what\'s under it', await tp.$eval('.sidebar', (b) => b.getBoundingClientRect().width > 0));
  await tablet.close();

  // With the app's real security policy on (the checks above turn it off to reach the fake LiteLLM over
  // http): served over plain http on your own computer, like python3 -m http.server, config.json still
  // loads and a server on this computer can be reached.
  const strict = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  await strict.route('**/config.json', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ gitlabUrl: 'https://gitlab.local' }) }));
  const sp = await strict.newPage();
  await sp.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await sp.goto(site);
  await sp.waitForSelector('#settings[open]');
  check('served over http with the real security policy, config.json still applies', (await sp.inputValue('#set-gitlabUrl')) === 'https://gitlab.local');
  await sp.evaluate((url) => fetch(`${url}/v1/models`).catch(() => {}), mock.url);
  await sp.waitForTimeout(100); // violations are reported a moment later
  const broken = await sp.evaluate(() => window.__violations);
  check('served over http, the security policy lets the app reach a server on this computer', broken.length === 0);
  if (broken.length) console.log('    ', broken.join('\n     '));
  await strict.close();
}
