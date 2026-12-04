// Bauhaus 3D extras (optional add-on, part of the Bauhaus 3D theme): while that theme is on,
// - the header shows the open chat's name in place of "Chat";
// - a failed step in a reply's activity line gets the class b3-bad, so the theme can draw it as a
//   red dial (the theme draws the rest of the dials from activity.js's own classes);
// - a reply being written fades in word by word, in place of appearing a chunk at a time. To drop
//   just this, delete the "word by word" part below and its rules in styles/themes/bauhaus-3d.css.
// With any other theme nothing here shows or runs, and switching away puts everything back.
//
// Rules, all fixed: nothing is sent anywhere or kept; it only reads what the app has drawn (the
// chat list, the reply's text) and adds to it, so the rest of the app doesn't know it's there. Word
// by word only wraps each word of the reply being written in a span (the text itself is unchanged,
// so copying and screen readers see the same words); only words that arrive after the last chunk
// fade in, and a finished reply is left exactly as the app drew it.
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

  // ---- Word by word ----
  const shown = new Map(); // reply timestamp → how many words it had last time, so only new ones fade in
  const wordByWord = (article) => {
    if (!article.classList.contains('streaming')) return; // a finished reply is left as the app drew it
    const body = article.querySelector(':scope > .body');
    if (!body || body.b3Src === body.innerHTML) return; // nothing new (or only our own wrapping)
    const ts = article.dataset.ts;
    const from = shown.get(ts) ?? 0;
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const texts = [];
    while (walker.nextNode()) if (!walker.currentNode.parentElement.closest('.code-head, button')) texts.push(walker.currentNode);
    let n = 0;
    for (const t of texts) {
      const parts = t.data.split(/(\s+)/);
      const frag = document.createDocumentFragment();
      for (const part of parts) {
        if (!part) continue;
        if (/^\s+$/.test(part)) { frag.append(part); continue; }
        if (n >= from) {
          const w = document.createElement('span');
          w.className = 'b3-new';
          w.textContent = part;
          w.style.animationDelay = `${Math.min(n - from, 40) * 30}ms`; // a burst of words ripples in, at most 1.2s behind
          frag.append(w);
        } else frag.append(part);
        n++;
      }
      t.replaceWith(frag);
    }
    shown.set(ts, n);
    body.b3Src = body.innerHTML;
  };

  const syncAll = () => {
    showName();
    if (!on()) return;
    markFails(pane);
    pane.querySelectorAll('.msg.assistant.streaming').forEach(wordByWord);
  };

  // Only the replies something happened in are looked at, so a long chat stays quick while one streams.
  new MutationObserver((records) => {
    if (!on()) return;
    const touched = new Set();
    for (const r of records) {
      const target = r.target.nodeType === 1 ? r.target : r.target.parentElement;
      if (!target) continue;
      if (target === pane) {
        for (const n of r.addedNodes) if (n.nodeType === 1 && n.matches('.msg.assistant')) touched.add(n);
      } else {
        const msg = target.closest('.msg.assistant');
        if (msg) touched.add(msg);
      }
    }
    for (const msg of touched) { markFails(msg); wordByWord(msg); }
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
