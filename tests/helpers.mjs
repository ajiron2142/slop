// Shared steps for the suites.

// Opens the app in a fresh browser profile (empty storage) and connects it to the fake LiteLLM.
// The app's security policy only allows https connections, and the fake server is plain
// http on this machine, so the tests switch that one rule off.
// `phone: true` makes it a touch screen, like a phone's browser; `timezoneId` sets the computer's time zone.
export async function openApp({ browser, site, mock }, {
  viewport = { width: 1280, height: 800 },
  init,
  connect = true,
  phone = false,
  timezoneId,
} = {}) {
  const context = await browser.newContext({
    viewport,
    bypassCSP: true,
    permissions: ['clipboard-read', 'clipboard-write'],
    ...(phone && { isMobile: true, hasTouch: true }),
    ...(timezoneId && { timezoneId }),
  });
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // A missing config.json is normal (nginx answers 204 there; the test server answers 404).
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|529)/.test(m.text()) && !m.location().url?.endsWith('/config.json')) errors.push(m.text()); });
  await page.goto(site);
  await page.waitForSelector('#settings[open]');
  if (connect) {
    await page.fill('#set-base-url', mock.url);
    await page.fill('#set-api-key', 'sk-test');
    // Leaving the box saves it.
    await page.locator('#set-api-key').blur();
    await page.waitForSelector('#model-picker .model:not([disabled])');
    await page.click('#close-settings');
  }
  return { page, context, errors };
}

// Waits until the reply has finished streaming.
// (The button shows Send even then when something is typed, so this asks the form.)
export const idle = (page) => page.waitForFunction(() => !document.getElementById('composer').classList.contains('busy'), null, { timeout: 15000 });

export async function send(page, text) {
  await page.fill('#input', text);
  await page.press('#input', 'Enter');
  await idle(page);
  // Kept: once the reply ends the app still saves the chat and redraws the chat list, and nothing on the
  // page marks that done (the form can stop being busy before the save).
  await page.waitForTimeout(100);
}

export async function pickModel(page, query) {
  await page.click('#model-picker .model');
  await page.keyboard.type(query);
  await page.keyboard.press('Enter');
  // Picking closes the list and redraws the page in the same step, so a closed list means the pick is in.
  await until(() => page.isHidden('#model-picker .picker-pop'));
}

// Asks `test` again and again until it answers true or `ms` runs out, and returns its last answer.
// Use it in place of a fixed wait before a check: the check passes as soon as the page gets there,
// and a slow machine gets the full `ms` instead of failing. A test that throws counts as false.
export async function until(test, ms = 3000) {
  const end = Date.now() + ms;
  while (true) {
    let ok = false;
    try {
      ok = await test();
    } catch {
      ok = false;
    }
    if (ok) return ok;
    if (Date.now() > end) return ok;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

// Settings folds each connector away, and opening Settings keeps a fold as it was, so a suite opens one
// before using what's in it. Opens the fold that holds `part` and returns its title.
export const unfold = (page, part) => page.$eval(part, (box) => {
  const fold = box.closest('details');
  fold.open = true;
  return fold.querySelector('summary').textContent;
});

// A real 1×1 PNG, for attachment tests.
// What a reply lists as done: its activity steps this tab (each tool's label), or the saved "Read …" line.
export const stepsLine = (page, sel = '.msg.assistant:last-of-type') => page.$eval(sel, (m) => m.querySelector('.tool-log')?.textContent
  ?? [...m.querySelectorAll('.act-step')].map((r) => r.dataset.label).filter(Boolean).join(' · '));

export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
