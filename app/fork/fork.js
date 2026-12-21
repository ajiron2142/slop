import { el } from '../dom.js';

// Fork (optional add-on): a Fork button under each reply. It copies the chat, up to and including that
// reply, into a new chat named like it plus "(fork)", and opens it. The copy is a plain chat: nothing links
// it back, and the model picker stays as it is.
//
// To remove it: delete app/fork/ and tests/suites/fork.mjs, and every line tagged "fork" (main.js,
// components/messages.js, tests/run.mjs).

// A kitchen fork with one tine bent off to the side: the chat going its own way.
const FORK_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 3v5a4 4 0 0 0 8 0V7q0-2.5 2.5-2.5H19"/><path d="M9 3v18"/></svg>';

// `onFork()` makes and opens the copy; main.js does it, since it owns the chats.
export function forkButton(onFork) {
  const button = el('button', 'reply-btn fork-btn');
  button.type = 'button';
  button.title = 'Copy this chat, up to here, into a new chat';
  button.innerHTML = FORK_ICON;
  button.append('Fork');
  button.addEventListener('click', onFork);
  return button;
}
