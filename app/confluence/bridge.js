// The Confluence bridge's bookmarklet (part of the Confluence add-on, see confluence.js): the code that runs in
// a Confluence tab when you click the bookmark. It opens slop (or the slop window it opened before), says hello
// until slop answers, then answers slop's requests by fetching them from Confluence in that tab, with the tab's
// own sign-in. It is the one piece that can reach Confluence, so it keeps the read-only rule itself, whatever
// slop asks: it only fetches (GET, the default), only Confluence's search and content read addresses, and only
// for messages from slop's exact address and the window it opened. It stops when the tab moves to another page.
//
// Kept short and plain on purpose, so anyone can read what the bookmark does before dragging it.

// The bookmarklet's code, for slop at `slopUrl` (this page's address).
export function bridgeSource(slopUrl) {
  const slop = new URL(slopUrl);
  const target = `${slop.origin}${slop.pathname}#confluence`;
  return `(() => {
  const SLOP = ${JSON.stringify(slop.origin)};
  const READ = ['/rest/api/search', '/rest/api/content'];
  const base = document.querySelector('meta[name="ajs-context-path"]')?.content || '';
  const win = open(${JSON.stringify(target)}, 'slop-confluence');
  if (!win) return alert('slop: allow pop-ups for this site, then click the bookmark again.');
  const say = (message) => win.postMessage({ bridge: 'slop-confluence', ...message }, SLOP);
  let ready = false;
  addEventListener('message', async (e) => {
    if (e.origin !== SLOP || e.source !== win || e.data?.bridge !== 'slop-confluence') return;
    const m = e.data;
    if (m.type === 'ready') ready = true;
    if (m.type === 'ping') say({ type: 'pong' });
    if (m.type !== 'get') return;
    const url = new URL(String(m.path), location.origin);
    const allowed = READ.some((p) => url.pathname === base + p || url.pathname.startsWith(base + p + '/'));
    if (url.origin !== location.origin || !allowed) return say({ type: 'got', id: m.id, error: 'not a read address' });
    try {
      const res = await fetch(url.pathname + url.search, { headers: { Accept: 'application/json' } });
      say({ type: 'got', id: m.id, status: res.status, text: await res.text() });
    } catch (err) {
      say({ type: 'got', id: m.id, error: String(err.message) });
    }
  });
  const hello = setInterval(() => {
    if (ready || win.closed) return clearInterval(hello);
    say({ type: 'hello', base });
  }, 500);
  setTimeout(() => clearInterval(hello), 30000);
})();`;
}

// The same code as a link to drag to the bookmarks bar.
export const bridgeLink = (slopUrl) => `javascript:${encodeURIComponent(bridgeSource(slopUrl))}`;
