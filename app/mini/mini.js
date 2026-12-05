import { el } from '../dom.js';

// Mini window (optional add-on, Chrome and Edge): pops the chat out into a small floating window
// that stays on top of other apps, like a video's picture-in-picture. The chat itself moves
// there, no copy, and moves back when the mini window closes; the side panel goes with it.
// The tab must stay open (it can be in the background). Nothing is saved.
//
// To remove it: delete app/mini/ and tests/suites/mini.mjs, and every line tagged "mini" (main.js,
// index.html, tests/run.mjs).

export const miniSupported = 'documentPictureInPicture' in window;

export function createMini({ button, chat, panel, sidebar }) {
  let win = null;

  // What the tab shows while the chat is away.
  const home = el('div', 'mini-home themed');
  const back = el('button', 'btn', 'Bring it back');
  back.type = 'button';
  back.addEventListener('click', () => win?.close());
  home.append(el('p', '', 'The chat is in the floating window.'), back);

  // The chat keeps the tab's theme, including changes made in Settings while it's away.
  // Called when the window opens and whenever the tab's theme changes.
  function syncTheme() {
    const theme = [...sidebar.classList].find((c) => c.startsWith('theme-'));
    for (const node of [chat, panel, home]) {
      node.className = node.className.replace(/\btheme-\S+/g, '').trim();
      if (theme) node.classList.add(theme);
    }
    for (const link of win?.document.querySelectorAll('link[data-theme]') ?? []) {
      link.media = document.querySelector(`link[data-theme="${link.dataset.theme}"]`)?.media ?? 'not all';
    }
  }
  const observer = new MutationObserver(() => syncTheme());

  async function open() {
    win = await documentPictureInPicture.requestWindow({ width: 420, height: 640 });
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      win.document.head.append(link.cloneNode());
    }
    win.document.title = document.title;
    win.document.body.className = 'mini';
    chat.before(home);
    win.document.body.append(chat, panel);
    syncTheme();
    observer.observe(sidebar, { attributes: true, attributeFilter: ['class'] });
    win.addEventListener('pagehide', () => {
      observer.disconnect();
      home.replaceWith(chat);
      chat.after(panel);
      win = null;
    }, { once: true });
    chat.querySelector('textarea')?.focus();
  }

  // In the floating window the browser's own "back to tab" button takes you back, so ours is hidden there.
  button.setAttribute('aria-label', 'Pop out into a floating window');
  button.title = 'Pop out into a floating window';
  button.hidden = false;
  button.addEventListener('click', () => {
    if (!win) open().catch(() => { win = null; });
  });
}
