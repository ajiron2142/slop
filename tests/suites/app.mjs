// The core app: settings, model picker, streaming, markdown and code blocks, attachments,
// chats and search, themes, the collapsible sidebar and the phone layout.
import { openApp, idle, send, until, PNG } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock }, { connect: false });

  check('settings opens on first visit', await p.evaluate(() => document.getElementById('settings').open));
  await p.fill('#set-base-url', mock.url);
  await p.fill('#set-api-key', 'sk-test');
  await p.click('#save-settings');
  await p.waitForSelector('#model-picker .model:not([disabled])');
  check('save shows status', (await p.textContent('#settings-status')).includes('Saved'));
  // Chrome takes the text box before a password field as its username, form or no form: the key has a
  // form of its own with its own username, so a model search is never saved as one.
  check('the API key has its own form and username, so password managers never pair it with another box', await p.evaluate(() => {
    const key = document.getElementById('set-api-key');
    const user = key.form?.querySelector('input[autocomplete="username"]');
    return key.type === 'password' && Boolean(user) && [...key.form.elements].filter((x) => x.tagName === 'INPUT').length === 2
      && document.querySelector('.picker-search').type === 'search';
  }));
  await p.press('#set-api-key', 'Enter');
  check('Enter in the key box doesn\'t close or reload anything', await p.evaluate(() => document.getElementById('settings').open));
  await p.click('#close-settings');

  // Model picker: 40 models, searchable, keyboard, recent group.
  check('model picker shows a model', (await p.textContent('#model-picker .model')) === 'claude-haiku');
  await p.click('#model-picker .model');
  await p.keyboard.type('mini');
  check('search filters the model list', (await p.$$('#model-picker .picker-option')).length === 10);
  await p.keyboard.press('Enter');
  check('model picked by keyboard', await until(async () => (await p.textContent('#model-picker .model')).includes('mini')));
  await p.click('#model-picker .model');
  check('recent models listed first', (await p.textContent('#model-picker .picker-list')).startsWith('Recent'));
  const chosen = await p.$$eval('#model-picker .picker-option', (lis) => lis.map((li) => [li.getAttribute('aria-selected'), getComputedStyle(li.querySelector('.mark')).fontWeight, getComputedStyle(li).backgroundColor, getComputedStyle(li.querySelector('.mark'), '::after').content]));
  check('the chosen model is marked like any choice: a tinted row, semibold, no line; the rest plain', chosen.some(([sel]) => sel === 'true')
    && chosen.every(([sel, w, bg, line]) => line === 'none' && (sel === 'true' ? w === '600' && bg !== 'rgba(0, 0, 0, 0)' : w === '400' && bg === 'rgba(0, 0, 0, 0)')));
  await p.keyboard.press('Escape');

  // Streaming and markdown.
  await p.fill('#input', 'show me tricky markdown');
  await p.press('#input', 'Enter');
  check('send turns into stop while streaming', await until(() => p.evaluate(() => document.getElementById('send-btn').classList.contains('stop'))));
  await idle(p);
  const md = await p.evaluate(() => {
    const last = [...document.querySelectorAll('.msg.assistant')].at(-1);
    const pre = last.querySelector('.code pre');
    return {
      codes: last.querySelectorAll('.code').length, table: !!last.querySelector('table'), heading: !!last.querySelector('h2'),
      nested: !!last.querySelector('li .code'), scrolls: pre.scrollWidth > pre.clientWidth, copyInsidePre: !!last.querySelector('pre .copy'),
    };
  });
  check('code blocks get a header with Copy', md.codes === 2 && !md.copyInsidePre);
  check('table, heading and code inside a list render', md.table && md.heading && md.nested);
  check('long code lines scroll inside the block', md.scrolls);
  const who = await p.$eval('.msg.assistant .who', (w) => [w.textContent, w.title]);
  check('a reply is labelled Model, with the exact model it came from on hover', who[0] === 'Model' && who[1] === await p.textContent('#model-picker .model'));
  await p.waitForFunction(() => document.querySelector('.msg.assistant .body pre .hljs-keyword'));
  check('code blocks get syntax colours', await p.evaluate(() => {
    const k = document.querySelector('.msg.assistant .body pre .hljs-keyword');
    return getComputedStyle(k).color !== getComputedStyle(k.closest('code')).color;
  }));
  await p.click('.msg.assistant .code .copy');
  check('Copy puts the exact code on the clipboard', (await p.evaluate(() => navigator.clipboard.readText())).startsWith('def hello(name):'));
  await p.click('.msg.assistant .copy-reply');
  await p.waitForSelector('.msg.assistant .copy-reply:text-is("Copied")');
  const copied = await p.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const html = await (await item.getType('text/html')).text();
    const text = await (await item.getType('text/plain')).text();
    return { html, text };
  });
  check('Copy reply puts formatted HTML on the clipboard for Teams and Outlook', copied.html.includes('<h2') && copied.html.includes('<table') && /<pre style="[^"]*background:#f6f8fa/.test(copied.html));
  check('…and the markdown as plain text', copied.text.startsWith("Here's a tricky reply.") && copied.text.includes('## A heading'));
  // Selecting part of a reply and pressing Ctrl+C copies its words and formatting, never the theme.
  await p.evaluate(() => { const body = document.querySelector('.msg.assistant .body'); const r = document.createRange(); r.selectNodeContents(body); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await p.keyboard.press('Control+C');
  const part = await p.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    return { html: await (await item.getType('text/html')).text(), text: await (await item.getType('text/plain')).text() };
  });
  await p.evaluate(() => getSelection().removeAllRanges());
  check('copying part of a reply copies its formatting with no theme in it', part.html.includes('<h2') && part.html.includes('<table') && /<pre style="[^"]*background:#f6f8fa/.test(part.html)
    && !/class=|rgb\(|var\(--/.test(part.html) && !part.html.includes('<button') && part.text.startsWith("Here's a tricky reply."));

  // Model output can never run code here: every known trick is stripped before it's shown (DOMPurify).
  await send(p, 'xss: try everything');
  // Kept: this proves no trick ever runs, and some (a broken image's onerror) would fire a moment later.
  await p.waitForTimeout(300);
  const safe = await p.$eval('.msg.assistant:last-of-type .body', (b) => ({
    ran: window.__xss ?? 0,
    tags: [...b.querySelectorAll('script, iframe')].length, // a plain <svg> may stay; its handlers may not
    handlers: [...b.querySelectorAll('*')].some((el) => [...el.attributes].some((a) => a.name.startsWith('on') || a.name === 'style')),
    jsLinks: [...b.querySelectorAll('a')].some((a) => /^\s*javascript:/i.test(a.getAttribute('href') ?? '')),
    links: [...b.querySelectorAll('a[href^="https:"]')].every((a) => a.target === '_blank' && a.rel === 'noopener noreferrer'),
    text: b.textContent.includes('bold') && b.querySelector('strong') !== null,
  }));
  check('model output can\'t run code: no scripts, frames, event handlers, inline styles or javascript: links survive', safe.ran === 0 && safe.tags === 0 && !safe.handlers && !safe.jsLinks);
  check('while ordinary formatting still shows, and links open in a new tab without access to this one', safe.text && safe.links);
  check('Copy stays visible while scrolling a long block', await p.evaluate(() => {
    const pane = document.getElementById('messages');
    const code = [...document.querySelectorAll('.msg.assistant .code')].at(-1);
    pane.scrollTop += code.getBoundingClientRect().top - pane.getBoundingClientRect().top + 400;
    const btn = code.querySelector('.copy').getBoundingClientRect();
    const box = pane.getBoundingClientRect();
    return btn.top >= box.top && btn.bottom <= box.bottom && code.getBoundingClientRect().top < box.top;
  }));

  // Long code lines scroll inside their block in every theme; the conversation never scrolls sideways.
  const wide = await p.evaluate(async () => {
    const { listThemes, applyTheme } = await import('./app/theme.js');
    const pane = document.getElementById('messages');
    const bad = [];
    for (const { id } of listThemes()) {
      applyTheme(id);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      if (pane.scrollWidth > pane.clientWidth + 1) bad.push(id || 'default');
    }
    applyTheme('');
    return bad;
  });
  check(`no theme makes the conversation scroll sideways${wide.length ? ` (${wide.join(', ')})` : ''}`, wide.length === 0);

  // Sidebar collapse.
  await p.click('#collapse-btn');
  check('sidebar collapses to a rail', await until(() => p.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().width < 70)));
  await p.click('#collapse-btn');
  check('sidebar expands again', await until(() => p.evaluate(() => document.querySelector('.sidebar').getBoundingClientRect().width > 200)));

  // Attachments: button, paste, drop, size and type checks.
  await p.setInputFiles('#file-input', [
    { name: 'pic.png', mimeType: 'image/png', buffer: PNG },
    { name: 'notes.md', mimeType: 'text/markdown', buffer: Buffer.from('# Notes\nsome text') },
  ]);
  check('attach button adds two chips', await until(async () => (await p.$$('.tray-chip')).length === 2));
  await p.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], 'pasted.png', { type: 'image/png' }));
    document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  });
  check('pasting an image attaches it', await until(async () => (await p.$$('.tray-chip')).length === 3));
  const drop = (name, type, text) => p.evaluate(([name, type, text]) => {
    const dt = new DataTransfer();
    dt.items.add(new File([text], name, { type }));
    const chat = document.getElementById('chat');
    for (const t of ['dragenter', 'dragover', 'drop']) chat.dispatchEvent(new DragEvent(t, { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, [name, type, text]);
  await drop('data.csv', 'text/csv', 'a,b\n1,2');
  check('dropping a file attaches it', await until(async () => (await p.$$('.tray-chip')).length === 4));
  await drop('doc.pdf', 'application/pdf', 'x');
  // Kept: the PDF must stay out of the tray, and a poll would pass before it could be added.
  await p.waitForTimeout(200);
  check('unsupported files are refused with a notice', (await p.$$('.tray-chip')).length === 4 && (await p.textContent('#notice')).includes('doc.pdf'));
  await p.click('.tray-chip:nth-child(3) .tray-remove');
  check('× removes an attachment', (await p.$$('.tray-chip')).length === 3);
  await send(p, 'echo files');
  const sent = mock.requests.at(-1);
  check('API gets the image and the inlined text files', sent.images === 1 && sent.hasFile && sent.model.includes('mini'));
  check('the system prompt starts with the date and time zone', /^Today is \w+day, \w+ \d{1,2}, \d{4}\. The user's time zone is .+ \(UTC[+-]\d\d:\d\d\)\.$/m.test(sent.system.split('\n')[0]));
  // A tool runs only if this reply offered it; any other call gets an error back, and the reply goes on.
  await send(p, 'rogue made_up_tool {}');
  check('a tool that wasn\'t offered isn\'t run: the model is told, and the reply goes on', (await p.textContent('.msg.assistant:last-of-type .body')).startsWith("GOT[Error: made_up_tool isn't available in this chat"));
  // Prompt caching: every request marks the system prompt and its newest message (yours, or the tool
  // results of the round before), so the provider can reuse all it has read before; nothing else is marked.
  const round = mock.requests.at(-1);
  const twoMarks = (r) => r.roles[0] === 'system' && r.marked.join() === `0,${r.roles.length - 1}`;
  check('each request marks the system prompt and the newest message for caching, nothing else', twoMarks(sent) && sent.roles.at(-1) === 'user' && twoMarks(round) && round.roles.at(-1) === 'tool');
  // A tool result's mark goes on the message, which LiteLLM puts on Anthropic's tool_result block (a mark on
  // its text would end up inside that block, where it may be ignored); its text stays plain.
  check('a tool result carries its cache mark on the message itself, its text left as plain text', round.markedAs.at(-1) === 'tool:message:text' && sent.markedAs.at(-1) === 'user:part:parts');
  check('your message is sent exactly as you typed it', !/Today is|app-note|Current date/.test(sent.sent.split('"role":"user"').slice(1).join('')));
  check('the time is not saved or shown in the chat', !(await p.textContent('#messages')).includes('Current date'));
  check('sent message shows thumbnail and file chips', (await p.$$('.msg.user .file-thumb')).length === 1 && (await p.$$('.msg.user .file-chip')).length === 2);

  // Stop, chat list, search.
  await p.click('#new-chat');
  await p.fill('#input', 'second chat');
  await p.press('#input', 'Enter');
  // Stop is pressed mid-reply, once some of it has arrived.
  await p.waitForFunction(() => document.querySelector('.msg.assistant.streaming .body')?.textContent.length > 0);
  await p.click('#send-btn');
  check('Stop ends streaming', await until(async () => !(await p.evaluate(() => document.getElementById('send-btn').classList.contains('stop')))));

  // Sending while a reply is being written: it stops where it is, stays, and goes on with your message.
  const isStop = () => p.evaluate(() => document.getElementById('send-btn').classList.contains('stop'));
  const asked = mock.requests.length;
  await p.fill('#input', 'slow story please');
  await p.press('#input', 'Enter');
  await p.waitForFunction(() => document.querySelector('.msg.assistant.streaming .body')?.textContent.length > 20);
  check('mid-reply, with the box empty, the button is Stop', await isStop());
  await p.fill('#input', 'echo and make it rhyme');
  check('with something typed it\'s Send again, and says where it goes', !(await isStop()) && (await p.getAttribute('#send-btn', 'aria-label')) === 'Send, into the reply being written');
  await p.press('#input', 'Enter');
  await idle(p);
  const went = mock.requests.slice(asked);
  const carried = JSON.parse(went[1]?.sent ?? '[]');
  const kept = await p.$$eval('.msg', (ms) => ms.slice(-3).map((m) => [m.classList[1], m.querySelector('.body').textContent, m.querySelector('.reply-note')?.textContent ?? '']));
  check('the reply stops where it is, stays, and says it was interrupted', kept[0][0] === 'assistant' && kept[0][1].length > 10 && kept[0][1].length < 500 && kept[0][2] === 'Interrupted.' && kept[1][0] === 'user' && kept[1][1] === 'echo and make it rhyme');
  check('the model gets what it wrote so far, then your message, and carries on', went.length === 2 && carried.at(-2).role === 'assistant' && kept[0][1].startsWith(carried.at(-2).content.slice(0, 10)) && carried.at(-1).content === 'echo and make it rhyme' && kept[2][1].startsWith('Got 0 image(s)'));

  // A provider that's busy (429, 5xx, 529) before anything streams is asked again, at most twice.
  const tries = (text) => mock.requests.filter((r) => r.text === text).length;
  await p.fill('#input', 'busy1 once');
  await p.press('#input', 'Enter');
  await p.waitForFunction(() => document.getElementById('notice').textContent.includes('Trying again in 2 s'));
  check('a busy provider is asked again after 2 s, and the notice says so', (await p.textContent('#notice')).startsWith('The model is busy (HTTP 529: Overloaded)'));
  await idle(p);
  check('then the reply arrives, and the notice goes', tries('busy1 once') === 2 && (await p.isHidden('#notice')) && !(await p.$('.msg.error')) && (await p.textContent('.msg.assistant:last-of-type .body')).length > 20);
  await send(p, 'busyforever please');
  check('it gives up after two more tries and shows the provider\'s error', tries('busyforever please') === 3 && (await p.textContent('.msg.error')).includes('HTTP 529: Overloaded') && (await p.isHidden('#notice')));
  await p.click('.msg.error .retry').catch(() => {});
  await idle(p);
  await p.fill('#input', 'busy1 then stop');
  await p.press('#input', 'Enter');
  await p.waitForFunction(() => document.getElementById('notice').textContent.includes('Trying again'));
  await p.click('#send-btn');
  await p.waitForTimeout(2500); // kept: proves no retry happens, so it outlasts the 2 s the retry would wait
  check('Stop during the wait cancels the retry', tries('busy1 then stop') === 1 && !(await p.evaluate(() => document.getElementById('send-btn').classList.contains('stop'))) && (await p.isHidden('#notice')));
  check('both chats are listed', (await p.$$('#chat-list li')).length === 2);
  await p.fill('#search', 'deliberately long');
  // Kept: both chats may match, so the found list can look like the full one and a poll would pass at once.
  await p.waitForTimeout(400);
  check('search finds chats by message text', (await p.$$('#chat-list li[data-id]')).length >= 1);
  await p.fill('#search', 'zzzz');
  check('search shows when nothing matches', await until(async () => (await p.textContent('#chat-list')).includes('No matches')));
  await p.fill('#search', '');
  // The full list is back before the next steps pick chats from it.
  await p.waitForFunction(() => !document.getElementById('chat-list').textContent.includes('No matches'));

  // Renaming: double-click a title.
  const names = () => p.$$eval('#chat-list .chat-open', (xs) => xs.map((x) => x.textContent));
  const before = await names();
  await p.dblclick('#chat-list li:nth-child(2) .chat-open');
  check('double-clicking a chat\'s title edits it, with the old name selected', await p.evaluate(() => {
    const input = document.querySelector('#chat-list .chat-rename');
    return Boolean(input) && input.value.length > 0 && input.selectionStart === 0 && input.selectionEnd === input.value.length;
  }));
  await p.keyboard.press('Escape');
  check('Esc keeps the old name', !(await p.$('.chat-rename')) && (await names()).join() === before.join());
  await p.dblclick('#chat-list li:nth-child(2) .chat-open');
  await p.keyboard.press('Backspace');
  await p.keyboard.press('Enter');
  check('an empty name isn\'t saved; it stays open for one', await p.isVisible('.chat-rename'));
  await p.keyboard.type('Renamed chat');
  await p.keyboard.press('Enter');
  await p.waitForFunction(() => [...document.querySelectorAll('#chat-list .chat-open')].some((x) => x.textContent === 'Renamed chat'));
  check('Enter saves the new name', (await names())[1] === 'Renamed chat' && (await names())[0] === before[0]);
  // Themes and persistence.
  await p.click('#settings-btn');
  await p.click('#theme-picker .model');
  await p.keyboard.type('mono');
  await p.keyboard.press('Enter');
  check('theme applies to sidebar, chat and settings', await until(() => p.evaluate(() => [...document.querySelectorAll('.themed')].every((n) => n.classList.contains('theme-monokai')))));
  await p.click('#close-settings');
  await send(p, 'echo a second message');
  const bars = await p.$$eval('.msg.user .body', (bodies) => bodies.map((b) => getComputedStyle(b).borderRightColor));
  check('in Monokai every message of yours has the blue bar', bars.length > 1 && bars.every((c) => c === 'rgb(97, 175, 239)'));

  // In every theme the empty message box is already the height typing gives it, centred with Send.
  for (const theme of ['linen', 'bauhaus', 'default', 'mono']) {
    await p.click('#settings-btn');
    await p.click('#theme-picker .model');
    await p.keyboard.type(theme);
    await p.keyboard.press('Enter');
    await p.click('#close-settings');
    // Kept: the sizes below are measured, and the new theme's fonts and transitions may still be settling.
    await p.waitForTimeout(200);
    const fresh = await p.$eval('#input', (t) => t.getBoundingClientRect().height);
    await p.fill('#input', 'a');
    await p.fill('#input', '');
    const typed = await p.$eval('#input', (t) => t.getBoundingClientRect().height);
    const mid = (sel) => p.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return r.top + r.height / 2; });
    check(`${theme === 'mono' ? 'monokai' : theme}: the empty message box fits before typing, centred with Send`, fresh === typed && Math.abs((await mid('#input')) - (await mid('#send-btn'))) <= 2);
    if (theme === 'bauhaus') {
      // Moved here from the Bauhaus 3D suite when that theme was removed.
      const name = (await p.textContent('#chat-name')).trim();
      const active = (await p.textContent('#chat-list li.active .chat-open')).trim();
      const nameShown = name === active && await p.isVisible('#chat-name') && !(await p.isVisible('.chat-word'));
      check('bauhaus: the header shows the open chat\'s name', nameShown);
      check('bauhaus: Send\'s arrow sits in the middle of its circle', await p.$eval('#send-btn', (b) => {
        const r = b.getBoundingClientRect();
        const a = getComputedStyle(b, '::before');
        const gap = `${(r.height - 20) / 2}px`; // the same space above and beside it
        return a.maskImage !== 'none' && a.marginTop === gap && a.marginBottom === gap && a.marginLeft === `${(r.width - 20) / 2}px`;
      }));
    }
    if (theme === 'default') {
      check('leaving Bauhaus puts the plain header back', await p.isVisible('.chat-word') && !(await p.isVisible('#chat-name')));
    }
  }
  // New chat's +, the sidebar button and the settings gear are in the same place open or closed, so the mouse never moves.
  const spots = () => p.evaluate(() => ['#collapse-btn', '#new-chat .icon', '#settings-btn .icon'].map((sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return `${Math.round(b.x)},${Math.round(b.y)}`; }).join(' '));
  const open = await spots();
  // The chat takes its new width the moment the sidebar starts to slide, so it doesn't rewrap as it moves.
  const atClick = await p.evaluate(() => { document.getElementById('collapse-btn').click(); return document.getElementById('chat').getBoundingClientRect().width; });
  // Kept: the slide must be over before measuring; early on, a chat that never took its width would match too.
  await p.waitForTimeout(300);
  const settled = await p.evaluate(() => ({ width: document.getElementById('chat').getBoundingClientRect().width, held: document.getElementById('chat').style.width }));
  check('the chat takes its new width at once while the sidebar slides, then lets go', Math.abs(atClick - settled.width) < 1 && settled.held === '');
  const twice = await p.evaluate(() => new Promise((done) => { // clicked again mid-slide: still the width it ends with
    const b = document.getElementById('collapse-btn'), chat = document.getElementById('chat');
    b.click();
    setTimeout(() => { b.click(); done(chat.getBoundingClientRect().width); }, 60);
  }));
  // Kept: the buttons must be in place once the slide is over, not just at some moment during it.
  await p.waitForTimeout(300);
  check('and clicked again halfway, it takes the width it ends with', Math.abs(twice - settled.width) < 1);
  check('New chat\'s +, the sidebar button and the settings gear stay in the same place when the sidebar closes', (await spots()) === open);
  check('the sidebar slides open and shut, quickly', await p.evaluate(() => getComputedStyle(document.getElementById('app')).transitionProperty.includes('grid-template-columns') && parseFloat(getComputedStyle(document.getElementById('app')).transitionDuration) <= 0.2));
  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]', { state: 'attached' });
  check('collapsed sidebar is remembered', await p.evaluate(() => document.getElementById('app').classList.contains('collapsed')));
  check('theme and chats are remembered', await p.evaluate(() => document.getElementById('chat').classList.contains('theme-monokai')) && (await p.$$('#chat-list li[data-id]')).length === 2);
  check('and so is a chat\'s new name', (await p.textContent('#chat-list')).includes('Renamed chat'));

  // Phone layout.
  await p.setViewportSize({ width: 390, height: 844 });
  await p.waitForSelector('#menu-btn', { state: 'visible' });
  await p.click('#menu-btn');
  check('menu button opens the chat list on a phone', await until(() => p.evaluate(() => document.getElementById('app').classList.contains('sidebar-open'))));
  const isOpen = () => p.evaluate(() => document.getElementById('app').classList.contains('sidebar-open'));
  await p.click('#collapse-btn');
  // Kept: the wide-window setting must stay as it is, which a poll can't show.
  await p.waitForTimeout(300);
  check('the sidebar\'s own button closes it, and leaves the wide-window setting alone', !(await isOpen()) && await p.evaluate(() => document.getElementById('app').classList.contains('collapsed')));
  await p.click('#menu-btn');
  await p.waitForFunction(() => document.getElementById('app').classList.contains('sidebar-open'));
  await p.keyboard.press('Escape');
  check('Escape closes it too', !(await isOpen()));
  check('nothing scrolls sideways on a phone', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  // Unsent drafts: kept per chat, and for the next new one, through switching chats and reloads.
  await p.setViewportSize({ width: 1280, height: 800 }); // back to a wide window, with the chat list in view
  if (await p.evaluate(() => document.getElementById('app').classList.contains('collapsed'))) await p.click('#collapse-btn');
  // The sidebar has finished sliding open, so the chat list can be clicked.
  await p.waitForFunction(() => {
    const app = document.getElementById('app');
    return !app.classList.contains('collapsed') && !app.getAnimations().length;
  });
  const box = () => p.inputValue('#input');
  const openFirst = async () => { // and wait until it has loaded
    await p.click('#chat-list li:nth-child(1) .chat-open');
    await p.waitForFunction(() => document.querySelector('#chat-list li:nth-child(1)').classList.contains('active') && document.querySelector('.msg'));
  };
  await p.click('#new-chat');
  await p.fill('#input', 'half-written question');
  await openFirst();
  const otherBefore = await box();
  await p.fill('#input', 'a draft for this chat');
  await p.click('#new-chat');
  check('switching chats keeps each one\'s unsent text', otherBefore === '' && (await box()) === 'half-written question');
  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]');
  const afterReload = await box();
  await openFirst();
  check('and a reload keeps them too (this tab only)', afterReload === 'half-written question' && (await box()) === 'a draft for this chat');
  await p.press('#input', 'Enter');
  await idle(p);
  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]');
  await openFirst();
  check('a sent draft is gone', (await box()) === '');
  await p.click('#new-chat');
  await p.fill('#input', '');
  await p.dispatchEvent('#input', 'input');

  // Export, then Import, gives back the chat: its title state, attachments (paste chips without their
  // text), and each reply's pictures. What Import doesn't know, or gets in the wrong form, is left out.
  const trip = await p.evaluate(async () => {
    const store = await import('./app/storage.js');
    const pic = '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>';
    const meta = { id: 'roundtrip', title: 'Round trip', created: 1, updated: 2, titled: true, sandbox: true };
    const messages = [
      { role: 'user', content: 'see the log', ts: 10, files: [{ kind: 'paste', id: 'p1', lines: 1200, name: '1.2k lines' }, { kind: 'text', name: 'a.txt', text: 'hi' }] },
      { role: 'assistant', content: 'here', ts: 11, pictures: [pic, 42, '<b>not a picture</b>'], stats: { model: 'x' }, odd: 'field' },
    ];
    await store.saveChat(meta, messages);
    const exported = JSON.parse(JSON.stringify(await store.exportAll()));
    await store.deleteChat('roundtrip');
    await store.importData(exported);
    const back = { meta: (await store.listChatMeta()).find((m) => m.id === 'roundtrip'), messages: await store.loadMessages('roundtrip') };
    await store.deleteChat('roundtrip');
    return { back, pic };
  });
  const [you, model] = trip.back.messages;
  check('Import gives back what Export saved: the title state, paste chips (no text) and pictures', trip.back.meta.titled === true
    && JSON.stringify(you.files) === JSON.stringify([{ kind: 'paste', id: 'p1', lines: 1200, name: '1.2k lines' }, { kind: 'text', name: 'a.txt', text: 'hi' }])
    && JSON.stringify(model.pictures) === JSON.stringify([trip.pic]) && you.ts === 10 && model.ts === 11);
  check('and leaves out what it doesn\'t restore or doesn\'t know', !('sandbox' in trip.back.meta) && !('stats' in model) && !('odd' in model));
  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.join('\n     '));
  await context.close();

  await onAPhone({ browser, site, mock, check });
}

// On a phone: Settings fits the visible screen, a picker opens without the keyboard and stays open
// while the keyboard comes and goes (the height changes), and taps don't flash a tinted box.
async function onAPhone({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock }, { viewport: { width: 390, height: 560 }, connect: false, phone: true });
  const box = await p.locator('#settings').boundingBox();
  check('on a phone, Settings fits the screen, its top and bottom both in view', box.y >= 0 && box.y + box.height <= 560 && box.x >= 0 && box.x + box.width <= 390);
  await p.$eval('#settings', (d) => { d.scrollTop = d.scrollHeight; });
  check('and scrolls to its last line', await p.$eval('#settings .hint', (h) => h.getBoundingClientRect().bottom <= innerHeight));
  // Theme near the bottom of the screen, as on a phone.
  await p.$eval('#settings', (d) => { d.scrollTop += document.querySelector('#theme-picker .model').getBoundingClientRect().bottom - 540; });
  await p.tap('#theme-picker .model');
  const pop = await p.locator('#theme-picker .picker-pop').boundingBox();
  check('near the bottom of the screen, a picker opens upward, all of it in view', pop.y >= 0 && pop.y + pop.height <= (await p.locator('#theme-picker .model').boundingBox()).y);
  check('a picker opens without bringing up the keyboard', await p.isVisible('#theme-picker .picker-pop') && !(await p.$eval('#theme-picker .picker-search', (s) => s === document.activeElement)));
  await p.setViewportSize({ width: 390, height: 300 });
  await p.waitForTimeout(100); // kept: proves the picker stays open, so it must give it time to close
  check('it stays open when the keyboard changes the height', await p.isVisible('#theme-picker .picker-pop'));
  await p.setViewportSize({ width: 390, height: 560 }); // the keyboard goes away
  const before = await p.textContent('#theme-picker .model');
  await p.tap('#theme-picker .picker-option >> nth=1');
  check('and a theme can be picked', await p.isHidden('#theme-picker .picker-pop') && (await p.textContent('#theme-picker .model')) !== before);
  await p.tap('#theme-picker .model');
  await p.setViewportSize({ width: 600, height: 560 });
  check('a picker still closes when the width changes', await until(() => p.isHidden('#theme-picker .picker-pop')));
  await p.tap('#close-settings');
  await p.tap('#attach-btn');
  await p.tap('#attach-btn');
  const bg = (sel) => p.$eval(sel, (b) => getComputedStyle(b).backgroundColor);
  check('a tapped icon button doesn\'t stay highlighted: it looks like one never touched', (await bg('#attach-btn')) === (await bg('#menu-btn')));
  check('taps don\'t flash a tinted box', await p.$eval('#settings button', (b) => getComputedStyle(b).webkitTapHighlightColor === 'rgba(0, 0, 0, 0)'));
  check('no errors on the phone', errors.length === 0);
  await context.close();

  // With the app's real security policy on (the other checks turn it off to reach the fake LiteLLM
  // over http): copying part of a reply breaks none of its rules.
  const strict = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  const sp = await strict.newPage();
  await sp.addInitScript(() => { window.__violations = []; document.addEventListener('securitypolicyviolation', (e) => window.__violations.push(`${e.violatedDirective} ${e.blockedURI}`)); });
  await sp.goto(site);
  await sp.waitForSelector('#settings[open]');
  await sp.click('#close-settings');
  await sp.evaluate(() => {
    const msg = Object.assign(document.createElement('article'), { className: 'msg assistant', innerHTML: '<div class="body"><p>Some <strong>bold</strong> text</p><table><tr><th>a</th></tr><tr><td>1</td></tr></table></div>' });
    document.getElementById('messages').replaceChildren(msg);
    const r = document.createRange(); r.selectNodeContents(msg.querySelector('.body')); getSelection().removeAllRanges(); getSelection().addRange(r);
  });
  await sp.keyboard.press('Control+C');
  await sp.evaluate(async () => (await import('./app/copy.js')).replyHtml('| a | b |\n| --- | --- |\n| 1 | `x` |\n\n```js\nlet y\n```')); // what Copy reply puts in
  await sp.waitForTimeout(100); // violations are reported a moment later
  const broken = (await sp.evaluate(() => window.__violations)).filter((v) => !v.includes('config.json'));
  check('with the real security policy on, copying part of a reply, or a whole one, breaks none of its rules', broken.length === 0 && (await sp.evaluate(() => navigator.clipboard.readText())).includes('Some bold text'));
  if (broken.length) console.log('    ', broken.join('\n     '));
  await strict.close();
}
