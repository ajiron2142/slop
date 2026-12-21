// Drawing the page from the state: the messages (with each reply's steps and status line), the chat
// list, the chips over the message box, the + menu, and the usage line in the header. Nothing here
// changes the state; what a click should do comes in as a function.
import { el } from './dom.js';
import { renderMarkdown, copyReply } from './markdown.js';

// How a reply ended, said under it when it isn't the usual way.
const ENDINGS = {
  length: 'Cut off: it hit the length limit.',
  content_filter: "Blocked by the provider's content filter.",
  unfinished: "Didn't finish: the connection ended.",
  stopped: 'Stopped by you.',
  failed: 'Failed: see the error below.',
};

// ---- one message ----

function button(label, onClick, className = 'link') {
  const b = el('button', className, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

// What a reply did before it answered, folded away: its thinking, notes, and each tool call with what
// it asked and what came back.
function stepsNode(steps, open) {
  const box = el('details', 'steps');
  box.open = open;
  const tools = steps.filter((s) => s.kind === 'tool').length;
  let summary = 'Thinking';
  if (tools === 1) summary = '1 tool call';
  if (tools > 1) summary = `${tools} tool calls`;
  box.append(el('summary', '', summary));
  for (const step of steps) {
    if (step.kind !== 'tool') {
      box.append(el('div', `step ${step.kind}`, step.text));
      continue;
    }
    const call = el('details', 'step tool');
    call.append(el('summary', '', step.label));
    if (step.asked && step.asked !== '{}') call.append(el('pre', 'asked', step.asked));
    if (step.result != null) call.append(el('pre', 'result', step.result));
    box.append(call);
  }
  return box;
}

function filesNode(files, onImage) {
  const box = el('div', 'files');
  for (const f of files) {
    if (f.kind !== 'image') {
      box.append(el('span', 'chip', f.name));
      continue;
    }
    const img = el('img');
    img.src = f.dataUrl;
    img.alt = f.name;
    img.addEventListener('click', () => onImage(f));
    box.append(img);
  }
  return box;
}

// An inline editor in place of your message: Save sends it again from there, Cancel puts it back.
// Which message is being edited is kept by main.js, and a redraw moves the same editor over, so what
// you've typed, and where, stays.
function editNode(msg, on) {
  const box = el('div', 'edit');
  box.msg = msg;
  const text = el('textarea');
  text.value = msg.content;
  const save = () => {
    if (text.value.trim()) on.edit(msg, text.value.trim());
  };
  // Enter and Esc work as they do in the message box: Shift+Enter is a new line.
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') on.startEdit(null);
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    save();
  });
  const row = el('div', 'row');
  row.append(button('Cancel', () => on.startEdit(null), 'btn'), button('Save and send', save, 'btn primary'));
  box.append(text, row);
  return box;
}

// `live` is the reply being written: it shows the status line and keeps its steps open.
function messageNode(msg, { last, live, status, editing, on, kept }) {
  const node = el('div', `msg ${msg.role}`);
  if (msg.role === 'error') {
    node.append(el('div', 'text', msg.content), button('Retry', on.retry));
    return node;
  }
  if (msg.role === 'user' && editing === msg) {
    let editor = editNode(msg, on);
    if (kept?.msg === msg) editor = kept;
    node.append(editor);
    return node;
  }
  if (msg.role === 'user') {
    node.append(el('div', 'text', msg.content));
    if (msg.files?.length) node.append(filesNode(msg.files, on.image));
    const actions = el('div', 'actions');
    actions.append(button('Edit', () => on.startEdit(msg)));
    node.append(actions);
    return node;
  }
  if (msg.steps?.length) node.append(stepsNode(msg.steps, live && !msg.content));
  if (live) node.append(el('div', 'status', status));
  const text = el('div', 'text markdown');
  renderMarkdown(text, msg.content);
  node.append(text);
  if (live) return node;
  const ending = ENDINGS[msg.stats?.finish];
  if (ending) node.append(el('div', 'ending', ending));
  if (!msg.content && msg.stats?.finish === 'stop') node.append(el('div', 'ending', 'The model answered with nothing.'));
  const actions = el('div', 'actions');
  if (msg.content) actions.append(button('Copy', () => copyReply(msg.content)));
  if (last) actions.append(button('Retry', on.retry));
  if (msg.stats?.model) actions.append(el('span', 'model', msg.stats.model));
  node.append(actions);
  return node;
}

// The whole conversation, keeping the view at the bottom when it was there.
export function renderMessages(box, chat, { replying, status, editing, on }) {
  const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
  const messages = chat.messages;
  if (!messages.length) {
    box.replaceChildren(el('div', 'empty', 'Ask anything. Attach files, or connect something from the + menu.'));
    return;
  }
  const kept = box.querySelector('.edit');
  const focused = document.activeElement;
  box.replaceChildren(...messages.map((msg, i) => messageNode(msg, {
    last: i === messages.length - 1 && !replying,
    live: replying && msg === replying,
    status,
    editing,
    on,
    kept,
  })));
  // Moving the editor drops the focus; give it back.
  if (kept?.contains(focused)) focused.focus();
  const fresh = box.querySelector('.edit textarea');
  if (fresh && !kept) fresh.focus();
  if (atBottom) box.scrollTop = box.scrollHeight;
}

// ---- the sidebar ----

// `none` is what an empty list says.
export function renderChatList(list, metas, activeId, none, on) {
  if (!metas.length) {
    list.replaceChildren(el('li', 'none', none));
    return;
  }
  list.replaceChildren(...metas.map((meta) => {
    const item = el('li');
    if (meta.id === activeId) item.className = 'active';
    const open = button(meta.title, () => on.open(meta.id), 'open');
    open.title = meta.title;
    const remove = button('×', () => on.remove(meta.id), 'remove');
    remove.setAttribute('aria-label', `Delete ${meta.title}`);
    item.append(open, remove);
    return item;
  }));
}

// ---- over the message box: attached files and what's connected ----

// chips: [{ label, title?, open?(), remove() }]; with open, clicking the label opens it.
export function renderTray(tray, chips) {
  tray.hidden = !chips.length;
  tray.replaceChildren(...chips.map((chip) => {
    const node = el('span', 'chip');
    if (chip.open) node.append(button(`${chip.label} ▾`, chip.open, 'open'));
    else node.append(chip.label);
    if (chip.title) node.title = chip.title;
    const remove = button('×', chip.remove, 'remove');
    remove.setAttribute('aria-label', `Remove ${chip.label}`);
    node.append(remove);
    return node;
  }));
}

// items: [{ label, checked?, run() }]
export function renderMenu(menu, items, close) {
  menu.replaceChildren(...items.map((item) => {
    let label = item.label;
    if (item.checked === true) label = `✓ ${label}`;
    const b = button(label, () => {
      close();
      item.run();
    }, 'item');
    b.setAttribute('role', 'menuitem');
    return b;
  }));
}

// ---- Settings ----

// Each connector's part of Settings under its name, folded until you open it. folds: [{ name, nodes }]
export function renderFolds(box, folds) {
  box.replaceChildren(...folds.map((fold) => {
    const node = el('details', 'connector');
    node.append(el('summary', '', fold.name), ...fold.nodes);
    return node;
  }));
}

// ---- the usage line ----

const tokens = (n) => {
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
};

// "42k of 200k (21%) · $0.31": the context the last reply filled, and what the chat has cost.
// The cost is unknown once any reply's price was.
export function usageText(messages) {
  const replies = messages.filter((m) => m.stats?.context);
  if (!replies.length) return '';
  const last = replies.at(-1).stats;
  let text = tokens(last.context);
  if (last.limit) text += ` of ${tokens(last.limit)} (${Math.round((last.context / last.limit) * 100)}%)`;
  const costs = replies.map((m) => m.stats.cost);
  if (costs.every((c) => typeof c === 'number')) text += ` · $${costs.reduce((a, b) => a + b, 0).toFixed(2)}`;
  return text;
}
