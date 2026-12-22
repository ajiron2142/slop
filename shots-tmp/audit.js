// Runs in the page. Compares old.css and highlight.css on every new kind of element, and records which rules do anything.
(() => {
  const PSEUDOS = ['', '::before', '::after', '::placeholder', '::marker', '::selection'];
  const VARIANTS = [[], ['zh'], ['zf'], ['zf', 'zv'], ['zh', 'za']];
  const seen = new Set();
  const matched = new Set();
  let rules, selectors, decls, live, kill, oldL, newL, busy = false, timer = 0, reported = new Set(), spent = 0;
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
  function split(t, sep) {
    const out = []; let d = 0, q = '', cur = '';
    for (const c of t) {
      if (q) { if (c === q) q = ''; cur += c; continue; }
      if (c === '"' || c === "'") q = c;
      if (c === '(' || c === '[') d++;
      if (c === ')' || c === ']') d--;
      if (c === sep && !d) { out.push(cur); cur = ''; } else cur += c;
    }
    out.push(cur); return out.map((x) => x.trim()).filter(Boolean);
  }
  function parse(t) { // flat list of {sel, decls, at}
    const out = [];
    (function go(s, at) {
      let i = 0;
      while (i < s.length) {
        let q = '', p = 0, j = i;
        for (; j < s.length; j++) { const c = s[j]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '(') p++; else if (c === ')') p--; else if (c === '{' && !p) break; }
        if (j >= s.length) break;
        const head = s.slice(i, j).trim(); let d = 1, k = j + 1; q = '';
        for (; k < s.length && d; k++) { const c = s[k]; if (q) { if (c === q) q = ''; } else if (c === '"' || c === "'") q = c; else if (c === '{') d++; else if (c === '}') d--; }
        const body = s.slice(j + 1, k - 1);
        if (/^@keyframes/.test(head)) { /* skip */ } else if (head[0] === '@') go(body, head); else out.push({ sel: head, decls: split(body, ';'), at });
        i = k;
      }
    })(strip(t), '');
    return out;
  }
  const flat = (list, out = []) => { for (const r of list) { if (r instanceof CSSKeyframesRule) continue; if (r instanceof CSSStyleRule) out.push(r); else if (r.cssRules) flat(r.cssRules, out); } return out; };
  function expand(sel) {
    const m = /:is\((?!:(hover|focus|focus-visible|active|focus-within),)/.exec(sel);
    if (!m) return [sel];
    let d = 1, k = m.index + 4;
    for (; d; k++) { if (sel[k] === '(') d++; if (sel[k] === ')') d--; }
    return split(sel.slice(m.index + 4, k - 1), ',').flatMap((a) => expand(sel.slice(0, m.index) + a + sel.slice(k)));
  }
  const PE = /::[\w-]+(\([^)]*\))?$/;
  const base = (s) => { const b = s.replace(PE, ''); return /[\s>+~]$/.test(b) || !b ? b + '*' : b; };
  function sig(el) {
    let s = '';
    for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
      s += '<' + n.tagName + '#' + n.id + '.' + [...n.classList].filter((c) => !/^z[hfva]$/.test(c)).sort().join('.');
      for (const a of ['aria-selected', 'aria-checked', 'aria-expanded', 'aria-pressed', 'hidden', 'open', 'disabled', 'type']) if (n.hasAttribute(a)) s += '[' + a + '=' + n.getAttribute(a) + ']';
    }
    if (el.matches(':placeholder-shown')) s += 'PS';
    if (el.checked) s += 'CK';
    s += [el === el.parentElement?.firstElementChild, el === el.parentElement?.lastElementChild];
    return s + innerWidth + matchMedia('(prefers-reduced-motion: reduce)').matches + matchMedia('(hover: hover)').matches;
  }
  const still = () => { for (const a of document.getAnimations()) { try { a.pause(); a.currentTime = 0; } catch {} } };
  function snap(els, trans) {
    const out = [];
    still();
    for (const el of els) for (const pe of PSEUDOS) {
      const cs = getComputedStyle(el, pe || null);
      if ((pe === '::before' || pe === '::after') && /^(none|normal)$/.test(cs.content)) { out.push(null); continue; }
      const o = {};
      for (const p of cs) if (!p.startsWith('--') && p.startsWith('transition') === trans && !/^(perspective-origin|transform-origin|-webkit-locale)/.test(p)) o[p] = cs.getPropertyValue(p);
      out.push(o);
    }
    return out;
  }
  const short = (el) => { let s = ''; for (let n = el, i = 0; n && i < 4 && n.nodeType === 1; n = n.parentElement, i++) s = n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + [...n.classList].filter((c) => !/^z[hfva]$/.test(c)).map((c) => '.' + c).join('') + ' ' + s; return s.trim(); };
  function run() {
    if (busy || !document.querySelector('.theme-highlight') || spent > 100000) return;
    if (!newL.sheet || !oldL.sheet) return later();
    const els = [];
    for (const el of document.querySelectorAll('.theme-highlight, .theme-highlight *')) { const s = sig(el); if (!seen.has(s)) { seen.add(s); els.push(el); } }
    if (!els.length) return;
    busy = true; const t0 = performance.now();
    if (!rules) { rules = flat(newL.sheet.cssRules); if (rules.length !== decls.length) window.__audit({ kind: 'bad', text: `rules ${rules.length} parsed ${decls.length}` }); }
    const active = document.activeElement;
    const all = [document.documentElement, ...document.querySelectorAll('*')];
    const diffs = [];
    for (const v of VARIANTS) {
      if (v.length) for (const e of all) e.classList.add(...v);
      for (const trans of [false, true]) {
        kill.disabled = trans;
        newL.sheet.disabled = false; oldL.sheet.disabled = true; const a = snap(els, trans);
        newL.sheet.disabled = true; oldL.sheet.disabled = false; const b = snap(els, trans);
        newL.sheet.disabled = false; oldL.sheet.disabled = true;
        a.forEach((x, i) => {
          const y = b[i], el = els[Math.floor(i / PSEUDOS.length)], pe = PSEUDOS[i % PSEUDOS.length];
          if (!x && !y) return;
          const d = [];
          if (!x || !y) d.push('exists: old ' + Boolean(y) + ' new ' + Boolean(x)); else for (const p in x) if (x[p] !== y[p]) d.push(p + ': ' + String(y[p]).slice(0, 90) + ' -> ' + String(x[p]).slice(0, 90));
          if (d.length) diffs.push({ el: short(el) + pe, v: v.join('+'), shown: el.getClientRects().length > 0, d: d.slice(0, 40), n: d.length, w: innerWidth });
        });
      }
      kill.disabled = false;
      // Which rules match, and which declarations change anything.
      rules.forEach((r, i) => {
        if (!decls[i].on) return;
        for (const s of selectors[i]) if (!matched.has(s)) { try { if (document.querySelector(base(s))) { matched.add(s); window.__audit({ kind: 'match', s }); } } catch (e) { window.__audit({ kind: 'bad', text: s + ' ' + e.message }); } }
        const todo = decls[i].decls.map((d, j) => [d, j]).filter(([d, j]) => !d.startsWith('--') && !live.has(i + ':' + j));
        if (!todo.length) return;
        const hits = [];
        for (const s of selectors[i]) { const pe = PE.exec(s)?.[0] || ''; let q; try { q = document.querySelectorAll(base(s)); } catch { continue; } for (const e of q) if (els.includes(e)) hits.push([e, pe]); }
        if (!hits.length) return;
        const some = hits.slice(0, 60), full = decls[i].decls.join(';');
        for (const [d, j] of todo) {
          const tmp = document.createElement('i'); tmp.style.cssText = d; const props = [...tmp.style];
          if (!props.length) { window.__audit({ kind: 'bad', text: 'no props: ' + d }); live.add(i + ':' + j); continue; }
          kill.disabled = props[0].startsWith('transition');
          const read = () => { still(); return some.map(([e, pe]) => { const cs = getComputedStyle(e, pe || null); return props.map((p) => cs.getPropertyValue(p)).join('|'); }).join('~'); };
          const before = read();
          r.style.cssText = decls[i].decls.filter((_, k) => k !== j).join(';');
          const after = read();
          r.style.cssText = full; kill.disabled = false;
          if (before !== after) { live.add(i + ':' + j); window.__audit({ kind: 'live', id: i + ':' + j }); }
        }
      });
      if (v.length) for (const e of all) { e.classList.remove(...v); if (!e.classList.length) e.removeAttribute('class'); }
    }
    kill.disabled = true;
    for (const a of document.getAnimations()) { try { a.play(); } catch {} }
    if (diffs.length) window.__audit({ kind: 'diff', diffs });
    window.__audit({ kind: 'count', n: els.length });
    obs.takeRecords(); busy = false; spent += performance.now() - t0;
    active?.focus?.({ preventScroll: true });
  }
  const later = () => { if (busy) return; clearTimeout(timer); timer = setTimeout(run, 60); };
  const obs = new MutationObserver(later);
  addEventListener('DOMContentLoaded', async () => {
    newL = document.querySelector('link[data-theme="highlight"]'); oldL = document.querySelector('link[data-old]');
    kill = document.createElement('style'); kill.textContent = '*,*::before,*::after{transition:none !important}'; document.head.append(kill); kill.disabled = true;
    const known = await window.__known(); live = new Set(known.live); known.match.forEach((m) => matched.add(m)); known.seen?.forEach((m) => seen.add(m));
    decls = parse(known.css); selectors = decls.map((d) => split(d.sel, ',').flatMap(expand));
    const on = () => decls.forEach((d) => { d.on = !d.at || (d.at.startsWith('@media') ? matchMedia(d.at.slice(6)).matches : CSS.supports(d.at.slice(9))); });
    on(); addEventListener('resize', () => { on(); later(); });
    const off = () => { if (oldL.sheet) oldL.sheet.disabled = true; else setTimeout(off, 5); }; off();
    obs.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden', 'open', 'aria-selected', 'aria-checked', 'aria-expanded', 'aria-pressed', 'disabled'] });
    later(); window.__auditNow = run;
  });
})();
