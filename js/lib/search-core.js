/**
 * Full-text search over chapter sections: scoring and snippets. Pure, so the
 * worker (js/search-worker.js) and the tests share it.
 *
 * A section matches when it contains every term. Its score counts how often
 * the terms appear (at most 20 times each) and adds a bonus for a term in
 * the section title; ties keep book order. A term also matches with spaces
 * inside it (연구노트, 연구 노트), but sections that have every term exactly as
 * typed come first.
 */
import { termPattern } from './hangul.js';

const TITLE_BONUS = 15;
const MAX_COUNT = 20;

/** Split a query into lower-case terms. */
export const queryTerms = (q) => q.toLowerCase().split(/\s+/).filter(Boolean);

/** A searchable section: { ch, order, id, title, text } plus a lower-cased copy. */
export function makeSection(ch, order, s) {
  return { ch, order, id: s.id, title: s.title, text: s.text, lower: `${s.title}\n${s.text}`.toLowerCase(), titleLower: s.title.toLowerCase() };
}

/** Up to about 140 characters of `text` around the first term found, as typed if it occurs so (대학원생, not 대학원 생활). */
export function snippet(text, terms) {
  const lower = text.toLowerCase();
  const find = (spaces) => (terms.length ? lower.search(new RegExp(terms.map((t) => termPattern(t, { spaces })).join('|'))) : -1);
  const typed = find(false);
  const at = typed === -1 ? find(true) : typed;
  if (at === -1) return text.slice(0, 120).replace(/\s+/g, ' ');
  const start = Math.max(0, at - 50);
  const end = Math.min(text.length, at + 90);
  return (start > 0 ? '…' : '') + text.slice(start, end).replace(/\s+/g, ' ') + (end < text.length ? '…' : '');
}

export function search(sections, q, limit = 40) {
  const terms = queryTerms(q);
  if (!terms.length) return { total: 0, results: [] };
  const patterns = terms.map((t) => new RegExp(termPattern(t), 'g'));
  const hits = [];
  for (const s of sections) {
    let score = 0;
    for (const re of patterns) {
      re.lastIndex = 0;
      let count = 0;
      while (count < MAX_COUNT && re.test(s.lower)) count++;
      if (!count) {
        score = 0;
        break;
      }
      score += count + (s.titleLower.search(re) !== -1 ? TITLE_BONUS : 0);
    }
    if (score) hits.push({ s, score, exact: terms.every((t) => s.lower.includes(t)) });
  }
  hits.sort((a, b) => b.exact - a.exact || b.score - a.score || a.s.order - b.s.order);
  return {
    total: hits.length,
    results: hits.slice(0, limit).map(({ s }) => ({ ch: s.ch, id: s.id, title: s.title, snippet: snippet(s.text, terms) })),
  };
}
