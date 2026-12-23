import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanForSpeech, speechChunks } from '../js/lib/speech-text.js';

test('cleanForSpeech: no emoji, arrows, zero-width characters; middle dots become pauses', () => {
  assert.equal(cleanForSpeech('✅ Do  →  입학 전 · 입학 후 💰'), 'Do 입학 전, 입학 후');
  assert.equal(cleanForSpeech('x​i​의 값'), 'x i 의 값');
});

test('speechChunks: short pieces cut at sentence ends, long sentences at commas or spaces', () => {
  const text = '첫 문장이다. 둘째 문장이다! 셋째인가? ' + '아주 긴 문장, '.repeat(40) + '끝.';
  const parts = speechChunks(text, 60);
  assert.ok(parts.every((p) => p.length <= 60), parts.map((p) => p.length).join(','));
  assert.equal(parts[0], '첫 문장이다. 둘째 문장이다! 셋째인가?');
  assert.equal(parts.join(' ').replace(/\s+/g, ' '), text.trim().replace(/\s+/g, ' '), 'nothing lost');
  assert.deepEqual(speechChunks('짧다'), ['짧다']);
});

test('speechChunks: a number with a point is never cut in two', () => {
  const numbers = ['0.0001', '5.3%', '1.5-2년', '3.11'];
  // Every place the cut can fall: the number moves along the text one character at a time.
  for (const n of numbers) {
    for (let pad = 0; pad < 170; pad++) {
      const text = `${'가'.repeat(pad)} 값은 ${n} 정도다. ${'뒤 문장은 길게 이어진다 '.repeat(15)}.`;
      assert.ok(speechChunks(text).some((p) => p.includes(n)), `${n} after ${pad} characters`);
    }
  }
  assert.deepEqual(speechChunks('버전은 3.11. 다음 문장이다.', 12), ['버전은 3.11.', '다음 문장이다.']);
});
