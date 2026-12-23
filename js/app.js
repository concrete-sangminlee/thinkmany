/**
 * 연구 많이 된다: reader app.
 *
 * Every page is prerendered by scripts/build.mjs; this script hydrates it and
 * then navigates in place with the History API.
 *
 *   /thinkmany/                 home (#part-2 scrolls to a part)
 *   /thinkmany/ch05/            chapter
 *   /thinkmany/ch05/#섹션        chapter, scrolled to a heading
 *   /thinkmany/#ch05, #ch05/섹션 old links, redirected to the paths above
 */
import { ROOT, loadBook, fetchChapter } from './book.js';
import { enhance, refreshChecks, highlightTerms, clearHighlights } from './enhance.js';
import { initSearch } from './search.js';
import { initMarks, reveal, flash } from './marks.js';
import { initListen } from './listen.js';
import { mount, icon, html } from './lib/html.js';
import { setBase, getBase, chapterHref, partHref } from './lib/paths.js';
import { sidebarView, homeView, chapterView, chapterHead, missingView, inProgress } from './views.js';
import * as store from './lib/store.js';

setBase(ROOT.pathname);

const $ = (sel, root = document) => root.querySelector(sel);
const view = $('#view');
// Kept here, not looked up each time: it moves into open dialogs, and one drawn again takes it off the page.
const toastEl = $('#toast');

// Make a prerendered chapter interactive right away (tabs, code copy, math,
// checklists) instead of waiting for the book index to arrive.
if (view.dataset.prerendered && view.dataset.prerendered !== 'home' && $('#prose')) {
  enhance($('#prose'), view.dataset.prerendered);
}
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const desktop = matchMedia('(min-width: 1024px)');

const readerState = {
  isBookmarked: store.isBookmarked,
  progress: store.getProgress,
  // Only chapters this book has: a history can name chapters since removed.
  readCount: () => book?.chapters.filter((c) => store.getProgress(c.id)?.done).length ?? store.readCount(),
  bookmarkCount: () => book?.chapters.filter((c) => store.isBookmarked(c.id)).length ?? store.bookmarkCount(),
  markCount: () => marks?.counts().marks ?? 0,
};

let book;
let search;
let sync;
let offline;
let marks;
let listen;
let current = { kind: null };
let pendingTerms = [];
let searchWanted = false;
let lastScrollY = 0;
let sidebarFilter = 'all';

/* ================================================================== */
/* Theme and text size                                                */
/* ================================================================== */

function effectiveTheme() {
  return document.documentElement.dataset.theme ?? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function initTheme() {
  const btn = $('#theme-btn');
  const label = () => {
    const text = effectiveTheme() === 'dark' ? '밝은 테마로 전환' : '어두운 테마로 전환';
    btn.setAttribute('aria-label', text);
    btn.title = `${text} (D)`;
  };
  // null: follow the system (a phone that turns dark at night keeps doing so).
  const apply = (choice) => {
    if (choice) document.documentElement.dataset.theme = choice;
    else delete document.documentElement.dataset.theme;
    store.setTheme(choice);
    label();
    for (const b of document.querySelectorAll('#display-menu [data-theme-choice]')) b.setAttribute('aria-pressed', String((b.dataset.themeChoice || null) === choice));
  };
  btn.addEventListener('click', () => apply(effectiveTheme() === 'dark' ? 'light' : 'dark'));
  $('#display-menu')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-theme-choice]');
    if (b) apply(b.dataset.themeChoice || null);
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', label);
  label();
  for (const b of document.querySelectorAll('#display-menu [data-theme-choice]')) b.setAttribute('aria-pressed', String((b.dataset.themeChoice || null) === store.getTheme()));
}

function applySize(size) {
  if (size === 'md') delete document.documentElement.dataset.size;
  else document.documentElement.dataset.size = size;
  for (const b of document.querySelectorAll('#display-menu [data-size]')) b.setAttribute('aria-pressed', String(b.dataset.size === size));
}

function setSize(size) {
  // The text reflows: keep the paragraph being read where it is on the screen.
  const at = readingAnchor();
  store.setSize(size);
  applySize(size);
  if (at) pin(restorePoint({ y: scrollY, at }));
  toast(`글자 크기: ${{ sm: '작게', md: '보통', lg: '크게', xl: '아주 크게' }[size]}`);
}

function stepSize(dir) {
  const i = store.SIZES.indexOf(store.getSize());
  const next = store.SIZES[Math.min(store.SIZES.length - 1, Math.max(0, i + dir))];
  if (next !== store.SIZES[i]) setSize(next);
}

function initDisplayMenu() {
  const btn = $('#display-btn');
  const menu = $('#display-menu');
  const open = (on) => {
    menu.hidden = !on;
    btn.setAttribute('aria-expanded', String(on));
    if (on) sync?.refresh();
    if (on) offline?.refresh();
    if (on) refreshMarksPanel();
    if (on) menu.querySelector('[aria-pressed="true"]')?.focus();
  };
  btn.addEventListener('click', () => open(menu.hidden));
  menu.addEventListener('click', (e) => {
    const b = e.target.closest('[data-size]');
    if (b) setSize(b.dataset.size);
    if (e.target.closest('[data-open-library]')) {
      open(false);
      openLibrary(btn); // the menu is closed: focus comes back to its button
    }
  });
  document.addEventListener('click', (e) => {
    if (!menu.hidden && !e.target.closest('.popover-anchor')) open(false);
  });
  // Tabbing out closes it, so it never covers the control that has focus.
  $('.popover-anchor').addEventListener('focusout', (e) => {
    if (!menu.hidden && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) open(false);
  });
  // On the wrapper: focus may be back on the button while the menu is open.
  $('.popover-anchor').addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.hidden) {
      open(false);
      btn.focus();
    }
  });
  applySize(store.getSize());
  const keys = menu.querySelector('[data-keys]');
  if (keys) {
    keys.checked = store.keysOn();
    keys.addEventListener('change', () => {
      store.setKeysOn(keys.checked);
      toast(keys.checked ? '한 글자 단축키를 켰습니다' : '한 글자 단축키를 껐습니다. Ctrl K 검색은 그대로입니다');
    });
  }
}

/* ================================================================== */
/* Chrome: sidebar, shortcuts, scroll                                 */
/* ================================================================== */

function initChrome() {
  $('#menu-btn').addEventListener('click', () => toggleSidebar());
  $('#scrim').addEventListener('click', () => toggleSidebar(false));
  $('#sidebar').addEventListener('click', (e) => {
    if (!e.target.closest('[data-close-sidebar]')) return;
    toggleSidebar(false);
    $('#menu-btn').focus();
  });
  $('#to-top').addEventListener('click', () => {
    scrollTo({ top: 0, behavior: smooth() });
    $('#main').focus({ preventScroll: true }); // the button hides itself at the top
  });
  desktop.addEventListener('change', resetSidebar);
  resetSidebar();

  initOutline();
  initLibrary();
  initToast();

  // On paper nothing can be clicked open: print folded sections open, then fold them back.
  let folded = [];
  addEventListener('beforeprint', () => {
    folded = [...document.querySelectorAll('#prose details:not([open])')];
    for (const d of folded) d.open = true;
  });
  addEventListener('afterprint', () => {
    for (const d of folded) d.open = false;
    folded = [];
  });

  const help = $('#help-dialog');
  help.querySelector('[data-close]').addEventListener('click', () => help.close());
  help.addEventListener('click', (e) => e.target === help && help.close());
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-help]')) help.showModal();
  });

  document.addEventListener('keydown', onKey);
  let ticking = false;
  addEventListener(
    'scroll',
    () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        ticking = false;
        onScroll();
      });
    },
    { passive: true },
  );
  addEventListener('resize', onScroll, { passive: true });
  // Hiding: count the time read until now. Showing again: the time away is not reading.
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) persistProgress({ leaving: true });
    else current.tick = Date.now();
  });
  addEventListener('pagehide', () => {
    persistProgress();
    rememberScroll();
  });
}

function smooth() {
  return reduceMotion.matches ? 'auto' : 'smooth';
}

/** What the phone drawer covers: out of the tab order while it is open (the bars exist once the book has loaded). */
const covered = () => ['#main', '.topbar', '.skip-link', '#to-top', '.listen-bar', '.mark-bar'].map((sel) => $(sel)).filter(Boolean);

function resetSidebar() {
  document.body.classList.remove('nav-open');
  $('#scrim').hidden = true;
  for (const el of covered()) el.inert = false;
  $('#menu-btn').setAttribute('aria-expanded', String(desktop.matches && !document.body.classList.contains('sidebar-collapsed')));
}

function toggleSidebar(force) {
  const body = document.body;
  if (desktop.matches) {
    const collapsed = typeof force === 'boolean' ? !force : !body.classList.contains('sidebar-collapsed');
    if (collapsed && $('#sidebar').contains(document.activeElement)) $('#menu-btn').focus();
    body.classList.toggle('sidebar-collapsed', collapsed);
    $('#menu-btn').setAttribute('aria-expanded', String(!collapsed));
    return;
  }
  const open = typeof force === 'boolean' ? force : !body.classList.contains('nav-open');
  body.classList.toggle('nav-open', open);
  $('#menu-btn').setAttribute('aria-expanded', String(open));
  $('#scrim').hidden = !open;
  for (const el of covered()) el.inert = open;
  if (open) {
    ($('#sidebar .toc-link[aria-current="page"]') ?? $('#sidebar a'))?.focus({ preventScroll: true });
    revealInSidebar();
  }
}

/** Open search now, or as soon as the book has loaded (keys work before that). */
function openSearch() {
  if (search) search.open();
  else searchWanted = true;
}

/**
 * Under 1280px there is no outline rail, and the one in the chapter header
 * scrolls away; the top bar's list button opens the outline wherever the
 * reader is, with the current section marked (spy() keeps it in step).
 */
function initOutline() {
  const dialog = $('#outline-dialog');
  if (!dialog) return; // a page saved offline by an older version of the site
  const holder = dialog.querySelector('[data-outline]');
  $('#outline-btn').addEventListener('click', () => {
    const tree = document.querySelector('.toc-inline .toc-tree, .page-toc .toc-tree');
    if (!tree) return;
    holder.replaceChildren(tree.cloneNode(true));
    const list = marks?.chapterList();
    if (list) holder.insertAdjacentHTML('beforeend', String(list));
    dialog.showModal();
    const here = holder.querySelector('a[aria-current]') ?? holder.querySelector('a');
    here?.scrollIntoView({ block: 'center' });
    here?.focus();
  });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  // The rail's "이 장의 밑줄" opens this dialog at the chapter's marks.
  view.addEventListener('click', (e) => {
    if (!e.target.closest('[data-rail-marks]')) return;
    $('#outline-btn').click();
    dialog.querySelector('.mark-list')?.scrollIntoView({ block: 'start' });
    dialog.querySelector('.mark-list a')?.focus();
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog || e.target.closest('a')) dialog.close();
    const lost = e.target.closest('[data-remove-mark]');
    if (lost) {
      marks.removeLost(lost.dataset.removeMark);
      lost.closest('li').remove();
      toast('밑줄을 지웠습니다');
    }
  });
}

/**
 * 내 서재: what this browser keeps for the reader (marks and notes, moving the
 * history to another device, the whole book offline, the EPUB), in one place.
 */
let libraryReturn = null;
function initLibrary() {
  const dialog = $('#library-dialog');
  if (!dialog) return; // a page saved offline by an older version of the site
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
    const all = e.target.closest('[data-marks="open"]');
    if (all) marks?.openAll({ returnTo: all });
  });
  dialog.addEventListener('close', () => {
    // Closed by a link to a mark, focus is already at the passage.
    if (libraryReturn?.isConnected && !document.activeElement?.closest('#prose')) libraryReturn.focus({ preventScroll: true });
  });
}

function openLibrary(returnTo = document.activeElement) {
  const dialog = $('#library-dialog');
  if (!dialog) return;
  libraryReturn = returnTo;
  sync?.refresh();
  offline?.refresh();
  refreshMarksPanel();
  dialog.showModal();
}

/** The outline rail's line about this chapter's marks (wide screens, where the outline button is hidden). */
function railMarks() {
  const b = view.querySelector('[data-rail-marks]');
  if (!b || current.kind !== 'chapter') return;
  const list = store.getMarks(current.ch.id);
  const notes = list.filter((m) => m.note).length;
  b.hidden = !list.length;
  b.textContent = list.length ? `이 장의 밑줄 ${list.length}개${notes ? ` · 메모 ${notes}개` : ''}` : '';
}

/** The library's line about marks. */
function refreshMarksPanel() {
  const c = marks?.counts() ?? { marks: 0, notes: 0 };
  const text = c.marks ? `밑줄 ${c.marks}개${c.notes ? ` · 메모 ${c.notes}개` : ''}` : '본문에서 문장을 고르면 밑줄을 긋고 메모를 남길 수 있습니다.';
  const summary = $('[data-marks-summary]');
  if (summary) summary.textContent = text;
  const open = $('[data-marks="open"]');
  if (open) open.disabled = !c.marks;
}

function onKey(e) {
  if (e.isComposing || e.defaultPrevented) return;
  const typing = e.target.closest?.('input:not([type="checkbox"], [type="radio"], [type="button"], [type="submit"], [type="reset"]), textarea, select, [contenteditable="true"]');

  if ((e.metaKey || e.ctrlKey) && e.code === 'KeyK') {
    e.preventDefault();
    openSearch();
    return;
  }
  if (e.key === 'Escape' && document.body.classList.contains('nav-open')) {
    toggleSidebar(false);
    $('#menu-btn').focus();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
  if (document.querySelector('dialog[open]')) return;
  if (!store.keysOn()) return; // turned off in the settings menu

  const ch = current.kind === 'chapter' ? current.ch : null;
  const go = (target) => target && navigate(chapterHref(target.id));
  const actions = {
    Slash: () => (e.shiftKey ? $('#help-dialog').showModal() : openSearch()),
    KeyJ: () => ch && jumpSection(1),
    KeyK: () => ch && jumpSection(-1),
    BracketRight: () => ch && go(book.next(ch)),
    BracketLeft: () => ch && go(book.prev(ch)),
    Equal: () => stepSize(1),
    NumpadAdd: () => stepSize(1),
    Minus: () => stepSize(-1),
    NumpadSubtract: () => stepSize(-1),
    KeyT: () => toggleSidebar(),
    KeyD: () => $('#theme-btn').click(),
    KeyB: () => ch && $('[data-action="bookmark"]')?.click(),
    KeyL: () => ch && listen?.toggle(),
  };
  const act = actions[e.code];
  if (act) {
    e.preventDefault();
    act();
  }
}

// The section J or K last went to, and when. While the page still scrolls
// there (up to 1.5 s after a few quick presses), the next press goes on from
// it, not from what is passing by. Scrolling in any other way forgets it.
let jump = null;
for (const e of ['wheel', 'touchstart', 'mousedown']) addEventListener(e, () => (jump = null), { passive: true });
addEventListener('keydown', (e) => ['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' ', 'Enter'].includes(e.key) && (jump = null));

function jumpSection(dir) {
  const hs = [...document.querySelectorAll('#prose h2[id]')];
  const y = topOffset() + 4;
  // A heading scrolled to sits at y, give or take a fraction of a pixel.
  let i = hs.findIndex((h) => h.getBoundingClientRect().top > y + 2);
  if (i === -1) i = hs.length;
  const going = jump && Date.now() - jump.t < 2000 ? hs.indexOf(jump.el) : -1; // -1 too in another chapter
  if (going !== -1) i = going + 1;
  const target = dir > 0 ? hs[i] : hs[Math.max(0, i - 2)];
  if (!target) return;
  jump = { el: target, t: Date.now() };
  target.scrollIntoView({ behavior: smooth(), block: 'start' });
  focusHere(target);
}

/** Move focus to something that was scrolled to, so Tab and a screen reader go on from there. */
function focusHere(el) {
  if (!el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

/**
 * Scroll to an element (or a y offset) and keep it there while late layout
 * settles (web fonts, KaTeX, images), until the reader scrolls on their own.
 */
let unpin = null;
function pin(target, block = 'start') {
  unpin?.();
  if (target == null) return;
  const go = () => {
    if (typeof target === 'number') scrollTo(0, target);
    else if (target.el) target.el.isConnected && scrollTo(0, target.el.getBoundingClientRect().top + scrollY - target.d);
    else if (target.isConnected) target.scrollIntoView({ block });
  };
  go();
  let moved = false;
  const stop = () => (moved = true);
  const events = ['wheel', 'touchstart', 'keydown', 'mousedown'];
  for (const e of events) addEventListener(e, stop, { passive: true });
  const ro = new ResizeObserver(() => !moved && go());
  ro.observe(view);
  const timer = setTimeout(() => unpin?.(), 3000);
  unpin = () => {
    ro.disconnect();
    clearTimeout(timer);
    for (const e of events) removeEventListener(e, stop);
    unpin = null;
  };
}

function topOffset() {
  return parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) + 16 || 72;
}

/**
 * A short message at the bottom. With `action` ({ label, run }), it carries a
 * button (되돌리기, 취소) and stays longer, long enough to press it: the time
 * stops while the pointer or focus is on it, Ctrl+Z (Cmd+Z) presses it, and a
 * hidden message takes its button with it so nothing invisible stays in the
 * tab order.
 *
 * `takeFocus` is for a message about something the reader just removed: if
 * focus went with it, the button gets it. Never for a message that comes on
 * its own (완독 while scrolling): the next Space would press the button.
 */
function toast(msg, { action, returnTo, takeFocus = false } = {}) {
  const el = toastEl;
  const moved = placeToast();
  cancelAnimationFrame(toast.frame);
  el.replaceChildren();
  // A live region that was just moved announces only what changes in it afterwards.
  if (moved) toast.frame = requestAnimationFrame(() => el.prepend(msg));
  else el.append(msg);
  el.classList.toggle('has-action', Boolean(action));
  toast.action = null;
  toast.returnTo = returnTo;
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'toast-action';
    b.textContent = action.label;
    b.setAttribute('aria-keyshortcuts', 'Control+Z Meta+Z');
    b.title = `${action.label} (Ctrl+Z)`;
    toast.action = () => {
      hideToast();
      action.run();
    };
    b.addEventListener('click', toast.action);
    el.append(' ', b);
    // Focus fell to the page itself (the thing it was on is gone): give it the button.
    const was = document.activeElement;
    if (takeFocus && (!was || was === document.body || was.closest('[hidden], [inert]') || (was.checkVisibility && !was.checkVisibility()))) b.focus({ preventScroll: true });
  }
  el.classList.add('is-visible');
  toast.ms = action ? 8000 : Math.min(6000, Math.max(2000, String(msg).length * 70));
  armToast();
}

/**
 * Put the toast where it can be read: in the topmost open dialog (all behind a
 * modal one is blurred and inert), or else on the page. Says whether it moved.
 */
function placeToast() {
  const host = [...document.querySelectorAll('dialog[open]')].at(-1) ?? document.body;
  if (toastEl.parentElement === host) return false;
  host.append(toastEl);
  return true;
}

function armToast() {
  clearTimeout(toast.t);
  if (toastEl.matches(':hover, :focus-within')) return;
  toast.t = setTimeout(hideToast, toast.ms);
}

function hideToast() {
  clearTimeout(toast.t);
  const el = toastEl;
  const had = el.contains(document.activeElement);
  el.classList.remove('is-visible');
  el.querySelector('.toast-action')?.remove();
  toast.action = null;
  if (!had) return;
  const back = toast.returnTo?.isConnected ? toast.returnTo : el.closest('dialog') ?? $('#main');
  if (back && !back.hasAttribute('tabindex') && !back.matches('a, button, input, textarea, select')) back.tabIndex = -1;
  back?.focus({ preventScroll: true });
}

function initToast() {
  const el = toastEl;
  // Out of a closing dialog, before one that removes itself takes the toast along (close does not bubble: capture).
  document.addEventListener('close', placeToast, true);
  el.addEventListener('pointerleave', armToast);
  el.addEventListener('focusout', () => setTimeout(armToast));
  el.addEventListener('pointerenter', () => clearTimeout(toast.t));
  el.addEventListener('focusin', () => clearTimeout(toast.t));
  document.addEventListener('keydown', (e) => {
    if (!toast.action || e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
    // Undo inside a text field is the field's own.
    if (e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    e.preventDefault();
    toast.action();
  });
}

/* ================================================================== */
/* Sidebar                                                            */
/* ================================================================== */

function renderSidebar() {
  const nav = $('#book-toc');
  const currentId = current.kind === 'chapter' ? current.ch.id : null;
  mount(nav, sidebarView(book, { state: readerState, filter: sidebarFilter, currentId }));
  // Off screen (the closed drawer on phones), there is nothing to scroll into view.
  if (desktop.matches || document.body.classList.contains('nav-open')) revealInSidebar();
}

function initSidebar() {
  const nav = $('#book-toc');
  nav.addEventListener('click', (e) => {
    const f = e.target.closest('[data-filter]');
    if (f) {
      sidebarFilter = f.dataset.filter;
      renderSidebar();
      // Drawn again: focus goes to the same button, now pressed.
      nav.querySelector(`[data-filter="${sidebarFilter}"]`)?.focus({ preventScroll: true });
    } else if (e.target.closest('a') && !desktop.matches) {
      toggleSidebar(false);
    }
  });
}

function markSidebar() {
  const id = current.kind === 'chapter' ? current.ch.id : null;
  for (const a of document.querySelectorAll('#book-toc .toc-link')) {
    if (a.dataset.id === id) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  revealInSidebar();
}

function revealInSidebar() {
  const sb = $('#sidebar');
  const a = sb.querySelector('.toc-link[aria-current="page"]');
  if (!a) return;
  if (a.offsetTop < sb.scrollTop + 80 || a.offsetTop > sb.scrollTop + sb.clientHeight - 80) {
    sb.scrollTop = Math.max(0, a.offsetTop - sb.clientHeight / 3);
  }
}

/* ================================================================== */
/* Router                                                             */
/* ================================================================== */

/** What a URL points at, or 'external' for anything the reader doesn't own. */
/** decodeURIComponent that keeps a malformed escape (a cut-off link) as it is. */
function decode(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function parse(url) {
  const base = getBase();
  const path = decode(url.pathname);
  if (!path.startsWith(base)) return { kind: 'external' };
  const rest = path.slice(base.length).replace(/(^|\/)index\.html$/, '').replace(/\/$/, '');
  // A text fragment (#:~:text=...) is the browser's to follow, not a section id.
  const hash = url.hash.startsWith('#:~:') ? '' : decode(url.hash.slice(1));

  if (rest === '' || rest === 'app.html') {
    if (!hash) return { kind: 'home' };
    const [head, ...tail] = hash.replace(/^\//, '').split('/');
    const legacy = book.chapter(head);
    if (legacy) return { kind: 'redirect', to: chapterHref(legacy.id, tail.join('/')) };
    const part = book.part(head);
    if (part) return part.id === head ? { kind: 'home', part } : { kind: 'redirect', to: partHref(part.id) };
    return { kind: 'home' };
  }
  // Old /chNN/<section> links: online templates/404.html redirects them, offline only we can.
  const old = /^(ch\d{2})\/(.+?)$/.exec(rest);
  if (old && book.chapter(old[1])) return { kind: 'redirect', to: chapterHref(old[1], old[2]) };
  if (rest.includes('/')) return { kind: 'external' };
  const ch = book.chapter(rest);
  if (ch) return { kind: 'chapter', ch, anchor: hash };
  return /^[a-z0-9-]+$/.test(rest) ? { kind: 'missing', id: rest } : { kind: 'external' };
}

/**
 * Where a chapter is read, as its first block on screen and that block's
 * distance from the top. Long chapters lay out far-off blocks only as they
 * come near (content-visibility), so a plain scroll offset would land
 * elsewhere when the chapter is drawn again; a block does not move.
 */
/** A short fingerprint of a block, to tell whether a remembered block is still the same one. */
const blockKey = (el) => `${el.tagName}:${el.textContent.trim().slice(0, 24)}`;

function readingAnchor() {
  const prose = current.kind === 'chapter' ? $('#prose') : null;
  if (!prose || !prose.children.length) return null;
  const top = topOffset();
  const kids = prose.children;
  let lo = 0;
  let hi = kids.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (kids[mid].getBoundingClientRect().bottom <= top) lo = mid + 1;
    else hi = mid;
  }
  return lo < kids.length ? { i: lo, d: Math.round(kids[lo].getBoundingClientRect().top), k: blockKey(kids[lo]) } : null;
}

function rememberScroll() {
  history.replaceState({ ...(history.state ?? {}), y: scrollY, at: readingAnchor() }, '');
}

/** What to pin to restore a history entry: the remembered block, or else the offset. */
function restorePoint({ y, at }) {
  const el = at && Number.isInteger(at.i) ? $('#prose')?.children[at.i] : null;
  // The chapter may have changed since (an update deployed mid-visit): then the offset.
  return el && (!at.k || at.k === blockKey(el)) ? { el, d: Number(at.d) || 0 } : y;
}

function navigate(href, { terms = [], replace = false } = {}) {
  if (!replace) rememberScroll();
  pendingTerms = terms;
  history[replace ? 'replaceState' : 'pushState']({}, '', href);
  route();
}

function interceptLinks() {
  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target.closest('a[href]');
    if (!a || a.classList.contains('skip-link') || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    const url = new URL(a.href, location.href);
    if (url.origin !== location.origin) return;
    const r = parse(url);
    if (r.kind === 'external' || r.kind === 'missing') return;
    e.preventDefault();
    if (a.classList.contains('anchor')) copySectionLink(url.href);
    if (url.href === location.href && r.kind === 'chapter' && r.anchor) {
      scrollToAnchor(r.anchor, true);
      return;
    }
    navigate(url.href);
  });
}

/** A heading's # link also copies the section's address, for sharing a passage. */
function copySectionLink(href) {
  navigator.clipboard?.writeText(href).then(
    () => toast('이 섹션 링크를 복사했습니다'),
    () => {},
  );
}

async function route({ initial = false, pop = false } = {}) {
  unpin?.();
  const next = parse(location);
  if (next.kind === 'redirect') {
    history.replaceState(history.state, '', next.to);
    return route({ initial, pop });
  }
  if (next.kind === 'external') {
    // Only reachable on first load (e.g. the offline shell at an odd path); never reload in a loop.
    if (initial) showMissing(decode(location.pathname));
    else location.reload();
    return;
  }

  // A scroll position still waiting to be saved belongs to the page being left.
  clearTimeout(onScroll.remember);
  onScroll.remember = 0;
  persistProgress();
  if (!desktop.matches) toggleSidebar(false);
  // Back, Forward and reload return to where this entry was read.
  const nav = initial ? performance.getEntriesByType?.('navigation')?.[0]?.type : null;
  const restoring = pop || nav === 'reload' || nav === 'back_forward';
  const y = restoring ? history.state?.y : undefined;
  const at = restoring ? history.state?.at : undefined;
  const terms = pendingTerms;
  pendingTerms = [];

  if (!initial && next.kind === 'chapter' && current.kind === 'chapter' && current.ch === next.ch) {
    if (y != null) pin(restorePoint({ y, at }));
    else scrollToAnchor(next.anchor, true, terms);
    return;
  }
  if (!initial && next.kind === 'home' && current.kind === 'home') {
    if (next.part) {
      document.getElementById(next.part.id)?.scrollIntoView({ block: 'start', behavior: smooth() });
      document.getElementById(`${next.part.id}-title`)?.focus({ preventScroll: true });
    }
    else pin(y ?? 0);
    return;
  }

  const hydrate = initial && view.dataset.prerendered === (next.kind === 'chapter' ? next.ch.id : next.kind);
  view.dataset.prerendered = '';
  if (next.kind === 'chapter') await showChapter(next.ch, { anchor: next.anchor, terms, y, at, hydrate });
  else if (next.kind === 'home') showHome({ part: next.part, y, hydrate });
  else showMissing(next.id);
}

/* ================================================================== */
/* Home                                                               */
/* ================================================================== */

function showHome({ part, y, hydrate }) {
  renderToken++; // a chapter still loading must not land on top of this page
  current = { kind: 'home' };
  marks?.hide();
  listen?.stop();
  document.title = '연구 많이 된다 · 대학원생 연구 가이드';
  document.body.dataset.view = 'home';

  // Resume what was being read: the latest unfinished chapter, else the one after the last finished.
  let resume = inProgress(book, readerState)[0]?.c ?? null;
  if (!resume && store.lastChapter()) {
    resume = book.chapter(store.lastChapter());
    while (resume && store.getProgress(resume.id)?.done) resume = book.next(resume);
  }

  mount(view, homeView(book, { state: readerState, resume }));
  view.querySelector('[data-action="search"]').addEventListener('click', openSearch);
  view.querySelector('[data-action="library"]')?.addEventListener('click', (e) => openLibrary(e.currentTarget));
  // "나는 지금 ..." chips: to that reading path.
  view.querySelector('.persona')?.addEventListener('click', (e) => {
    const chip = e.target.closest('[data-path]');
    const card = chip && document.getElementById(`path-${chip.dataset.path}`);
    if (!card) return;
    card.scrollIntoView({ block: 'start', behavior: smooth() });
    card.focus({ preventScroll: true });
  });
  markSidebar();

  if (part) pin(document.getElementById(part.id));
  else if (y != null) pin(y);
  else if (!hydrate) scrollTo(0, 0);
  // In-app arrival: move focus to what is now on screen, as for a chapter.
  if (!hydrate) (part ? document.getElementById(`${part.id}-title`) : $('.hero-title'))?.focus({ preventScroll: true });
  onScroll();
}

function showMissing(id) {
  renderToken++;
  current = { kind: 'missing' };
  document.body.dataset.view = 'missing';
  document.title = '찾을 수 없음 · 연구 많이 된다';
  mount(view, missingView(id));
  view.querySelector('[data-action="search"]').addEventListener('click', openSearch);
  markSidebar();
  scrollTo(0, 0);
  view.querySelector('h1')?.focus({ preventScroll: true });
}

/* ================================================================== */
/* Chapter                                                            */
/* ================================================================== */

let renderToken = 0;

async function showChapter(ch, { anchor = '', terms = [], y, at, hydrate = false }) {
  const token = ++renderToken;
  current = { kind: 'chapter', ch, headings: [], saved: 0 };
  marks?.hide();
  listen?.stop();
  leftText = '';
  document.body.dataset.view = 'chapter';
  document.title = `${ch.title} · 연구 많이 된다`;
  markSidebar();

  const prose = hydrate ? $('#prose') : null;
  if (prose) {
    // The page arrived prerendered: keep its prose, refresh the header with reader state.
    // It loaded, so a later offline visit to this chapter may reload to it again.
    try {
      sessionStorage.removeItem(`tm:reload:${ch.id}`);
    } catch {}
    if (!ch.toc.length) ch.toc = tocFromDom(prose);
    refreshChapterHead(ch);
  } else {
    mount(view, chapterView(book, ch, { state: readerState }));
    if (y == null) scrollTo(0, 0);
    let md;
    let renderMarkdown;
    try {
      // The markdown and the renderer (parser + sanitizer) download in parallel.
      [md, { renderMarkdown }] = await Promise.all([fetchChapter(ch), import('./render.js')]);
    } catch {
      if (token !== renderToken) return;
      // Offline, a chapter first opened as a page is cached as that page, not as
      // markdown: load the page (the address already points at it).
      if (await cachedPage(ch)) {
        // Load the saved page by its own address (this one may lack the
        // trailing slash), and reload at most once, so this can never loop.
        const want = chapterHref(ch.id);
        if (location.pathname !== want) {
          location.replace(want + location.hash);
          return;
        }
        if (once(`reload:${ch.id}`, 15000)) {
          location.reload();
          return;
        }
      }
      const why = navigator.onLine ? '네트워크 상태를 확인한 뒤 다시 시도해 주세요.' : '오프라인에서는 한 번 열어 본 장만 읽을 수 있습니다. 설정에서 책 전체를 저장해 두면 모든 장을 읽을 수 있습니다.';
      $('#prose').removeAttribute('aria-busy');
      mount($('#prose'), html`<div class="state-message"><h2>이 장을 불러오지 못했습니다</h2><p>${why}</p><p><button class="btn btn-ghost" type="button" data-retry>다시 시도</button></p></div>`);
      $('[data-retry]').addEventListener('click', () => showChapter(ch, { anchor, terms }));
      return;
    }
    if (token !== renderToken) return;

    const { html: body, lead: rawLead, headings } = renderMarkdown(md, { titles: book.titles, current: ch.id });
    const lead = rawLead && rawLead !== ch.title ? rawLead : '';
    const ids = (list) => list.map((h) => h.id).join('\n');
    if (lead !== ch.lead || ids(headings) !== ids(ch.toc)) {
      // index.json is stale (e.g. right after an edit in /admin): trust the chapter itself.
      ch.lead = lead;
      ch.toc = headings;
      mount(view, chapterView(book, ch, { state: readerState }));
    }
    const el = $('#prose');
    el.innerHTML = body;
    el.removeAttribute('aria-busy');
  }

  const el = $('#prose');
  const mathDone = enhance(el, ch.id);
  marks?.paint();
  // Math rendered in the browser changes the words marks are found by: draw them again.
  mathDone?.then(() => token === renderToken && marks?.refresh());
  current.headings = [...el.querySelectorAll('h2[id], h3[id]')];
  wireChapter(ch);

  let target = null;
  if (y != null) pin(restorePoint({ y, at }));
  else if (anchor || terms.length) target = scrollToAnchor(anchor, false, terms, { focus: !hydrate });
  else showResume(ch);

  // In-app arrival: focus the section asked for, or else the chapter title.
  if (!hydrate && !target) $('.chapter-title').focus({ preventScroll: true });
  onScroll();
}

/**
 * True the first time it is asked about `key` in this tab, or, given `within`
 * (ms), the first time since that long ago: enough to stop a reload loop while
 * a later visit to the same chapter may still reload once.
 */
function once(key, within = Infinity) {
  try {
    const at = Number(sessionStorage.getItem(`tm:${key}`)) || 0;
    if (at && Date.now() - at < within) return false;
    sessionStorage.setItem(`tm:${key}`, String(Date.now()));
    return true;
  } catch {
    return false;
  }
}

/** Whether the service worker holds this chapter's prerendered page. */
async function cachedPage(ch) {
  try {
    return Boolean(await caches.match(new URL(chapterHref(ch.id), location.origin).href, { ignoreSearch: true }));
  } catch {
    return false;
  }
}

/** A chapter's outline read from its rendered headings (when toc.json is not loaded). */
function tocFromDom(prose) {
  return [...prose.querySelectorAll('h2[id], h3[id]')].map((h) => ({ depth: Number(h.tagName[1]), text: h.textContent.trim(), id: h.id }));
}

function refreshChapterHead(ch) {
  $('.chapter-head').outerHTML = String(chapterHead(book, ch, { state: readerState }));
}

/** After importing history from another device, redraw everything that shows it. */
function refreshReaderState() {
  renderSidebar();
  refreshMarksPanel();
  if (current.kind === 'home') showHome({ hydrate: true });
  else if (current.kind === 'chapter') {
    refreshChapterHead(current.ch);
    wireChapter(current.ch);
    showResume(current.ch);
    refreshChecks($('#prose'), current.ch.id);
    marks?.paint();
  }
}

/** Another tab changed the history: redraw what shows it, without moving the reader. */
function onOtherTab() {
  renderSidebar();
  if (current.kind === 'home') showHome({ hydrate: true, y: scrollY });
  else if (current.kind === 'chapter') {
    const bm = view.querySelector('[data-action="bookmark"]');
    const on = store.isBookmarked(current.ch.id);
    bm?.classList.toggle('is-on', on);
    bm?.setAttribute('aria-pressed', String(on));
    refreshChecks($('#prose'), current.ch.id);
    // Progress is saved often: draw the finish box again only when it says something else.
    const shown = view.querySelector('[data-done]')?.dataset.done === 'false';
    if (shown !== Boolean(store.getProgress(current.ch.id)?.done)) showFinish(current.ch);
  }
}

function wireChapter(ch) {
  const bm = view.querySelector('[data-action="bookmark"]');
  bm.addEventListener('click', () => {
    const on = store.toggleBookmark(ch.id);
    bm.classList.toggle('is-on', on);
    bm.setAttribute('aria-pressed', String(on));
    toast(on ? '북마크에 추가했습니다' : '북마크에서 뺐습니다');
    renderSidebar();
  });
  view.querySelector('[data-action="copy-link"]').addEventListener('click', async () => {
    const url = new URL(chapterHref(ch.id), location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      toast('링크를 복사했습니다');
    } catch {
      prompt('이 링크를 복사하세요', url); // a toast would vanish before it could be copied
    }
  });
  view.querySelector('[data-action="print"]').addEventListener('click', () => print());
  current.tick = Date.now();
  showFinish(ch);
  const ear = view.querySelector('[data-action="listen"]');
  if (listen && ear) {
    ear.hidden = false;
    ear.setAttribute('aria-pressed', String(listen.isOn()));
    ear.classList.toggle('is-on', listen.isOn());
    ear.addEventListener('click', () => listen.toggle());
  }
  view.querySelector('.toc-inline')?.addEventListener('click', (e) => {
    if (e.target.closest('a')) e.currentTarget.open = false;
  });
}

/**
 * Scroll to a section (and highlight search terms in it). With `focus`, the
 * keyboard follows: the heading or highlight gets focus, so the next Tab
 * continues from there instead of from the link that led here.
 * Returns the element scrolled to.
 */
function scrollToAnchor(anchor, animate, terms = [], { focus = true } = {}) {
  const prose = $('#prose');
  if (!prose) return null;
  clearHighlights(prose);
  // Older links named chapters "ch08" in heading ids; the page now says "8장".
  const legacy = anchor && /ch\d{2}/.test(anchor) ? anchor.replace(/ch(\d{2})/g, (_, n) => `${Number(n)}장`) : '';
  const heading = anchor ? prose.querySelector(`#${CSS.escape(anchor)}`) ?? (legacy ? prose.querySelector(`#${CSS.escape(legacy)}`) : null) : null;
  let target = heading;
  if (terms.length) {
    // Search terms first, then marks over them: a term may run across a mark's edge.
    marks?.clear();
    target = highlightTerms(prose, heading, terms) ?? heading;
    marks?.refresh();
  }
  if (!target && anchor) {
    // Not a section but something else on the page (the skip link's #main): the browser's to handle.
    const other = document.getElementById(anchor);
    if (other) {
      other.focus?.({ preventScroll: true });
      return other;
    }
  }
  if (!target) {
    if (anchor) toast(anchor.startsWith('mark-') ? '본문이 고쳐져 이 밑줄의 자리를 찾지 못했습니다' : '해당 섹션을 찾지 못해 장의 처음으로 이동했습니다');
    scrollTo({ top: 0 });
    return null;
  }
  // A section, search hit or mark inside a closed tab or <details>: open it first.
  reveal(target);
  const isMark = target.matches('mark.reader-mark');
  if (isMark) flash(target);
  const block = target === heading && !isMark ? 'start' : 'center';
  if (animate) target.scrollIntoView({ block, behavior: smooth() });
  else pin(target, block);
  if (focus) focusHere(target);
  return target;
}

function showResume(ch) {
  const pr = store.getProgress(ch.id);
  const box = $('#resume');
  if (!box || !pr || pr.done || pr.p < 0.04 || !pr.at) return;
  const h = $('#prose').querySelector(`#${CSS.escape(pr.at)}`);
  if (!h) return;
  const label = ch.toc.find((t) => t.id === pr.at)?.text ?? h.textContent;
  mount(
    box,
    html`<span>지난번 <strong>${label}</strong>까지 읽었습니다 (${Math.round(pr.p * 100)}%)</span>
    <span class="resume-actions">
      <button type="button" class="btn btn-small btn-primary" data-go>이어 읽기</button>
      <button type="button" class="icon-btn" data-dismiss aria-label="닫기">${icon('x')}</button>
    </span>`,
  );
  box.hidden = false;
  box.querySelector('[data-go]').addEventListener('click', () => {
    box.hidden = true;
    pin(h);
    focusHere(h);
  });
  box.querySelector('[data-dismiss]').addEventListener('click', () => {
    box.hidden = true;
    $('.chapter-title')?.focus({ preventScroll: true });
  });
}

/* ---------- scroll-driven state ---------- */

function chapterFraction() {
  const prose = $('#prose');
  if (!prose) return 0;
  const r = prose.getBoundingClientRect();
  return Math.min(1, Math.max(0, (innerHeight - r.top) / Math.max(1, r.height)));
}

function updateProgressBar() {
  let f;
  if (current.kind === 'chapter') f = chapterFraction();
  else {
    const max = document.documentElement.scrollHeight - innerHeight;
    f = max > 0 ? scrollY / max : 0;
  }
  $('#progress span').style.transform = `scaleX(${f})`;
}

function currentHeading() {
  const hs = current.headings;
  if (!hs?.length) return null;
  // A section counts as "current" once its heading crosses the upper quarter of the viewport.
  const y = Math.max(topOffset() + 8, innerHeight * 0.25);
  let lo = 0;
  let hi = hs.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (hs[mid].getBoundingClientRect().top <= y) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found >= 0 ? hs[found] : null;
}

let activeId = null;

function spy() {
  const h = currentHeading();
  const id = h?.id ?? null;
  if (id === activeId) return;
  activeId = id;
  const parentId = h?.tagName === 'H3' ? findParentH2(h)?.id : id;
  for (const toc of document.querySelectorAll('.toc-tree')) {
    for (const a of toc.querySelectorAll('a[aria-current]')) a.removeAttribute('aria-current');
    for (const li of toc.querySelectorAll(':scope > li.is-open')) li.classList.remove('is-open');
    if (!id) continue;
    toc.querySelector(`a[data-id="${CSS.escape(id)}"]`)?.setAttribute('aria-current', 'location');
    toc.querySelector(`:scope > li[data-id="${CSS.escape(parentId ?? '')}"]`)?.classList.add('is-open');
  }
  const rail = $('.page-toc');
  const a = rail?.querySelector('a[aria-current]');
  if (a && (a.offsetTop < rail.scrollTop + 40 || a.offsetTop > rail.scrollTop + rail.clientHeight - 60)) {
    rail.scrollTop = Math.max(0, a.offsetTop - rail.clientHeight / 3);
  }
}

function findParentH2(h3) {
  const i = current.headings.indexOf(h3);
  for (let j = i; j >= 0; j--) if (current.headings[j].tagName === 'H2') return current.headings[j];
  return null;
}

let leftText = '';
function updateReadingLeft() {
  const f = chapterFraction();
  const mins = current.ch.minutes;
  const text = !mins ? '' : f > 0.985 ? '다 읽었습니다' : `남은 시간 약 ${Math.max(1, Math.round(mins * (1 - f)))}분 · ${Math.round(f * 100)}%`;
  if (text === leftText) return;
  leftText = text;
  for (const el of document.querySelectorAll('[data-reading-left]')) el.textContent = text;
}

function onScroll() {
  updateProgressBar();
  document.body.classList.toggle('is-scrolled', scrollY > 8);
  // "Back to top" appears only while scrolling up, so it does not sit on the text as one reads down.
  $('#to-top').classList.toggle('is-visible', scrollY > 1600 && scrollY < lastScrollY);
  lastScrollY = scrollY;
  // Remember where this page is scrolled, so Forward (not only Back) returns here.
  // Throttled, not debounced: Back right after scrolling keeps where this page was.
  onScroll.remember ||= setTimeout(() => {
    onScroll.remember = 0;
    rememberScroll();
  }, 120);
  if (current.kind !== 'chapter' || !current.headings.length) return;
  spy();
  updateReadingLeft();
  if (Date.now() - current.saved > 1500) persistProgress();
  // And once more after the scrolling stops, so a jump to the end counts as read.
  clearTimeout(onScroll.save);
  onScroll.save = setTimeout(persistProgress, 400);
}

/** Seconds of reading before reaching the end counts as having read a chapter: a quarter of it, at most 5 minutes. */
const secondsToRead = (ch) => Math.min(300, Math.round((ch.minutes || 10) * 60 * 0.25));

function persistProgress({ leaving = false } = {}) {
  if (current.kind !== 'chapter' || !current.headings?.length) return;
  const now = Date.now();
  // Time on the page since the last save, while it is shown (a gap of over a minute is not reading).
  const read = document.hidden && !leaving ? 0 : Math.min(60, (now - (current.tick ?? now)) / 1000);
  current.tick = now;
  current.saved = now;
  const f = chapterFraction();
  if (f < 0.02 || scrollY < innerHeight / 2) return; // opening a chapter is not reading it
  const ch = current.ch;
  const before = store.getProgress(ch.id);
  const after = store.saveProgress(ch.id, { p: f, at: currentHeading()?.id, read, needs: secondsToRead(ch) });
  // Rebuilding the sidebar forces a layout of the whole page: not inside a scroll frame.
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 200));
  if (after.done && !before?.done) {
    idle(renderSidebar);
    showFinish(ch);
    toast(`“${ch.title}” 완독`, { action: { label: '취소', run: () => setDone(ch, false) } });
  } else if (!before) {
    idle(renderSidebar);
  }
}

/** The reader sets or takes back "read" (the chapter's end, or 취소 on the toast). */
function setDone(ch, done) {
  store.markDone(ch.id, done);
  renderSidebar();
  showFinish(ch);
  toast(done ? `“${ch.title}”을 다 읽은 장으로 표시했습니다` : '완독 표시를 지웠습니다');
}

/** The chapter's end: mark it read, or take that back. */
function showFinish(ch) {
  const box = view.querySelector('[data-finish]');
  if (!box || current.kind !== 'chapter' || current.ch !== ch) return;
  const done = store.getProgress(ch.id)?.done;
  mount(
    box,
    done
      ? html`<p>${icon('check')} 다 읽은 장입니다.</p><button type="button" class="btn btn-ghost btn-small" data-done="false">완독 표시 지우기</button>`
      : html`<p>끝까지 읽었다면 표시해 두세요. 목차와 홈의 읽은 장에 셉니다.</p><button type="button" class="btn btn-ghost btn-small" data-done="true">${icon('check')} 다 읽음으로 표시</button>`,
  );
  box.hidden = false;
  box.querySelector('[data-done]').addEventListener('click', (e) => {
    setDone(ch, e.currentTarget.dataset.done === 'true');
    box.querySelector('[data-done]')?.focus();
  });
}

/* ================================================================== */
/* Boot                                                               */
/* ================================================================== */

async function boot() {
  initTheme();
  initDisplayMenu();
  initChrome();
  initSidebar();
  $('#search-btn').addEventListener('click', openSearch);

  try {
    book = await loadBook();
  } catch (err) {
    if (!view.dataset.prerendered) {
      mount(view, html`<div class="state-message"><h1>목차를 불러오지 못했습니다</h1><p>네트워크 상태를 확인한 뒤 새로고침해 주세요.</p><p class="muted">${String(err.message ?? err)}</p></div>`);
    }
    throw err;
  }

  search = initSearch(book, { onOpenResult: (href, terms) => navigate(href, { terms }) });
  // The installed app's "검색" shortcut opens ./#search.
  if (location.hash === '#search') {
    history.replaceState(history.state, '', location.pathname + location.search);
    searchWanted = true;
  }
  if (searchWanted) search.open();
  // Moving the history and saving the book offline load when first needed (the library, an
  // #import= link), not on every page.
  let syncReal = null;
  const loadSync = async () => (syncReal ??= (await import('./sync.js')).initSync({ root: ROOT, toast, onImported: refreshReaderState, isKnown: (id) => Boolean(book.chapter(id)) }));
  sync = {
    refresh: () => loadSync().then((s) => s.refresh()).catch(() => {}),
    takeFromUrl: async () => (location.hash.startsWith('#import=') ? (await loadSync()).takeFromUrl() : false),
  };
  // Reading in another tab: keep the sidebar, home numbers and bookmark button in step.
  store.onExternalChange(onOtherTab);
  let offlineReal = null;
  offline = {
    refresh: () =>
      import('./offline.js')
        .then(({ initOffline }) => (offlineReal ??= initOffline({ book, toast })).refresh())
        .catch(() => {}),
  };
  listen = initListen({
    toast,
    getProse: () => (current.kind === 'chapter' ? $('#prose') : null),
    getTitle: () => (current.kind === 'chapter' ? current.ch.title : ''),
    onState: (on) => {
      const b = view.querySelector('[data-action="listen"]');
      b?.setAttribute('aria-pressed', String(on));
      b?.classList.toggle('is-on', on);
    },
  });
  marks = initMarks({
    toast,
    getChapter: () => (current.kind === 'chapter' ? current.ch : null),
    getBook: () => book,
    onChange: () => {
      refreshMarksPanel();
      if (current.kind === 'home') showHome({ hydrate: true, y: scrollY });
      else if (current.kind === 'chapter') railMarks();
    },
  });
  await sync.takeFromUrl();

  // The router owns scroll positions (saved per history entry in history.state).
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  interceptLinks();
  addEventListener('popstate', () => {
    if (location.hash.startsWith('#import=')) return; // that one is for sync, below
    // Back means "close this" to many readers, and a dialog left open would be about the page before.
    // A note being written stays.
    for (const d of document.querySelectorAll('dialog[open]:not(.note-dialog)')) d.close();
    route({ pop: true });
  });
  // A history link pasted into this tab's address bar changes only the hash.
  addEventListener('hashchange', () => sync.takeFromUrl());

  await route({ initial: true });
  // Warm the in-app renderer while the reader is reading, so the next chapter opens fast.
  const idle = window.requestIdleCallback ?? ((fn) => setTimeout(fn, 2000));
  idle(() => import('./render.js').catch(() => {}));
  renderSidebar();

  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker
      .register(new URL('sw.js', ROOT).href, { scope: ROOT.pathname })
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // This page (and its math styles and fonts) arrived before the worker was in charge:
        // ask it to keep them, so a chapter opened from a shared link can be read offline.
        const used = performance.getEntriesByType('resource').map((r) => r.name).filter((u) => /\/js\/vendor\/katex\//.test(u));
        reg.active?.postMessage({ type: 'keep', urls: [location.origin + location.pathname, ...used] });
      })
      .catch(() => {});
  }
}

boot();
