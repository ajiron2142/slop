// Read aloud (optional add-on): a finished reply has a Listen button and a reply being written has none;
// what's read leaves out code; the voice and the switch by the message box are kept; the voice comes from
// the meep files slop carries, which match their checksums, and nothing is fetched from anywhere but slop
// itself; with the switch on, a new reply is read once it's finished. meep needs WebGPU: a browser with it
// speaks (the button turns into Stop), and one without it says Voice failed and why.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { openApp, idle, send, until, unfold } from '../helpers.mjs';

const MEEP = new URL('../../vendor/meep/', import.meta.url);

export default async function ({ browser, site, mock, check }) {
  const sums = readFileSync(new URL('SHA256SUMS', MEEP), 'utf8').split('\n').filter(Boolean)
    .map((line) => line.split(/ +/));
  const hash = (name) => createHash('sha256').update(readFileSync(new URL(name, MEEP))).digest('hex');
  check('meep\'s files match their checksums',
    sums.length > 0 && sums.every(([sum, name]) => hash(name) === sum));

  const { page: p, context, errors } = await openApp({ browser, site, mock });
  // Every request the page makes outside slop and the fake LiteLLM is stopped and noted.
  const outside = [];
  const ours = [];
  await context.route('**/*', (route) => {
    const url = route.request().url();
    if (url.startsWith(site) || url.startsWith(mock.url)) {
      if (url.includes('/vendor/meep/')) ours.push(url);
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
  check('it has only the voice, starting as Lady Maria', (await pickers()).join('|') === 'Lady Maria · British woman');
  await p.click('#speak-settings .picker .model');
  await p.keyboard.type('Heart');
  await p.keyboard.press('Enter');
  check('picking a voice shows it', await until(async () => (await pickers()).join('|') === 'Heart · American woman'));

  // The real voice, from vendor/meep/: Stop once it's speaking, or Voice failed without WebGPU.
  const gpu = await p.evaluate(async () => Boolean(await navigator.gpu?.requestAdapter()));
  const tryText = () => p.textContent('#speak-settings .speak-btn');
  await p.click('#speak-settings .speak-btn');
  if (gpu) {
    const ok = await until(async () => (await tryText()) === 'Stop', 120000);
    check('Try this voice speaks, with the model and voice slop carries', ok);
    check('it loaded Heart\'s voice from slop itself', ours.some((u) => u.endsWith('/vendor/meep/heart.safetensors')));
    await p.click('#speak-settings .speak-btn');
    check('and Stop stops it', await until(async () => (await tryText()) === 'Try this voice', 5000));
  } else {
    check('without WebGPU, Try this voice says it failed and why',
      await until(async () => (await tryText()) === 'Voice failed', 10000)
      && (await p.getAttribute('#speak-settings .speak-btn', 'title')).includes('WebGPU'));
    check('it read meep\'s voice list from slop itself', ours.some((u) => u.endsWith('/vendor/meep/meep.json')));
  }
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
  check('the voice is kept after a reload too', (await pickers()).join('|') === 'Heart · American woman');
  await p.click('#close-settings');

  await send(p, 'echo read me');
  const last = '.msg.assistant:last-of-type .speak-btn';
  const started = async () => (await p.getAttribute(last, 'aria-pressed')) === 'true'
    || (await p.textContent(last)) === 'Voice failed';
  check('with the switch on, a finished reply is read straight away', await until(started, 5000));
  await p.click('#speak-auto');
  check('turning the switch off stops it', (await pressed()) === 'false'
    && await until(async () => (await p.getAttribute(last, 'aria-pressed')) === 'false', 5000));

  check('the page still allows no WebAssembly', !(await p.getAttribute('meta[http-equiv="Content-Security-Policy"]', 'content')).includes('wasm'));
  check('nothing was fetched from outside slop', outside.length === 0);
  if (outside.length) console.log('    ', outside.slice(0, 5).join('\n     '));
  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.slice(0, 5).join('\n     '));
  await context.close();
}
