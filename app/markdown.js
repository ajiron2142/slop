// How a reply's markdown becomes the page: marked, then DOMPurify (model output is untrusted), then
// code blocks get colours, a Copy button, and patch blocks their own view. Also "Copy reply" as HTML.
import { marked } from '../vendor/marked.esm.js';
import DOMPurify from '../vendor/purify.es.js';
import { el } from './dom.js';
import { patchBlock } from './patch.js';

marked.setOptions({ gfm: true, breaks: true });

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

const toHtml = (text) => DOMPurify.sanitize(marked.parse(text), { FORBID_ATTR: ['style'] });

// ---- code colours ----

// highlight.js and these languages load the first time a code block shows. Each also answers to its
// usual short names (js, py, sh, yml…). To add one, copy it into vendor/highlight/languages/.
const LANGUAGES = ['bash', 'c', 'cpp', 'csharp', 'css', 'diff', 'dockerfile', 'go', 'ini', 'java', 'javascript',
  'json', 'kotlin', 'markdown', 'php', 'powershell', 'python', 'ruby', 'rust', 'sql', 'typescript', 'xml', 'yaml'];

let hljs = null;
let loading = null;
// Coloured HTML by language and code, so a reply redrawn while it streams doesn't colour it all again.
const coloured = new Map();

function loadHighlight() {
  loading ??= Promise.all([
    import('../vendor/highlight/core.min.js'),
    ...LANGUAGES.map((name) => import(`../vendor/highlight/languages/${name}.min.js`)),
  ]).then(([core, ...langs]) => {
    hljs = core.default;
    LANGUAGES.forEach((name, i) => hljs.registerLanguage(name, langs[i].default));
  });
  return loading;
}

// highlight.js escapes the text, so this is as safe as setting textContent.
async function colour(code, lang) {
  if (!hljs) await loadHighlight();
  if (!hljs.getLanguage(lang) || !code.isConnected) return;
  const key = `${lang}\n${code.textContent}`;
  if (!coloured.has(key)) {
    if (coloured.size > 200) coloured.clear();
    coloured.set(key, hljs.highlight(code.textContent, { language: lang, ignoreIllegals: true }).value);
  }
  code.innerHTML = coloured.get(key);
}

// ---- a reply on the page ----

function copyButton(text) {
  const button = el('button', 'code-copy', 'Copy');
  button.type = 'button';
  button.addEventListener('click', async () => {
    await navigator.clipboard.writeText(text);
    button.textContent = 'Copied';
    setTimeout(() => {
      button.textContent = 'Copy';
    }, 1200);
  });
  return button;
}

export function renderMarkdown(node, text) {
  node.innerHTML = toHtml(text);
  for (const pre of node.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    const lang = code?.className.match(/language-(\S+)/)?.[1] ?? '';
    const patch = patchBlock(lang, code?.textContent ?? '');
    if (patch?.node) {
      pre.replaceWith(patch.node);
      continue;
    }
    if (patch?.note) pre.after(patch.note);
    const head = el('div', 'code-head', lang);
    head.append(copyButton(code?.textContent ?? pre.textContent));
    pre.prepend(head);
    if (lang && code) colour(code, lang);
  }
}

// ---- copy a reply ----

// Formatted HTML, which Teams, Outlook and Word paste, plus the markdown as plain text for everything
// else. The HTML gets plain inline styles (the kind Outlook understands), so it pastes in neutral
// colours whatever theme is on screen.
const MONO = 'font-family:Consolas,Menlo,monospace';
const STYLES = {
  code: `${MONO};font-size:90%;background:#f2f2f2;padding:1px 4px;border-radius:3px`,
  pre: `${MONO};font-size:13px;line-height:1.5;background:#f6f8fa;` +
    'border:1px solid #d0d7de;border-radius:6px;padding:10px 12px;white-space:pre-wrap',
  table: 'border-collapse:collapse',
  th: 'border:1px solid #d0d7de;padding:4px 8px;text-align:left;background:#f6f8fa',
  td: 'border:1px solid #d0d7de;padding:4px 8px;text-align:left;vertical-align:top',
  blockquote: 'margin:0;padding-left:10px;border-left:3px solid #d0d7de;color:#555',
};
// Code inside a code block: the <pre> around it is already styled.
const PRE_CODE = 'background:none;padding:0;font-size:inherit';
const VOID = new Set(['img', 'br', 'hr', 'input', 'col', 'wbr']);

// The styles are written into the HTML as text: setting a style attribute on an element, even one
// never shown, counts against the page's security policy (style-src 'self').
export function replyHtml(markdown) {
  const doc = new DOMParser().parseFromString(toHtml(markdown), 'text/html');
  const attr = (v) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const text = (v) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const out = [];
  const walk = (node, inPre) => {
    if (node.nodeType === 3) out.push(text(node.data));
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    let css = STYLES[tag];
    if (tag === 'code' && inPre) css = PRE_CODE;
    const attrs = [...node.attributes].map((a) => ` ${a.name}="${attr(a.value)}"`).join('');
    let style = '';
    if (css) style = ` style="${css}"`;
    out.push(`<${tag}${attrs}${style}>`);
    if (VOID.has(tag)) return;
    for (const child of node.childNodes) walk(child, inPre || tag === 'pre');
    out.push(`</${tag}>`);
  };
  for (const child of doc.body.childNodes) walk(child, false);
  return out.join('');
}

export async function copyReply(markdown) {
  try {
    await navigator.clipboard.write([new ClipboardItem({
      'text/html': new Blob([replyHtml(markdown)], { type: 'text/html' }),
      'text/plain': new Blob([markdown], { type: 'text/plain' }),
    })]);
  } catch {
    // Browsers without rich copy still get the text.
    await navigator.clipboard.writeText(markdown);
  }
}
