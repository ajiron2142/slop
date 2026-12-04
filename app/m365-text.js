// Microsoft 365's text, cleaned for the model (part of the Microsoft 365 add-on, see m365.js): HTML
// to plain text, an email cut down to its own new text, and Teams markup. Pure functions with fixed
// rules, so the same input always reads the same.
//
// An email keeps only what its sender wrote this time. Cut, in this order:
//   1. In HTML: the first element that starts the quoted earlier messages (Outlook's #appendonsend and
//      #divRplyFwdMsg, Gmail's .gmail_quote, Thunderbird's .moz-cite-prefix, Apple Mail's
//      blockquote[type=cite]), and everything after it. Then every signature element (Outlook's
//      #Signature, Gmail's .gmail_signature, Outlook mobile's #ms-outlook-mobile-signature) and every
//      other blockquote.
//   2. In the text: the first line that is a signature marker ("-- "), "-----Original Message-----",
//      "On … wrote:", or "From: …" with a "Sent:" or "Date:" line within the next four, and everything
//      after it; and every line that starts with ">".
// What was cut is never guessed back; the tool says it left something out and can read the whole email.

const SKIP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'NOSCRIPT', 'TEMPLATE', 'IMG', 'SVG', 'ATTACHMENT']);
const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'HEADER', 'FOOTER', 'MAIN', 'ASIDE', 'NAV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'LI', 'TABLE', 'TR', 'PRE', 'BLOCKQUOTE', 'HR', 'DL', 'DT', 'DD', 'FIGURE', 'ADDRESS', 'CENTER']);
const QUOTE_START = '#appendonsend, #divRplyFwdMsg, .gmail_quote, .moz-cite-prefix, blockquote[type="cite"]';
const SIGNATURE = '#Signature, #signature, .gmail_signature, #ms-outlook-mobile-signature, blockquote';

// Plain text from HTML: blocks on their own lines, list items with "- ", table cells split by " | ",
// a link's address after its text when it's a web address that isn't the text itself.
export function htmlToText(html) {
  return walkText(new DOMParser().parseFromString(String(html ?? ''), 'text/html').body);
}

function walkText(root) {
  let out = '';
  const line = () => { if (out && !out.endsWith('\n')) out += '\n'; };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      out += pre ? node.data : node.data.replace(/\s+/g, ' ');
      return;
    }
    if (node.nodeType !== 1 || SKIP.has(node.tagName)) return;
    const tag = node.tagName;
    if (tag === 'BR') { out += '\n'; return; }
    const block = BLOCK.has(tag);
    if (block) line();
    if (tag === 'LI') out += '- ';
    for (const child of node.childNodes) walk(child, pre || tag === 'PRE');
    if (tag === 'A') {
      const href = node.getAttribute('href') ?? '';
      const text = node.textContent.trim();
      if (/^https?:\/\//i.test(href) && href !== text && href.length <= 300) out += ` (${href})`;
    }
    if (tag === 'TD' || tag === 'TH') out += ' | ';
    if (block) line();
  };
  if (root) walk(root, false);
  return tidy(out.replace(/ \| \n/g, '\n'));
}

// Trailing spaces off, at most one empty line in a row, no empty lines at either end.
function tidy(text) {
  return text.split('\n').map((l) => l.replace(/[ \t ]+$/, '').replace(/^ +/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Removes `node` and everything after it in the document, up to the body.
function cutFrom(node) {
  for (let n = node; n && n.tagName !== 'BODY'; n = n.parentNode) {
    while (n.nextSibling) n.nextSibling.remove();
  }
  node.remove();
}

const isQuoteHeader = (lines, i) => /^From: \S/.test(lines[i]) && lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date): /.test(l));
const isCutLine = (lines, i) => {
  const l = lines[i].trim();
  return lines[i] === '-- ' || l === '--' || /^-{3,}\s*Original Message\s*-{3,}$/i.test(l) || /^On .{1,300} wrote:$/.test(l) || isQuoteHeader(lines, i);
};

// An email's own new text, as plain text. `contentType` is Graph's body.contentType ("html" or "text").
// Returns { text, cut }: cut is true when quoted messages or a signature were left out.
export function cleanMail(content, contentType = 'html') {
  let text;
  let cut = false;
  if (contentType === 'html') {
    const body = new DOMParser().parseFromString(String(content ?? ''), 'text/html').body;
    const start = body.querySelector(QUOTE_START);
    if (start) { cutFrom(start); cut = true; }
    for (const sig of body.querySelectorAll(SIGNATURE)) { sig.remove(); cut = true; }
    text = walkText(body);
  } else {
    text = tidy(String(content ?? '').replace(/\r/g, ''));
  }
  let lines = text.split('\n');
  const at = lines.findIndex((_, i) => isCutLine(lines, i));
  if (at >= 0) { lines = lines.slice(0, at); cut = true; }
  const kept = lines.filter((l) => !l.startsWith('>'));
  if (kept.length !== lines.length) cut = true;
  return { text: tidy(kept.join('\n')), cut };
}

// A Teams message's text: its HTML as plain text, with Teams' placeholders for quoted replies and
// attached cards (<attachment>) left out and @mentions kept as their names.
export function teamsText(body) {
  if (!body) return '';
  return body.contentType === 'html' ? htmlToText(body.content) : tidy(String(body.content ?? ''));
}

// Microsoft Search's snippet: its highlight tags off, "<ddd/>" as "…", on one line.
export const snippet = (summary) => String(summary ?? '').replace(/<ddd\/>/g, '…').replace(/<\/?c\d+>/g, '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
