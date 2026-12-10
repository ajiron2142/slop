// Read aloud (optional add-on): a finished reply has a Listen button and a reply being written has none;
// what's read leaves out code; the voice and the switch by the message box are kept; the voice really
// speaks, from the model and voices slop carries, and nothing is fetched from anywhere but slop itself;
// with the switch on, a new reply is read once it's finished. The full-size model, for a graphics card, is
// carried in parts under GitHub's 100 MB limit that join into the pinned file. (This browser has no
// graphics card, so it reads with the 8-bit model, as any browser without one does.)
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openApp, idle, send, until, unfold } from '../helpers.mjs';

const ONNX = new URL('../../vendor/kokoro/model/onnx/', import.meta.url);

export default async function ({ browser, site, mock, check }) {
  const names = readFileSync(new URL('model.onnx.parts', ONNX), 'utf8').split('\n').filter(Boolean);
  const parts = names.map((name) => readFileSync(new URL(name, ONNX)));
  const pinned = readFileSync(new URL('../../files.sha256', ONNX), 'utf8').match(/^(\w+) {2}model\/onnx\/model\.onnx$/m)?.[1];
  check('the full-size model\'s parts are each under 100 MB', parts.length > 1 && parts.every((b) => b.length < 100 * 1024 * 1024));
  check('and join into the model at its pinned checksum',
    Boolean(pinned) && createHash('sha256').update(Buffer.concat(parts)).digest('hex') === pinned);

  const { page: p, context, errors } = await openApp({ browser, site, mock });
  // Every request the page makes outside slop and the fake LiteLLM is stopped and noted.
  const outside = [];
  const ours = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(site) || url.startsWith(mock.url)) {
      if (url.includes('/vendor/kokoro/')) ours.push(url);
      return route.continue();
    }
    outside.push(url);
    return route.abort();
  });

  await send(p, 'echo hello there');
  check('a finished reply has a Listen button beside Copy',
    (await p.textContent('.msg.assistant .speak-btn')) === 'Listen'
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

  const pressed = () => p.getAttribute('#speak-auto', 'aria-pressed');
  check('the switch by the message box starts off', (await pressed()) === 'false');

  await p.click('#settings-btn');
  check('Settings has Read aloud in a fold of its own', (await unfold(p, '#speak-settings')) === 'Read aloud voice');
  const pickers = () => p.$$eval('#speak-settings .picker .model', (bs) => bs.map((b) => b.textContent));
  check('it has only the voice, starting as Heart', (await pickers()).join('|') === 'Heart · American woman');
  await p.click('#speak-settings .picker .model');
  await p.keyboard.type('Emma');
  await p.keyboard.press('Enter');
  check('picking a voice shows it', await until(async () => (await pickers()).join('|') === 'Emma · British woman'));

  // The real voice, from vendor/kokoro/: Try this voice turns into Stop once the first sound has come.
  await p.click('#speak-settings .speak-btn');
  const ok = await until(async () => (await p.textContent('#speak-settings .speak-btn')) === 'Stop', 120000);
  check('Try this voice speaks, with the model and voice slop carries', ok);
  if (!ok) console.log('     button:', await p.textContent('#speak-settings .speak-btn'), await p.getAttribute('#speak-settings .speak-btn', 'title'));
  check('it loaded the 8-bit model and Emma\'s voice from slop itself',
    ours.some((u) => u.endsWith('/vendor/kokoro/model/onnx/model_quantized.onnx'))
    && ours.some((u) => u.endsWith('/vendor/kokoro/voices/bf_emma.bin')));
  await p.click('#speak-settings .speak-btn');
  check('and Stop stops it', await until(async () => (await p.textContent('#speak-settings .speak-btn')) === 'Try this voice', 5000));
  await p.click('#close-settings');

  await p.click('#speak-auto');
  check('the switch turns on', (await pressed()) === 'true');
  // The setting is saved in the background; reload once it's there.
  await until(() => p.evaluate(async () => (await (await import('./app/config.js')).loadSettings()).speakAuto === true));
  await p.reload();
  await p.waitForSelector('#settings-btn');
  check('and stays on after a reload', (await pressed()) === 'true');
  await p.click('#settings-btn');
  await unfold(p, '#speak-settings');
  check('the voice is kept after a reload too', (await pickers()).join('|') === 'Emma · British woman');
  await p.click('#close-settings');

  await send(p, 'echo read me');
  const last = '.msg.assistant:last-of-type .speak-btn';
  check('with the switch on, a finished reply is read straight away',
    await until(async () => (await p.getAttribute(last, 'aria-pressed')) === 'true', 5000));
  await p.click('#speak-auto');
  check('turning the switch off stops it', (await pressed()) === 'false'
    && await until(async () => (await p.getAttribute(last, 'aria-pressed')) === 'false', 5000));

  check('the page lets WebAssembly run, which the voice needs',
    (await p.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes('script-src \'self\' \'wasm-unsafe-eval\''));
  check('nothing was fetched from outside slop', outside.length === 0);
  if (outside.length) console.log('    ', outside.slice(0, 5).join('\n     '));
  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.slice(0, 5).join('\n     '));
  await context.close();
}
