// Microsoft 365's text, cleaned for the model (part of the Microsoft 365 add-on, see m365.js): HTML
// to plain text, an email cut down to its own new text, Teams markup, a meeting invite without its
// Teams joining details, and the text inside Word, PowerPoint and Excel files. Pure functions with
// fixed rules, so the same input always reads the same.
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

const SKIP = new Set([
  'SCRIPT',
  'STYLE',
  'HEAD',
  'TITLE',
  'META',
  'LINK',
  'NOSCRIPT',
  'TEMPLATE',
  'IMG',
  'SVG',
  'ATTACHMENT',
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
  'H1',
  'H2',
  'H3',
  'H4',
  'H5',
  'H6',
  'UL',
  'OL',
  'LI',
  'TABLE',
  'TR',
  'PRE',
  'BLOCKQUOTE',
  'HR',
  'DL',
  'DT',
  'DD',
  'FIGURE',
  'ADDRESS',
  'CENTER',
]);
const QUOTE_START = '#appendonsend, #divRplyFwdMsg, .gmail_quote, .moz-cite-prefix, blockquote[type="cite"]';
const SIGNATURE = '#Signature, #signature, .gmail_signature, #ms-outlook-mobile-signature, blockquote';

// Trailing spaces off, at most one empty line in a row, no empty lines at either end.
function tidy(text) {
  return text
    .split('\n')
    .map((l) => l.replace(/[ \t ]+$/, '').replace(/^ +/, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function walkText(root) {
  let out = '';
  const line = () => {
    if (out && !out.endsWith('\n')) out += '\n';
  };
  const walk = (node, pre) => {
    if (node.nodeType === 3) {
      if (pre) {
        out += node.data;
      } else {
        out += node.data.replace(/\s+/g, ' ');
      }
      return;
    }
    if (node.nodeType !== 1 || SKIP.has(node.tagName)) return;
    const tag = node.tagName;
    if (tag === 'BR') {
      out += '\n';
      return;
    }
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

// Plain text from HTML: blocks on their own lines, list items with "- ", table cells split by " | ",
// a link's address after its text when it's a web address that isn't the text itself.
export function htmlToText(html) {
  return walkText(new DOMParser().parseFromString(String(html ?? ''), 'text/html').body);
}

// ---- an email's own new text ----

const isQuoteHeader = (lines, i) =>
  /^From: \S/.test(lines[i]) && lines.slice(i + 1, i + 5).some((l) => /^(Sent|Date): /.test(l));
const isCutLine = (lines, i) => {
  const l = lines[i].trim();
  return lines[i] === '-- '
    || l === '--'
    || /^-{3,}\s*Original Message\s*-{3,}$/i.test(l)
    || /^On .{1,300} wrote:$/.test(l)
    || isQuoteHeader(lines, i);
};

// An email's own new text, as plain text. `contentType` is Graph's body.contentType ("html" or "text").
// Returns { text, cut }: cut is true when quoted messages or a signature were left out.
export function cleanMail(content, contentType = 'html') {
  let text;
  let cut = false;
  if (contentType === 'html') {
    const body = new DOMParser().parseFromString(String(content ?? ''), 'text/html').body;
    const start = body.querySelector(QUOTE_START);
    if (start) {
      // Remove the start of the quote and everything after it in the document, up to the body.
      for (let n = start; n && n.tagName !== 'BODY'; n = n.parentNode) {
        while (n.nextSibling) n.nextSibling.remove();
      }
      start.remove();
      cut = true;
    }
    for (const sig of body.querySelectorAll(SIGNATURE)) {
      sig.remove();
      cut = true;
    }
    text = walkText(body);
  } else {
    text = tidy(String(content ?? '').replace(/\r/g, ''));
  }
  let lines = text.split('\n');
  const at = lines.findIndex((_, i) => isCutLine(lines, i));
  if (at >= 0) {
    lines = lines.slice(0, at);
    cut = true;
  }
  const kept = lines.filter((l) => !l.startsWith('>'));
  if (kept.length !== lines.length) cut = true;
  return { text: tidy(kept.join('\n')), cut };
}

// ---- Teams messages, search snippets and invites ----

// A Teams message's text: its HTML as plain text, with Teams' placeholders for quoted replies and
// attached cards (<attachment>) left out and @mentions kept as their names.
export function teamsText(body) {
  if (!body) return '';
  if (body.contentType === 'html') {
    return htmlToText(body.content);
  }
  return tidy(String(body.content ?? ''));
}

// Microsoft Search's snippet: its highlight tags off, "<ddd/>" as "…", on one line.
export const snippet = (summary) => String(summary ?? '')
  .replace(/<ddd\/>/g, '…')
  .replace(/<\/?c\d+>/g, '')
  .replace(/<[^>]*>/g, '')
  .replace(/\s+/g, ' ')
  .trim();

// A calendar event's body as text, without the joining details Teams adds to a meeting invite (from a
// line of underscores before "Microsoft Teams" on). `cut` says whether anything was left out.
export function eventText(body) {
  if (!body?.content) return { text: '', cut: false };
  let text;
  if (body.contentType === 'html') {
    text = htmlToText(body.content);
  } else {
    text = tidy(String(body.content).replace(/\r/g, ''));
  }
  const at = text.search(/^_{20,}\s*$(?=[\s\S]*Microsoft Teams)/m);
  if (at < 0) {
    return { text, cut: false };
  }
  return { text: tidy(text.slice(0, at)), cut: true };
}

// ---- Word, PowerPoint and Excel files (.docx, .pptx, .xlsx): zip archives of XML ----

export const OFFICE = /\.(docx|pptx|xlsx)$/i;

// The files inside a zip, as name -> () => Promise<Uint8Array>. Stored and deflated entries only
// (what Office writes); anything else, or a damaged archive, is refused.
async function unzip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // The end-of-archive record: 22 bytes, then a comment of up to 65535.
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 65535); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error("the file isn't a valid Office document");
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map();
  for (let n = 0; n < count; n++) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error("the file isn't a valid Office document");
    const method = view.getUint16(at + 10, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    files.set(name, async () => {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const data = bytes.subarray(start, start + size);
      if (method === 0) return data;
      if (method !== 8) throw new Error('the file uses a compression this reader doesn\'t know');
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    });
  }
  return files;
}

async function xmlOf(files, name) {
  const get = files.get(name);
  if (!get) return null;
  return new DOMParser().parseFromString(new TextDecoder().decode(await get()), 'application/xml');
}

const byLocalName = (node, name) => [...node.getElementsByTagName('*')].filter((e) => e.localName === name);
// The files whose names match `re`, in the order of the number before ".xml".
const numbered = (files, re) => [...files.keys()]
  .filter((k) => re.test(k))
  .sort((a, b) => Number(a.match(/(\d+)\.xml$/)[1]) - Number(b.match(/(\d+)\.xml$/)[1]));

// Paragraphs of Word or PowerPoint XML: their text runs joined, tabs and line breaks kept.
function paragraphs(doc) {
  return byLocalName(doc, 'p').map((p) => {
    let text = '';
    for (const e of p.getElementsByTagName('*')) {
      if (e.localName === 't') text += e.textContent;
      else if (e.localName === 'tab') text += '\t';
      else if (e.localName === 'br' || e.localName === 'cr') text += '\n';
    }
    return text;
  });
}

// Column number from a cell reference: "C5" -> 3.
const column = (ref) => [...String(ref ?? '').replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);

// The text of a .docx, .pptx or .xlsx file, from its bytes. Word: its paragraphs. PowerPoint: each
// slide's text under "Slide N". Excel: each sheet under "Sheet: name", one row per line, cells split by tabs.
export async function officeText(bytes, name) {
  const kind = String(name).match(OFFICE)?.[1].toLowerCase();
  const files = await unzip(bytes);

  // ---- Word ----
  if (kind === 'docx') {
    const doc = await xmlOf(files, 'word/document.xml');
    if (!doc) throw new Error("the file isn't a valid Word document");
    return tidy(paragraphs(doc).join('\n'));
  }

  // ---- PowerPoint ----
  if (kind === 'pptx') {
    const slides = numbered(files, /^ppt\/slides\/slide\d+\.xml$/);
    const parts = [];
    for (const [i, s] of slides.entries()) {
      const text = paragraphs(await xmlOf(files, s)).filter((t) => t.trim()).join('\n');
      parts.push(`Slide ${i + 1}\n${text}`);
    }
    return tidy(parts.join('\n\n'));
  }

  // ---- Excel ----
  if (kind === 'xlsx') {
    const shared = await xmlOf(files, 'xl/sharedStrings.xml');
    let strings;
    if (shared) {
      strings = byLocalName(shared, 'si').map((si) => byLocalName(si, 't').map((t) => t.textContent).join(''));
    } else {
      strings = [];
    }
    const book = await xmlOf(files, 'xl/workbook.xml');
    const rels = await xmlOf(files, 'xl/_rels/workbook.xml.rels');
    if (!book || !rels) throw new Error("the file isn't a valid Excel workbook");
    const target = new Map(byLocalName(rels, 'Relationship').map((r) => [
      r.getAttribute('Id'),
      r.getAttribute('Target').replace(/^\/?(xl\/)?/, 'xl/'),
    ]));
    const parts = [];
    for (const sheet of byLocalName(book, 'sheet')) {
      const id = [...sheet.attributes].find((a) => a.localName === 'id')?.value;
      const doc = await xmlOf(files, target.get(id));
      if (!doc) continue;
      const rows = byLocalName(doc, 'row').map((row) => {
        const cells = [];
        for (const c of byLocalName(row, 'c')) {
          const t = c.getAttribute('t');
          const v = byLocalName(c, 'v')[0]?.textContent ?? '';
          let value;
          if (t === 's') {
            value = strings[Number(v)] ?? '';
          } else if (t === 'inlineStr') {
            value = byLocalName(c, 't').map((x) => x.textContent).join('');
          } else {
            value = v;
          }
          const col = column(c.getAttribute('r')) || cells.length + 1;
          while (cells.length < col - 1) cells.push('');
          cells[col - 1] = value;
        }
        return cells.join('\t');
      });
      parts.push(`Sheet: ${sheet.getAttribute('name')}\n${rows.join('\n')}`);
    }
    return parts.join('\n\n').trim();
  }
  throw new Error('not a Word, PowerPoint or Excel file');
}
