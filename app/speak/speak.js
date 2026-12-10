import { el } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { createPicker } from '../components/picker.js';

// Read aloud (optional add-on): a Listen button beside each finished reply's Copy reads it with Kokoro-82M,
// an open voice model that runs in this browser (speak-worker.js), sentence by sentence, so it starts
// speaking after the first sentence. Code blocks aren't read. A speaker switch by the message box reads
// each new reply as soon as it's finished. Its part of Settings picks the voice, with a Try button. The
// model and voices come with slop (vendor/kokoro/), so nothing is fetched from anywhere else or sent.
//
// To remove it: delete app/speak/, vendor/kokoro/, scripts/kokoro-files.sh and tests/suites/speak.mjs,
// every line tagged "speak" (main.js, components/messages.js, index.html, scripts/vendor.mjs, tests/run.mjs,
// .github/dependabot.yml), package.json's kokoro-js and @huggingface/transformers, the Read aloud lines in
// README.md and vendor/README.md, and 'wasm-unsafe-eval' in index.html's security policy. Browsers that used
// it keep the model and voices (about 100 MB, or about 430 MB with a graphics card) in the cache
// "slop-read-aloud"; to clear that for everyone, leave `caches.delete('slop-read-aloud')` in main.js a while.

const SPEAKER_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>';
const STOP_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>';

// The English voices slop carries (scripts/kokoro-files.sh lists the same ones), best first in each group.
const VOICES = [
  ['af_heart', 'Heart', 'American woman'],
  ['af_bella', 'Bella', 'American woman'],
  ['af_nicole', 'Nicole', 'American woman'],
  ['af_aoede', 'Aoede', 'American woman'],
  ['af_kore', 'Kore', 'American woman'],
  ['af_sarah', 'Sarah', 'American woman'],
  ['am_fenrir', 'Fenrir', 'American man'],
  ['am_michael', 'Michael', 'American man'],
  ['am_puck', 'Puck', 'American man'],
  ['bf_emma', 'Emma', 'British woman'],
  ['bf_isabella', 'Isabella', 'British woman'],
  ['bm_fable', 'Fable', 'British man'],
  ['bm_george', 'George', 'British man'],
];
const DEFAULT_VOICE = 'af_heart';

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

// `getSettings()` gives the voice and the switch; `saveSettings(changes)` asks main.js to keep a new one.
// `auto` is the switch's button by the message box.
export function createSpeak({ box, auto, getSettings, saveSettings }) {
  // The worker starts on the first Read aloud, so a page that never speaks never loads the model.
  let worker = null;
  let runs = 0;
  // What's reading now: which button (a reply's timestamp, or "try"), its run id, its audio and how far
  // along it is. null when nothing reads.
  let playing = null;

  // A voice saved earlier that slop no longer carries falls back to the first one.
  const voiceOf = () => {
    const saved = getSettings().speakVoice;
    if (VOICES.some(([id]) => id === saved)) return saved;
    return DEFAULT_VOICE;
  };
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
    const { key, ctx } = playing;
    playing = null;
    ctx.close();
    worker?.postMessage({ stop: true });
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

  function start(key, text) {
    stop();
    if (!text) {
      show(key, 'Nothing to read');
      setTimeout(() => show(key), 1500);
      return;
    }
    if (!worker) {
      worker = new Worker(new URL('./speak-worker.js', import.meta.url), { type: 'module' });
      worker.addEventListener('message', ({ data }) => {
        // A stopped reading's last messages arrive after it's gone.
        if (data.id !== playing?.id) return;
        const now = playing;
        if ('loading' in data) {
          now.status = `Loading voice ${data.loading}%`;
          show(now.key);
        } else if (data.audio) {
          // Each sentence is queued right after the one before, so they play without gaps.
          const buffer = now.ctx.createBuffer(1, data.audio.length, data.rate);
          buffer.copyToChannel(data.audio, 0);
          const source = now.ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(now.ctx.destination);
          now.next = Math.max(now.next, now.ctx.currentTime);
          source.start(now.next);
          now.next += buffer.duration;
          now.left++;
          source.addEventListener('ended', () => {
            now.left--;
            if (now.done && !now.left && playing === now) stop();
          });
          if (now.status !== 'Stop') {
            now.status = 'Stop';
            show(now.key);
          }
        } else if (data.done) {
          now.done = true;
          if (!now.left) stop();
        } else if (data.error) {
          failed(now.key, data.error);
        }
      });
      worker.addEventListener('error', (e) => {
        if (playing) failed(playing.key, e.message || 'The voice engine didn\'t start.');
      });
    }
    // Made on the click itself where there is one: browsers only let a page start sound after you've
    // clicked or typed in it. An auto-read comes after you sent a message, so that counts too.
    const ctx = new AudioContext();
    ctx.resume();
    playing = { key, id: ++runs, ctx, next: 0, left: 0, done: false, status: 'Starting…' };
    show(key);
    worker.postMessage({ id: playing.id, text, voice: voiceOf(), speed: 1 });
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
    const on = autoOf();
    auto.setAttribute('aria-pressed', String(on));
    auto.title = 'Read new replies aloud';
    if (on) auto.title = 'New replies are read aloud. Click to stop that.';
  }
  auto.addEventListener('click', () => {
    const on = !autoOf();
    saveSettings({ speakAuto: on });
    if (!on) stop();
    drawAuto();
  });

  // main.js calls this when a reply has finished; with the switch on, it's read straight away.
  function finished(msg) {
    if (autoOf() && msg.content) start(String(msg.ts), speakable(msg.content));
  }

  // ---- settings ----

  const voiceItems = VOICES.map(([id, name, who]) => ({ id, name: `${name} · ${who}` }));

  const voiceField = el('div', 'field', 'Voice');
  const voiceRoot = el('div', 'picker block');
  voiceField.append(voiceRoot);
  const voices = createPicker(voiceRoot, {
    label: 'Voice',
    onSelect: (id) => {
      saveSettings({ speakVoice: id });
      voices.set(voiceItems, id);
    },
  });

  const tryBtn = el('button', 'btn speak-btn');
  tryBtn.type = 'button';
  tryBtn.dataset.key = 'try';
  tryBtn.dataset.idle = 'Try this voice';
  tryBtn.addEventListener('click', () => {
    if (playing?.key === 'try') {
      stop();
      return;
    }
    const name = VOICES.find(([id]) => id === voiceOf())[1];
    start('try', `Hi, I'm ${name}. This is how I'll read replies to you.`);
  });
  const hint = el('p', 'hint', 'The voice comes with slop and runs in this browser, so nothing you read is sent anywhere.');

  function draw() {
    voices.set(voiceItems, voiceOf());
    look(tryBtn, 'try');
    drawAuto();
    box.replaceChildren(voiceField, tryBtn, hint);
  }

  return { button, draw, finished };
}
