/**
 * Reader marks (highlights, optionally with a note), the part that needs no
 * DOM. A mark remembers the words it covers and a little of the text on either
 * side, not a position: so it finds its place again on a page rendered
 * another way (prerendered or in the app), and after the chapter is revised.
 *
 *   { id, q: words, pre: text before, suf: text after, at: section heading id,
 *     o: where it was (for ordering), note, t: made, u: last changed }
 *
 * All text here is "squashed": every run of whitespace is one space.
 */
export const CONTEXT = 32;
export const MAX_QUOTE = 1000;
export const MAX_NOTE = 2000;
export const MAX_PER_CHAPTER = 500;

export const squash = (s) => String(s).replace(/\s+/g, ' ');

const ID = /^[a-z0-9]{6,16}$/;
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
const num = (v) => (Number.isFinite(v) && v >= 0 ? v : 0);

/** A new mark id: 10 characters of [a-z0-9]. */
export function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(bytes, (b) => (b % 36).toString(36)).join('');
}

/** A stored or imported mark, checked: a clean copy, or null. */
export function cleanMark(m) {
  if (!isObject(m) || !ID.test(m.id) || typeof m.q !== 'string' || !m.q.trim() || m.q.length > MAX_QUOTE) return null;
  return {
    id: m.id,
    q: m.q,
    pre: str(m.pre, CONTEXT),
    suf: str(m.suf, CONTEXT),
    at: str(m.at, 120),
    o: num(m.o),
    note: str(m.note, MAX_NOTE),
    t: num(m.t),
    u: num(m.u) || num(m.t),
  };
}

/**
 * A chapter's marks, checked, one per id, in reading order. Nothing is cut:
 * MAX_PER_CHAPTER only stops a reader adding more (store.saveMark), so a
 * merge never drops marks.
 */
export function cleanMarks(list) {
  const seen = new Map();
  for (const m of Array.isArray(list) ? list : []) {
    const c = cleanMark(m);
    if (c && (!seen.has(c.id) || c.u > seen.get(c.id).u)) seen.set(c.id, c);
  }
  return [...seen.values()].sort((a, b) => a.o - b.o || a.t - b.t);
}

/** Two devices' marks for one chapter together: every mark kept, the later edit of each. */
export const mergeMarks = (mine, theirs) => cleanMarks([...cleanMarks(mine), ...cleanMarks(theirs)]);

function commonEnd(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[a.length - 1 - n] === b[b.length - 1 - n]) n++;
  return n;
}

function commonStart(a, b) {
  let n = 0;
  while (n < a.length && n < b.length && a[n] === b[n]) n++;
  return n;
}

/**
 * Where a mark's words are in `text` (squashed): [start, end) or null.
 * Of several places with the same words, the one whose surroundings match the
 * mark's best wins, then the one nearest `near` (where its section starts).
 * If the words are gone (the passage was revised), the text between the old
 * surroundings is taken, when both are still there and close together.
 */
export function locate(text, { q, pre = '', suf = '' }, { near = -1 } = {}) {
  let best = null;
  for (let i = text.indexOf(q), n = 0; i !== -1 && n < 1000; i = text.indexOf(q, i + 1), n++) {
    const end = i + q.length;
    const score = commonEnd(text.slice(Math.max(0, i - pre.length), i), pre) + commonStart(text.slice(end, end + suf.length), suf);
    const dist = near < 0 ? 0 : i < near ? near - i + text.length : i - near; // prefer at or after the section start
    if (!best || score > best.score || (score === best.score && dist < best.dist)) best = { i, end, score, dist };
  }
  if (best) return [best.i, best.end];
  if (pre.length < 12 || suf.length < 12) return null;
  const reach = Math.max(q.length * 2, q.length + 60);
  for (let i = text.indexOf(pre); i !== -1; i = text.indexOf(pre, i + 1)) {
    const start = i + pre.length;
    const j = text.indexOf(suf, start);
    if (j > start && j - start <= reach && text.slice(start, j).trim()) return [start, j];
  }
  return null;
}

/**
 * The mark for text[start, end): words, surroundings and position. Null when
 * there is nothing to mark; `tooLong` past MAX_QUOTE (still good for a link).
 */
export function markAt(text, start, end) {
  let s = start;
  let e = end;
  while (s < e && text[s] === ' ') s++;
  while (e > s && text[e - 1] === ' ') e--;
  if (e - s < 2) return null;
  const mark = { q: text.slice(s, e), pre: text.slice(Math.max(0, s - CONTEXT), s), suf: text.slice(e, e + CONTEXT), o: s };
  return e - s > MAX_QUOTE ? { tooLong: true, ...mark } : mark;
}

const ZW = /[\u200b-\u200d\u2060\ufeff]/g;
const words = (t) => t.replace(ZW, '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);

/**
 * A text fragment (#:~:text=...) that makes the browser scroll to a passage
 * and highlight it. `runs` are the passage's pieces in order, each inside one
 * block and free of math: [{ text, before, after }], `before`/`after` being
 * the words next to the piece in its own block. A fragment matches whole words
 * within one block, so a passage in one short run is given whole, and any
 * other by the first words of its first run and the last of its last; a word
 * or two around it (prefix, suffix) tells it apart from the same words
 * elsewhere in the chapter.
 */
export function fragmentFromRuns(runs) {
  const list = runs.filter((r) => words(r.text).length);
  if (!list.length) return '';
  const enc = (w) => encodeURIComponent(w.join(' ')).replace(/-/g, '%2D');
  // Widen the ends to whole words: a cut word's other half sits in before/after.
  const first = list[0];
  const last = list.at(-1);
  const head = (r) => (/\S$/.test(r.before) && /^\S/.test(r.text) ? /\S*$/.exec(r.before)[0] : '');
  const tail = (r) => (/^\S/.test(r.after) && /\S$/.test(r.text) ? /^\S*/.exec(r.after)[0] : '');
  const lead = words(head(first) + first.text);
  const end = words(last.text + tail(last));
  const before = words(first.before.slice(0, first.before.length - head(first).length)).slice(-2);
  const after = words(last.after.slice(tail(last).length)).slice(0, 2);
  const parts = [];
  if (before.length) parts.push(`${enc(before)}-`);
  const whole = words(head(first) + first.text + tail(first));
  if (list.length === 1 && (whole.join(' ').length <= 80 || whole.length <= 8)) {
    parts.push(enc(whole));
  } else if (list.length === 1) {
    // Start and end must not overlap, or nothing matches.
    parts.push(enc(whole.slice(0, 4)), enc(whole.slice(-4)));
  } else {
    parts.push(enc(lead.slice(0, 4)), enc(end.slice(-4)));
  }
  if (after.length) parts.push(`-${enc(after)}`);
  return `#:~:text=${parts.join(',')}`;
}

/**
 * Every mark as Markdown, chapter by chapter, for a notes app.
 * `chapters`: [{ title, num, url, marks }] in book order.
 */
export function marksToMarkdown(chapters, { title, date }) {
  const total = chapters.reduce((n, c) => n + c.marks.length, 0);
  const notes = chapters.reduce((n, c) => n + c.marks.filter((m) => m.note).length, 0);
  const out = [`# ${title}`, '', `${date} · 밑줄 ${total}개${notes ? `, 메모 ${notes}개` : ''}`];
  for (const c of chapters) {
    if (!c.marks.length) continue;
    out.push('', `## [${c.num ? `${c.num}. ` : ''}${c.title}](${c.url})`);
    for (const m of c.marks) {
      out.push('', `> ${m.q}`);
      if (m.note) out.push('', ...m.note.split(/\r?\n/));
    }
  }
  return `${out.join('\n')}\n`;
}
