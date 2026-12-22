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
  function expand(sel) {
    const m = /:is\((?!:(hover|focus|focus-visible|active|focus-within),)/.exec(sel);
    if (!m) return [sel];
    let d = 1, k = m.index + 4;
    for (; d; k++) { if (sel[k] === '(') d++; if (sel[k] === ')') d--; }
    return split(sel.slice(m.index + 4, k - 1), ',').flatMap((a) => expand(sel.slice(0, m.index) + a + sel.slice(k)));
  }

export const parseRules = (t) => parse(t);
export const expandAll = (sel) => split(sel, ',').flatMap(expand);
