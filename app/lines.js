// Line helpers shared by the folder tools and smart paste: grep-style matching and numbered ranges.

// Lines per read.
export const MAX_LINES = 1000;
// Characters per read, a hard limit; attached text files are cut to it too.
export const MAX_CHARS = 100_000;
// Characters per line in a numbered read, so one huge minified line can't fill it.
const MAX_LINE = 2000;

// How long one search may take, in ms, before it's stopped.
const SEARCH_LIMIT = 5000;

// A regular expression, case-insensitive unless the query has capitals.
export function queryRegex(query) {
  if (!query) throw new Error('no query given');
  let flags;
  if (/[A-Z]/.test(query)) {
    flags = '';
  } else {
    flags = 'i';
  }
  try {
    return new RegExp(query, flags);
  } catch (e) {
    throw new Error(`bad regular expression: ${e.message}`);
  }
}

// A final newline ends the last line; it isn't another, empty one.
export function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

// Up to `keep` of a text's matching lines, as { hits: [{ n, line }], count }: n counts from 0, line
// is cut with excerpt, and count is how many lines matched in all. Run in grep.js, off the page.
export function matchLines(text, re, keep) {
  const hits = [];
  let count = 0;
  if (!re.test(text)) return { hits, count };
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    if (!re.test(lines[n])) continue;
    if (hits.length < keep) hits.push({ n, line: excerpt(lines[n], re) });
    count++;
  }
  return { hits, count };
}

// matchLines for each text (false for a null one), run in a Worker so a pattern that never finishes
// is stopped after SEARCH_LIMIT ms instead of freezing the page.
export function searchTexts(texts, re, keep) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./grep.js', import.meta.url), { type: 'module' });
    const stop = (fn, value) => {
      clearTimeout(timer);
      worker.terminate();
      fn(value);
    };
    const tooLong = new Error(`the search took over ${SEARCH_LIMIT / 1000} seconds; try a simpler pattern`);
    const timer = setTimeout(() => stop(reject, tooLong), SEARCH_LIMIT);
    worker.onmessage = ({ data }) => stop(resolve, data);
    worker.onerror = (e) => stop(reject, new Error(e.message));
    worker.postMessage({ source: re.source, flags: re.flags, texts, keep });
  });
}

// One matching line: trimmed, and cut to ~160 characters around the match.
export function excerpt(line, re) {
  const text = line.trim();
  if (text.length <= 160) return text;
  const at = Math.max(0, (text.search(re) || 0) - 60);
  let cut = '';
  if (at) cut = '…';
  return `${cut}${text.slice(at, at + 160)}…`;
}

// A long text's first `head` and last `tail` lines, numbered, for logs, whose failure is usually at
// the end. Each part is kept under half of MAX_CHARS; a note says which lines were left out.
export function headAndTail(lines, head, tail) {
  const part = (from, to) => {
    let body = '';
    for (let n = from; n <= to && body.length < MAX_CHARS / 2; n++) {
      body += `${n}\t${lines[n - 1].slice(0, MAX_LINE)}\n`;
    }
    return body;
  };
  const start = lines.length - tail + 1;
  return `${part(1, head)}… (lines ${head + 1}–${start - 1} left out; read them with start_line ${head + 1})\n` +
    `${part(start, lines.length)}(lines 1–${head} and ${start}–${lines.length} of ${lines.length})`;
}

// Lines start_line..end_line, numbered, at most MAX_LINES lines and MAX_CHARS characters at a time,
// each line cut at MAX_LINE, with a note saying what's left.
export function numberedRange(lines, start, end) {
  const from = Math.min(Math.max(1, start ?? 1), lines.length);
  const to = Math.min(lines.length, end ?? Infinity, from + MAX_LINES - 1);
  let body = '';
  let last = from - 1;
  let cut = '';
  for (let n = from; n <= to; n++) {
    const line = `${n}\t${lines[n - 1].slice(0, MAX_LINE)}\n`;
    if (body.length + line.length > MAX_CHARS) break;
    if (lines[n - 1].length > MAX_LINE) cut = `; lines over ${MAX_LINE} characters are cut`;
    body += line;
    last = n;
  }
  let note;
  if (last < lines.length) {
    note = `(lines ${from}–${last} of ${lines.length}${cut}; next: start_line ${last + 1})`;
  } else {
    note = `(lines ${from}–${last} of ${lines.length}${cut})`;
  }
  return { from, last, text: body + note };
}
