// 3D models (optional add-on): off by default; switched on, the model is told about OpenSCAD and a finished
// reply's openscad block shows as a 3D preview with Download STL, built in the browser with BOSL2. A model
// that doesn't build shows OpenSCAD's errors. Switched off again, the block is plain code.
import { openApp, send } from '../helpers.mjs';

// Loading the engine and building take a few seconds on a slow machine.
const BUILD = { timeout: 60000 };

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const reply = '.msg.assistant:last-of-type';

  // ---- off by default ----
  await send(p, 'scad a block');
  check('off by default, the model isn\'t told about OpenSCAD', !mock.requests.at(-1).system.includes('OpenSCAD'));
  check('and an openscad block stays a plain code block', await p.isVisible(`${reply} .code`) && !(await p.$(`${reply} .scad`)));

  // ---- switched on ----
  await p.click('#settings-btn');
  check('the switch is in Settings, off', await p.isVisible('#set-scad') && !(await p.isChecked('#set-scad')));
  await p.check('#set-scad');
  await p.click('#close-settings');
  await p.waitForSelector(`${reply} .scad`);
  check('switching it on turns the chat\'s block into a 3D model at once', true);

  await send(p, 'scad the part again');
  const system = mock.requests.at(-1).system;
  check('switched on, the model is told to write OpenSCAD in an openscad block', system.includes('```openscad block'));
  check('and that BOSL2 is there', system.includes('include <BOSL2/std.scad>'));
  await p.waitForSelector(`${reply} .scad-view:not([hidden])`, BUILD);
  check('the part builds with BOSL2 and shows its size', (await p.textContent(`${reply} .scad-status`)) === '40 × 20 × 6 mm');
  check('the preview is drawn', await p.$eval(`${reply} .scad-view`, (c) => c.width > 0 && c.height > 0));
  check('the code is in a closed fold', await p.$eval(`${reply} .scad-code`, (d) => !d.open && d.textContent.includes('cuboid(')));

  // ---- Download STL ----
  const [download] = await Promise.all([p.waitForEvent('download'), p.click(`${reply} .scad-download`)]);
  const stl = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stl) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const triangles = bytes.readUInt32LE(80);
  check('Download STL gives a binary STL', download.suggestedFilename() === 'model.stl' && bytes.length === 84 + triangles * 50 && triangles > 12);

  // ---- a model that doesn't build ----
  await send(p, 'scadbad a broken part');
  await p.waitForSelector(`${reply} .scad-log:not([hidden])`, BUILD);
  check('a model that doesn\'t build says so', (await p.textContent(`${reply} .scad-status`)) === 'Couldn\'t build it');
  check('with OpenSCAD\'s error', (await p.textContent(`${reply} .scad-log`)).includes('ERROR'));
  check('and its code open to read', await p.$eval(`${reply} .scad-code`, (d) => d.open));
  check('and no download', !(await p.$(`${reply} .scad-download`)));

  // ---- switched off again ----
  await p.click('#settings-btn');
  await p.uncheck('#set-scad');
  await p.click('#close-settings');
  check('switched off, the blocks are plain code again', !(await p.$('.scad')) && (await p.$$('.code')).length === 3);

  check('no errors on the page', errors.length === 0);
  await context.close();
}
