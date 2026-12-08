// 3D models (optional connector): off by default, turned on per chat from the + menu. On, the model gets one
// tool, make_3d_model (the whole model in OpenSCAD), and hears back only the size or OpenSCAD's errors. A
// model that builds goes into the reply as an openscad block, shown as a 3D preview with Download STL, built
// in the browser with BOSL2. Turned off, the blocks are plain code again.
import { openApp, send } from '../helpers.mjs';

// Loading the engine and building take a few seconds on a slow machine.
const BUILD = { timeout: 60000 };

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const reply = '.msg.assistant:last-of-type';
  const row = '#attach-menu [data-action="scad"]';
  const chip = '#tray .scad-chip';
  const sentFor = (text) => mock.requests.filter((r) => r.text === text);

  // ---- off by default ----
  await p.click('#settings-btn');
  check('there\'s no switch for it in Settings', !(await p.$('#set-scad')) && !(await p.textContent('#settings')).includes('Add-ons'));
  await p.click('#close-settings');
  await p.click('#attach-btn');
  check('the + menu offers 3D models, off', await p.isVisible(row) && (await p.getAttribute(row, 'aria-checked')) === 'false');
  await p.keyboard.press('Escape');
  await send(p, 'scad a part');
  const off = mock.requests.at(-1);
  check('off, the model gets no 3D tool and isn\'t told about it', !off.toolNames.includes('make_3d_model') && !off.system.includes('make_3d_model'));
  await send(p, 'scadtext a block');
  check('and an openscad block it writes stays plain code', await p.isVisible(`${reply} .code`) && !(await p.$(`${reply} .scad`)));

  // ---- turned on for this chat ----
  await p.click('#attach-btn');
  await p.click(row);
  check('turning it on shows a chip and ticks the menu item', await p.isVisible(chip) && (await p.getAttribute(row, 'aria-checked')) === 'true');
  await p.keyboard.press('Escape');
  await p.waitForSelector(`${reply} .scad`);
  check('the chat\'s openscad block turns into a 3D model at once', true);

  await send(p, 'scad the part');
  await p.waitForSelector(`${reply} .scad-view:not([hidden])`, BUILD);
  const on = sentFor('scad the part');
  check('on, the model gets the make_3d_model tool', on[0].toolNames.includes('make_3d_model'));
  check('and is told about it in the system prompt', on[0].system.includes('make_3d_model'));
  check('the tool takes only the code and says BOSL2 is there', await p.evaluate(async () => {
    const { SCAD_TOOL } = await import('/app/scad/scad.js');
    return SCAD_TOOL.function.description.includes('include <BOSL2/std.scad>')
      && Object.keys(SCAD_TOOL.function.parameters.properties).join() === 'code';
  }));
  check('the model gets back only the size', on[1]?.sent.includes('Built: 40 × 20 × 6 mm') && !on[1]?.sent.includes('solid'));
  check('the part builds with BOSL2 and shows its size', (await p.textContent(`${reply} .scad-status`)) === '40 × 20 × 6 mm');
  check('the preview is drawn', await p.$eval(`${reply} .scad-view`, (c) => c.width > 0 && c.height > 0));
  check('the code is in a closed fold', await p.$eval(`${reply} .scad-code`, (d) => !d.open && d.textContent.includes('cuboid(')));
  check('the reply goes on after the model', (await p.textContent(`${reply} .body`)).includes('Print it flat.'));

  // ---- Download STL ----
  const [download] = await Promise.all([p.waitForEvent('download'), p.click(`${reply} .scad-download`)]);
  const stl = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stl) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  const triangles = bytes.readUInt32LE(80);
  check('Download STL gives a binary STL', download.suggestedFilename() === 'model.stl' && bytes.length === 84 + triangles * 50 && triangles > 12);

  // ---- the model fixes its own code ----
  await send(p, 'scadfix a part with a typo');
  await p.waitForSelector(`${reply} .scad-view:not([hidden])`, BUILD);
  const fix = sentFor('scadfix a part with a typo');
  check('a model that doesn\'t build sends OpenSCAD\'s error back to the model', fix[1]?.sent.includes('OpenSCAD couldn\'t build it') && fix[1]?.sent.includes('ERROR'));
  check('which fixes it, and only the model that built is in the reply', fix.length === 3 && (await p.$$(`${reply} .scad`)).length === 1);

  // ---- next turn ----
  await send(p, 'hello again');
  const history = JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'assistant').map((m) => m.content).join();
  check('later turns see the model\'s code in its earlier replies, to change it', history.includes('```openscad') && history.includes('cuboid('));

  // ---- a block the model wrote itself that doesn't build ----
  await send(p, 'scadtextbad a broken part');
  await p.waitForSelector(`${reply} .scad-log:not([hidden])`, BUILD);
  check('shows that it couldn\'t build it, with OpenSCAD\'s error', (await p.textContent(`${reply} .scad-status`)) === 'Couldn\'t build it' && (await p.textContent(`${reply} .scad-log`)).includes('ERROR'));
  check('and its code open, with no download', await p.$eval(`${reply} .scad-code`, (d) => d.open) && !(await p.$(`${reply} .scad-download`)));

  // ---- off again, per chat ----
  await p.click(`${chip} button`);
check('the chip\'s × turns it off: the blocks are plain code again', !(await p.$(chip)) && !(await p.$('.scad')) && (await p.$$eval('.code-lang', (l) => l.filter((x) => x.textContent === 'openscad').length)) === 4);
  await send(p, 'scad once more');
  check('and the model has no 3D tool again', !mock.requests.at(-1).toolNames.includes('make_3d_model'));
  await p.click('#attach-btn');
  await p.click(row);
  await p.keyboard.press('Escape');
  await p.click('#new-chat');
  check('it\'s on per chat: a new chat starts with it off', !(await p.$(chip)));

  check('no errors on the page', errors.length === 0);
  await context.close();
}
