// Read aloud (optional add-on): a finished reply has a Read aloud button and a reply being written has
// none; what's read leaves out code; the voice and speed are saved; when the voice can't download, the
// button says so. The voice itself (Kokoro, from Hugging Face) never downloads here: every request to
// Hugging Face is stopped, so the suite is fast and needs no network.
import { openApp, idle, send, until, unfold } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const asked = [];
  await context.route('https://huggingface.co/**', (route) => {
    asked.push(route.request().url());
    return route.abort();
  });

  await send(p, 'echo hello there');
  check('a finished reply has a Read aloud button beside Copy',
    (await p.textContent('.msg.assistant .speak-btn')) === 'Read aloud'
    && (await p.$('.msg.assistant .speak-btn + .copy-reply')) !== null);

  await p.fill('#input', 'slow reply please');
  await p.press('#input', 'Enter');
  await p.waitForSelector('.msg.assistant.streaming');
  check('a reply being written has none yet', (await p.$('.msg.assistant.streaming .speak-btn')) === null);
  await idle(p);

  const read = await p.evaluate(async () => {
    const { speakable } = await import('/app/speak/speak.js');
    return speakable('# Plan\n\nFirst do this.\nThen that.\n\n```js\nconst x = 1;\n```\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |');
  });
  check('it reads the words as they show, a line per paragraph, item and row, and skips code',
    read === 'Plan\nFirst do this.\nThen that.\none\ntwo\na, b\n1, 2');

  await p.click('#settings-btn');
  check('Settings has Read aloud in a fold of its own', (await unfold(p, '#speak-settings')) === 'Read aloud voice and speed');
  const pickers = () => p.$$eval('#speak-settings .picker .model', (bs) => bs.map((b) => b.textContent));
  check('the voice starts as Heart at normal speed', (await pickers()).join('|') === 'Heart · American woman · A|1×');
  await p.click('#speak-settings .picker >> nth=0 >> .model');
  await p.keyboard.type('Emma');
  await p.keyboard.press('Enter');
  await p.click('#speak-settings .picker >> nth=1 >> .model');
  await p.keyboard.type('1.25');
  await p.keyboard.press('Enter');
  check('picking a voice and a speed shows them', await until(async () => (await pickers()).join('|') === 'Emma · British woman · B-|1.25×'));
  await p.click('#close-settings');
  await p.reload();
  await p.waitForSelector('#settings-btn');
  await p.click('#settings-btn');
  await unfold(p, '#speak-settings');
  check('and they\'re kept after a reload', (await pickers()).join('|') === 'Emma · British woman · B-|1.25×');

  check('the page lets WebAssembly run, which the voice needs',
    (await p.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes('script-src \'self\' \'wasm-unsafe-eval\''));

  // The voice can't download here, so trying it fails, and says so.
  const before = errors.length;
  await p.click('#speak-settings .speak-btn');
  check('Try this voice fails with a message when the voice can\'t download',
    await until(async () => (await p.textContent('#speak-settings .speak-btn')) === 'Voice failed', 20000));
  const why = await p.getAttribute('#speak-settings .speak-btn', 'title');
  check('the engine started and asked Hugging Face for the voice, so the failure is the download',
    asked.length > 0 && Boolean(why) && why !== 'The voice engine didn\'t start.');
  if (!asked.length || !why) console.log('     asked:', asked.length, 'why:', why);
  check('and then it\'s ready to try again', await until(async () => (await p.textContent('#speak-settings .speak-btn')) === 'Try this voice', 5000));

  // A download blocked on purpose logs its own network errors; everything before it must be clean.
  check('no errors in the browser console', before === 0);
  if (before) console.log('    ', errors.slice(0, before).join('\n     '));
  await context.close();
}
