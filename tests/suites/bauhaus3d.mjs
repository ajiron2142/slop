// Bauhaus 3D (CSS-only theme): it switches on only its own stylesheet, the empty chat keeps the plain
// line, the header shows the open chat's name (as plain Bauhaus does), a reply is shown once with its
// text unchanged, and leaving the theme puts the plain header back.
// Removed along with styles/themes/bauhaus-3d.css.
import { openApp, send } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, errors } = await openApp({ browser, site, mock });
  const pickTheme = async (name) => {
    await p.click('#settings-btn');
    await p.click('#theme-picker .model');
    await p.keyboard.type(name);
    await p.keyboard.press('Enter');
    await p.click('#close-settings');
    // The theme is applied the moment it's picked; this waits for Settings to finish closing.
    await p.waitForSelector('#settings', { state: 'hidden' });
  };
  await pickTheme('bauhaus 3d');
  check('Bauhaus 3D switches on only its own stylesheet', await p.evaluate(() => [...document.querySelectorAll('link[data-theme]')].filter((l) => l.media === 'all').map((l) => l.dataset.theme).join() === 'bauhaus3d'));
  check('Bauhaus 3D keeps the plain empty-chat line', (await p.textContent('#messages .empty')).trim() === 'Start a conversation.');

  await send(p, 'echo hello');
  const nameShown = async () => (await p.textContent('#chat-name')).trim() === (await p.textContent('#chat-list li.active .chat-open')).trim() && await p.isVisible('#chat-name') && !(await p.isVisible('.chat-word'));
  check('the header shows the open chat\'s name', await nameShown());
  check('a finished reply is shown once, its words as the model wrote them', (await p.$$('.msg.assistant')).length === 1 && (await p.textContent('.msg.assistant .body')).includes('Got 0 image'));

  await pickTheme('bauhaus');
  check('plain Bauhaus shows the chat\'s name too', await nameShown());

  await pickTheme('default');
  check('leaving the theme puts the header back', await p.isVisible('.chat-word') && !(await p.isVisible('#chat-name')));
  check('no errors', errors.length === 0);
}
