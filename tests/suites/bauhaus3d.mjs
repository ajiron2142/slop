// Bauhaus 3D (optional theme + add-ons): the empty chat shows slop's game message only in this
// theme, a chat with messages never does, the header shows the chat's name, every reply is shown
// a second time word by word (a temporary comparison), and every other theme keeps the plain look.
// Removed along with styles/themes/bauhaus-3d.css, app/bauhaus-games.js and app/bauhaus-extras.js.
import { openApp, send } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, errors } = await openApp({ browser, site, mock });
  const pickTheme = async (name) => {
    await p.click('#settings-btn');
    await p.click('#theme-picker .model');
    await p.keyboard.type(name);
    await p.keyboard.press('Enter');
    await p.click('#close-settings');
    await p.waitForTimeout(200);
  };
  const shown = () => p.evaluate(() => [...document.querySelectorAll('#messages > .empty .g-game')].filter((g) => !g.hidden).length);

  check('other themes keep the plain empty-chat line', (await p.textContent('#messages .empty')).trim() === 'Start a conversation.' && !(await p.$('.b3-hello')));
  await pickTheme('bauhaus 3d');
  check('Bauhaus 3D shows one game in a slop message in the empty chat', await p.isVisible('#messages > .empty .b3-hello') && (await shown()) === 1);
  check('Bauhaus 3D switches on only its own stylesheet', await p.evaluate(() => [...document.querySelectorAll('link[data-theme]')].filter((l) => l.media === 'all').map((l) => l.dataset.theme).join() === 'bauhaus3d'));

  await send(p, 'echo hello');
  check('a chat with messages has no game', !(await p.$('#messages .b3-hello')));
  check('the header shows the open chat\'s name', (await p.textContent('.chat-title')).trim() === (await p.textContent('#chat-list li.active .chat-open')).trim());
  check('the reply is shown again word by word, the same words', await p.$eval('.msg.assistant', (m) => m.querySelector('.b3-twin')?.inert === true && m.querySelector('.b3-twin-body').textContent === m.querySelector(':scope > .body').textContent));
  check('your messages are not shown twice', !(await p.$('.msg.user .b3-twin')));

  await p.click('#new-chat');
  await p.waitForSelector('#messages > .empty .b3-hello');
  check('a new chat gets the game again', (await shown()) === 1);

  await pickTheme('default');
  check('leaving the theme brings back the plain line', (await p.textContent('#messages .empty')).trim() === 'Start a conversation.' && !(await p.$('.b3-hello')));
  check('leaving the theme puts the header back and drops the second copies', (await p.textContent('.chat-title')).trim() === 'Chat' && !(await p.$('.b3-twin')));
  check('no errors', errors.length === 0);
}
