// Consult (optional add-on): a switch in the + menu, a chip with its own model picker, and a popover that
// asks that model about the open chat, back and forth. Above all: nothing asked or answered there reaches the
// chat, its saved copy, exports, the usage meter or what the next reply sends; closing it clears it.
import { openApp, send, idle, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, errors } = await openApp({ browser, site, mock });
  const row = '#attach-menu [data-action="consult"]';
  const chip = '#tray .tray-chip.consult';
  const pop = '#chat .consult-pop';
  const asked = (text) => mock.requests.filter((r) => r.text === text).at(-1);
  const ask = async (text) => {
    await p.fill('.consult-input', text);
    await p.press('.consult-input', 'Enter');
    await until(() => p.$eval('.consult-ask', (b) => b.textContent === 'Ask'), 10000);
  };
  // The saved chats' messages, as an export has them (a chat's title may still be on its way).
  const exported = () => p.evaluate(async () => JSON.stringify((await (await import('/app/storage.js')).exportAll()).chats.map((c) => c.messages)));

  await send(p, 'echo main one');

  // ---- the switch and the chip ----
  check('the + menu has a Consult switch, off', (await p.textContent(row)) === 'Consult' && (await p.getAttribute(row, 'aria-checked')) === 'false');
  check('no Consult chip while it is off', !(await p.$(chip)));
  await p.click('#attach-btn');
  await p.click(row);
  check('turning it on shows the chip and marks the switch', await p.isVisible(chip) && (await p.getAttribute(row, 'aria-checked')) === 'true');
  check('the menu stays open, like the other switches', await p.isVisible('#attach-menu'));
  await p.click('#attach-btn');
  const mainModel = await p.textContent('#model-picker .model');
  check('the chip\'s model starts as the chat\'s model', (await p.textContent(`${chip} .model`)) === mainModel);
  await p.click(`${chip} .model`);
  await p.keyboard.type('llama');
  await p.keyboard.press('Enter');
  await until(() => p.isHidden(`${chip} .picker-pop`));
  const consultModel = await p.textContent(`${chip} .model`);
  check('the chip has its own model picker', consultModel.startsWith('llama'));
  check('picking there leaves the chat\'s model alone', (await p.textContent('#model-picker .model')) === mainModel);

  // ---- asking ----
  const before = {
    count: await p.$$eval('#messages .msg', (n) => n.length),
    text: await p.textContent('#messages'),
    meter: await p.textContent('#meter-btn'),
    saved: await exported(),
  };
  await p.click(`${chip} .consult-open`);
  check('the chip opens the popover', await p.isVisible(pop));
  check('the popover names the model and says what it reads and that nothing is added to the chat',
    (await p.textContent('.consult-note')).includes(`Asks ${consultModel} with this chat's 2 messages`)
    && (await p.textContent('.consult-note')).includes('Nothing here is added to the chat'));
  await ask('echo CONSULT-Q1');
  const first = asked('echo CONSULT-Q1');
  check('the question goes to the chip\'s model', first?.model === consultModel);
  check('with no tools', first && !first.hasTools);
  check('with the chat copied after a line saying what it is, then the question',
    first?.roles.join() === 'system,user,assistant,user' && first.sent.includes('echo main one') && first.system.includes('on the side'));
  check('the answer shows in the popover with a Copy button',
    (await p.textContent('.consult-a')).includes('Got 0 image(s)') && await p.isVisible('.consult-copy'));
  await p.click('.consult-copy');
  await p.waitForSelector('.consult-copy:text-is("Copied")');
  check('Copy puts the answer on the clipboard', (await p.evaluate(() => navigator.clipboard.readText())) === 'Got 0 image(s), file: false');

  await ask('echo CONSULT-Q2');
  const second = asked('echo CONSULT-Q2');
  check('a follow-up carries the earlier question and answer',
    second?.roles.join() === 'system,user,assistant,user,assistant,user' && second.sent.includes('CONSULT-Q1'));

  // ---- nothing reaches the chat ----
  check('the chat shows no new messages', (await p.$$eval('#messages .msg', (n) => n.length)) === before.count
    && (await p.textContent('#messages')) === before.text);
  check('the usage meter is unchanged', (await p.textContent('#meter-btn')) === before.meter);
  const saved = await exported();
  check('the saved chat and exports are unchanged', saved === before.saved && !saved.includes('CONSULT'));

  // ---- Stop, and errors ----
  await p.fill('.consult-input', 'slow consult');
  await p.press('.consult-input', 'Enter');
  check('while it answers, Ask turns into Stop', await until(() => p.$eval('.consult-ask', (b) => b.textContent === 'Stop')));
  check('and the chat\'s own box stays free', !(await p.evaluate(() => document.getElementById('composer').classList.contains('busy'))));
  await p.click('.consult-ask');
  check('Stop ends it', await until(() => p.$eval('.consult-ask', (b) => b.textContent === 'Ask')));
  await ask('busyforever consult');
  check('an error shows in the popover', await until(() => p.isVisible('.consult-error'), 15000));
  await ask('echo CONSULT-Q3');
  const third = asked('echo CONSULT-Q3');
  check('a failed question is left out of the next one', third && !third.sent.includes('busyforever'));

  // ---- closing clears it ----
  await p.press('.consult-input', 'Escape');
  check('Escape closes the popover', await p.isHidden(pop));
  await p.click(`${chip} .consult-open`);
  check('opening it again starts empty', (await p.$$('.consult-q')).length === 0 && (await p.inputValue('.consult-input')) === '');
  await p.click('.consult-close');
  check('× closes it and Consult stays on', await p.isHidden(pop) && await p.isVisible(chip));

  await send(p, 'echo main two');
  const next = asked('echo main two');
  check('the chat\'s next request carries nothing from Consult, to the chat\'s model',
    next && !next.sent.includes('CONSULT') && !next.sent.includes('slow consult') && next.model !== consultModel);

  // ---- other chats ----
  await p.click(`${chip} .consult-open`);
  await p.click('#new-chat');
  check('moving to another chat closes the popover', await until(() => p.isHidden(pop)));
  await p.click(`${chip} .consult-open`);
  check('a new chat has nothing to copy', (await p.textContent('.consult-note')).includes('this chat\'s 0 messages'));
  await p.click('.consult-close');

  // ---- off ----
  await p.click(`${chip} .tray-remove`);
  check('the chip\'s × turns Consult off', !(await p.$(chip)) && (await p.getAttribute(row, 'aria-checked')) === 'false');
  await p.click('#attach-btn');
  await p.click(row);
  await p.click('#attach-btn');
  await p.reload();
  await p.waitForSelector('#model-picker .model:not([disabled])');
  check('it is not remembered: after a reload it is off', !(await p.$(chip)) && (await p.getAttribute(row, 'aria-checked')) === 'false');
  await idle(p);

  check('no errors on the page', errors.length === 0);
  await p.context().close();
}
