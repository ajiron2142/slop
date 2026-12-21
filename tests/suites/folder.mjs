// A local folder, read-only: the + menu, the chip, the tools loop, .gitignore, paths kept inside the
// folder, and the system prompt asking for patches.
import { openApp, send, stepsLine, until } from '../helpers.mjs';

// The browser's real folder picker can't be clicked by a test, so it's replaced with a real folder
// handle from the browser's private storage, holding a small sample project.
const fakePicker = async () => {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('project', { create: true });
  const write = async (d, name, text) => {
    const w = await (await d.getFileHandle(name, { create: true })).createWritable();
    await w.write(text);
    await w.close();
  };
  await write(dir, 'README.md', '# Project');
  await write(await dir.getDirectoryHandle('src', { create: true }), 'app.js', 'console.log("hi")');
  await write(await dir.getDirectoryHandle('node_modules', { create: true }), 'junk.js', 'x');
  await write(dir, '.gitignore', 'node_modules/\n*.log\n!keep.log\n');
  await write(dir, 'debug.log', 'timeout');
  await write(dir, 'keep.log', 'kept');
  const git = await dir.getDirectoryHandle('.git', { create: true });
  await write(git, 'HEAD', 'ref: refs/heads/feature/x\n');
  return dir;
};

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock }, { init: `window.showDirectoryPicker = ${fakePicker};` });

  await send(p, 'echo hello');
  check('without a folder, no tools are sent', mock.requests.at(-1).hasTools === false);

  await p.click('#attach-btn');
  check('+ opens the menu', await p.isVisible('#attach-menu'));
  await p.keyboard.press('Escape');
  check('Escape closes it', await p.isHidden('#attach-menu'));
  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("Connect folder")');
  check('the folder shows as a chip with its branch', await until(async () => (await p.textContent('#tray')).includes('project · feature/x')));

  await send(p, 'folder: what is in here?');
  const reply = await p.textContent('.msg.assistant:last-of-type .text');
  check('the listing follows .gitignore, ! lines included, and skips .git',
    reply.includes('FILES[project/.gitignore,project/keep.log,project/README.md,project/src/app.js]'));
  check('the model can read a file', reply.includes('APP[console.log("hi")]'));
  check('paths outside the folder are refused', reply.includes('paths must stay inside the folder'));
  check('the reply lists what it did', (await stepsLine(p)) === 'Listed project · Read project/src/app.js · read_file failed');
  check('the model is asked for patches, with paths from the repo root', mock.requests.at(-1).system.includes('without "project/"'));
  check('the steps fold away once the reply is done', !(await p.$eval('.msg.assistant:last-of-type .steps', (d) => d.open)));
  await p.click('.msg.assistant:last-of-type .steps > summary');
  await p.click('.msg.assistant:last-of-type .step.tool >> nth=1');
  check('a step opens to what was asked and what came back',
    (await p.textContent('.msg.assistant:last-of-type .step.tool >> nth=1')).includes('console.log("hi")'));

  // The folder is kept with its chat.
  await p.reload();
  await p.waitForSelector('#chat-list li .open');
  await p.click('#chat-list li .open');
  check('the folder comes back with its chat after a reload', await until(async () => (await p.textContent('#tray')).includes('project · feature/x')));

  await p.click('#tray .remove');
  await send(p, 'echo folder gone');
  check('taking the chip off takes the tools away', mock.requests.at(-1).hasTools === false);

  check('no errors on the page', errors.length === 0);
  if (errors.length) console.log(errors);
  await context.close();
}
