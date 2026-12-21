// Fork (optional add-on): Fork under a reply copies the chat up to that reply into a new chat, named like it
// plus "(fork)", and opens it; the original stays as it was, the model picker doesn't change, and the fork
// is a plain chat that is saved, answered from its own messages only, and kept through a reload.
import { openApp, send, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const count = () => p.$$eval('.msg', (ms) => ms.length);
  const users = () => p.$$eval('.msg.user .body', (bs) => bs.map((b) => b.textContent));
  // The open chat's name, as the chat list shows it.
  const title = () => p.textContent('#chat-list li.active .chat-open');

  await send(p, 'echo first question');
  await send(p, 'echo second question');
  check('each reply has a Fork button, just left of Copy', (await p.$$('.msg.assistant .reply-actions .fork-btn + .copy-reply')).length === 2);

  const original = await title();
  const model = await p.textContent('#model-picker .model');
  await p.click('.msg.assistant >> nth=0 >> .fork-btn');
  check('Fork opens a new chat named like the old one plus "(fork)"', await until(async () => (await title()) === `${original} (fork)`));
  check('it holds the messages up to and including that reply', (await count()) === 2 && (await users()).join('|') === 'echo first question');
  check('it is listed first and marked as the open chat', await p.evaluate(() => {
    const items = [...document.querySelectorAll('#chat-list li[data-id]')];
    return items.length === 2 && items[0].classList.contains('active') && items[0].textContent.includes('(fork)');
  }));
  check('the model picker doesn\'t change', (await p.textContent('#model-picker .model')) === model);
  check('the message box is ready to type in', await p.evaluate(() => document.activeElement?.id === 'input'));

  const asked = mock.requests.length;
  await send(p, 'echo asked in the fork');
  const sent = mock.requests.slice(asked).filter((r) => r.text === 'echo asked in the fork');
  check('a message in the fork sends only the fork\'s messages', sent.length === 1 && sent[0].sent.includes('echo first question') && !sent[0].sent.includes('echo second question'));
  check('and the fork keeps its name after its first reply', (await title()) === `${original} (fork)`);

  await p.click('#chat-list li:nth-child(2) .chat-open');
  await p.waitForFunction(() => document.querySelector('#chat-list li:nth-child(2)').classList.contains('active'));
  check('the original chat is unchanged', await until(async () => (await count()) === 4) && (await users()).join('|') === 'echo first question|echo second question');

  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]');
  await p.click('#chat-list li:nth-child(1) .chat-open');
  check('the fork is saved like any chat and comes back after a reload', await until(async () => (await title()) === `${original} (fork)` && (await count()) === 4));

  check('no page errors', errors.length === 0);
  await context.close();
}
