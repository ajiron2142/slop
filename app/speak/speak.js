import { el } from '../dom.js';
import { renderMarkdown } from '../markdown.js';

// Read aloud (optional add-on): a Listen button beside each finished reply's Copy reads it with meep, a small
// open voice model that runs in this browser on the graphics card (WebGPU), sentence by sentence, so it starts
// speaking after the first sentence. Code blocks aren't read. A speaker switch by the message box reads
// each new reply while it's written (trial), a line at a time. Its part of Settings has a Try button. The
// model and its one voice come with slop (vendor/meep/), so nothing is fetched from anywhere else or sent.
//
// To remove it: delete app/speak/, vendor/meep/ and tests/suites/speak.mjs, every line tagged "speak"
// (main.js, components/messages.js, index.html, tests/run.mjs), and the Read aloud lines in README.md and
// vendor/README.md.

const SPEAKER_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>';
const STOP_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>';

// The one voice slop carries in vendor/meep/: Lady Maria, a French woman reading in English.
const VOICE = 'lady_maria';

// What gets read: the reply's words as they show, one line per paragraph, line break, list item, heading
// or table row (each line is read as its own sentence), without code blocks.
export function speakable(markdown) {
  const page = new DOMParser().parseFromString(renderMarkdown(markdown), 'text/html');
  for (const pre of page.querySelectorAll('pre')) pre.remove();
  // Line breaks in the HTML (between table cells, or a paragraph written over several lines) aren't ends
  // of sentences, so they become spaces before the real ones are marked.
  const walk = page.createTreeWalker(page.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) walk.currentNode.data = walk.currentNode.data.replace(/\s+/g, ' ');
  for (const br of page.querySelectorAll('br')) br.replaceWith('\n');
  for (const cell of page.querySelectorAll('td, th')) cell.append(', ');
  for (const block of page.querySelectorAll('p, li, h1, h2, h3, h4, h5, h6, tr, blockquote')) block.append('\n');
  return page.body.textContent
    .split('\n')
    .map((line) => line.replace(/ +/g, ' ').trim().replace(/,$/, ''))
    .filter(Boolean)
    .join('\n');
}

// `getSettings()` gives the switch; `saveSettings(changes)` asks main.js to keep a new one.
// `auto` is the switch's button by the message box.
export function createSpeak({ box, auto, getSettings, saveSettings }) {
  // The voice loads on the first Read aloud, so a page that never speaks never loads it. Kept, so the
  // second reading starts at once.
  let loaded = null;
  // meep itself, loaded with the voice, so a missing or broken meep file can't stop the rest of slop.
  let meep = null;
  // What's reading now: which button (a reply's timestamp, or "try"), its run id, its audio and its
  // stream. null when nothing reads.
  let playing = null;

  // Settings load after this is made, so until then the switch reads as off.
  const autoOf = () => getSettings()?.speakAuto === true;

  // ---- the buttons ----

  // A button can be drawn again at any time (the chat redraws), so its look comes from `playing`, and
  // changes reach every button with its key.
  function look(button, key, words = null) {
    let text = button.dataset.idle;
    let icon = SPEAKER_ICON;
    if (words) {
      text = words;
    } else if (playing?.key === key) {
      text = playing.status;
      icon = STOP_ICON;
    }
    button.innerHTML = icon;
    button.append(text);
    button.setAttribute('aria-pressed', String(playing?.key === key));
  }
  const show = (key, words = null) => {
    for (const button of document.querySelectorAll('.speak-btn')) {
      if (button.dataset.key === key) look(button, key, words);
    }
  };

  // ---- playing ----

  // Named: a new reading, Stop, the end of a reading and a failure all end the one before.
  function stop() {
    if (!playing) return;
    const { key, ctx, speech } = playing;
    playing = null;
    speech?.stop();
    ctx.close();
    show(key);
  }

  function failed(key, message) {
    stop();
    show(key, 'Voice failed');
    for (const button of document.querySelectorAll('.speak-btn')) {
      if (button.dataset.key === key) button.title = message;
    }
    setTimeout(() => show(key), 3000);
  }

  // A failed load is forgotten, so the next Listen tries again.
  function model() {
    if (!loaded) {
      loaded = import('../../vendor/meep/meep.js').then((m) => {
        meep = m;
        return m.load('./', VOICE);
      }).catch((e) => {
        // No WebGPU won't change until another browser, so that failure is kept and not fetched again.
        if (!/WebGPU/.test(e.message)) loaded = null;
        throw e;
      });
    }
    return loaded;
  }

  // A reading takes its words in parts: all at once for Listen, line by line while a reply is written. Words
  // that come while the voice loads wait in `waiting`. `ended` means no more words come.
  function begin(key) {
    stop();
    // Made on the click itself where there is one: browsers only let a page start sound after you've
    // clicked or typed in it. An auto-read comes after you sent a message, so that counts too.
    const ctx = new AudioContext();
    ctx.resume();
    const now = { key, ctx, speech: null, status: 'Loading voice…', waiting: [], ended: false };
    playing = now;
    show(key);
    model().then((tts) => {
      // Stopped, or another reading started, while the voice loaded.
      if (playing !== now) return;
      now.speech = meep.speakStream(tts, { context: ctx });
      now.status = 'Stop';
      show(key);
      for (const words of now.waiting) now.speech.push(words);
      if (now.ended) close(now);
    }, (e) => {
      if (playing === now) failed(key, e.message || 'The voice didn\'t load.');
    });
    return now;
  }

  function say(now, words) {
    if (now.speech) {
      now.speech.push(words);
    } else {
      now.waiting.push(words);
    }
  }

  // Lets the last words play, then ends the reading.
  async function close(now) {
    await now.speech.end();
    if (playing === now) stop();
  }

  function finish(now) {
    if (now.ended) return;
    now.ended = true;
    if (now.speech) close(now);
  }

  function start(key, text) {
    if (!text) {
      stop();
      show(key, 'Nothing to read');
      setTimeout(() => show(key), 1500);
      return;
    }
    const now = begin(key);
    say(now, text);
    finish(now);
  }

  // The button under a finished reply.
  function button(msg) {
    const key = String(msg.ts);
    const btn = el('button', 'reply-btn speak-btn');
    btn.type = 'button';
    btn.dataset.key = key;
    btn.dataset.idle = 'Listen';
    btn.title = 'Read this reply aloud, on this computer';
    look(btn, key);
    btn.addEventListener('click', () => {
      if (playing?.key === key) {
        stop();
      } else {
        start(key, speakable(msg.content));
      }
    });
    return btn;
  }

  // ---- the switch: read each new reply ----

  function drawAuto() {
    if (!auto) return;
    const on = autoOf();
    auto.setAttribute('aria-pressed', String(on));
    auto.title = 'Read new replies aloud';
    if (on) auto.title = 'New replies are read aloud. Click to stop that.';
  }
  auto?.addEventListener('click', () => {
    const on = !autoOf();
    saveSettings({ speakAuto: on });
    if (!on) stop();
    drawAuto();
  });

  // Reading while the reply is written (trial): the lines that can't change any more are read as they
  // come. The line still being written waits, and a code block still open isn't read at all.
  function lines(content, done) {
    let text = content;
    if (!done) text = content.slice(0, content.lastIndexOf('\n') + 1);
    const fences = [...text.matchAll(/^ {0,3}(```|~~~)/gm)];
    if (fences.length % 2 === 1) text = text.slice(0, fences.at(-1).index);
    // Every line up to a line break is whole: replies treat a single line break as a break.
    return speakable(text).split('\n').filter(Boolean);
  }

  // The reply being read as it's written: its key, its reading and how many lines it has had.
  let live = null;

  function feed(content, done) {
    const all = lines(content, done);
    for (const line of all.slice(live.said)) say(live.now, `${line}\n`);
    live.said = Math.max(live.said, all.length);
  }

  // main.js calls this as a reply is written. With the switch on, its first lines are read while the rest
  // comes. A reading you stopped stays stopped.
  function writing(msg) {
    try {
      heardSoFar(msg);
    } catch (e) {
      // A reading that fails mustn't stop the reply from being written.
      console.error(e);
    }
  }

  function heardSoFar(msg) {
    const key = String(msg.ts);
    if (live?.key === key) {
      if (playing === live.now) feed(msg.content, false);
      return;
    }
    // Without WebGPU there's no voice; the reply's Listen says why once it's finished.
    if (!autoOf() || !navigator.gpu) return;
    live = { key, now: begin(key), said: 0 };
    feed(msg.content, false);
  }

  // main.js calls this when a reply has finished: the rest of it is read. `stopped` (you stopped the reply,
  // or went to another chat) ends the reading with what it already has.
  function finished(msg, stopped = false) {
    try {
      heardAll(msg, stopped);
    } catch (e) {
      console.error(e);
    }
  }

  function heardAll(msg, stopped) {
    const key = String(msg.ts);
    if (live?.key === key) {
      if (playing !== live.now) return;
      if (!stopped) feed(msg.content, true);
      finish(live.now);
      return;
    }
    if (autoOf() && !stopped && msg.content) start(key, speakable(msg.content));
  }

  // main.js calls this when it takes a reply's text before a tool call out of the reply (it becomes a step
  // note). What was already read of it stays read, and the reply's own lines are counted from here.
  function rewound(msg) {
    if (live?.key === String(msg.ts)) live.said = lines(msg.content, false).length;
  }

  // ---- settings ----

  const tryBtn = el('button', 'btn speak-btn');
  tryBtn.type = 'button';
  tryBtn.dataset.key = 'try';
  tryBtn.dataset.idle = 'Try this voice';
  tryBtn.addEventListener('click', () => {
    if (playing?.key === 'try') {
      stop();
      return;
    }
    start('try', 'Hi, I\'m Lady Maria. This is how I\'ll read replies to you.');
  });
  const hint = el('p', 'hint', 'The voice, Lady Maria, comes with slop and runs in this browser, so nothing you read is sent anywhere. '
    + 'It needs a browser with WebGPU, such as Chrome or Edge.');

  function draw() {
    look(tryBtn, 'try');
    drawAuto();
    box.replaceChildren(tryBtn, hint);
  }

  return { button, draw, writing, finished, rewound };
}
