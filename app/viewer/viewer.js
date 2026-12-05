import { el } from '../dom.js';

// Image viewer (optional add-on): click an image in the chat, or one waiting above the message box,
// to see it large. Esc or a click anywhere closes it. Nothing is kept.
//
// To remove it: delete app/viewer/ and tests/suites/viewer.mjs, and every line tagged "viewer" (main.js,
// index.html, tests/run.mjs).

const IMAGES = 'img.file-thumb, .tray-chip img';

// `chat` is the chat element; the viewer opens in whichever window it's in (the tab or the mini window).
export function createViewer(chat) {
  chat.addEventListener('click', (e) => {
    const img = e.target.closest(IMAGES);
    if (!img) return;
    const dialog = el('dialog', 'viewer');
    dialog.setAttribute('aria-label', `${img.alt || 'Image'}. Press Esc or click to close.`);
    const big = el('img');
    big.src = img.src;
    big.alt = img.alt;
    dialog.append(big);
    if (img.alt) dialog.append(el('div', 'viewer-name', img.alt));
    // Anywhere: the image or the dimmed area.
    dialog.addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => dialog.remove());
    // Inside the chat element, so it has the chat's theme.
    img.closest('.chat').append(dialog);
    dialog.showModal();
  });
}
