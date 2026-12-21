// Runs every test suite in a headless browser against a fake LiteLLM.
//   npm test                 (after: npm install, npx playwright install chromium)
//   or, with only Docker:    see tests/README.md
// Prints PASS/FAIL per check and exits with an error if anything failed.
import { chromium } from 'playwright';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import { startSite, startMock } from './servers.mjs';
import app from './suites/app.mjs';
import folder from './suites/folder.mjs';
import paste from './suites/paste.mjs';
import gitlab from './suites/gitlab.mjs';
import m365 from './suites/m365.mjs';
import mcp from './suites/mcp.mjs';
import web from './suites/web.mjs';

const SUITES = { app, folder, paste, gitlab, m365, mcp, web };

const args = process.argv.slice(2);
const all = args.includes('--all'); // print every check, not just the failures
const only = args.filter((a) => a !== '--all'); // e.g. `npm test -- folder` runs one suite

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const site = await startSite(root);
const mock = await startMock();
const browser = await chromium.launch();
let passed = 0;
let failed = 0;

for (const [name, suite] of Object.entries(SUITES)) {
  if (only.length && !only.includes(name)) continue;
  // One line per suite; each failing check (or, with --all, every check) under it.
  const lines = [];
  let ok = 0;
  let bad = 0;
  const check = (label, pass) => {
    if (pass) {
      ok++;
    } else {
      bad++;
    }
    if (!pass || all) {
      let mark = 'FAIL';
      if (pass) mark = 'PASS';
      lines.push(`  ${mark}  ${label}`);
    }
  };
  try {
    await suite({ browser, site: site.url, mock, check });
  } catch (e) {
    bad++;
    // Playwright's message says what it was waiting for on a later line.
    const waiting = e.message.split('\n').find((l) => l.includes('waiting for')) ?? '';
    lines.push(`  FAIL  stopped early: ${e.message.split('\n')[0]} ${waiting.trim()}`);
  }
  let status = 'ok  ';
  let failedNote = '';
  if (bad) {
    status = 'FAIL';
    failedNote = `, ${bad} failed`;
  }
  console.log(`${status}  ${name}: ${ok} passed${failedNote}`);
  if (lines.length) console.log(lines.join('\n'));
  passed += ok;
  failed += bad;
}

await browser.close();
site.close();
mock.close();
console.log(`\n${passed} passed, ${failed} failed`);
let exitCode = 0;
if (failed) exitCode = 1;
process.exit(exitCode);
