/**
 * Korean-aware matching for search. A consonant typed on its own matches any
 * syllable that starts with it, so "ㄴㅁ" finds 논문 and so does the
 * half-typed "논ㅁ" a reader sees while the IME is still composing. The IME
 * then shows "논무" before "논문": with `open`, a final syllable typed without
 * its last consonant matches any syllable it can still become.
 *
 * Compound nouns are typed with or without spaces: "연구노트" finds 연구 노트 too.
 */
const INITIALS = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';

export const hasConsonant = (s) => /[ㄱ-ㅎ]/.test(s);

/** Characters `from` to `to` syllables after 가, as a regular expression class. */
const syllables = (from, to) => `[${String.fromCharCode(0xac00 + from)}-${String.fromCharCode(0xac00 + to)}]`;

/**
 * What a term matches, as regular expression source: the one place that says
 * so, for titles, body text, snippets and the hits lit on the page. Three or
 * more whole syllables may have a space between any two of them, unless
 * `spaces` is false (30 at most: no word is longer, and thousands of optional
 * spaces are more than a regular expression can hold). With `open`, the term's
 * last syllable may still be missing its final consonant.
 */
export function termPattern(term, { open = false, spaces = true } = {}) {
  const last = term.length - 1;
  const spaced = spaces && /^[\uac00-\ud7a3]{3,30}$/.test(term);
  return term
    .split('')
    .map((c, j) => {
      const code = c.charCodeAt(0) - 0xac00;
      // "무" can still become 묵, 문, 물...: same initial and vowel, any final consonant.
      if (open && j === last && j > 0 && code >= 0 && code < 11172 && code % 28 === 0) return syllables(code, code + 27);
      const i = INITIALS.indexOf(c);
      if (i >= 0) return `(?:${c}|${syllables(i * 588, i * 588 + 587)})`;
      return c.replace(/[\\^$.*+?()[\]{}|/-]/, '\\$&');
    })
    .join(spaced ? ' ?' : '');
}

/**
 * Sorted, merged [start, end) ranges where the terms occur in `text`.
 * With `all` (the default) returns null unless every term occurs.
 */
export function matchRanges(text, terms, { all = true } = {}) {
  const lower = text.toLowerCase();
  const ranges = [];
  for (const [k, t] of terms.entries()) {
    const re = new RegExp(termPattern(t, { open: k === terms.length - 1 }), 'g'); // the last one is still being typed
    const before = ranges.length;
    for (const m of lower.matchAll(re)) ranges.push([m.index, m.index + m[0].length]);
    if (all && ranges.length === before) return null;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}
