/**
 * Text for reading aloud (js/listen.js), the part that needs no DOM: what a
 * voice should not say is taken out, and a block is cut into short pieces at
 * sentence ends, because some browsers stop a long utterance partway through.
 */

// Emoji and pictographs (a voice reads out their names), zero-width characters
// (KaTeX puts them between letters), and arrows and bullets, which are layout.
const SILENT = /[\p{Extended_Pictographic}\u{FE0F}\u{200B}-\u{200D}\u{2060}\u{FEFF}]|[\u{2190}-\u{21FF}\u{2022}\u{25A0}-\u{25FF}\u{2713}\u{2717}\u{2610}-\u{2612}]/gu;

export function cleanForSpeech(text) {
  return String(text)
    .replace(SILENT, ' ')
    .replace(/\s*·\s*/g, ', ') // 가 · 나 -> 가, 나 (a pause, not "middle dot")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * `text` in pieces of at most `max` characters, cut after a sentence when
 * possible, else after a comma or a space; short sentences stay together.
 * The point in a number (0.0001, 5.3%) ends no sentence. It is matched without
 * a lookbehind, which Safari before 16.4 cannot parse: this file loads with every page.
 */
export function speechChunks(text, max = 160) {
  const sentences = text.match(/(?:\d\.(?=\d)|[^.!?\u3002\u2026])+(?:[.!?\u3002\u2026]+["'\u201d\u2019)\]]*|$)\s*/g) ?? [text];
  const out = [];
  let cur = '';
  const push = (s) => {
    const t = s.trim();
    if (t) out.push(t);
  };
  for (const sentence of sentences) {
    if ((cur + sentence).length <= max) {
      cur += sentence;
      continue;
    }
    push(cur);
    cur = '';
    let rest = sentence;
    while (rest.length > max) {
      const window = rest.slice(0, max);
      const at = Math.max(window.lastIndexOf(', '), window.lastIndexOf(' '));
      const cut = at > max / 3 ? at + 1 : max;
      push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    cur = rest;
  }
  push(cur);
  return out;
}
