// GitLab: connecting in Settings (sign-in with a token that may only read), a project per chat picked
// from a list (or typed with its branch), its branch picked from the chip, the four read-only tools,
// paths kept inside the project, and long job logs.
import { startGitlab } from '../servers.mjs';
import { openApp, send, shot, stepsLine, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const gitlab = await startGitlab();
  const { page: p, context, errors } = await openApp({ browser, site, mock });

  await p.click('#attach-btn');
  check('no GitLab item in the + menu until connected', !(await p.isVisible('#attach-menu button:has-text("GitLab")')));
  await p.keyboard.press('Escape');

  await p.click('#settings-btn');
  await p.click('#connectors summary:text-is("GitLab")');
  await p.fill('#set-gitlabUrl', gitlab.url);
  await p.fill('#set-gitlabClientId', 'my-app');
  await p.click('#connectors button:text-is("Connect GitLab")');
  // Signing in goes to GitLab and back; done once the page has traded its code for a token.
  await until(() => gitlab.grants.includes('authorization_code'), 10000);
  await p.waitForSelector('#model option[value]:not([value=""])', { state: 'attached' });
  await p.click('#settings-btn');
  check('connecting comes back connected, as who', await until(async () => (await p.textContent('#connectors')).includes('Connected as alice')));
  await p.click('#close-settings');

  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("GitLab project")');
  const rows = () => p.$$eval('.gitlab-pick .item', (bs) => bs.map((b) => b.textContent));
  check('the + menu lists your projects, most recently active first', await until(async () => (await rows())[0] === 'platform/route-service' && (await rows()).length === 4));
  await shot(p, '8-gitlab-pick');
  await p.fill('.gitlab-pick input', 'alice');
  check('typing narrows the list', await until(async () => (await rows()).join('|') === 'alice/notes|alice/empty'));
  await p.fill('.gitlab-pick input', '');
  await until(async () => (await rows()).length === 4);
  await p.click('.gitlab-pick .item:text-is("platform/route-service")');
  check('a picked project connects on its default branch', await until(async () => (await p.textContent('#tray')).includes('platform/route-service · main')));

  await send(p, 'gitlab: what failed?');
  const reply = await p.textContent('.msg.assistant:last-of-type .text');
  const results = JSON.parse(mock.requests.at(-1).sent).filter((m) => m.role === 'tool').map((m) => m.content);
  const [last, whole, capped, byName, nowhere, symbols] = results.slice(11);
  check('the model is told the project and branch', mock.requests.at(-1).system.includes('"platform/route-service" (branch main)'));
  const system = mock.requests.at(-1).system;
  check('the model is asked for patches once, from the repo root',
    system.split('To change files').length === 2 && system.includes('without "platform/route-service/"'));
  check('the API reads pipelines', reply.includes('"status": "failed"'));
  check('a ranged job log read has no colour codes', reply.includes('FAIL handler.test.js') && !reply.includes('\x1b'));
  check('files read by project path', reply.includes('const timeout = 30_000'));
  check('search finds lines', reply.includes('2: const timeout = 30_000;'));
  check('list shows files under the project path', results[4] === 'platform/route-service/src/handler.js');
  check('a file past the first 500 entries is found by its name', last === 'platform/route-service/zz/last.yaml');
  check('a long listing gives 500 files and says how many more there are',
    whole.split('\n').length === 501 && whole.includes('\n…and 24 more. '));
  check('a search that finds more than it shows says so, and one that shows everything doesn\'t',
    capped.startsWith('50 matching lines (stopped there, so there may be more') && results[3].startsWith('1 matching lines\n'));
  check('a search says "No matches" only when GitLab found nothing',
    byName.startsWith('GitLab found 50 places for "values"') && nowhere === 'No matches for "nowhere".');
  check('a search takes symbols as plain text, whatever kind of search GitLab prefers',
    symbols.includes('1: host: {{ $.Values.host }}'));
  check('a path without the project is refused, saying how', reply.includes('paths start with the project path'));
  check('paths that climb out are refused, encoded or not', (reply.match(/give the path after \/projects\/:id\//g) ?? []).length === 2);
  check('a long log comes as its start and end', reply.includes('FAIL at the end') && !reply.includes('long step 1500'));
  check('every request to GitLab only reads', gitlab.methods.every((m) => m === 'GET'));
  check('the steps name each call', (await stepsLine(p)).startsWith('Read GitLab pipelines?ref=main&per_page=1 · '));

  await p.click('#tray .remove');
  await send(p, 'echo gitlab gone');
  check('taking the chip off takes the tools away', mock.requests.at(-1).hasTools === false);

  await p.click('#attach-btn');
  await p.click('#attach-menu button:has-text("GitLab project")');
  await p.fill('.gitlab-pick input', 'platform/route-service@release/2.4');
  await p.press('.gitlab-pick input', 'Enter');
  check('a typed project@branch connects on that branch', await until(async () => (await p.textContent('#tray')).includes('platform/route-service · release/2.4')));

  await p.click('#tray .chip .open');
  check('clicking the chip lists its branches, most recently pushed first', await until(async () => (await rows()).join('|') === 'main|release/2.4|feat/sso'));
  await shot(p, '9-gitlab-branch');
  await p.fill('.gitlab-pick input', 'sso');
  await until(async () => (await rows()).join('|') === 'feat/sso');
  await p.click('.gitlab-pick .item:text-is("feat/sso")');
  check('picking one switches the chat to it', await until(async () => (await p.textContent('#tray')).includes('platform/route-service · feat/sso')));

  // The browser logs the expected 404 as an error, so it is left out of the error check below.
  const before = errors.length;
  await p.click('#tray .chip .open');
  await p.fill('.gitlab-pick input', 'no-such-branch');
  await p.press('.gitlab-pick input', 'Enter');
  check('a typed branch that doesn\'t exist is refused, and the chat keeps its branch', await until(async () => (await p.textContent('#notice')).includes('Branch Not Found'))
    && (await p.textContent('#tray')).includes('feat/sso'));
  const since = errors.splice(before);
  errors.push(...since.filter((e) => !e.includes('status of 404')));

  check('no errors on the page', errors.length === 0);
  if (errors.length) console.log(errors);
  await context.close();
  gitlab.close();
}
