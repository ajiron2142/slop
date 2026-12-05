// Line helpers shared by the folder tools and smart paste: grep-style matching and numbered ranges.

// Lines per read.
export const MAX_LINES = 1000;
// Characters per read, for minified files with huge lines.
export const MAX_CHARS = 100_000;

// Case-insensitive unless the query has capitals; literal unless `regex` is set.
export function queryRegex(query, regex) {
  if (!query) throw new Error('no query given');
  let flags;
  if (/[A-Z]/.test(query)) {
    flags = '';
  } else {
    flags = 'i';
  }
  try {
    let source;
    if (regex) {
      source = query;
    } else {
      source = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(source, flags);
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
      body += `${n}\t${lines[n - 1].slice(0, 2000)}\n`;
    }
    return body;
  };
  const start = lines.length - tail + 1;
  return `${part(1, head)}… (lines ${head + 1}–${start - 1} left out; read them with start_line ${head + 1})\n` +
    `${part(start, lines.length)}(lines 1–${head} and ${start}–${lines.length} of ${lines.length})`;
}

// Lines start_line..end_line, numbered, at most MAX_LINES at a time, with a note saying what's left.
export function numberedRange(lines, start, end) {
  const from = Math.min(Math.max(1, start ?? 1), lines.length);
  const to = Math.min(lines.length, end ?? Infinity, from + MAX_LINES - 1);
  let body = '';
  let last = from - 1;
  for (let n = from; n <= to && body.length < MAX_CHARS; n++, last++) {
    body += `${n}\t${lines[n - 1].slice(0, MAX_CHARS)}\n`;
  }
  let note;
  if (last < lines.length) {
    note = `(lines ${from}–${last} of ${lines.length}; next: start_line ${last + 1})`;
  } else {
    note = `(lines ${from}–${last} of ${lines.length})`;
  }
  return { from, last, text: body + note };
}
