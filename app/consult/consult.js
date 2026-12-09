// Consult (optional add-on): ask another model about this chat, on the side. A switch in the + menu, a chip
// with its own model picker, and a popover for a short back-and-forth. The popover copies the chat's
// finished messages when it opens and only reads them: nothing it asks or hears goes into the chat, its
// saved copy, exports, the usage meter or what the next reply sends. Closing it clears it all.
import { el } from '../dom.js';
import { createPicker } from '../components/picker.js';
import { renderMarkdown } from '../markdown.js';
import { copyReply } from '../copy.js';
import { streamChat } from '../api.js';
import { maxOutputOf } from '../stats.js';

const ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h10v7H8l-4 3z"/><path d="M14 10h6v7l-3-2h-5v-2"/></svg>';

// Says what the copied messages are, so the other model answers about them rather than as if it wrote them.
const SYSTEM = 'The user is asking you on the side about a chat they are having with another AI model. '
  + 'The messages before their first question here are that chat, copied for you to read. You have no tools. '
  + 'Answer what they ask you.';

export function createConsult({ chat, getSettings, getModels, getModelInfo, getHistory, onChange }) {
  // ---- private state: none of it is saved or read by anything else ----
  let on = false;
  let model = null;
  let shown = null; // the chat on screen
  let chatId = null; // the chat the popover was opened on
  let copied = []; // that chat's messages, as they were when it opened
  let turns = []; // { q, a, failed } asked in the popover
  let controller = null;

  // ---- the chip: "Consult · model ▾ ×" ----
  const chip = el('span', 'tray-chip consult');
  chip.title = 'Consult: ask another model about this chat. Nothing you ask is added to the chat.';
  chip.innerHTML = ICON;
  const name = el('button', 'consult-open tray-name', 'Consult');
  name.type = 'button';
  name.setAttribute('aria-haspopup', 'dialog');
  const slot = el('span', 'picker consult-picker');
  const remove = el('button', 'tray-remove', '×');
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Turn off Consult');
  chip.append(name, slot, remove);
  const picker = createPicker(slot, {
    label: 'Consult model',
    empty: 'No models',
    onSelect: (id) => {
      model = id;
      drawPop();
    },
  });

  // ---- the popover ----
  const pop = el('div', 'consult-pop');
  pop.hidden = true;
  pop.setAttribute('role', 'dialog');
  pop.setAttribute('aria-label', 'Consult');
  const head = el('div', 'consult-head');
  const title = el('span', 'consult-title');
  const close = el('button', 'icon-btn consult-close', '×');
  close.type = 'button';
  close.setAttribute('aria-label', 'Close Consult');
  head.append(title, close);
  const log = el('div', 'consult-log');
  const form = el('form', 'consult-form');
  const input = el('textarea', 'consult-input');
  input.rows = 1;
  input.setAttribute('aria-label', 'Ask the other model');
  const ask = el('button', 'consult-ask', 'Ask');
  ask.type = 'submit';
  form.append(input, ask);
  const note = el('p', 'consult-note');
  pop.append(head, log, form, note);
  chat.append(pop);

  function drawPop() {
    title.replaceChildren('Consult ', el('span', 'consult-model', model ?? ''));
    let words = 'messages';
    if (copied.length === 1) words = 'message';
    note.textContent = `Asks ${model} with this chat's ${copied.length} ${words}, copied when you opened this. `
      + 'Nothing here is added to the chat; closing clears it.';
    input.placeholder = `Ask ${model}…`;
    if (controller) {
      ask.textContent = 'Stop';
    } else {
      ask.textContent = 'Ask';
    }
  }

  // Sits just above the message box and its chips, whatever their height.
  function place() {
    const above = chip.closest('.tray') ?? chat.querySelector('.composer');
    pop.style.bottom = `${chat.getBoundingClientRect().bottom - above.getBoundingClientRect().top + 6}px`;
  }

  function open() {
    chatId = shown;
    copied = getHistory();
    turns = [];
    log.replaceChildren();
    drawPop();
    pop.hidden = false;
    name.setAttribute('aria-expanded', 'true');
    place();
    input.focus();
  }

  // Named: ×, Escape, turning Consult off and moving to another chat all close it.
  function shut() {
    controller?.abort();
    controller = null;
    copied = [];
    turns = [];
    log.replaceChildren();
    input.value = '';
    pop.hidden = true;
    name.setAttribute('aria-expanded', 'false');
  }

  name.addEventListener('click', () => {
    if (pop.hidden) {
      open();
    } else {
      shut();
    }
  });
  remove.addEventListener('click', () => {
    on = false;
    shut();
    onChange();
  });
  close.addEventListener('click', shut);
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      shut();
      name.focus();
    }
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    form.requestSubmit();
  });
  addEventListener('resize', () => {
    if (!pop.hidden) place();
  });

  // ---- ask ----
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (controller) {
      controller.abort();
      return;
    }
    const q = input.value.trim();
    if (!q) return;
    input.value = '';
    const turn = { q, a: '', failed: false };
    // Earlier answers that failed have nothing to build on, so they aren't sent.
    const earlier = turns.filter((t) => !t.failed && t.a).flatMap((t) => [
      { role: 'user', content: t.q },
      { role: 'assistant', content: t.a },
    ]);
    turns.push(turn);
    const asked = el('div', 'consult-q', q);
    const answer = el('div', 'consult-a body');
    log.append(asked, answer);
    const mine = new AbortController();
    controller = mine;
    drawPop();
    let frame = 0;
    try {
      await streamChat({
        settings: { ...getSettings(), model },
        messages: [{ role: 'system', content: SYSTEM }, ...copied, ...earlier, { role: 'user', content: q }],
        maxTokens: maxOutputOf(getModelInfo(model)),
        signal: mine.signal,
        onDelta: (delta) => {
          turn.a += delta;
          frame ||= requestAnimationFrame(() => {
            frame = 0;
            answer.innerHTML = renderMarkdown(turn.a);
            log.scrollTop = log.scrollHeight;
          });
        },
      });
    } catch (err) {
      if (err.name !== 'AbortError') {
        turn.failed = true;
        answer.append(el('p', 'consult-error', err.message));
      }
    }
    cancelAnimationFrame(frame);
    // Closed meanwhile: what came back goes nowhere.
    if (controller !== mine) return;
    controller = null;
    if (turn.a) {
      answer.innerHTML = renderMarkdown(turn.a);
      const copy = el('button', 'reply-btn consult-copy', 'Copy');
      copy.type = 'button';
      copy.addEventListener('click', async () => {
        try {
          await copyReply(turn.a);
          copy.textContent = 'Copied';
        } catch {
          copy.textContent = 'Copy failed';
        }
        setTimeout(() => { copy.textContent = 'Copy'; }, 1200);
      });
      answer.after(copy);
    }
    log.scrollTop = log.scrollHeight;
    drawPop();
    input.focus();
  });

  return {
    // The + menu's switch.
    toggle() {
      on = !on;
      if (!on) shut();
      onChange();
    },
    // For this chat: the chip while it's on, else null. Moving to another chat closes the popover.
    draw(id) {
      shown = id;
      if (!pop.hidden && id !== chatId) shut();
      if (!on) return null;
      const models = getModels();
      if (!models.includes(model)) model = getSettings().model;
      picker.set(models.map((m) => ({ id: m, name: m })), model);
      if (!pop.hidden) {
        drawPop();
        place();
      }
      return chip;
    },
  };
}
