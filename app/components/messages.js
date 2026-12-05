import { el } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { highlight } from '../highlight.js';
import { fmt, replySpeed } from '../stats.js';
import { copyReply, copySelection } from '../copy.js';

// The conversation pane: renders messages, follows the bottom while streaming,
// and handles the Copy (code and whole reply), Retry and Stats buttons. `activity(msg)` gives a reply's
// activity line, shown in place of its "Read …" summary. `codeBlock(lang, text, n, msg)` (the n-th block in that
// language, in the reply msg) lets an add-on show a
// finished reply's code block its own way: { node } replaces it, { note } goes under it. `extra(msg)`
// gives a node to show under a reply's text, and `copyText(msg)` what its Copy button copies.
// `mine(msg)` gives a node to show under one of your messages. While a reply is being written the pane
// has the class "replying".

const LABEL = { user: 'You', assistant: 'Model', error: 'Error' };
const COPY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>';
const CHECK_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12l5 5L19 7"/></svg>';

// How a reply ended, first in its Stats card: grey when it ended normally, coloured when it didn't.
const FINISH = {
  stop: ['Completed', ''],
  tool_calls: ['Completed', ''],
  length: ['Cut off: hit the length limit', 'bad'],
  content_filter: ['Blocked by the provider\'s content filter', 'bad'],
  unfinished: ['Didn\'t finish: the connection ended', 'bad'],
  stopped: ['Stopped by you', 'odd'],
  interrupted: ['Interrupted by your message', 'odd'],
  failed: ['Failed: see the error below', 'bad'],
};
const PHASES = [
  ['wait', 'Waiting'],
  ['think', 'Thinking'],
  ['tools', 'Tools'],
  ['write', 'Writing'],
];
// px: the narrowest a part of the time bar gets, so its label above fits
const MIN_PHASE = 72;

let blockHook = () => null; // patch
let mineHook = () => null; // edit
let extraHook = () => null; // sandbox
let copyHook = (m) => m.content; // sandbox

// One section of the card, under a thin line: its name on the left, a summary on the right, then what it shows.
function statsSection(name, summary, ...body) {
  const section = el('div', 'stats-sec');
  const label = el('div', 'stats-label', name);
  if (summary) label.append(el('span', null, summary));
  section.append(label, ...body);
  return section;
}

// "Stats" button and the card it opens: what one reply used, cost and how long it took.
function statsNodes(s, open) {
  const btn = el('button', 'reply-btn stats-btn', 'ⓘ Stats');
  btn.type = 'button';
  btn.dataset.action = 'stats';
  btn.setAttribute('aria-expanded', String(open));
  const card = el('div', 'stats-card');
  card.hidden = !open;

  const [ended, how] = FINISH[s.finish] ?? [s.finish, 'odd'];
  const head = el('div', 'stats-head');
  head.append(el('span', `stats-end ${how}`.trim(), ended), el('span', 'stats-model', s.model));
  card.append(head);

  // ---- quick numbers ----
  // On top, the quick numbers: all the tokens this reply used (sent and written), total time, cost.
  const nums = el('div', 'stats-nums');
  const num = (n, unit) => {
    const span = el('span', null, n);
    if (unit) span.append(el('small', null, unit));
    nums.append(span);
  };
  if (s.input != null) num(fmt.int(s.input + s.output), 'tokens');
  num(fmt.secs(s.ms), 'total');
  if (s.input != null) {
    let price = 'Price unknown';
    if (s.cost) {
      price = fmt.usd(s.cost.input + s.cost.output);
    }
    num(price);
  }
  card.append(nums);

  // ---- time ----
  // Below, the details, one section each. Time: each part's name, time and share sit above its piece
  // of the bar. Replies saved before slop recorded the parts have only the total.
  let parts = [];
  if (s.time) {
    parts = PHASES.filter(([k]) => s.time[k] > 0);
  }
  if (parts.length) {
    const total = parts.reduce((sum, [k]) => sum + s.time[k], 0);
    const bar = el('div', 'stats-time');
    bar.style.gridTemplateColumns = parts.map(([k]) => `minmax(${MIN_PHASE}px, ${s.time[k]}fr)`).join(' ');
    for (const [k, name] of parts) {
      const part = el('div', `stats-part ${k}`);
      const time = el('div', 'stats-part-time', fmt.secs(s.time[k]));
      time.append(el('small', null, `${Math.round((s.time[k] / total) * 100)}%`));
      part.append(el('div', 'stats-part-name', name), time, el('div', 'stats-seg'));
      bar.append(part);
    }
    const speed = s.input != null && replySpeed(s);
    let writing = '';
    if (speed) {
      writing = `writing at ${Math.round(speed)} tok/s`;
    }
    card.append(statsSection('Time', writing, bar));
  }

  if (s.input != null) {
    // ---- tokens ----
    // Tokens: what was sent to the model (over every call, each sending the whole chat again), split
    // into cached and new, and what it wrote. A part that's 0 is left out.
    const bar = el('div', 'stats-tokens');
    const legend = el('div', 'stats-legend');
    const pieces = [
      ['cached', 'Sent, cached', s.cached],
      ['new', 'Sent, new', s.input - s.cached],
      ['written', 'Written', s.output],
    ];
    for (const [k, name, n] of pieces) {
      if (!(n > 0)) continue;
      const piece = el('span', k);
      piece.style.flexGrow = String(n);
      bar.append(piece);
      const item = el('span', k, `${name} `);
      item.append(el('b', null, fmt.int(n)));
      legend.append(item);
    }
    let calls = '';
    if (s.calls === 1) {
      calls = '1 call to the model';
    } else if (s.calls) {
      calls = `${s.calls} calls to the model`;
    }
    card.append(statsSection('Tokens', calls, bar, legend));

    // ---- context ----
    const pct = s.limit && (s.context / s.limit) * 100;
    const ctx = [];
    if (s.limit) {
      const fill = el('span');
      fill.style.width = `${Math.min(100, pct)}%`;
      ctx.push(el('div', 'stats-ctx'));
      ctx[0].append(fill);
    }
    let summary;
    if (s.limit) {
      let share;
      if (pct > 0 && pct < 1) {
        share = '<1';
      } else {
        share = Math.round(pct);
      }
      summary = `${fmt.int(s.context)} of ${fmt.int(s.limit)} · ${share}%`;
    } else {
      summary = `${fmt.int(s.context)} · limit unknown`;
    }
    card.append(statsSection('Context', summary, ...ctx));
    if (s.missed) {
      card.append(el(
        'div',
        'stats-foot',
        `Its last call isn't counted: it was stopped or failed before the token report came, so this reply cost at least this.`,
      ));
    }
  } else {
    card.append(el('div', 'stats-foot', 'Token counts arrive at the end of a reply, so a stopped one has none.'));
  }
  return [btn, card];
}

function copyButton(text) {
  const btn = el('button', 'reply-btn copy-reply');
  btn.type = 'button';
  btn.title = 'Copy this reply, formatted for Teams, Outlook and Word';
  const show = (icon, words) => {
    btn.innerHTML = icon;
    btn.append(words);
  };
  show(COPY_ICON, 'Copy');
  btn.addEventListener('click', async () => {
    try {
      await copyReply(text, btn.ownerDocument.defaultView);
      show(CHECK_ICON, 'Copied');
    } catch {
      show(COPY_ICON, 'Copy failed');
    }
    setTimeout(() => show(COPY_ICON, 'Copy'), 1200);
  });
  return btn;
}

function filesNode(files) {
  const row = el('div', 'files');
  for (const f of files) {
    if (f.kind === 'image') {
      const img = el('img', 'file-thumb');
      img.src = f.dataUrl;
      img.alt = f.name;
      row.append(img);
    } else {
      row.append(el('span', 'file-chip', f.name));
    }
  }
  return row;
}

// Assistant text is markdown (always sanitized); everything else is plain text. While a reply
// streams, a code block that ends the text so far (it may still be growing) stays plain, so it isn't
// coloured again on every redraw; add-ons get the blocks once the reply is finished.
function fillBody(body, msg, streaming = false) {
  if (msg.role !== 'assistant') {
    if (msg.content) {
      body.replaceChildren(el('p', 'plain', msg.content));
    } else {
      body.replaceChildren('');
    }
    return;
  }
  body.innerHTML = renderMarkdown(msg.content);
  // Blocks so far in each language.
  const seen = {};
  // Each code block gets syntax colours and a header bar (language + Copy) that stays visible while scrolling.
  let growing = null;
  if (streaming && body.lastElementChild?.tagName === 'PRE') {
    growing = body.lastElementChild;
  }
  for (const pre of body.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const lang = code?.className.match(/language-([\w+#-]+)/)?.[1] ?? '';
    if (pre !== growing) highlight(code, lang);
    const copy = el('button', 'copy');
    copy.type = 'button';
    copy.dataset.action = 'copy';
    copy.innerHTML = COPY_ICON;
    copy.append(el('span', '', 'Copy'));
    const head = el('div', 'code-head');
    head.append(el('span', 'code-lang', lang), copy);
    const wrap = el('div', 'code');
    pre.replaceWith(wrap);
    wrap.append(head, pre);
    seen[lang] = (seen[lang] ?? 0) + 1;
    let own = null; // patch
    if (!streaming) own = blockHook(lang, code?.textContent ?? '', seen[lang], msg); // patch
    if (own?.node) wrap.replaceWith(own.node);
    else if (own?.note) wrap.after(own.note);
  }
}

function messageNode(msg, streaming, openStats, act) {
  let className = `msg ${msg.role}`;
  if (streaming) className += ' streaming';
  if (msg.waiting) className += ' waiting';
  const node = el('article', className);
  node.dataset.ts = msg.ts;
  const who = el('span', 'who', LABEL[msg.role]);
  // The exact model, as LiteLLM names it.
  if (msg.stats?.model) who.title = msg.stats.model;
  node.append(who);
  if (msg.files?.length) node.append(filesNode(msg.files));
  if (act) node.append(act); // activity
  else if (msg.tools?.length) node.append(el('div', 'tool-log', msg.tools.join(' · ')));
  const body = el('div', 'body');
  fillBody(body, msg, streaming);
  node.append(body);
  let more = null; // sandbox
  if (msg.role === 'assistant') more = extraHook(msg); // sandbox
  if (more) node.append(more);
  let own = null; // edit
  if (msg.role === 'user') own = mineHook(msg); // edit
  if (own) node.append(own);

  // ---- notes ----
  if (msg.waiting) node.append(el('div', 'reply-note', 'Goes in when this step finishes.'));
  if (msg.role === 'assistant' && msg.stats?.finish === 'interrupted') {
    node.append(el('div', 'reply-note', 'Interrupted.'));
  }
  if (msg.role === 'assistant' && !streaming && msg.stats?.finish === 'content_filter') {
    node.append(el(
      'div',
      'reply-note',
      'Blocked: the provider\'s content filter stopped this reply. Your message above and this reply are left out of the chat from now on, so you can carry on; Edit your message to try it again without the part that tripped the filter.',
    ));
  } else if (msg.role === 'assistant' && !streaming && msg.stats?.finish === 'unfinished') {
    node.append(el(
      'div',
      'reply-note',
      'Didn\'t finish: the connection ended before the reply was complete. Say "continue" to get the rest.',
    ));
  } else if (msg.role === 'assistant' && !streaming && msg.stats?.finish === 'length') {
    node.append(el(
      'div',
      'reply-note',
      'Cut off: the model reached the most it can write in one reply. Say "continue" to get the rest.',
    ));
  } else if (
    msg.role === 'assistant'
    && !streaming
    && msg.stats
    && !['stopped', 'interrupted', 'failed'].includes(msg.stats.finish)
    && !msg.content
  ) {
    let reasoning = '';
    if (msg.stats.reasoned) {
      reasoning = ' (it sent only its reasoning, which isn\'t shown)';
    }
    node.append(el('div', 'reply-note', `No answer: the model finished without writing anything${reasoning}.`));
  }

  // ---- reply actions ----
  // Under a finished reply, on the right so they don't read as part of it: Stats (when detailed
  // stats are on), then Copy (when there's something to copy). The Stats card opens above them.
  let copyText = ''; // sandbox
  if (msg.role === 'assistant' && !streaming) copyText = copyHook(msg); // sandbox
  if (msg.role === 'assistant' && !streaming && (copyText || msg.stats)) {
    const actions = el('div', 'reply-actions');
    let stats = [];
    if (openStats && msg.stats) {
      stats = statsNodes(msg.stats, openStats.has(String(msg.ts)));
    }
    if (stats.length) actions.append(stats[0]);
    if (copyText) actions.append(copyButton(copyText));
    node.append(...stats.slice(1), actions);
  }
  if (msg.role === 'error') {
    const retry = el('button', 'btn retry', 'Retry');
    retry.dataset.action = 'retry';
    node.append(retry);
  }
  return node;
}

export function createMessages(pane, {
  onRetry,
  activity = () => null, // activity
  codeBlock = () => null, // patch
  extra = () => null, // sandbox
  copyText = (m) => m.content, // sandbox
  mine = () => null, // edit
}) {
  blockHook = codeBlock; // patch
  mineHook = mine; // edit
  extraHook = extra; // sandbox
  copyHook = copyText; // sandbox
  let stick = true;
  // Replies whose Stats card is open, by timestamp.
  const openStats = new Set();
  // Rendered messages, reused while nothing about them has changed. Re-rendering markdown
  // and code colours is the expensive part, so this keeps switching models, toggling
  // settings and finishing a reply quick even in long chats.
  const built = new WeakMap();
  const nodeFor = (m, streaming, showStats) => {
    let act = null; // activity
    if (m.role === 'assistant') act = activity(m); // activity
    if (streaming) return messageNode(m, true, false, act);
    const key = [
      Boolean(m.waiting),
      m.content.length,
      m.tools?.length ?? 0,
      m.pictures?.length ?? 0, // sandbox: pictures
      Boolean(m.stats),
      showStats,
      Boolean(act),
    ].join('|');
    const hit = built.get(m);
    if (hit?.key === key) return hit.node;
    const node = messageNode(m, false, showStats && openStats, act);
    built.set(m, { key, node });
    return node;
  };

  // Copying part of the chat copies its words and formatting, not the theme's colours.
  pane.addEventListener('copy', (e) => {
    // The Edit box copies as it is.
    if (e.target.closest?.('textarea, input')) return;
    copySelection(e, pane.ownerDocument.defaultView);
  });

  pane.addEventListener('scroll', () => {
    stick = pane.scrollHeight - pane.scrollTop - pane.clientHeight < 40;
  });

  pane.addEventListener('click', async (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'retry') return onRetry();
    if (btn.dataset.action === 'stats') {
      // The card opens above its button and the chat scrolls by as much, so the button stays under
      // the mouse (as far as the chat can scroll) and the card shows just above it.
      const card = btn.closest('.msg').querySelector('.stats-card');
      const y = btn.getBoundingClientRect().top;
      card.hidden = !card.hidden;
      btn.setAttribute('aria-expanded', String(!card.hidden));
      pane.scrollTop += btn.getBoundingClientRect().top - y;
      const ts = btn.closest('.msg').dataset.ts;
      if (card.hidden) {
        openStats.delete(ts);
      } else {
        openStats.add(ts);
      }
      return;
    }
    const code = btn.closest('.code').querySelector('code');
    const label = btn.querySelector('span');
    try {
      await btn.ownerDocument.defaultView.navigator.clipboard.writeText(code.textContent);
      label.textContent = 'Copied';
    } catch {
      label.textContent = 'Failed';
    }
    setTimeout(() => { label.textContent = 'Copy'; }, 1200);
  });

  const follow = () => {
    if (stick) pane.scrollTop = pane.scrollHeight;
  };

  return {
    render(messages, streamingMsg, { toBottom = false, showStats = false } = {}) {
      if (toBottom) stick = true;
      pane.classList.toggle('replying', Boolean(streamingMsg));
      // Swapping the children briefly empties the pane, which resets its scroll; keep your place.
      const top = pane.scrollTop;
      let nodes;
      if (messages.length) {
        nodes = messages.map((m) => nodeFor(m, m === streamingMsg, showStats));
      } else {
        nodes = [el('div', 'empty', 'Start a conversation.')];
      }
      pane.replaceChildren(...nodes);
      if (!stick) pane.scrollTop = top;
      follow();
    },
    // Re-render only the message that is streaming.
    update(msg) {
      const node = pane.querySelector('.msg.streaming .body');
      if (!node) return;
      fillBody(node, msg, true);
      follow();
    },
  };
}
