// The usage meter and "Show detailed stats": context, chat cost and key budget, tap to swap, switching models,
// free and unpriced models, cut-off and stopped replies, phone layout.
import { openApp, idle, send, pickModel, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const label = () => p.textContent('#meter-btn');
  // Taps the meter and returns every text it showed until the count was done, and what it ended on.
  // The count holds the label's width while it runs, and lets go on its last step.
  const swap = () => p.evaluate(() => new Promise((done) => {
    const btn = document.getElementById('meter-btn');
    const seen = [];
    const watch = new MutationObserver(() => seen.push(btn.textContent));
    watch.observe(btn, { subtree: true, childList: true, characterData: true });
    btn.click();
    const wait = () => {
      if (btn.querySelector('.meter-label').style.width) {
        setTimeout(wait, 50);
        return;
      }
      watch.disconnect();
      done({ seen, end: btn.textContent, pressed: btn.getAttribute('aria-pressed') });
    };
    wait();
  }));

  check('meter is hidden before the first reply', await p.isHidden('#meter-btn'));
  await send(p, 'echo hello');
  const short = await label();
  check('meter shows context % and cost', /^(<1|\d+)% · (<\$0\.01|\$\d)/.test(short));
  const exact = await swap();
  check('a tap swaps it in place to the exact tokens and the key budget', /^[\d,]+ \/ 200,000 tokens · \$12\.40 of \$50\.00 key budget$/.test(exact.end) && exact.pressed === 'true');
  check('the numbers count up to it from lower ones', exact.seen.some((t) => t !== exact.end && t.includes('of')) && exact.seen.at(-1) === exact.end);
  const back = await swap();
  check('another tap swaps straight back to the short figures', back.end === short && back.pressed === 'false' && back.seen.every((t) => t === short));
  check('a tap opens no pop-up: the meter changes in place', await p.evaluate(() => !document.querySelector('.chat-header [role="dialog"]')));
  check('the meter sits in the header with the model', await p.evaluate(() => document.querySelector('.chat-header #meter-btn') !== null));
  await p.focus('#meter-btn');
  await p.keyboard.press('Enter');
  check('the keyboard swaps it too', await until(async () => (await label()).includes('$12.40 of $50.00 key budget')));
  await p.keyboard.press('Enter');
  check('and back', await until(async () => (await label()) === short));
  await p.emulateMedia({ reducedMotion: 'reduce' });
  const still = await swap();
  check('with reduced motion it swaps straight to the exact figures, with no count', still.seen.every((t) => t === still.end) && still.end.includes('$12.40 of $50.00 key budget'));
  await swap();
  await p.emulateMedia({ reducedMotion: null });
  check('no Stats button while detailed stats are off', (await p.$$('.stats-btn')).length === 0);

  await p.click('#settings-btn');
  await p.check('#set-stats');
  await p.click('#close-settings');
  check('Stats button appears when turned on', await until(async () => (await p.$$('.stats-btn')).length === 1));
  await p.click('.stats-btn');
  const card = await p.textContent('.stats-card');
  check('Stats card: how it ended, model, tokens, cost, context', card.startsWith('Completedclaude-haiku') && /\d+tokens/.test(card) && card.includes('$') && card.includes('of 200,000'));
  // Tokens: the headline is everything this reply used, sent plus written; the bar splits it up.
  const tokens = async (sel) => p.$eval(sel, (c) => ({
    total: +c.querySelector('.stats-nums').textContent.match(/([\d,]+)tokens/)[1].replace(/,/g, ''),
    parts: [...c.querySelectorAll('.stats-legend span')].map((x) => [x.className, +x.querySelector('b').textContent.replace(/,/g, '')]),
    calls: c.querySelector('.stats-sec:has(.stats-tokens) .stats-label span')?.textContent,
  }));
  const used = await tokens('.stats-card');
  check('the tokens headline is sent plus written, as the bar splits it', used.parts.some(([k]) => k === 'written') && used.total === used.parts.reduce((a, [, n]) => a + n, 0));
  check('and says how many calls to the model the reply took', used.calls === '1 call to the model');
  const quick = await p.textContent('.stats-card .stats-nums');
  check('the time is the total and the writing speed, with no breakdown', /[\d.]+ stotal/.test(quick) && /\d+tok\/s/.test(quick) && !(await p.$('.stats-card .stats-time')));

  await pickModel(p, 'llama');
  await send(p, 'a second, longer reply');
  const llama = await swap();
  check('context is measured against the model of the last reply', llama.end.includes('/ 32,768 tokens'));
  await swap();
  check('after switching to a free model, the chat still shows what it cost so far', /· (<\$0\.01|\$\d)/.test(await label()));

  await send(p, 'cut this reply short');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  const cut = await p.textContent('.msg.assistant:last-of-type .stats-card');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('a cut-off reply is marked', cut.includes('Cut off'));
  check('and says so under the reply, for everyone', (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith('Cut off: the model reached the most it can write'));
  check('the output limit is sent only when LiteLLM gives one', mock.requests.some((r) => r.model === 'claude-haiku' && r.maxTokens === 8192) && mock.requests.at(-1).maxTokens === undefined);
  // Some local models list a reply limit as big as the whole window; sent, every request would overflow it.
  const most = await p.evaluate(async () => {
    const { maxOutputOf } = await import(new URL('app/stats.js', location.href));
    return [
      maxOutputOf({ max_input_tokens: 200000, max_output_tokens: 8192 }),
      maxOutputOf({ max_input_tokens: 200000, max_output_tokens: 200000 }),
      maxOutputOf({ max_input_tokens: 200000, max_output_tokens: 262144 }),
      maxOutputOf({ max_output_tokens: 200000 }),
    ];
  });
  check('a reply limit below the window is sent', most[0] === 8192);
  check('a reply limit as big as the window or bigger is left out', most[1] === undefined && most[2] === undefined);
  check('a reply limit is still sent when the window is unknown', most[3] === 200000);
  check('cached input is shown when reported', cut.includes('Sent, cached'));
  const cutUsed = await tokens('.msg.assistant:last-of-type .stats-card');
  check('and the tokens still add up: cached and new are both part of what was sent', cutUsed.parts.length === 3 && cutUsed.total === cutUsed.parts.reduce((x, [, n]) => x + n, 0));
  const written = await p.evaluate(async () => (await import(new URL('app/stats.js', location.href))).costOf(
    {
      input_cost_per_token: 1e-6,
      output_cost_per_token: 2e-6,
      cache_read_input_token_cost: 0.1e-6,
      cache_creation_input_token_cost: 1.25e-6,
    },
    { input: 1000, output: 10, cached: 200, written: 300 },
  ));
  check('input written to the cache costs the cache-write price, not the plain input price', Math.abs(written.input - (500e-6 + 20e-6 + 375e-6)) < 1e-12 && Math.abs(written.output - 20e-6) < 1e-12);
  // Past 200k input tokens in one call, LiteLLM's higher prices apply to the whole call, where it lists them.
  const tiers = await p.evaluate(async () => {
    const { costOf } = await import(new URL('app/stats.js', location.href));
    const info = {
      input_cost_per_token: 3e-6,
      output_cost_per_token: 15e-6,
      input_cost_per_token_above_200k_tokens: 6e-6,
      output_cost_per_token_above_200k_tokens: 22.5e-6,
    };
    return {
      small: costOf(info, { input: 200_000, output: 1000 }),
      big: costOf(info, { input: 200_001, output: 1000 }),
      flat: costOf({ input_cost_per_token: 3e-6, output_cost_per_token: 15e-6 }, { input: 300_000, output: 1000 }),
    };
  });
  check(
    'a call past 200k tokens costs LiteLLM\'s higher price, and one at 200k or a model without one the plain price',
    Math.abs(tiers.small.input - 0.6) < 1e-9 && Math.abs(tiers.small.output - 0.015) < 1e-9
      && Math.abs(tiers.big.input - 1.200006) < 1e-9 && Math.abs(tiers.big.output - 0.0225) < 1e-9
      && Math.abs(tiers.flat.input - 0.9) < 1e-9,
  );

  // The meter's sum: each reply at its own model's price, plus the chat's other calls (its title); calls
  // never reported make the cost a lower bound.
  const sum = await p.evaluate(async () => (await import(new URL('app/stats.js', location.href))).summarize(
    [
      { role: 'assistant', stats: { model: 'm', input: 100, output: 10, context: 110, cost: { input: 1, output: 2 } } },
      { role: 'assistant', stats: { model: 'n', input: 200, output: 10, context: 210, cost: { input: 0.5, output: 0.5 } } },
    ],
    {}, { calls: [{ model: 'm', input: 50, output: 5, cost: { input: 0.25, output: 0.25 } }], missed: 2 },
  ));
  check('the chat cost adds every reply at its own model\'s price, and the chat title\'s call', sum.cost === 4.5);
  check('and calls never reported are passed on, so the cost reads as at least that', sum.missed === 2);
  check('there\'s no next-reply cost guess', !('nextCost' in sum));
  const window = await p.evaluate(async () => {
    const { summarize, fmt } = await import(new URL('app/stats.js', location.href));
    const chat = [{ role: 'assistant', stats: { model: 'gone', input: 900, output: 100, context: 1000, limit: 4000 } }, { role: 'assistant', stats: { model: 'small', input: 1500, output: 500, context: 2000 } }];
    const info = {
      small: { max_input_tokens: 8000 },
    };
    return {
      now: summarize(chat, info),
      saved: summarize(chat.slice(0, 1), {}),
      short: [fmt.short(1_250_000), fmt.short(32768)],
    };
  });
  check('the window is the last reply\'s model\'s', window.now.limit === 8000 && window.now.percent === 25 && window.now.model === 'small');
  check('a model LiteLLM no longer lists uses the window saved with its reply', window.saved.limit === 4000 && window.saved.percent === 25);
  check('millions read as M', window.short.join() === '1.3M,32.8k');
  check('the chat title\'s call has its usage reported, so this chat has nothing uncounted', !(await label()).endsWith('+'));

  // A reply counts as finished only when the stream says it ended: a lost connection keeps the text and says so.
  await send(p, 'dropped connection');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('a reply whose connection dropped keeps its text and says it didn\'t finish', (await p.textContent('.msg.assistant:last-of-type .body')).includes('The first half of the answer')
    && (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith("Didn't finish: the connection ended")
    && (await p.textContent('.msg.assistant:last-of-type .stats-head')).startsWith("Didn't finish"));
  check('a call that ended without its token report makes the chat\'s cost a lower bound: "+" and a note', (await label()).endsWith('+')
    && (await swap()).end.includes(' · 1 call not counted · '));
  await swap();
  await send(p, 'twodrop please');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  const twodrop = await p.textContent('.msg.assistant:last-of-type .stats-card');
  check('a reply whose later round wasn\'t reported keeps the first round\'s counts and says its last call isn\'t in them', /\d+tokens/.test(twodrop) && twodrop.includes('Its last call isn\'t counted'));
  await send(p, 'droppedtool connection');
  check('a tool call cut off by a lost connection isn\'t run', !(await p.$('.msg.assistant:last-of-type .tool-log')) && (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith("Didn't finish"));
  await send(p, 'nodone please');
  check('a stream that says how it finished counts as finished without [DONE]', !(await p.$('.msg.assistant:last-of-type .reply-note')));
  await send(p, 'doneonly please');
  check('and so does one that ends with [DONE]', !(await p.$('.msg.assistant:last-of-type .reply-note')));

  // A reply the model finishes without writing anything stays, and says so.
  await send(p, 'thinkonly what is this repo');
  check('a reply with only reasoning says so under it', (await p.textContent('.msg.assistant:last-of-type .reply-note')) === 'No answer: the model finished without writing anything (it sent only its reasoning, which isn\'t shown).');
  check('and still has its stats, but nothing to copy', await p.isVisible('.msg.assistant:last-of-type .stats-btn') && !(await p.$('.msg.assistant:last-of-type .copy-reply')));
  await send(p, 'blank');
  await send(p, 'echo after that');
  check('an empty reply isn\'t sent back to the model (some providers refuse it)', mock.requests.at(-1).text.startsWith('echo after') && !mock.requests.at(-1).emptyAssistant);
  await send(p, 'blank');
  check('a reply with nothing at all says so too', (await p.textContent('.msg.assistant:last-of-type .reply-note')) === 'No answer: the model finished without writing anything.');
  await send(p, 'filtered terminal output');
  check('a reply the provider\'s content filter stopped says that, not that the model wrote nothing', (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith('Blocked: the provider\'s content filter stopped this reply.'));
  await send(p, 'echo hi again');
  check('then that message is left out of the chat, so the next one goes through', !mock.requests.at(-1).sent.includes('filtered terminal output') && mock.requests.at(-1).sent.includes('blank')
    && (await p.textContent('.msg.user:nth-last-of-type(4) .body')) === 'filtered terminal output');

  await pickModel(p, 'gemini-pro');
  await send(p, 'echo unknown price');
  const unpriced = await label();
  check('with an unpriced model, the meter keeps tokens and drops cost', unpriced.includes('tokens') && !unpriced.includes('$'));
  await pickModel(p, 'mistral-large');
  await send(p, 'echo no price given');
  const mistral = await label();
  check('a model LiteLLM lists without a price makes the chat cost unknown, not Free', !mistral.includes('$') && !mistral.includes('Free'));
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('and so does its Stats card', (await p.textContent('.msg.assistant:last-of-type .stats-card')).includes('Price unknown'));

  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]', { state: 'attached' });
  await p.click('#chat-list li:first-child .chat-open');
  check('stats and the setting survive a reload', await until(async () => (await p.$$('.stats-btn')).length >= 3 && !(await p.isHidden('#meter-btn'))));
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('the total time is saved with the reply', (await p.textContent('.msg.assistant:last-of-type .stats-nums')).includes('total'));

  await p.fill('#input', 'a long one to stop');
  await p.press('#input', 'Enter');
  // Stop only once some of the reply is written: a reply stopped before it wrote anything is removed.
  await p.waitForFunction(() => document.querySelector('.msg.streaming .body')?.textContent.trim());
  await p.click('#send-btn');
  await idle(p);
  // The finished reply has its Stats button only once its stats are in.
  await p.waitForSelector('.msg.assistant:last-of-type .stats-btn');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  const stopped = await p.textContent('.msg.assistant:last-of-type .stats-card');
  check('a stopped reply says so, without token counts', stopped.startsWith('Stopped by you') && !stopped.includes('tokens') && stopped.includes('Token counts arrive'));

  // A chat bigger than the model's window.
  await p.click('#new-chat');
  await pickModel(p, 'llama-3.1-70b');
  await send(p, 'huge question');
  check('past 100% the label says so, not a runaway number', (await label()).startsWith('>100%'));

  // A chat's meter is its own: measured against the model that wrote its last reply, whatever is picked now.
  await p.click('#new-chat');
  await pickModel(p, 'claude-haiku');
  await send(p, 'huge question');
  const own = await label();
  check('a chat on a big window shows its own share of it', own.startsWith('20% · '));
  await pickModel(p, 'llama-3.1-70b');
  const picked = await swap();
  await swap();
  check('picking another model leaves the chat\'s numbers alone', (await label()) === own && picked.end.includes('/ 200,000 tokens'));
  await p.click('#chat-list li:nth-child(2) .chat-open');
  check('switching chats shows each chat\'s own numbers', await until(async () => (await label()).startsWith('>100%')));
  await p.click('#chat-list li:first-child .chat-open');
  check('and switching back gives the same numbers as before', await until(async () => (await label()) === own));
  await pickModel(p, 'claude-haiku');
  check('a chat that fits the picked model has no warning', !(await p.evaluate(() => document.getElementById('meter-btn').classList.contains('too-long'))));

  await p.click('#new-chat');
  check('a new chat hides the meter', await p.isHidden('#meter-btn'));
  await p.setViewportSize({ width: 390, height: 844 });
  await p.click('#menu-btn');
  // The sidebar slides in; click its chat once it has stopped moving.
  await p.waitForFunction(() => document.querySelector('.app.sidebar-open .sidebar')?.getAnimations().length === 0);
  await p.click('#chat-list li:first-child .chat-open');
  // A new chat hides the meter, so it shows once the opened chat is drawn.
  await p.waitForSelector('#meter-btn', { state: 'visible' });
  check('on a phone the meter shows its figures too, not just the ring', (await p.locator('#meter-btn .meter-label').boundingBox()).width > 0);
  // Real chat titles and LiteLLM model names are long; the longest exact figures still fit beside them.
  await p.$eval('.chat-title', (h) => { h.textContent = 'Why is route-service stuck in CrashLoopBackOff'; });
  await p.$eval('#model-picker .model', (b) => { b.textContent = 'bedrock-claude-opus-4-1-20250805-v1:0'; });
  check('a tap on a phone swaps it too', (await swap()).end.includes('$12.40 of $50.00 key budget'));
  // In every theme: inside the screen, and no line of the figures spills out of the meter's box.
  const spills = await p.evaluate(async () => {
    const { listThemes, applyTheme } = await import('./app/theme.js');
    const btn = document.getElementById('meter-btn');
    const bad = [];
    for (const { id } of listThemes()) {
      applyTheme(id);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const r = btn.getBoundingClientRect();
      const text = btn.querySelector('.meter-label').getBoundingClientRect();
      const inside = r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
      const box = `meter ${Math.round(r.left)}-${Math.round(r.right)} x ${Math.round(r.top)}-${Math.round(r.bottom)}`;
      const figures = `figures ${Math.round(text.top)}-${Math.round(text.bottom)}`;
      if (!inside || text.top < r.top || text.bottom > r.bottom) bad.push(`${id || 'default'}: ${box}, ${figures}`);
    }
    applyTheme('');
    return bad;
  });
  let spillNote = '';
  if (spills.length) spillNote = ` (${spills.join(', ')})`;
  check(`the exact figures fit in the header on a phone, in every theme${spillNote}`, spills.length === 0);
  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.join('\n     '));
  await context.close();
}
