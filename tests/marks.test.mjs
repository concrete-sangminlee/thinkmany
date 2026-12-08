import test from 'node:test';
import assert from 'node:assert/strict';
import { locate, markAt, cleanMarks, mergeMarks, marksToMarkdown, fragmentFromRuns, newId, squash, CONTEXT, MAX_QUOTE } from '../js/lib/marks-core.js';

const TEXT = squash(`논문은 세 번 읽는다.  처음에는 제목과 초록만 본다.
두 번째에는 그림을 본다. 세 번 읽는다는 말은 깊이를 나눈다는 뜻이다.`);

test('markAt: trims spaces, keeps surroundings, refuses tiny and huge selections', () => {
  const at = TEXT.indexOf('처음에는');
  const m = markAt(TEXT, at - 1, at + 8);
  assert.equal(m.q, '처음에는 제목과');
  assert.equal(m.pre, TEXT.slice(Math.max(0, at - CONTEXT), at));
  assert.equal(m.suf, TEXT.slice(at + 8, at + 8 + CONTEXT));
  assert.equal(m.o, at);
  assert.equal(markAt(TEXT, at, at + 1), null);
  assert.equal(markAt(TEXT, 0, 2).q, '논문');
  assert.equal(markAt(TEXT, 3, 5), null, 'one letter after the trimmed space');
  const long = markAt('가'.repeat(MAX_QUOTE + 5), 0, MAX_QUOTE + 1);
  assert.equal(long.tooLong, true, 'too long to mark');
  assert.equal(long.q.length, MAX_QUOTE + 1, 'but its words are kept, for a link');
});

test('locate: the same words twice are told apart by what surrounds them', () => {
  const first = TEXT.indexOf('세 번 읽는다');
  const second = TEXT.indexOf('세 번 읽는다', first + 1);
  const m2 = markAt(TEXT, second, second + 7);
  assert.deepEqual(locate(TEXT, m2), [second, second + 7]);
  const m1 = markAt(TEXT, first, first + 7);
  assert.deepEqual(locate(TEXT, m1), [first, first + 7]);
  // Without surroundings, the section start decides.
  assert.deepEqual(locate(TEXT, { q: '세 번 읽는다' }, { near: second - 3 }), [second, second + 7]);
});

test('locate: finds a mark again after the chapter was revised', () => {
  const at = TEXT.indexOf('그림을 본다');
  const m = markAt(TEXT, at, at + 6);
  // Text added before it moves it: found by its words.
  const moved = `새로 쓴 문단이 하나 더 있다. ${TEXT}`;
  assert.equal(moved.slice(...locate(moved, m)), '그림을 본다');
  // Its own words were reworded: found between the old surroundings.
  const reworded = TEXT.replace('그림을 본다', '그림과 표를 본다');
  assert.equal(reworded.slice(...locate(reworded, m)), '그림과 표를 본다');
  // Gone altogether: not found, never placed somewhere wrong.
  assert.equal(locate(TEXT.replace(/두 번째에는 그림을 본다\. /, ''), m), null);
});

test('cleanMarks: drops damaged marks, keeps one per id (the later edit), sorts by place', () => {
  const list = cleanMarks([
    { id: 'bbbb2222', q: '뒤', o: 20, t: 1 },
    { id: 'aaaa1111', q: '앞', o: 5, t: 1, note: '옛', u: 1 },
    { id: 'aaaa1111', q: '앞', o: 5, t: 1, note: '새', u: 2 },
    { id: 'BAD!', q: 'x' },
    { id: 'cccc3333', q: '' },
    { id: 'dddd4444', q: 'x'.repeat(MAX_QUOTE + 1) },
    'nope',
  ]);
  assert.deepEqual(list.map((m) => [m.id, m.note]), [['aaaa1111', '새'], ['bbbb2222', '']]);
  assert.equal(cleanMarks({ not: 'a list' }).length, 0);
  assert.equal(mergeMarks([{ id: 'aaaa1111', q: 'a', u: 5, note: 'mine' }], [{ id: 'aaaa1111', q: 'a', u: 3, note: 'theirs' }])[0].note, 'mine');
  // A merge keeps every mark, however many (the per-chapter limit only stops adding).
  const lots = (prefix, n) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${String(i).padStart(5, '0')}`, q: 'x', o: i }));
  assert.equal(mergeMarks(lots('a', 400), lots('b', 400)).length, 800);
});

test('newId: 10 characters a stored mark accepts', () => {
  const ids = new Set(Array.from({ length: 200 }, newId));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[a-z0-9]{10}$/);
});

test('marksToMarkdown: chapters in order, quotes and multi-line notes', () => {
  const md = marksToMarkdown(
    [
      { title: '논문 읽기', num: '05', url: 'https://x.test/ch05/', marks: [{ q: '세 번 읽는다', note: '첫째\n둘째' }, { q: '그림을 본다', note: '' }] },
      { title: '빈 장', num: '06', url: 'https://x.test/ch06/', marks: [] },
    ],
    { title: '밑줄과 메모', date: '2026.12.02' },
  );
  assert.equal(
    md,
    '# 밑줄과 메모\n\n2026.12.02 · 밑줄 2개, 메모 1개\n\n## [05. 논문 읽기](https://x.test/ch05/)\n\n> 세 번 읽는다\n\n첫째\n둘째\n\n> 그림을 본다\n',
  );
});

test('fragmentFromRuns: whole words, context, one block per term, reserved characters escaped', () => {
  const decode = (f) => f.replace('#:~:text=', '').split(',').map(decodeURIComponent);
  // A short passage in one block: whole, widened to whole words, with a word or two around it.
  assert.deepEqual(decode(fragmentFromRuns([{ text: '문 읽기는 연', before: '그래서 우리는 논', after: '구의 시작이다' }])), ['그래서 우리는-', '논문 읽기는 연구의', '-시작이다']);
  // Two blocks: the first words of the first, the last of the last, never one term across both.
  assert.deepEqual(decode(fragmentFromRuns([{ text: '달라진다.', before: '이 구분에 따라 ', after: '' }, { text: '논문 출판, 끝이 아니라', before: '', after: ' 시작이다' }])), ['구분에 따라-', '달라진다.', '논문 출판, 끝이 아니라', '-시작이다']);
  // A long single run: its ends.
  const long = '하나 둘 셋 넷 다섯 여섯 일곱 여덟 아홉 열 '.repeat(4).trim();
  assert.deepEqual(decode(fragmentFromRuns([{ text: long, before: '', after: '' }])), ['하나 둘 셋 넷', '일곱 여덟 아홉 열']);
  // "-", "," and "&" escaped; zero-width characters (from math) dropped; empty runs ignored.
  assert.match(fragmentFromRuns([{ text: 'A-B, C&D\u200b', before: '', after: '' }, { text: '  ', before: '', after: '' }]), /^#:~:text=A%2DB%2C%20C%26D$/);
  assert.equal(fragmentFromRuns([]), '');
  // A long run of few long words: whole, never a start and an end that overlap (which matches nothing).
  const longWords = 'Reproducibility-oriented experimentation methodology underpins trustworthy computational research';
  assert.equal(decode(fragmentFromRuns([{ text: longWords, before: '', after: '' }])).length, 1);
});
