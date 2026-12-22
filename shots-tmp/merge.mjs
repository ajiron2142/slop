// Joins the slices' findings into shots-tmp/out.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { parseRules, expandAll } from './rules.mjs';
const OUT = 'shots-tmp/out'; rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT, { recursive: true });
const live = new Set(), match = new Set(), diffs = new Map(), issues = new Map(), log = []; let css = '', count = 0;
for (const d of readdirSync('/tmp/parts')) {
  const f = `/tmp/parts/${d}/part.json`; if (!existsSync(f)) { log.push(`${d}: no part.json`); continue; }
  const x = JSON.parse(readFileSync(f)); css = x.css; count += x.count; x.live.forEach((i) => live.add(i)); x.match.forEach((i) => match.add(i));
  x.diffs.forEach(([k, v]) => { if (!diffs.has(k)) diffs.set(k, v); }); x.issues.forEach(([k, v]) => { if (!issues.has(k)) issues.set(k, v); }); log.push(...x.log.map((l) => `${x.part}: ${l}`));
  for (const e of readdirSync(`/tmp/parts/${d}`)) if (e !== 'part.json') cpSync(`/tmp/parts/${d}/${e}`, `${OUT}/${e}`, { recursive: true });
}
const rules = parseRules(css); const nice = (x) => x.replace(/:is\((:[\w-]+),\.z\w\)/g, '$1'); const deadSel = [], deadDecl = [];
rules.forEach((r, i) => { for (const x of expandAll(r.sel)) if (!match.has(x)) deadSel.push(`${r.at ? r.at + ' ' : ''}${nice(x)}`); const d = r.decls.filter((y, j) => !y.startsWith('--') && !live.has(i + ':' + j)); if (d.length) deadDecl.push(`${r.at ? r.at + ' ' : ''}${nice(r.sel)} { ${d.join('; ')} }${d.length === r.decls.length ? '   <- whole rule' : ''}`); });
writeFileSync(`${OUT}/dead-selectors.txt`, deadSel.join('\n') + '\n'); writeFileSync(`${OUT}/dead-declarations.txt`, deadDecl.join('\n') + '\n');
writeFileSync(`${OUT}/diffs.txt`, `${count} kinds of element compared, ${diffs.size} differ\n` + [...diffs].map(([k, v]) => `${k} (${v.where} ${v.w}) ${v.n}\n    ${v.d.join('\n    ')}`).join('\n') + '\n');
writeFileSync(`${OUT}/issues.txt`, [...issues].map(([k, v]) => `${k}   [${v}]`).sort().join('\n') + '\n'); writeFileSync(`${OUT}/log.txt`, log.join('\n') + '\n');
console.log(`${count} compared, ${diffs.size} differ, ${deadSel.length} dead selectors, ${deadDecl.length} rules with dead declarations, ${issues.size} issues`);
