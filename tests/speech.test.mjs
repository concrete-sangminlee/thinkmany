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
