import { el } from '../dom.js';

// Fork (optional add-on): a Fork button under each reply. It copies the chat, up to and including that
// reply, into a new chat named like it plus "(fork)", and opens it. The copy is a plain chat: nothing links
// it back, and the model picker stays as it is.
//
// To remove it: delete app/fork/ and tests/suites/fork.mjs, and every line tagged "fork" (main.js,
// components/messages.js, tests/run.mjs).

// The usual git fork: one line splitting into two.
const FORK_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="5" r="2"/><circle cx="18" cy="5" r="2"/><circle cx="12" cy="19" r="2"/><path d="M6 7v1a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3V7M12 11v6"/></svg>';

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
