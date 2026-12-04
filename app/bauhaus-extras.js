// Bauhaus 3D extras (optional add-on, part of the Bauhaus 3D theme): while that theme is on,
// - the header shows the open chat's name in place of "Chat";
// - a failed step in a reply's activity line gets the class b3-bad, so the theme can draw it as a
//   red dial (the theme draws the rest of the dials from activity.js's own classes);
// - every reply is shown a second time, word by word, under the normal one, so the two can be
//   compared. This comparison is temporary: to drop it, delete the "word by word" part below and
//   its rules in styles/themes/bauhaus-3d.css.
// With any other theme nothing here shows or runs, and switching away puts everything back.
//
// Rules, all fixed: nothing is sent anywhere or kept; it only reads what the app has drawn (the
// chat list, the reply's text) and adds to it, so the rest of the app doesn't know it's there. The
// word-by-word copy is inert (it can't be clicked, copied from with the keyboard or read twice by a
// screen reader) and animates only words that arrive while a reply is being written.
//
// To remove it: delete this file, styles/themes/bauhaus-3d.css, app/bauhaus-games.js and
// tests/suites/bauhaus3d.mjs, and the lines marked "bauhaus-3d" in index.html and tests/run.mjs.

const THEME = 'theme-bauhaus3d';
const HEADER_TEXT = 'Chat'; // what index.html's header says

export function startBauhausExtras({ chat, pane, chatList }) {
  if (!chat || !pane) return null;
  const header = chat.querySelector('.chat-title');
  const on = () => chat.classList.contains(THEME);

  // ---- The open chat's name in the header ----
  const showName = () => {
    if (!header) return;
    const name = on() ? (chatList?.querySelector('li.active .chat-open')?.textContent || HEADER_TEXT) : null;
    if (name == null) { if (header.querySelector('.b3-title')) header.textContent = HEADER_TEXT; return; }
    const span = header.querySelector('.b3-title');
    if (span?.textContent === name) return;
    const title = document.createElement('span');
    title.className = 'b3-title';
    title.textContent = name;
    header.replaceChildren(title);
  };

  // ---- Failed steps, for the red dial ----
  const markFails = (root) => {
    for (const mark of root.querySelectorAll('.act-step .act-mark')) mark.classList.toggle('b3-bad', mark.textContent === '✕');
  };

  // ---- Word by word (temporary comparison) ----
  const shown = new Map(); // reply timestamp → how many words have been shown, so only new ones animate
  const words = (root, from, animate) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) texts.push(walker.currentNode);
    let n = 0;
    for (const t of texts) {
      const parts = t.data.split(/(\s+)/);
      if (parts.length === 1 && !parts[0]) continue;
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.append(part); continue; }
        const w = document.createElement('span');
        w.className = 'b3-w';
        w.textContent = part;
        if (animate && n >= from) {
          w.classList.add('b3-new');
          w.style.animationDelay = `${Math.min(n - from, 40) * 30}ms`; // a burst of words ripples in, at most 1.2s behind
        }
        n++;
        frag.append(w);
      }
      t.replaceWith(frag);
    }
    return n;
  };
  const syncTwin = (article) => {
    const body = article.querySelector(':scope > .body');
    let twin = article.querySelector(':scope > .b3-twin');
    if (!body || !body.textContent.trim()) { twin?.remove(); return; }
    const src = body.innerHTML;
    if (twin && twin.b3Src === src) return;
    if (!twin) {
      twin = document.createElement('div');
      twin.className = 'b3-twin';
      twin.inert = true;
      twin.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'b3-twin-who';
      label.textContent = 'Word by word, to compare';
      const copy = document.createElement('div');
      copy.className = 'body b3-twin-body';
      twin.append(label, copy);
      body.after(twin);
    }
    twin.b3Src = src;
    const copy = body.cloneNode(true);
    copy.querySelectorAll('.code-head, button').forEach((n) => n.remove());
    const ts = article.dataset.ts;
    const streaming = article.classList.contains('streaming');
    const total = words(copy, shown.get(ts) ?? 0, streaming);
    shown.set(ts, total);
    twin.querySelector('.b3-twin-body').replaceChildren(...copy.childNodes);
  };
  const clearTwins = () => pane.querySelectorAll('.b3-twin').forEach((t) => t.remove());

  const syncAll = () => {
    showName();
    if (!on()) { clearTwins(); return; }
    markFails(pane);
    pane.querySelectorAll('.msg.assistant').forEach(syncTwin);
  };

  // Only the replies something happened in are looked at, so a long chat stays quick while one streams.
  new MutationObserver((records) => {
    if (!on()) return;
    const touched = new Set();
    for (const r of records) {
      const target = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!target || target.closest('.b3-twin')) continue;
      if (target === pane) {
        for (const n of r.addedNodes) if (n.nodeType === 1 && n.matches('.msg.assistant')) touched.add(n);
      } else {
        const msg = target.closest('.msg.assistant');
        if (msg) touched.add(msg);
      }
    }
    for (const msg of touched) { markFails(msg); syncTwin(msg); }
  }).observe(pane, { childList: true, subtree: true, characterData: true });
  if (chatList) new MutationObserver(showName).observe(chatList, { childList: true, subtree: true, characterData: true });
  new MutationObserver(syncAll).observe(chat, { attributes: true, attributeFilter: ['class'] });
  syncAll();
  return { syncAll };
}

startBauhausExtras({
  chat: document.getElementById('chat'),
  pane: document.getElementById('messages'),
  chatList: document.getElementById('chat-list'),
});
