import test from 'node:test';
import assert from 'node:assert/strict';
import { setMaxListeners } from 'node:events';

/** A localStorage stand-in; `broken` makes every call throw, as in a locked-down browser. */
function storage(entries = {}, { broken = false } = {}) {
  const mem = new Map(Object.entries(entries));
  const guard = (fn) => (...a) => {
    if (broken) throw new Error('SecurityError');
    return fn(...a);
  };
  return {
    mem,
    getItem: guard((k) => (mem.has(k) ? mem.get(k) : null)),
    setItem: guard((k, v) => mem.set(k, String(v))),
    removeItem: guard((k) => mem.delete(k)),
    key: guard((i) => [...mem.keys()][i] ?? null),
    get length() {
      return mem.size;
    },
  };
}

// store.js listens for 'storage' events on the global object, as in a browser.
const events = new EventTarget();
setMaxListeners(0, events); // every load() below adds a tab's listener
globalThis.addEventListener = events.addEventListener.bind(events);

let instance = 0;
/** A fresh copy of store.js, as a new tab would load it, over `ls`. */
async function load(ls) {
  globalThis.localStorage = ls;
  return import(`../js/lib/store.js?tab=${++instance}`);
}

test('damaged or foreign stored values read as empty instead of breaking the page', async () => {
  const ls = storage({
    'tm:migrated': '1',
    'tm:bookmarks': '5',
    'tm:progress': '["x"]',
    'tm:last': '{"a":1}',
    'tm:checks:ch01': '"oops"',
    'tm:marks:ch01': '{"q":1}',
    'tm:marks:ch02': JSON.stringify([{ id: 'ok1234', q: '말' }, { id: '../x', q: 'bad id' }, { id: 'noquote' }, null]),
    'tm:size': 'not json',
  });
  const store = await load(ls);
  assert.equal(store.bookmarkCount(), 0);
  assert.equal(store.readCount(), 0);
  assert.equal(store.lastChapter(), null);
  assert.deepEqual([...store.getChecks('ch01')], []);
  assert.equal(store.getSize(), 'md');
  assert.deepEqual(store.getMarks('ch01'), []);
  assert.deepEqual(store.getMarks('ch02').map((m) => m.id), ['ok1234'], 'only well-formed marks survive');
  assert.deepEqual(store.summarize(), { done: 0, reading: 0, bookmarks: 0, checks: 0, marks: 1, notes: 0 });

  const odd = await load(storage({ 'tm:migrated': '1', 'tm:progress': JSON.stringify({ ch01: { p: 'lots', done: 'yes' }, '../x': { p: 1 }, ch02: null }) }));
  assert.deepEqual(odd.getProgress('ch01'), { p: 0, at: '', done: false, t: 0, s: 0 }, 'only a real true marks a chapter done');
  assert.equal(odd.getProgress('../x'), null);
  assert.equal(odd.getProgress('ch02'), null);
});

test('two tabs add to each other\'s history instead of overwriting it', async () => {
  const ls = storage({ 'tm:migrated': '1' });
  const a = await load(ls);
  const b = await load(ls);
  a.saveProgress('ch01', { p: 0.5, at: 'x' });
  b.saveProgress('ch02', { p: 0.3, at: 'y' });
  a.toggleBookmark('ch05');
  b.toggleBookmark('ch06');
  a.saveProgress('ch01', { p: 0.6, at: 'z' });
  const stored = JSON.parse(ls.mem.get('tm:progress'));
  assert.deepEqual(Object.keys(stored).sort(), ['ch01', 'ch02']);
  assert.equal(stored.ch01.p, 0.6);
  assert.deepEqual(JSON.parse(ls.mem.get('tm:bookmarks')).sort(), ['ch05', 'ch06']);
});

test('another tab\'s change is picked up and reported', async () => {
  const ls = storage({ 'tm:migrated': '1' });
  const a = await load(ls);
  const seen = [];
  const off = a.onExternalChange((key) => seen.push(key));
  ls.mem.set('tm:bookmarks', JSON.stringify(['ch09']));
  ls.mem.set('tm:progress', JSON.stringify({ ch09: { p: 1, done: true, at: '', t: 1 } }));
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'tm:progress' }));
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'other-app' }));
  off();
  events.dispatchEvent(Object.assign(new Event('storage'), { key: 'tm:bookmarks' }));
  assert.deepEqual(seen, ['progress'], 'one report for our key, none for other keys or after unsubscribing');
  assert.ok(a.isBookmarked('ch09'));
  assert.equal(a.readCount(), 1);
});

test('without usable storage, reading still works in memory', async () => {
  const store = await load(storage({}, { broken: true }));
  assert.equal(store.toggleBookmark('ch03'), true);
  assert.ok(store.isBookmarked('ch03'));
  const p = store.saveProgress('ch03', { p: 0.98, at: 'end' });
  assert.equal(p.done, true);
  assert.equal(store.readCount(), 1);
  assert.equal(store.lastChapter(), null, 'nothing remembered across loads, and no error');
});

test('progress keeps the furthest point and marks a chapter done near its end', async () => {
  const store = await load(storage({ 'tm:migrated': '1' }));
  store.saveProgress('ch04', { p: 0.5, at: 'a' });
  const back = store.saveProgress('ch04', { p: 0.2, at: 'b' });
  assert.equal(back.p, 0.5, 'scrolling back up does not lose the furthest point');
  assert.equal(back.at, 'b', 'but "where I was" follows the reader');
  assert.equal(store.saveProgress('ch04', { p: 0.97 }).done, true);
  assert.equal(store.lastChapter(), 'ch04');
  store.resetProgress('ch04');
  assert.equal(store.getProgress('ch04'), null);
});

test('marks: add, edit, remove, listed per chapter, and gone from storage when the last goes', async () => {
  const ls = storage({ 'tm:migrated': '1' });
  const store = await load(ls);
  const m = { id: 'aaaa1111', q: '첫 문장', pre: '', suf: '', at: 'intro', o: 40, note: '', t: 1 };
  store.saveMark('ch05', m);
  store.saveMark('ch05', { id: 'bbbb2222', q: '앞 문장', o: 10, t: 2 });
  store.saveMark('ch07', { id: 'cccc3333', q: '다른 장', o: 0, t: 3 });
  assert.deepEqual(store.getMarks('ch05').map((x) => x.id), ['bbbb2222', 'aaaa1111'], 'in reading order');
  store.saveMark('ch05', { ...m, note: '생각' });
  assert.equal(store.getMarks('ch05').length, 2, 'saving the same id replaces it');
  assert.equal(store.getMarks('ch05').find((x) => x.id === 'aaaa1111').note, '생각');
  assert.deepEqual(Object.keys(store.allMarks()).sort(), ['ch05', 'ch07']);
  assert.deepEqual(store.summarize(), { done: 0, reading: 0, bookmarks: 0, checks: 0, marks: 3, notes: 1 });
  store.removeMark('ch07', 'cccc3333');
  assert.equal(ls.mem.has('tm:marks:ch07'), false);
  assert.ok(store.exportData().marks.ch05.length === 2 && !store.exportData().marks.ch07);
});

test('marks: a full chapter refuses a new mark instead of dropping an old one; blocked storage says so', async () => {
  const { MAX_PER_CHAPTER } = await import('../js/lib/marks-core.js');
  const many = Array.from({ length: MAX_PER_CHAPTER }, (_, i) => ({ id: `m${String(i).padStart(6, '0')}`, q: `문장 ${i}`, o: i, t: i }));
  const ls = storage({ 'tm:migrated': '1', 'tm:marks:ch05': JSON.stringify(many) });
  const store = await load(ls);
  assert.equal(store.saveMark('ch05', { id: 'newmark01', q: '새 문장', o: 1, t: 1 }), 'full');
  assert.equal(store.getMarks('ch05').length, MAX_PER_CHAPTER);
  assert.equal(store.saveMark('ch05', { ...many[3], note: '고친 메모' }), 'ok', 'editing an existing mark still works');
  const blocked = await load(storage({}, { broken: true }));
  assert.equal(blocked.saveMark('ch05', { id: 'newmark01', q: '새 문장' }), 'failed');
  assert.equal(blocked.removeMark('ch05', 'newmark01'), false);
});

test('a chapter counts as read only after real reading time, and the reader can take it back', async () => {
  const store = await load(storage({ 'tm:migrated': '1' }));
  // A jump to the end a second after opening: not read.
  assert.equal(store.saveProgress('ch07', { p: 1, at: 'end', read: 1, needs: 300 }).done, false);
  // Reading time adds up (each call at most a minute, so a tab left open does not count for hours).
  for (let i = 0; i < 5; i++) store.saveProgress('ch07', { p: 0.5, read: 3600, needs: 300 });
  assert.equal(store.getProgress('ch07').s, 301);
  assert.equal(store.saveProgress('ch07', { p: 0.98, read: 1, needs: 300 }).done, true);
  // Taken back: scrolling to the end again does not set it; the reader setting it does.
  assert.equal(store.markDone('ch07', false).done, false);
  assert.equal(store.saveProgress('ch07', { p: 1, read: 60, needs: 300 }).done, false);
  assert.equal(store.markDone('ch07', true).done, true);
  assert.equal(store.getProgress('ch07').kept, undefined);
});

test('a completion the reader cleared stays cleared through an import of the same history', async () => {
  const store = await load(storage());
  store.saveProgress('ch01', { p: 0.98, read: 600, needs: 10 });
  assert.equal(store.getProgress('ch01').done, true);
  store.markDone('ch01', false);
  store.importData(store.exportData());
  store.saveProgress('ch01', { p: 0.99, read: 60, needs: 10 });
  assert.equal(store.getProgress('ch01').done, false, 'scrolling to the end again does not mark it done');
  store.markDone('ch01', true);
  assert.equal(store.getProgress('ch01').done, true);
});

test('an import that does not fit saves what it can and says so', async () => {
  const history = {
    app: 'thinkmany',
    v: 1,
    bookmarks: ['ch02'],
    progress: { ch05: { p: 0.4, at: 'x', done: false, t: 5 } },
    marks: { ch05: [{ id: 'aaaa1111', q: '문장', note: '긴 메모', o: 1, t: 1 }] },
    checks: { ch06: ['abc'] },
  };
  const ls = storage({ 'tm:migrated': '1' });
  const setItem = ls.setItem;
  ls.setItem = (k, v) => {
    if (k === 'tm:progress') throw new Error('QuotaExceededError');
    setItem(k, v);
  };
  const full = await load(ls);
  assert.throws(() => full.importData(history), { code: 'storage' });
  assert.deepEqual([...full.getChecks('ch06')], ['abc'], 'what comes after the failure is still saved');
  assert.equal(full.getMarks('ch05').length, 1);
  const blocked = await load(storage({}, { broken: true }));
  assert.throws(() => blocked.importData(history), { code: 'storage' });
  const fine = await load(storage({ 'tm:migrated': '1' }));
  assert.equal(fine.importData(history).marks, 1);
});
