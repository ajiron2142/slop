import { el } from '../dom.js';
import { renderMarkdown } from '../markdown.js';
import { createPicker } from '../components/picker.js';

// Read aloud (optional add-on): a Read aloud button under each finished reply reads it with Kokoro-82M,
// an open voice model that runs in this browser (speak-worker.js), sentence by sentence, so it starts
// speaking after the first sentence. Code blocks aren't read. Its part of Settings picks the voice and
// the speed, and has a Try button. Nothing is sent anywhere: the model downloads once from Hugging Face.
//
// To remove it: delete app/speak/, vendor/kokoro/ and tests/suites/speak.mjs, every line tagged "speak"
// (main.js, components/messages.js, index.html, scripts/vendor.mjs, tests/run.mjs, .github/dependabot.yml),
// package.json's kokoro-js and @huggingface/transformers, the Read aloud lines in README.md and
// vendor/README.md, and 'wasm-unsafe-eval' in index.html's security policy.

const SPEAKER_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>';
const STOP_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>';

// Kokoro's English voices, best first within each accent, with the grade its makers give each one.
const VOICES = [
  ['af_heart', 'Heart', 'American woman', 'A'],
  ['af_bella', 'Bella', 'American woman', 'A-'],
  ['af_nicole', 'Nicole', 'American woman', 'B-'],
  ['af_aoede', 'Aoede', 'American woman', 'C+'],
  ['af_kore', 'Kore', 'American woman', 'C+'],
  ['af_sarah', 'Sarah', 'American woman', 'C+'],
  ['af_alloy', 'Alloy', 'American woman', 'C'],
  ['af_nova', 'Nova', 'American woman', 'C'],
  ['af_sky', 'Sky', 'American woman', 'C-'],
  ['af_jessica', 'Jessica', 'American woman', 'D'],
  ['af_river', 'River', 'American woman', 'D'],
  ['am_fenrir', 'Fenrir', 'American man', 'C+'],
  ['am_michael', 'Michael', 'American man', 'C+'],
  ['am_puck', 'Puck', 'American man', 'C+'],
  ['am_echo', 'Echo', 'American man', 'D'],
  ['am_eric', 'Eric', 'American man', 'D'],
  ['am_liam', 'Liam', 'American man', 'D'],
  ['am_onyx', 'Onyx', 'American man', 'D'],
  ['am_santa', 'Santa', 'American man', 'D-'],
  ['am_adam', 'Adam', 'American man', 'F+'],
  ['bf_emma', 'Emma', 'British woman', 'B-'],
  ['bf_isabella', 'Isabella', 'British woman', 'C'],
  ['bf_alice', 'Alice', 'British woman', 'D'],
  ['bf_lily', 'Lily', 'British woman', 'D'],
  ['bm_fable', 'Fable', 'British man', 'C'],
  ['bm_george', 'George', 'British man', 'C'],
  ['bm_lewis', 'Lewis', 'British man', 'D+'],
  ['bm_daniel', 'Daniel', 'British man', 'D'],
];
const SPEEDS = [0.8, 0.9, 1, 1.1, 1.25, 1.5];
const DEFAULT_VOICE = 'af_heart';
const DEFAULT_SPEED = 1;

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

// `getSettings()` gives the voice and speed; `saveSettings(changes)` asks main.js to keep a new one.
export function createSpeak({ box, getSettings, saveSettings }) {
  // The worker starts on the first Read aloud, so a page that never speaks never loads the model.
  let worker = null;
  let runs = 0;
  // What's reading now: which button (a reply's timestamp, or "try"), its run id, its audio and how far
  // along it is. null when nothing reads.
  let playing = null;

  const voiceOf = () => getSettings().speakVoice ?? DEFAULT_VOICE;
  const speedOf = () => getSettings().speakSpeed ?? DEFAULT_SPEED;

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
    // Made on the click itself: browsers only let a page start sound right after you click.
    const ctx = new AudioContext();
    playing = { key, id: ++runs, ctx, next: 0, left: 0, done: false, status: 'Starting…' };
    show(key);
    worker.postMessage({ id: playing.id, text, voice: voiceOf(), speed: speedOf() });
  }

  // The button under a finished reply.
  function button(msg) {
    const key = String(msg.ts);
    const btn = el('button', 'reply-btn speak-btn');
    btn.type = 'button';
    btn.dataset.key = key;
    btn.dataset.idle = 'Read aloud';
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

  // ---- settings ----

  const voiceItems = VOICES.map(([id, name, who, grade]) => ({ id, name: `${name} · ${who} · ${grade}` }));
  const speedItems = SPEEDS.map((n) => ({ id: String(n), name: `${n}×` }));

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

  const speedField = el('div', 'field', 'Speed');
  const speedRoot = el('div', 'picker block');
  speedField.append(speedRoot);
  const speeds = createPicker(speedRoot, {
    label: 'Speed',
    onSelect: (id) => {
      saveSettings({ speakSpeed: Number(id) });
      speeds.set(speedItems, id);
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
    const name = VOICES.find(([id]) => id === voiceOf())?.[1] ?? 'this voice';
    start('try', `Hi, I'm ${name}. This is how I'll read replies to you.`);
  });
  const hint = el(
    'p',
    'hint',
    'The voice runs in this browser, so nothing you read is sent anywhere. The first time, it downloads '
      + 'from Hugging Face: about 330 MB with a graphics card, 90 MB without one. After that it loads from '
      + 'this browser.',
  );

  function draw() {
    voices.set(voiceItems, voiceOf());
    speeds.set(speedItems, String(speedOf()));
    look(tryBtn, 'try');
    box.replaceChildren(voiceField, speedField, tryBtn, hint);
  }

  return { button, draw };
}
