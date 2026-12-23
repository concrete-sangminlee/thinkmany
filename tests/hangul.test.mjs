import test from 'node:test';
import assert from 'node:assert/strict';
import { termPattern, matchRanges, hasConsonant } from '../js/lib/hangul.js';

/** Where `term` first matches in `text`, or -1. */
const find = (text, term, opts) => text.search(new RegExp(termPattern(term, opts)));

test('consonants match syllables, syllables match exactly', () => {
  assert.equal(find('논문 읽기', 'ㄴㅁ'), 0);
  assert.equal(find('논문 읽기', '논ㅁ'), 0, 'half-typed syllable while composing');
  assert.equal(find('논문 읽기', 'ㅇㄱ'), 3);
  assert.equal(find('지도교수', 'ㄱㅅ'), 2);
  assert.equal(find('논문', 'ㄱ'), -1);
  assert.equal(find('까치', 'ㄲ'), 0);
  assert.equal(find('힣', 'ㅎ'), 0);
  assert.equal(find('pinn 디버깅', 'pinn'), 0, 'plain terms match as they are');
});

test('matchRanges needs every term unless asked for any', () => {
  assert.deepEqual(matchRanges('논문 읽기의 기술', ['ㄴㅁ', 'ㄱㅅ']), [[0, 2], [7, 9]]);
  assert.equal(matchRanges('논문', ['ㄴㅁ', 'zz']), null);
  assert.deepEqual(matchRanges('논문', ['ㄴㅁ', 'zz'], { all: false }), [[0, 2]]);
  assert.deepEqual(matchRanges('Zotero와 zotero', ['zotero']), [[0, 6], [8, 14]], 'case-insensitive, every occurrence');
  assert.deepEqual(matchRanges('논문논문', ['논', '논문']), [[0, 4]], 'overlaps are merged');
});

test('hasConsonant spots bare consonants only', () => {
  assert.ok(hasConsonant('논ㅁ'));
  assert.ok(!hasConsonant('논문'));
  assert.ok(!hasConsonant('PINN'));
});

test('while composing, the last syllable may still gain its final consonant', () => {
  assert.equal(find('논문 읽기', '논무', { open: true }), 0, '논무 on the way to 논문');
  assert.equal(find('논문 읽기', '논무'), -1, 'only when asked');
  assert.equal(find('번아웃', '번아우', { open: true }), 0);
  assert.equal(find('학회', '하', { open: true }), -1, 'one syllable alone stays exact');
  assert.equal(find('논문', '논마', { open: true }), -1, 'a different vowel does not match');
  assert.deepEqual(matchRanges('논문 읽기의 기술', ['읽기', '기수']), [[3, 5], [7, 9]], 'only the last term is open');
  assert.equal(matchRanges('논문 읽기', ['논무', '읽기']), null, 'earlier terms are complete');
});

test('a compound of three or more syllables matches with or without spaces, and is lit whole', () => {
  assert.deepEqual(matchRanges('연구 노트와 실험 노트북', ['연구노트']), [[0, 5]]);
  assert.deepEqual(matchRanges('연구노트와 연구 노트', ['연구노트']), [[0, 4], [6, 11]]);
  assert.deepEqual(matchRanges('연구 노트', ['연구노']), [[0, 4]], 'also half-typed');
  assert.deepEqual(matchRanges('실험 설계', ['실험소']), null);
  assert.deepEqual(matchRanges('졸업 논문', ['졸업노']), [[0, 4]], '노 on the way to 논');
  assert.equal(matchRanges('연구\n노트', ['연구노트']), null, 'not from one line to the next');
  assert.equal(matchRanges('이 문장', ['이문']), null, 'two syllables stay as typed');
  assert.equal(matchRanges('p i n n', ['pinn']), null, 'Hangul only');
  assert.equal(find('연구 노트', '연구노트', { spaces: false }), -1, 'as typed, when asked');
  assert.equal(matchRanges('연구 노트', ['가'.repeat(20000)]), null, 'a very long paste is no error');
});

test('regular expression characters in a term are plain characters', () => {
  assert.deepEqual(matchRanges('C++ (a|b) [1-2] $x^ \\ .*', ['c++', '(a|b)', '[1-2]', '$x^', '\\', '.*']), [[0, 3], [4, 9], [10, 15], [16, 19], [20, 21], [22, 24]]);
});
