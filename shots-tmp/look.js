// Runs in the page: text contrast, cut-off text, things past the window's edge.
() => {
  const issues = [];
  const parse = (c) => { let m = /^rgba?\(([^)]+)\)/.exec(c); if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return [p[0], p[1], p[2], p[3] ?? 1]; } m = /^color\(srgb ([^)]+)\)/.exec(c); if (m) { const p = m[1].split(/[ /]+/).filter(Boolean).map(Number); return [p[0] * 255, p[1] * 255, p[2] * 255, p[3] ?? 1]; } return [0, 0, 0, 0]; };
  const over = (a, b) => [0, 1, 2].map((i) => a[i] * a[3] + b[i] * (1 - a[3])).concat(1);
  const lum = (c) => { const f = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2]; };
  const name = (el) => { let s = ''; for (let n = el, i = 0; n && i < 3 && n.nodeType === 1; n = n.parentElement, i++) s = n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + [...n.classList].map((c) => '.' + c).join('') + ' ' + s; return s.trim(); };
  const bgOf = (el) => { const st = []; for (let n = el; n; n = n.parentElement) { const c = parse(getComputedStyle(n).backgroundColor); if (c[3] > 0) st.push(c); if (c[3] >= 1) break; } let b = [255, 255, 255, 1]; for (const c of st.reverse()) b = over(c, b); return b; };
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); const done = new Set();
  const top = document.querySelector('dialog[open]');
  while (walk.nextNode()) {
    const t = walk.currentNode, el = t.parentElement; if (!t.data.trim() || done.has(el) || /SCRIPT|STYLE/.test(el.tagName)) continue; done.add(el);
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || (top && !top.contains(el))) continue;
    const cs = getComputedStyle(el); if (parseFloat(cs.fontSize) < 1) continue;
    let op = 1; for (let n = el; n; n = n.parentElement) op *= Number(getComputedStyle(n).opacity);
    const bg = bgOf(el), fg0 = parse(cs.color), fg = over([fg0[0], fg0[1], fg0[2], fg0[3] * op], bg), a = lum(fg), b = lum(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 4.5) issues.push(`contrast ${ratio.toFixed(2)} ${name(el)} | ${cs.color} on ${bg.slice(0, 3).map(Math.round)} ${cs.fontSize}/${cs.fontWeight}${op < 1 ? ' opacity ' + op : ''} | ${t.data.trim().slice(0, 30)}`);
  }
  for (const el of document.querySelectorAll('.themed, .themed *, dialog, dialog *')) {
    if (!el.getClientRects().length || el.closest('svg') || (top && !top.contains(el))) continue;
    const cs = getComputedStyle(el), r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    if (/hidden|clip/.test(cs.overflowX) && cs.textOverflow !== 'ellipsis' && el.scrollWidth > el.clientWidth + 1 && !el.matches('html,body')) issues.push(`cut sideways ${name(el)} ${el.scrollWidth}>${el.clientWidth}`);
    if (/hidden|clip/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2 && !el.matches('html,body,.sidebar,.picker .model')) issues.push(`cut below ${name(el)} ${el.scrollHeight}>${el.clientHeight}`);
    let held = false; for (let n = el.parentElement; n; n = n.parentElement) if (getComputedStyle(n).overflowX !== 'visible') { held = true; break; }
    if (!(held && !el.parentElement?.matches('body,.app,.chat')) && (r.right > innerWidth + 1 || r.left < -1) && !el.closest('.sidebar')) issues.push(`past the edge ${name(el)} ${Math.round(r.left)}..${Math.round(r.right)} of ${innerWidth}`);
    if (el.matches('button, .btn') && cs.whiteSpace !== 'nowrap' && el.scrollWidth > el.clientWidth + 1 && el.textContent.trim()) issues.push(`text wider than button ${name(el)}`);
  }
  const head = [...document.querySelectorAll('.chat-header > *')].filter((e) => e.getClientRects().length).map((e) => [e, e.getBoundingClientRect()]);
  for (let i = 1; i < head.length; i++) if (head[i][1].left < head[i - 1][1].right - 1) issues.push(`header overlap ${name(head[i - 1][0])} / ${name(head[i][0])} by ${Math.round(head[i - 1][1].right - head[i][1].left)}`);
  return [...new Set(issues)];
}
