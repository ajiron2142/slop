// A long paste becomes a chip the model searches, and patches show as a block whose "Copy for
// terminal" command really applies them. Anything that breaks the patch rules stays a code block.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { openApp, send, stepsLine, shot } from '../helpers.mjs';
import { PATCH, PATCH_BASE, PLAIN_BASE } from '../servers.mjs';

const LOG = Array.from({ length: 1200 }, (_, i) => {
  if (i === 600) return `line ${i + 1} ERROR database timeout`;
  return `line ${i + 1} INFO all good`;
}).join('\n');

// Runs a copied command in a new folder holding `files`, and returns what it printed and a reader.
function apply(command, files) {
  const repo = mkdtempSync(join(tmpdir(), 'slop-patch-'));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  let output = '';
  try {
    output = execFileSync('bash', ['-c', command], { cwd: repo, encoding: 'utf8' });
  } catch (e) {
    output = `failed: ${e.stderr || e.message}`;
  }
  const result = {};
  for (const path of [...Object.keys(files), 'src/retry.js', 'src/b.js']) {
    result[path] = null;
    if (existsSync(join(repo, path))) result[path] = readFileSync(join(repo, path), 'utf8');
  }
  rmSync(repo, { recursive: true, force: true });
  return { output, files: result };
}

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const reply = '.msg.assistant:last-of-type';
  const paste = (text) => p.evaluate((text) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', text);
    const e = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    document.getElementById('input').dispatchEvent(e);
    return e.defaultPrevented;
  }, text);
  const copied = async () => {
    await p.click(`${reply} .patch-copy`);
    await p.waitForFunction((sel) => document.querySelector(sel)?.textContent === 'Copied', `${reply} .patch-copy`);
    return p.evaluate(() => navigator.clipboard.readText());
  };

  // ---- paste ----
  check('a short paste is left alone', (await paste('one\ntwo\nthree')) === false);
  check('a long paste becomes a chip', (await paste(LOG)) === true && (await p.textContent('#tray')).includes('1,200 lines'));
  const before = mock.requests.length;
  await send(p, 'paste think: what failed?');
  const sent = mock.requests[before];
  check('the model gets the paste tools', sent.toolNames.includes('search_paste') && sent.toolNames.includes('read_paste'));
  check('the message carries a preview, not the whole paste', sent.sent.includes('line 1 INFO') && !sent.sent.includes('line 600 INFO') && sent.sent.length < 6000);
  const text = await p.textContent(`${reply} .text`);
  check('the model can search and read the paste', text.includes('601: line 601 ERROR database timeout') && text.includes('601\tline 601 ERROR'));
  check('the reply lists what it looked at', (await stepsLine(p)) === 'Searched paste for "ERROR" · Read paste lines 600–602');
  check('its thinking is kept with the steps', (await p.textContent(`${reply} .steps`)).includes('I should search for errors first.'));

  await p.click(`${reply} .steps > summary`);
  await p.click(`${reply} .step.tool >> nth=0`);
  await shot(p, '4-steps');

  // ---- when tool calls go wrong ----
  await send(p, 'pasteloop: keep looking');
  check('after 20 rounds of tool calls the model is asked to answer', (await p.textContent(`${reply} .text`)).includes('ANSWERED after 20 results'));
  await send(p, 'badjson: look');
  check('a call with broken arguments isn\'t run, and the model is told why', (await p.textContent(`${reply} .text`)).includes('weren\'t a valid JSON object'));
  await send(p, 'notools: look');
  check('a model that can\'t use tools says so', (await p.textContent('.msg.error:last-of-type .text')).includes('tools is not supported'));

  // ---- patches ----
  await send(p, 'patch: raise the timeout and add a retry');
  await shot(p, '7-patch');
  check('a patch shows its totals', (await p.textContent(`${reply} .patch-head`)) === 'Patch4 files+5 −4Copy for terminal');
  const rows = await p.$$eval(`${reply} .patch-file > summary`, (rs) => rs.map((r) => r.textContent));
  check('a row per file, new and deleted marked', rows.join('|') === 'config/route.yaml+1 −1|src/client.js+2 −1|src/retry.jsnew+2|docs/old.mddeleted−2');
  const command = await copied();
  check('Copy for terminal copies one git apply command', command === `git apply --recount --stat --summary --apply <<'END_OF_PATCH'\n${PATCH}END_OF_PATCH`);
  const applied = apply(command, PATCH_BASE);
  check('pasted in a terminal, it applies every file', applied.files['config/route.yaml'].includes('timeout: 60s')
    && applied.files['src/retry.js'] !== null && applied.files['docs/old.md'] === null
    && applied.output.includes('4 files changed, 5 insertions(+), 4 deletions(-)'));

  await send(p, 'patchbad: try it');
  check('a diff that isn\'t a patch stays a code block, with a note', !(await p.$(`${reply} .patch`)) && (await p.textContent(`${reply} .patch-note`)).includes('line 4 isn\'t part of a git patch'));
  await send(p, 'patchmarker: try it');
  check('a patch holding the end marker is refused', (await p.textContent(`${reply} .patch-note`)).includes('is the end marker'));
  await send(p, 'patchctrl: try it');
  check('a patch with a control character is refused', (await p.textContent(`${reply} .patch-note`)).includes('control character'));

  await send(p, 'patchplain: try it');
  const plain = apply(await copied(), PLAIN_BASE);
  check('a plain diff -u patch with ``` lines in it applies too', plain.files['README.md'] === '# Proj\n\n```sh\nnpm ci\n```\n'
    && plain.files['src/b.js'] === 'export const b = 3;\n' && plain.files['old.txt'] === null);

  // A paste is kept only until the page reloads.
  await p.reload();
  await p.click('#chat-list li .open');
  await p.waitForSelector('.msg.user');
  await send(p, 'echo after reload');
  const afterReload = mock.requests.at(-1);
  check('after a reload, the paste tools are gone', !afterReload.toolNames.includes('read_paste'));
  check('and the model is told why', afterReload.sent.includes('No longer available'));

  check('no errors on the page', errors.length === 0);
  if (errors.length) console.log(errors);
  await context.close();
}
