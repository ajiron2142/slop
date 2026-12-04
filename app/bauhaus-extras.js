// Bauhaus 3D extras (optional add-on, part of the Bauhaus 3D theme): while that theme is on,
// - a failed step in a reply's activity line gets the class b3-bad, so the theme can draw it as a
//   red dial (the theme draws the rest of the dials from activity.js's own classes).
// Replies stream in the same way as in every other theme.
// With any other theme nothing here shows or runs, and switching away puts everything back.
//
// Rules, all fixed: nothing is sent anywhere or kept; it only reads what the app has drawn (a
// reply's activity steps) and adds a class, so the rest of the app doesn't know it's there.
//
// To remove it: delete this file, styles/themes/bauhaus-3d.css, app/bauhaus-games.js and
// tests/suites/bauhaus3d.mjs, and the lines marked "bauhaus-3d" in index.html and tests/run.mjs.

const THEME = 'theme-bauhaus3d';

export function startBauhausExtras({ chat, pane }) {
  if (!chat || !pane) return null;
  const on = () => chat.classList.contains(THEME);

  // ---- Failed steps, for the red dial ----
  const markFails = (root) => {
    for (const mark of root.querySelectorAll('.act-step .act-mark')) mark.classList.toggle('b3-bad', mark.textContent === '✕');
  };

  const syncAll = () => {
    if (!on()) return;
    markFails(pane);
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
    for (const msg of touched) markFails(msg);
  }).observe(pane, { childList: true, subtree: true, characterData: true });
  new MutationObserver(syncAll).observe(chat, { attributes: true, attributeFilter: ['class'] });
  syncAll();
  return { syncAll };
}

startBauhausExtras({
  chat: document.getElementById('chat'),
  pane: document.getElementById('messages'),
});
