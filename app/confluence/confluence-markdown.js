// Confluence's text, as Markdown for the model (part of the Confluence add-on, see confluence.js): a page's
// HTML (Confluence's rendered "view" body) to Markdown, and a search excerpt to one plain line. Pure
// functions with fixed rules, so the same page always reads the same:
//   headings become #, lists - or 1. (nested ones indented), tables Markdown tables (the first row as the
//   header; a cell's own lines and lists are flattened into it), code blocks fenced with their language,
//   links [text](address) with the address made whole, bold **, italic *, inline code `, quotes >,
//   images [image: alt text], and everything else its text. Scripts, styles and hidden templates are left out.
// The page's HTML is parsed into an inert document (DOMParser), so nothing in it runs or loads.

const SKIP = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'svg',
]);
const BLOCK = new Set([
  'P',
  'DIV',
  'SECTION',
  'ARTICLE',
  'HEADER',
  'FOOTER',
  'MAIN',
  'ASIDE',
  'NAV',
  'FIGURE',
  'DL',
  'DT',
  'DD',
]);
// Spaces and tabs that must survive the tidying (code, and list indents) travel as these two until the end.
const SPACE = '\u0001';
const TAB = '\u0002';
const keep = (text) => text.replaceAll(' ', SPACE).replaceAll('\t', TAB);

// Each line trimmed, at most one empty line in a row, none at either end.
function tidy(text) {
  return text
    .split('\n')
    .map((l) => l.trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A whole address for a link, or '' for one that isn't http(s) (a page anchor, mailto, javascript…).
function whole(href, site) {
  try {
    const url = new URL(href, site);
    if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
  } catch {}
  return '';
}

function walk(node, site) {
  if (node.nodeType === 3) return node.textContent.replace(/[\u0001\u0002]/g, '').replace(/\s+/g, ' ');
  if (node.nodeType !== 1 || SKIP.has(node.tagName)) return '';
  const inner = () => [...node.childNodes].map((child) => walk(child, site)).join('');
  const tag = node.tagName;

  // ---- blocks ----
  if (/^H[1-6]$/.test(tag)) return `\n\n${'#'.repeat(Number(tag[1]))} ${tidy(inner()).replace(/\n/g, ' ')}\n\n`;
  if (BLOCK.has(tag)) return `\n\n${inner()}\n\n`;
  if (tag === 'BR') return '\n';
  if (tag === 'HR') return '\n\n---\n\n';
  if (tag === 'BLOCKQUOTE') return `\n\n${tidy(inner()).split('\n').map((l) => `> ${l}`).join('\n')}\n\n`;
  if (tag === 'PRE') {
    const code = node.textContent.replace(/\n$/, '');
    // Confluence's code macro names its language as "brush: java; …"; elsewhere a class says it.
    const params = node.getAttribute('data-syntaxhighlighter-params') ?? '';
    const lang = (params.match(/brush:\s*([\w+#-]+)/) ?? node.className.match(/language-([\w+#-]+)/))?.[1] ?? '';
    // A fence one backtick longer than any run of them in the code.
    const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
    const fence = '`'.repeat(longest + 1);
    return `\n\n${fence}${lang}\n${keep(code)}\n${fence}\n\n`;
  }
  if (tag === 'UL' || tag === 'OL') {
    const items = [...node.children].filter((child) => child.tagName === 'LI');
    const lines = items.map((li, i) => {
      let mark = '-';
      if (tag === 'OL') mark = `${i + 1}.`;
      const [first, ...rest] = tidy(walk(li, site).replace(/\n{2,}/g, '\n')).split('\n');
      const indent = SPACE.repeat(mark.length + 1);
      return [`${mark} ${first}`, ...rest.map((l) => indent + l)].join('\n');
    });
    return `\n\n${lines.join('\n')}\n\n`;
  }
  if (tag === 'LI') return inner();
  if (tag === 'TABLE') {
    const rows = [...node.rows].map((row) => [...row.cells].map((cell) => {
      const text = tidy(walk(cell, site)).replace(/\n+/g, ' ').replaceAll('|', '\\|');
      return text.replaceAll(SPACE, ' ').replaceAll(TAB, ' ');
    }));
    if (!rows.length) return '';
    const width = Math.max(...rows.map((r) => r.length));
    const line = (cells) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
    const rule = `| ${Array(width).fill('---').join(' | ')} |`;
    return `\n\n${[line(rows[0]), rule, ...rows.slice(1).map(line)].join('\n')}\n\n`;
  }

  // ---- inline ----
  if (tag === 'IMG') {
    const alt = (node.getAttribute('alt') ?? '').trim();
    if (alt) return `[image: ${alt}]`;
    return '[image]';
  }
  const text = inner();
  if (!text.trim()) return text;
  // Marks go round the words, the spaces either side stay outside: "see [the sheet](…) here".
  const wrap = (before, after) => text.replace(
    /^(\s*)([\s\S]*?)(\s*)$/,
    (_, lead, words, trail) => lead + before + words + after + trail,
  );
  if (tag === 'A') {
    const href = whole(node.getAttribute('href') ?? '', site);
    if (href) return wrap('[', `](${href})`);
    return text;
  }
  if (tag === 'STRONG' || tag === 'B') return wrap('**', '**');
  if (tag === 'EM' || tag === 'I') return wrap('*', '*');
  if (tag === 'CODE') return wrap('`', '`');
  return text;
}

// A page's HTML as Markdown; links are made whole against `site` (the Confluence address).
export function toMarkdown(html, site) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return tidy(walk(doc.body, site)).replaceAll(SPACE, ' ').replaceAll(TAB, '\t');
}

// A search excerpt or title as one plain line: Confluence's highlight marks and HTML out, cut at `max`.
export function plain(html, max = 240) {
  const marked = String(html ?? '').replace(/@@@(end)?hl@@@/g, '');
  const text = new DOMParser().parseFromString(marked, 'text/html').body.textContent.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}
