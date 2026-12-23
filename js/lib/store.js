/**
 * Small persistence layer over localStorage. Every access is guarded: private
 * windows and blocked storage must never break reading.
 *
 * localStorage is the source of truth. Each change re-reads what is stored
 * before writing, so two open tabs add to each other's history instead of
 * overwriting it, and onExternalChange() hears about changes made in another
 * tab. Stored values are checked on the way in: a damaged or foreign value is
 * treated as empty, never thrown.
 */
import { cleanMarks, mergeMarks, MAX_PER_CHAPTER } from './marks-core.js';

const PREFIX = 'tm:';
const validId = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(id);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function read(key, fallback) {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    return raw == null ? fallback : JSON.parse(raw);
  } catch {
    return fallback;
  }
}

/** Store a value; false when storage is full or unavailable (reading goes on in memory). */
function write(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function remove(key) {
  try {
    localStorage.removeItem(PREFIX + key);
    return true;
  } catch {
    return false;
  }
}

/** Every stored key under `prefix` ("checks:"), as the chapter ids after it. */
function idsUnder(prefix) {
  const ids = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX + prefix)) ids.push(k.slice(PREFIX.length + prefix.length));
    }
  } catch {
    /* storage unavailable */
  }
  return ids.filter(validId);
}

/* One-time migration from the pre-2026-11 keys. */
(function migrate() {
  try {
    if (localStorage.getItem(PREFIX + 'migrated')) return;
    const oldBookmarks = JSON.parse(localStorage.getItem('bookmarks') || '[]');
    if (Array.isArray(oldBookmarks) && oldBookmarks.length) write('bookmarks', oldBookmarks);
    // The old site always stored "light" by default, so only an explicit dark choice carries over.
    if (localStorage.getItem('theme') === 'dark') write('theme', 'dark');
    localStorage.removeItem('bookmarks');
    localStorage.removeItem('readProgress');
    localStorage.removeItem('theme');
    localStorage.setItem(PREFIX + 'migrated', '1');
  } catch {
    /* ignore */
  }
})();

/* ---------- theme ---------- */
export function getTheme() {
  const t = read('theme', null);
  return t === 'dark' || t === 'light' ? t : null;
}

export function setTheme(t) {
  write('theme', t);
}

/* ---------- reading size ---------- */
export const SIZES = ['sm', 'md', 'lg', 'xl'];

export function getSize() {
  const v = read('size', 'md');
  return SIZES.includes(v) ? v : 'md';
}

export function setSize(v) {
  write('size', SIZES.includes(v) ? v : 'md');
}

/* ---------- single-key shortcuts (J, K, /, ...), which a reader can turn off ---------- */
// Off for speech input and screen readers in focus mode, where a letter is a word or a command.
export const keysOn = () => read('keys', 'on') !== 'off';
export const setKeysOn = (on) => write('keys', on ? 'on' : 'off');

/* ---------- bookmarks ---------- */
const cleanBookmarks = (v) => new Set(Array.isArray(v) ? v.filter(validId) : []);
let bookmarks = cleanBookmarks(read('bookmarks', []));

/** Pick up what another tab stored since we last looked (memory stays if storage is unavailable). */
function freshBookmarks() {
  const v = read('bookmarks', null);
  if (v !== null) bookmarks = cleanBookmarks(v);
  return bookmarks;
}

export const isBookmarked = (id) => bookmarks.has(id);
export const bookmarkCount = () => bookmarks.size;

export function toggleBookmark(id) {
  freshBookmarks();
  if (bookmarks.has(id)) bookmarks.delete(id);
  else bookmarks.add(id);
  write('bookmarks', [...bookmarks]);
  return bookmarks.has(id);
}

/* ---------- reading progress ---------- */
// { [chapterId]: { p: 0..1 furthest point, at: heading id, done: bool, t: epoch ms, s: seconds read, kept?: true } }
function cleanProgress(v) {
  const out = {};
  if (!isObject(v)) return out;
  for (const [id, q] of Object.entries(v)) {
    if (!validId(id) || !isObject(q)) continue;
    out[id] = {
      p: Math.min(1, Math.max(0, Number(q.p) || 0)),
      at: typeof q.at === 'string' ? q.at.slice(0, 120) : '',
      done: q.done === true,
      t: Number.isFinite(q.t) ? q.t : 0,
      // Seconds spent reading it, and whether the reader took back "read" (then only they set it again).
      s: Number.isFinite(q.s) && q.s > 0 ? Math.min(q.s, 360000) : 0,
      ...(q.kept === true ? { kept: true } : {}),
    };
  }
  return out;
}
let progress = cleanProgress(read('progress', {}));

function freshProgress() {
  const v = read('progress', null);
  if (v !== null) progress = cleanProgress(v);
  return progress;
}

export const getProgress = (id) => progress[id] ?? null;
export const readCount = () => Object.values(progress).filter((p) => p.done).length;

/**
 * Where the reader is in a chapter. `read`: seconds read since the last call;
 * `needs`: seconds of reading before the end counts as having read it (a jump
 * to the end to find the next chapter is not reading it).
 */
export function saveProgress(id, { p, at, read = 0, needs = 0 }) {
  freshProgress();
  const prev = progress[id] ?? { p: 0, done: false, s: 0 };
  const s = (prev.s ?? 0) + Math.max(0, Math.min(read, 60));
  const next = {
    p: Math.max(prev.p, p),
    at: at ?? prev.at ?? '',
    done: prev.done || (!prev.kept && p >= 0.97 && s >= needs),
    t: Date.now(),
    s,
    ...(prev.kept ? { kept: true } : {}),
  };
  progress = { ...progress, [id]: next };
  write('progress', progress);
  write('last', id);
  return next;
}

/** "다 읽음": set by the reader (true), or taken back (false, and not set again by scrolling). */
export function markDone(id, done) {
  freshProgress();
  const prev = progress[id] ?? { p: 0, at: '', s: 0 };
  const next = { ...prev, done, t: Date.now() };
  if (done) delete next.kept;
  else next.kept = true;
  progress = { ...progress, [id]: next };
  write('progress', progress);
  return next;
}

export function resetProgress(id) {
  freshProgress();
  const { [id]: _, ...rest } = progress;
  progress = rest;
  write('progress', progress);
}

export function lastChapter() {
  const id = read('last', null);
  return validId(id) && progress[id] ? id : null;
}

/* ---------- checklists inside chapters ---------- */
// A ticked box is remembered by its label's words (see enhance.js checkKey), so
// a box added or removed earlier in the chapter does not move the ticks.
// Positions (0, 1, 2...) are the older form, still read and converted.
export const isCheck = (i) => (Number.isInteger(i) && i >= 0 && i < 1000) || (typeof i === 'string' && /^[a-z0-9]{1,8}(\.\d{1,3})?$/.test(i));
const cleanChecks = (v) => new Set(Array.isArray(v) ? v.filter(isCheck) : []);
export const getChecks = (id) => cleanChecks(read(`checks:${id}`, []));
export const setChecks = (id, set) => write(`checks:${id}`, [...set]);

/* ---------- marks: highlights and notes (see marks-core.js) ---------- */
// Read fresh every time: another tab may have marked the same chapter.
export const getMarks = (id) => cleanMarks(read(`marks:${id}`, []));

const setMarks = (id, list) => (list.length ? write(`marks:${id}`, list) : remove(`marks:${id}`));

/**
 * Add a mark, or replace the one with the same id. Returns 'ok', 'full' (the
 * chapter already has MAX_PER_CHAPTER marks: a new one is refused, never an old
 * one dropped) or 'failed' (storage is full or blocked).
 */
export function saveMark(id, mark) {
  const all = getMarks(id);
  const others = all.filter((m) => m.id !== mark.id);
  if (others.length === all.length && all.length >= MAX_PER_CHAPTER) return 'full';
  return setMarks(id, cleanMarks([...others, { ...mark, u: Date.now() }])) ? 'ok' : 'failed';
}

export function removeMark(id, markId) {
  return setMarks(id, getMarks(id).filter((m) => m.id !== markId));
}

/** { chapterId: [marks] } for every chapter with marks. */
export function allMarks() {
  const out = {};
  for (const id of idsUnder('marks:')) {
    const list = getMarks(id);
    if (list.length) out[id] = list;
  }
  return out;
}

/* ---------- changes made in another tab ---------- */
const listeners = new Set();

/** Call fn(key) when another tab changes bookmarks, progress, checklists or marks. Returns an unsubscribe function. */
export function onExternalChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof addEventListener === 'function') {
  addEventListener('storage', (e) => {
    if (e.key !== null && !e.key.startsWith(PREFIX)) return;
    // Cleared there (all storage, or these keys): cleared here too, not written back from memory.
    if (e.key === null || (e.key === PREFIX + 'bookmarks' && e.newValue === null)) bookmarks = new Set();
    if (e.key === null || (e.key === PREFIX + 'progress' && e.newValue === null)) progress = {};
    freshBookmarks();
    freshProgress();
    for (const fn of listeners) fn(e.key === null ? null : e.key.slice(PREFIX.length));
  });
}

/* ---------- moving reading history between devices ---------- */
const CHECKS = 'checks:';

function allChecks() {
  const out = {};
  for (const id of idsUnder(CHECKS)) {
    const list = [...getChecks(id)];
    if (list.length) out[id] = list;
  }
  return out;
}

/** Whether `data` is a reading history this version understands. */
export const isHistory = (data) => isObject(data) && data.app === 'thinkmany' && data.v === 1;

/** This device's reading history, as moved by a link or a file. */
export function exportData() {
  return { app: 'thinkmany', v: 1, exportedAt: new Date().toISOString(), bookmarks: [...bookmarks], progress, checks: allChecks(), marks: allMarks(), last: read('last', null) };
}

/**
 * Counts in a history: chapters done and in progress, bookmarks, ticks, marks and notes.
 * `isKnown(id)` limits it to chapters the book has (a history may name
 * chapters since removed, or come from somewhere else).
 */
export function summarize(data = exportData(), { isKnown = validId } = {}) {
  const known = (id) => validId(id) && isKnown(id);
  const prog = Object.entries(isObject(data.progress) ? data.progress : {}).filter(([id, p]) => known(id) && isObject(p)).map(([, p]) => p);
  return {
    done: prog.filter((p) => p.done === true).length,
    reading: prog.filter((p) => p.done !== true && Number(p.p) > 0.02).length,
    bookmarks: (Array.isArray(data.bookmarks) ? data.bookmarks : []).filter(known).length,
    checks: Object.entries(isObject(data.checks) ? data.checks : {})
      .filter(([id]) => known(id))
      .reduce((n, [, list]) => n + (Array.isArray(list) ? list.filter(isCheck).length : 0), 0),
    ...markCounts(Object.entries(isObject(data.marks) ? data.marks : {}).filter(([id]) => known(id))),
  };
}

function markCounts(entries) {
  const lists = entries.map(([, list]) => cleanMarks(list));
  return { marks: lists.reduce((n, l) => n + l.length, 0), notes: lists.reduce((n, l) => n + l.filter((m) => m.note).length, 0) };
}

/**
 * Merge another device's history into this one; nothing here is lost.
 * Bookmarks, checklist ticks and marks are united (a note keeps its later
 * edit), progress keeps the furthest point
 * read, and the "where I was" heading comes from whichever side read last.
 * When storage is full or blocked, saves what fits and then throws an error
 * with code 'storage'.
 */
export function importData(data, { isKnown = validId } = {}) {
  if (!isHistory(data)) throw new Error('읽기 기록이 아닙니다');
  const known = (id) => validId(id) && isKnown(id);
  const saved = []; // whether each write succeeded

  freshBookmarks();
  for (const id of Array.isArray(data.bookmarks) ? data.bookmarks : []) if (known(id)) bookmarks.add(id);
  saved.push(write('bookmarks', [...bookmarks]));

  const merged = { ...freshProgress() };
  for (const [id, q] of Object.entries(isObject(data.progress) ? data.progress : {})) {
    if (!known(id) || !isObject(q)) continue;
    const cur = merged[id];
    const t = Number.isFinite(q.t) ? q.t : 0;
    const theirs = !cur || t > (cur.t ?? 0);
    // A completion the reader cleared stays cleared when that side is the later one.
    const kept = (theirs ? q.kept : cur?.kept) === true;
    merged[id] = {
      p: Math.max(cur?.p ?? 0, Math.min(1, Math.max(0, Number(q.p) || 0))),
      at: (theirs ? String(q.at ?? '').slice(0, 120) : cur.at) || cur?.at || '',
      done: !kept && (cur?.done === true || q.done === true),
      t: Math.max(cur?.t ?? 0, t),
      s: Math.max(cur?.s ?? 0, Number.isFinite(q.s) ? Math.min(q.s, 360000) : 0),
      ...(kept ? { kept: true } : {}),
    };
  }
  progress = merged;
  saved.push(write('progress', progress));

  for (const [id, list] of Object.entries(isObject(data.checks) ? data.checks : {})) {
    if (!known(id) || !Array.isArray(list)) continue;
    const set = getChecks(id);
    for (const i of list) if (isCheck(i)) set.add(i);
    saved.push(setChecks(id, set));
  }
  for (const [id, list] of Object.entries(isObject(data.marks) ? data.marks : {})) {
    if (known(id) && Array.isArray(list)) saved.push(setMarks(id, mergeMarks(getMarks(id), list)));
  }
  if (!read('last', null) && known(data.last)) saved.push(write('last', data.last));
  if (saved.includes(false)) throw Object.assign(new Error('기록을 다 저장하지 못했습니다'), { code: 'storage' });
  return summarize(exportData(), { isKnown });
}
