// Shared by the tools: how much one read may return, line helpers, searching off the page, and the
// shape of a tool. The tools in app/tools/ use these; they never use each other.

// ---- limits ----

// Lines per read.
export const MAX_LINES = 1000;
// Characters per read; attached text files are cut to this too.
export const MAX_CHARS = 100_000;
// Characters per line in a numbered read, so one minified line can't fill it.
const MAX_LINE = 2000;
// Milliseconds a search may take before it's stopped.
const SEARCH_LIMIT = 5000;
// Seconds a server gets to answer one request.
export const WAIT = 30;

// ---- a tool's shape ----

export const str = (description) => ({ type: 'string', description });
export const int = (description) => ({ type: 'integer', description });

export function tool(name, description, properties, required = []) {
  return {
    type: 'function',
    function: { name, description, parameters: { type: 'object', properties, required } },
  };
}

// The usual start_line/end_line pair, for tools that read.
export const RANGE = {
  start_line: int('First line to read (from 1).'),
  end_line: int('Last line to read.'),
};

// A signal that fires after WAIT seconds, or when Stop fires.
export function timeLimit(signal) {
  const signals = [AbortSignal.timeout(WAIT * 1000)];
  if (signal) signals.push(signal);
  return AbortSignal.any(signals);
}

// ---- lines ----

// A final newline ends the last line; it isn't another, empty one.
export function splitLines(text) {
  const lines = text.split('\n');
  if (lines.length > 1 && lines.at(-1) === '') lines.pop();
  return lines;
}

// Lines start..end, numbered, at most MAX_LINES lines and MAX_CHARS characters, with a note saying
// what's left.
export function numberedRange(lines, start, end) {
  const from = Math.min(Math.max(1, start ?? 1), lines.length);
  const to = Math.min(lines.length, end ?? Infinity, from + MAX_LINES - 1);
  let body = '';
  let last = from - 1;
  for (let n = from; n <= to; n++) {
    const line = `${n}\t${lines[n - 1].slice(0, MAX_LINE)}\n`;
    if (body.length + line.length > MAX_CHARS) break;
    body += line;
    last = n;
  }
  let next = '';
  if (last < lines.length) next = `; next: start_line ${last + 1}`;
  return { from, last, text: `${body}(lines ${from}–${last} of ${lines.length}${next})` };
}

// What a read tool returns: a short text whole, as it is; a long one (or a range asked for) numbered.
export function readResult(text, args, label) {
  const lines = splitLines(text);
  const ranged = args.start_line != null || args.end_line != null;
  if (!ranged && lines.length <= MAX_LINES && text.length <= MAX_CHARS) {
    return { label, result: text || '(empty)' };
  }
  const { from, last, text: part } = numberedRange(lines, args.start_line, args.end_line);
  if (ranged) label += `:${from}–${last}`;
  return { label, result: part };
}

// A long log's first `head` and last `tail` lines, numbered: a failure is usually at the end.
export function headAndTail(lines, head, tail) {
  const part = (from, to) => numberedRange(lines, from, to).text.replace(/\(lines [^)]*\)$/, '');
  const start = lines.length - tail + 1;
  return `${part(1, head)}… (lines ${head + 1}–${start - 1} left out; read them with start_line ${head + 1})\n` +
    `${part(start, lines.length)}(lines 1–${head} and ${start}–${lines.length} of ${lines.length})`;
}

// ---- matching ----

// A regular expression, case-insensitive unless the query has capitals.
export function queryRegex(query) {
  if (!query) throw new Error('no query given');
  let flags = 'i';
  if (/[A-Z]/.test(query)) flags = '';
  try {
    return new RegExp(query, flags);
  } catch (e) {
    throw new Error(`bad regular expression: ${e.message}`);
  }
}

// "*.yaml" matches by name anywhere; a pattern with a "/" matches the whole path.
export function globTest(pattern) {
  if (!pattern) return () => true;
  const body = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?|\*|\?/g, (m) => {
      if (m === '?') return '[^/]';
      if (m === '*') return '[^/]*';
      return '.*';
    });
  const re = new RegExp(`^${body}$`, 'i');
  if (pattern.includes('/')) return (path) => re.test(path);
  return (path) => re.test(path.slice(path.lastIndexOf('/') + 1));
}

// Up to `keep` matching lines of a text, as { hits: [{ n, line }], count }, n counting from 0.
// Runs inside grep.js, off the page.
export function matchLines(text, re, keep) {
  const hits = [];
  let count = 0;
  if (!re.test(text)) return { hits, count };
  const lines = text.split('\n');
  for (let n = 0; n < lines.length; n++) {
    if (!re.test(lines[n])) continue;
    if (hits.length < keep) hits.push({ n, line: lines[n].trim().slice(0, 200) });
    count++;
  }
  return { hits, count };
}

// matchLines for each text (false for a null one), in a Worker, so a pattern that never finishes is
// stopped after SEARCH_LIMIT ms instead of freezing the page.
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
