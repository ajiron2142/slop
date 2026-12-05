// The usage meter and "Show detailed stats": context and cost, per-model totals that add up,
// switching models, free and unpriced models, cut-off and stopped replies, phone layout.
import { openApp, idle, send, pickModel, until } from '../helpers.mjs';

export default async function ({ browser, site, mock, check }) {
  const { page: p, context, errors } = await openApp({ browser, site, mock });
  const label = () => p.textContent('#meter-btn');
  const numbers = (text) => text.split(' / ').map((x) => +x.replace(/,/g, ''));

  check('meter is hidden before the first reply', await p.isHidden('#meter-row'));
  await send(p, 'echo hello');
  check('meter shows context % and cost', /^(<1|\d+)% · (<\$0\.01|\$\d)/.test(await label()));
  await p.click('#meter-btn');
  const pop = await p.textContent('#meter-pop');
  check('summary shows the context window and this chat', pop.includes('Context window') && pop.includes('/ 200k') && pop.includes('This chat') && pop.includes('Cost') && pop.includes('Cache'));
  check('key budget shows spend and reset date', pop.includes('Key budget') && pop.includes('resets') && pop.includes('$12.40 of $50.00 spent'));
  check('the meter sits in the header with the model', await p.evaluate(() => document.querySelector('.chat-header #meter-btn') !== null));
  check('the summary opens right below its button', await p.evaluate(() => {
    const pop = document.getElementById('meter-pop').getBoundingClientRect();
    const btn = document.getElementById('meter-btn').getBoundingClientRect();
    return Math.abs(pop.right - btn.right) < 2 && pop.top >= btn.bottom && pop.top - btn.bottom < 16;
  }));
  check('without detailed stats, each model shows just its cost', (await p.$$('.meter-model')).length === 1 && (await p.$$('.meter-model-meta')).length === 0);
  await p.keyboard.press('Escape');
  check('Escape closes the summary', await p.isHidden('#meter-pop'));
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
  await p.click('#meter-btn');
  const modelTokens = (await p.textContent('.meter-model-meta')).match(/([\d.]+)(k?) tokens/);
  await p.keyboard.press('Escape');
  check('the chat title\'s call counts in the chat\'s tokens: the model\'s total is more than its one reply\'s', +modelTokens[1] * (modelTokens[2] ? 1000 : 1) > used.total + 50);
  // The time breakdown: every part from send to the end, so the parts add up to the total.
  const timing = async (sel) => p.$eval(sel, (c) => ({
    total: parseFloat(c.querySelector('.stats-nums').textContent.match(/([\d.]+) stotal/)[1]),
    parts: [...c.querySelectorAll('.stats-part')].map((x) => [x.querySelector('.stats-part-name').textContent, parseFloat(x.querySelector('.stats-part-time').textContent)]),
  }));
  const quick = await timing('.stats-card');
  check('the time breakdown has waiting and writing, adding up to the total', quick.parts.map(([n]) => n).join() === 'Waiting,Writing'
    && Math.abs(quick.parts.reduce((a, [, t]) => a + t, 0) - quick.total) <= 0.1 * quick.parts.length);

  await pickModel(p, 'llama');
  await send(p, 'a second, longer reply'); // long enough to time: a speed needs time between the first word and the last
  await p.click('#meter-btn');
  const pop2 = await p.textContent('#meter-pop');
  const blocks = await p.$$eval('.meter-model', (bs) => bs.map((b) => b.textContent));
  check('each model appears once, with speed before its tokens', blocks.length === 2 && blocks.every((b) => /\d+\/s · [\d.k]+ tokens \([\d.k]+ in · [\d.k]+ out\)/.test(b)));
  check('models are sorted by cost, free ones after', blocks[0].startsWith('claude-haiku') && blocks[1].startsWith('llama-3.1-70b') && blocks[1].includes('Free'));
  check('growth per reply shown', pop2.includes('Grows per reply'));
  check('context is measured against the model of the last reply', pop2.includes('/ 32.8k'));
  const shares = await p.$$eval('.meter-share small', (xs) => xs.map((x) => x.textContent));
  check('each model shows its share of the cost', shares.join() === '100%,0%');
  await p.keyboard.press('Escape');

  await send(p, 'cut this reply short');
  // Opening and closing Stats leaves its button where it was, so the mouse doesn't have to move;
  // the card opens above it, in view.
  const statsAt = () => p.$eval('.msg.assistant:last-of-type .stats-btn', (b) => Math.round(b.getBoundingClientRect().y));
  const before = await statsAt();
  await p.click('.msg.assistant:last-of-type .stats-btn');
  const opened = await statsAt();
  const inView = await p.$eval('.msg.assistant:last-of-type .stats-card', (c) => { const r = c.getBoundingClientRect(), pane = c.closest('.messages').getBoundingClientRect(); return r.top >= pane.top && r.bottom <= pane.bottom; });
  const cut = await p.textContent('.msg.assistant:last-of-type .stats-card');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('the Stats button stays put when its card opens and closes, and the card is in view', opened === before && (await statsAt()) === before && inView);
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('a cut-off reply is marked', cut.includes('Cut off'));
  check('and says so under the reply, for everyone', (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith('Cut off: the model reached the most it can write'));
  check('the output limit is sent only when LiteLLM gives one', mock.requests.some((r) => r.model === 'claude-haiku' && r.maxTokens === 8192) && mock.requests.at(-1).maxTokens === undefined);
  check('cached input is shown when reported', cut.includes('Sent, cached'));
  const cutUsed = await tokens('.msg.assistant:last-of-type .stats-card');
  check('and the tokens still add up: cached and new are both part of what was sent', cutUsed.parts.length === 3 && cutUsed.total === cutUsed.parts.reduce((x, [, n]) => x + n, 0));
  const written = await p.evaluate(async () => (await import(new URL('app/stats.js', location.href))).costOf(
    { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6, cache_read_input_token_cost: 0.1e-6, cache_creation_input_token_cost: 1.25e-6 },
    { input: 1000, output: 10, cached: 200, written: 300 },
  ));
  check('input written to the cache costs the cache-write price, not the plain input price', Math.abs(written.input - (500e-6 + 20e-6 + 375e-6)) < 1e-12 && Math.abs(written.output - 20e-6) < 1e-12);

  // The meter's sums: a chat's other calls (its title) count in its totals, but not as replies; calls never
  // reported make the cost a lower bound.
  const sum = await p.evaluate(async () => (await import(new URL('app/stats.js', location.href))).summarize(
    [{ role: 'assistant', stats: { model: 'm', input: 100, output: 10, cached: 40, context: 110, cost: { input: 1, output: 2 } } }],
    {}, 'm', { calls: [{ model: 'm', input: 50, output: 5, cached: 0, cost: { input: 0.25, output: 0.25 } }], missed: 2 },
  ));
  check('the chat title\'s call is in the chat\'s cost and tokens, but isn\'t a reply', sum.cost === 3.5 && sum.input === 150 && sum.output === 15 && sum.replies === 1 && sum.models[0].replies === 1);
  check('and calls never reported are passed on, so the cost reads as at least that', sum.missed === 2);
  check('there\'s no next-reply cost guess', !('nextCost' in sum));
  const window = await p.evaluate(async () => {
    const { summarize, fmt } = await import(new URL('app/stats.js', location.href));
    const chat = [{ role: 'assistant', stats: { model: 'gone', input: 900, output: 100, context: 1000, limit: 4000 } }, { role: 'assistant', stats: { model: 'small', input: 1500, output: 500, context: 2000 } }];
    const info = { small: { max_input_tokens: 8000 }, big: { max_input_tokens: 100000 }, tiny: { max_input_tokens: 1000 } };
    return { big: summarize(chat, info, 'big'), tiny: summarize(chat, info, 'tiny'), saved: summarize(chat.slice(0, 1), {}, 'big'), short: [fmt.short(1_250_000), fmt.short(32768)] };
  });
  check('the window is the last reply\'s model\'s, not the picked one\'s', window.big.limit === 8000 && window.big.percent === 25 && window.tiny.percent === 25 && window.big.model === 'small');
  check('a model LiteLLM no longer lists uses the window saved with its reply', window.saved.limit === 4000 && window.saved.percent === 25);
  check('only a picked model the chat won\'t fit makes it too long', !window.big.tooLong && window.tiny.tooLong && window.tiny.tooLongFor === 'tiny');
  check('millions read as M', window.short.join() === '1.3M,32.8k');
  check('the chat title\'s call has its usage reported, so this chat has nothing uncounted', !(await label()).endsWith('+'));

  // A reply counts as finished only when the stream says it ended: a lost connection keeps the text and says so.
  await send(p, 'dropped connection');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('a reply whose connection dropped keeps its text and says it didn\'t finish', (await p.textContent('.msg.assistant:last-of-type .body')).includes('The first half of the answer')
    && (await p.textContent('.msg.assistant:last-of-type .reply-note')).startsWith("Didn't finish: the connection ended")
    && (await p.textContent('.msg.assistant:last-of-type .stats-head')).startsWith("Didn't finish"));
  check('a call that ended without its token report makes the chat\'s cost a lower bound: "+" and a note', (await label()).endsWith('+')
    && await p.click('#meter-btn').then(() => p.textContent('#meter-pop')).then((t) => t.includes('1 call not counted: stopped or failed before the token report came')));
  await p.keyboard.press('Escape');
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
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('reasoning counts as thinking time', (await timing('.msg.assistant:last-of-type .stats-card')).parts.some(([n]) => n === 'Thinking'));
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
  await p.click('#meter-btn');
  const mistral = await p.$$eval('.meter-model', (bs) => bs.map((b) => b.textContent).find((t) => t.startsWith('mistral-large')));
  check('a model LiteLLM lists without a price shows an unknown cost, not Free', mistral.includes('—') && !mistral.includes('Free') && (await p.textContent('#meter-pop')).includes('Cost —'));
  await p.keyboard.press('Escape');
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('and so does its Stats card', (await p.textContent('.msg.assistant:last-of-type .stats-card')).includes('Price unknown'));

  await p.reload();
  await p.waitForSelector('#chat-list li[data-id]', { state: 'attached' });
  await p.click('#chat-list li:first-child .chat-open');
  check('stats and the setting survive a reload', await until(async () => (await p.$$('.stats-btn')).length >= 3 && !(await p.isHidden('#meter-row'))));
  await p.click('.msg.assistant:last-of-type .stats-btn');
  check('the time breakdown is saved with the reply', (await p.$$('.msg.assistant:last-of-type .stats-part')).length > 0);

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

  // A chat bigger than the picked model can take: red meter and a hint.
  await p.click('#new-chat');
  await pickModel(p, 'llama-3.1-70b');
  await send(p, 'huge question');
  await p.click('#meter-btn');
  const huge = await p.textContent('#meter-pop');
  check('a chat too long for the model shows a warning', huge.includes('Too long for llama-3.1-70b') && await p.evaluate(() => document.getElementById('meter-btn').classList.contains('too-long')));
  check('past 100% the label says so, not a runaway number', (await label()).startsWith('>100%'));
  await p.keyboard.press('Escape');

  // A chat's meter is its own: measured against the model that wrote its last reply, whatever is picked now.
  await p.click('#new-chat');
  await pickModel(p, 'claude-haiku');
  await send(p, 'huge question');
  const own = await label();
  check('a chat on a big window shows its own share of it', own.startsWith('20% · '));
  await pickModel(p, 'llama-3.1-70b');
  await p.click('#meter-btn');
  const picked = await p.textContent('#meter-pop');
  check('picking another model leaves the chat\'s numbers alone', (await label()) === own && picked.includes('/ 200k'));
  check('but warns when the chat won\'t fit the picked model', picked.includes('Too long for llama-3.1-70b') && await p.evaluate(() => document.getElementById('meter-btn').classList.contains('too-long')));
  await p.keyboard.press('Escape');
  await p.click('#chat-list li:nth-child(2) .chat-open');
  check('switching chats shows each chat\'s own numbers', await until(async () => (await label()).startsWith('>100%')));
  await p.click('#chat-list li:first-child .chat-open');
  check('and switching back gives the same numbers as before', await until(async () => (await label()) === own));
  await pickModel(p, 'claude-haiku');
  check('a chat that fits the picked model has no warning', !(await p.evaluate(() => document.getElementById('meter-btn').classList.contains('too-long'))));

  await p.click('#new-chat');
  check('a new chat hides the meter', await p.isHidden('#meter-row'));
  await p.setViewportSize({ width: 390, height: 844 });
  await p.click('#menu-btn');
  // The sidebar slides in; click its chat once it has stopped moving.
  await p.waitForFunction(() => document.querySelector('.app.sidebar-open .sidebar')?.getAnimations().length === 0);
  await p.click('#chat-list li:first-child .chat-open');
  // A new chat hides the meter, so it shows once the opened chat is drawn.
  await p.waitForSelector('#meter-btn', { state: 'visible' });
  await p.click('#meter-btn');
  // The summary opens at once, with no animation.
  await p.waitForSelector('#meter-pop', { state: 'visible' });
  check('the summary fits on a phone', await p.evaluate(() => {
    const r = document.getElementById('meter-pop').getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth;
  }));
  check('no errors in the browser console', errors.length === 0);
  if (errors.length) console.log('    ', errors.join('\n     '));
  await context.close();
}
