// Smart paste: a very long paste (a log, command output) isn't put into the message. Its text stays in
// memory while the page is open; the model gets the first and last lines plus two tools to search and
// read the rest, so a big log costs a few hundred tokens instead of the whole thing on every message.
// Nothing is saved: a reload forgets it.
import { tool, str, RANGE, splitLines, numberedRange, queryRegex, searchTexts } from '../read.js';

const BIG_LINES = 500;
// About 10k tokens; also catches one enormous line.
const BIG_CHARS = 40_000;
const MAX_PASTE = 50 * 1024 * 1024;
const MAX_MATCHES = 100;
// Lines shown from each end.
const PREVIEW = 10;

// id -> lines, in memory only.
const pastes = new Map();

export function isBigPaste(text) {
  return text.length > BIG_CHARS || text.split('\n', BIG_LINES + 1).length > BIG_LINES;
}

// The attachment the message box shows. The text itself lives in `pastes`, never on the attachment.
export function makePaste(text) {
  if (text.length > MAX_PASTE) throw new Error('That paste is larger than 50 MB.');
  const id = crypto.randomUUID().slice(0, 8);
  const lines = splitLines(text);
  pastes.set(id, lines);
  return { kind: 'paste', id, lines: lines.length, name: `${lines.length.toLocaleString('en-US')} lines` };
}

// What the model reads in place of the paste.
export function pasteNote(file) {
  const lines = pastes.get(file.id);
  if (!lines) {
    return `<pasted lines="${file.lines}">(No longer available: pastes are kept only until the page reloads. ` +
      'Ask the user to paste it again if you need it.)</pasted>';
  }
  const cut = (part) => part.map((l) => l.slice(0, 300)).join('\n');
  let tail = '';
  if (lines.length > PREVIEW * 2) tail = `--- last lines ---\n${cut(lines.slice(-PREVIEW))}\n`;
  return `<pasted id="${file.id}" lines="${lines.length}">\n` +
    `The user pasted ${lines.length} lines. They are not in this message: use search_paste and read_paste ` +
    `with id "${file.id}" to look at them.\n--- first lines ---\n${cut(lines.slice(0, PREVIEW))}\n${tail}</pasted>`;
}

// A paste is read only by the chat it was attached to.
function linesOf(chat, id) {
  const mine = chat.messages.some((m) => m.files?.some((f) => f.kind === 'paste' && f.id === id));
  if (mine && pastes.has(id)) return pastes.get(id);
  return null;
}

const TOOLS = [
  tool('search_paste', 'Search text the user pasted, like grep. Returns matching lines with line numbers. ' +
    'Case-insensitive unless the query has capitals.', {
    id: str('The paste id.'),
    query: str('A JavaScript regular expression; escape characters like ( and . to find them as text.'),
  }, ['id', 'query']),
  tool('read_paste', 'Read lines of text the user pasted, up to 1000 at a time.', {
    id: str('The paste id.'),
    ...RANGE,
  }, ['id']),
];

export function createPasteTools() {
  return {
    // Offered only while a paste in this chat is still in memory.
    tools(chat) {
      const ids = chat.messages.flatMap((m) => m.files ?? []).filter((f) => f.kind === 'paste').map((f) => f.id);
      if (ids.some((id) => pastes.has(id))) return TOOLS;
      return [];
    },

    async run(name, args, chat) {
      const lines = linesOf(chat, String(args.id));
      if (!lines) throw new Error('no paste with that id in this chat; it may have been lost on a reload');
      if (name === 'read_paste') {
        const { from, last, text } = numberedRange(lines, args.start_line, args.end_line);
        return { label: `Read paste lines ${from}–${last}`, result: text };
      }
      const label = `Searched paste for "${args.query}"`;
      const [{ hits, count }] = await searchTexts([lines.join('\n')], queryRegex(args.query), MAX_MATCHES);
      if (!count) return { label, result: `No matches in ${lines.length} lines.` };
      let more = '';
      if (count > hits.length) more = ` (showing the first ${hits.length}; narrow the search or read around them)`;
      return { label, result: `${count} matching lines${more}\n${hits.map(({ n, line }) => `${n + 1}: ${line}`).join('\n')}` };
    },
  };
}
