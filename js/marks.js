/**
 * Reader marks: select words in a chapter to underline them, and add a note.
 *
 * Selecting text shows a small bar (밑줄 · 메모); clicking a mark shows its
 * note with 메모 · 지우기. Marks are kept in this browser (lib/store.js),
 * travel with the reading history, and are listed in "이 장의 차례" and in a
 * dialog with every chapter's marks, which also saves them as Markdown.
 *
 * Marks are found again by their words (lib/marks-core.js), in the chapter's
 * text with whitespace squashed. Wrapping them in <mark> only splits text
 * nodes, so the text, and every other mark's place in it, stays the same.
 */
import * as store from './lib/store.js';
import { locate, markAt, newId, marksToMarkdown, fragmentFromRuns, MAX_NOTE } from './lib/marks-core.js';
import { html, mount, icon } from './lib/html.js';
import { chapterHref } from './lib/paths.js';

// Text that is not the chapter's words: heading link icons, MathML copies of
// formulas, buttons added by the reader app.
const SKIP = '.anchor, .katex-mathml, button, svg, script, style';
// What \s matches, by code (a regular expression per character is slow on a long chapter).
const isSpace = (c) =>
  (c >= 9 && c <= 13) || c === 32 || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const coarse = matchMedia('(pointer: coarse)');
const TOO_LONG = '한 번에 1,000자까지 밑줄을 그을 수 있습니다';

/* ------------------------------------------------------------------ */
/* The chapter's text and the DOM                                      */
/* ------------------------------------------------------------------ */

function textNodes(root) {
  const nodes = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (n.parentElement.closest(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  });
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  return nodes;
}

/**
 * The prose's words as one squashed string, with maps between positions in
 * it ("norm") and in the raw text nodes joined ("raw").
 */
function textIndex(root) {
  const nodes = textNodes(root);
  const starts = new Array(nodes.length);
  let rawLen = 0;
  nodes.forEach((n, i) => {
    starts[i] = rawLen;
    rawLen += n.data.length;
  });
  const rawToNorm = new Int32Array(rawLen + 1);
  const normToRaw = new Int32Array(rawLen + 1);
  const chars = [];
  let space = false;
  let r = 0;
  for (const n of nodes) {
    const d = n.data;
    for (let k = 0; k < d.length; k++, r++) {
      const ws = isSpace(d.charCodeAt(k));
      rawToNorm[r] = chars.length;
      if (ws && space) continue;
      normToRaw[chars.length] = r;
      chars.push(ws ? ' ' : d[k]);
      space = ws;
    }
  }
  rawToNorm[rawLen] = chars.length;
  normToRaw[chars.length] = rawLen;
  return { nodes, starts, rawToNorm, normToRaw, text: chars.join(''), position: new Map(nodes.map((n, i) => [n, i])) };
}

/** A DOM boundary point as a raw text position (a point in skipped text moves to the next word). */
function rawAt(ix, node, offset) {
  const k = node.nodeType === Node.TEXT_NODE ? ix.position.get(node) : undefined;
  if (k !== undefined) return ix.starts[k] + offset;
  const point = document.createRange();
  point.setStart(node, offset);
  let lo = 0;
  let hi = ix.nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (point.comparePoint(ix.nodes[mid], 0) >= 0) hi = mid;
    else lo = mid + 1;
  }
  return lo < ix.nodes.length ? ix.starts[lo] : ix.rawToNorm.length - 1;
}

/**
 * Wrap raw text [rs, re) in <mark>s for `m`; returns the first, or null when
 * nothing could be wrapped. `ix.nodes`/`ix.starts` are kept up to date as text
 * nodes are split, so many marks are drawn with one walk of the chapter.
 */
function wrap(ix, rs, re, m) {
  const { nodes, starts } = ix;
  // The last node starting at or before rs.
  let lo = 0;
  let hi = nodes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] <= rs) lo = mid + 1;
    else hi = mid;
  }
  const pieces = [];
  for (let k = Math.max(0, lo - 1); k < nodes.length && starts[k] < re; k++) {
    const a = Math.max(rs, starts[k]) - starts[k];
    const b = Math.min(re, starts[k] + nodes[k].length) - starts[k];
    if (a < b) pieces.push([k, a, b]);
  }
  let first = null;
  // Last piece first: splitting a node never moves the pieces before it.
  for (let i = pieces.length - 1; i >= 0; i--) {
    const [k, a, b] = pieces[i];
    const n = nodes[k];
    if (!n.data.slice(a, b).trim()) continue; // the space between two blocks
    if (n.parentElement.closest('.math, .katex')) continue; // KaTeX positions its own spans (and replaces TeX source)
    if (b < n.length) {
      nodes.splice(k + 1, 0, n.splitText(b));
      starts.splice(k + 1, 0, starts[k] + b);
    }
    let target = n;
    if (a > 0) {
      target = n.splitText(a);
      nodes.splice(k + 1, 0, target);
      starts.splice(k + 1, 0, starts[k] + a);
    }
    const el = document.createElement('mark');
    el.className = m.note ? 'reader-mark has-note' : 'reader-mark';
    el.dataset.mark = m.id;
    if (m.note) el.title = m.note.length > 120 ? `${m.note.slice(0, 120)}…` : m.note;
    target.before(el);
    el.append(target);
    first = el;
  }
  if (first) {
    first.id = `mark-${m.id}`;
    first.tabIndex = 0; // reachable with Tab; Enter opens its bar
  }
  return first;
}

export function unpaint(root) {
  const marks = root.querySelectorAll('mark.reader-mark');
  if (!marks.length) return;
  for (const el of marks) el.replaceWith(...el.childNodes);
  root.normalize();
}

/** Where a section heading starts in the squashed text (-1 when it is gone). */
function sectionStart(root, ix, id) {
  const h = id ? root.querySelector(`#${CSS.escape(id)}`) : null;
  return h ? ix.rawToNorm[rawAt(ix, h, 0)] : -1;
}

/**
 * Draw this chapter's marks. Returns the marks that could not be placed (their
 * words are no longer in the chapter), which the chapter's list still shows.
 */
export function paintMarks(root, chapterId) {
  unpaint(root);
  const marks = store.getMarks(chapterId);
  if (!marks.length) return [];
  const ix = textIndex(root);
  const lost = [];
  const placed = [];
  for (const m of marks) {
    const at = locate(ix.text, m, { near: sectionStart(root, ix, m.at) });
    if (at) placed.push([ix.normToRaw[at[0]], ix.normToRaw[at[1] - 1] + 1, m]);
    else lost.push(m);
  }
  // Raw positions do not move when text nodes are split, so all can be found first.
  for (const [rs, re, m] of placed) if (!wrap(ix, rs, re, m)) lost.push(m);
  return lost;
}

/** Whether raw text [rs, re) has words only inside formulas, where wrap() draws nothing. */
function onlyMath(ix, rs, re) {
  return ix.nodes.every((n, k) => {
    const at = ix.starts[k];
    if (at >= re || at + n.length <= rs) return true;
    return !n.data.slice(Math.max(0, rs - at), re - at).trim() || n.parentElement.closest('.math, .katex');
  });
}

/**
 * The current selection as a new mark for this chapter, or null. A selection
 * that runs past the chapter's text (a triple click on its last paragraph, a
 * drag from the title) is cut to the part inside it.
 */
function fromSelection(root) {
  const sel = getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0).cloneRange();
  if (!range.intersectsNode(root)) return null;
  const clipped = !root.contains(range.startContainer) || !root.contains(range.endContainer);
  if (!root.contains(range.startContainer)) range.setStart(root, 0);
  if (!root.contains(range.endContainer)) range.setEnd(root, root.childNodes.length);
  const ix = textIndex(root);
  const start = ix.rawToNorm[rawAt(ix, range.startContainer, range.startOffset)];
  const end = ix.rawToNorm[rawAt(ix, range.endContainer, range.endOffset)];
  const mark = markAt(ix.text, start, end);
  if (!mark || onlyMath(ix, ix.normToRaw[start], ix.normToRaw[end])) return null;
  if (mark.tooLong) return clipped ? null : { ...mark, range, rects: [...range.getClientRects()].filter((r) => r.width > 0).slice(0, 1) };
  // The section it is in, to tell apart the same words in two places.
  let at = '';
  for (const h of root.querySelectorAll('h2[id], h3[id]')) {
    if (range.comparePoint(h, 0) < 0) at = h.id;
    else break;
  }
  const now = Date.now();
  return { id: newId(), ...mark, at, note: '', t: now, u: now, range, rects: [...range.getClientRects()].filter((r) => r.width > 0) };
}

/**
 * A range's text as runs for a text fragment: a new run at every block edge,
 * every line of code and every formula (a fragment cannot match across them),
 * each with the words just before and after it in its own text node.
 */
function runsOf(range, root) {
  const blockOf = (node) => {
    for (let el = node.parentElement; el && el !== root; el = el.parentElement) {
      if (!/^(inline|contents|ruby)/.test(getComputedStyle(el).display)) return el;
    }
    return root;
  };
  const out = [];
  let cur = null;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if (range.comparePoint(n, 0) > 0) break; // past the end
    if (!range.intersectsNode(n)) continue;
    if (n.parentElement.closest('.math, .katex, .anchor, button, svg')) {
      cur = null;
      continue;
    }
    const a = n === range.startContainer ? range.startOffset : 0;
    const b = n === range.endContainer ? range.endOffset : n.length;
    const block = blockOf(n);
    const lines = block.closest('pre') ? n.data.slice(a, b).split('\n') : [n.data.slice(a, b)];
    lines.forEach((line, k) => {
      if (k > 0 || !cur || cur.block !== block) {
        cur = { block, text: '', before: k === 0 ? n.data.slice(0, a).split('\n').at(-1) : '', after: '' };
        out.push(cur);
      }
      cur.text += line;
      cur.after = k === lines.length - 1 ? n.data.slice(b).split('\n')[0] : '';
    });
  }
  return out;
}

/** The range a placed mark covers (its first piece to its last). */
function rangeOfMark(id) {
  const pieces = document.querySelectorAll(`#prose mark.reader-mark[data-mark="${CSS.escape(id)}"]`);
  if (!pieces.length) return null;
  const r = document.createRange();
  r.setStart(pieces[0], 0);
  r.setEnd(pieces[pieces.length - 1], pieces[pieces.length - 1].childNodes.length);
  return r;
}

/** Open a mark's section (a closed tab or <details>) so it can be seen. */
export function reveal(el) {
  const panel = el.closest('.tab-content[hidden]');
  if (panel) el.closest('.tab-container')?.querySelector(`.tab-btn[data-tab="${CSS.escape(panel.id)}"]`)?.click();
  for (let d = el.closest('details:not([open])'); d; d = d.parentElement?.closest('details:not([open])')) d.open = true;
}

/** Briefly light up every piece of a mark (after jumping to it). */
export function flash(el) {
  const id = el?.dataset?.mark;
  if (!id) return;
  for (const piece of document.querySelectorAll(`mark.reader-mark[data-mark="${CSS.escape(id)}"]`)) {
    piece.classList.remove('is-flash');
    void piece.offsetWidth; // restart the animation
    piece.classList.add('is-flash');
  }
}

/* ------------------------------------------------------------------ */
/* The reader's side                                                   */
/* ------------------------------------------------------------------ */

/**
 * `getChapter()`: the chapter on screen ({ id, title, num }) or null.
 * `getBook()`: the book (for the list of every chapter's marks), once loaded.
 * `onChange()`: marks were added or removed (to refresh counts elsewhere).
 */
export function initMarks({ toast, getChapter, getBook, onChange = () => {} }) {
  const bar = document.createElement('div');
  bar.className = 'mark-bar';
  bar.hidden = true;
  document.body.append(bar);

  let mode = null; // 'select' | 'mark'
  let pending = null; // the mark the selection would make
  let shown = null; // the mark element whose bar is open
  let lost = [];

  const prose = () => document.getElementById('prose');

  function hide() {
    bar.hidden = true;
    mode = null;
    pending = null;
    shown = null;
  }

  /** Put the bar above (or, on touch screens and near the top, below) a run of rectangles. */
  function place(rects) {
    if (!rects.length) {
      hide(); // nothing on screen to point at (a collapsed tab, say)
      return;
    }
    bar.hidden = false;
    const w = bar.offsetWidth;
    const h = bar.offsetHeight;
    const first = rects[0];
    const last = rects.at(-1);
    const top = (document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0) + 8;
    let y;
    let x;
    if (!coarse.matches && first.top - h - 10 > top) {
      y = first.top - h - 8;
      x = first.left + Math.min(first.width, 240) / 2 - w / 2;
    } else {
      y = last.bottom + (coarse.matches ? 28 : 8); // below the selection handles
      x = last.right - Math.min(last.width, 240) / 2 - w / 2;
    }
    x = Math.min(Math.max(8, x), document.documentElement.clientWidth - w - 8);
    bar.style.left = `${Math.round(x + scrollX)}px`;
    bar.style.top = `${Math.round(y + scrollY)}px`;
  }

  function showSelectBar() {
    mode = 'select';
    if (pending.tooLong) {
      // Too long to mark, not to share.
      bar.setAttribute('role', 'group');
      bar.setAttribute('aria-label', '고른 글');
      mount(
        bar,
        html`<p class="mark-note">${TOO_LONG}</p>
          <div class="mark-bar-actions"><button type="button" data-act="link" aria-label="이 대목 링크 복사">${icon('link')}<span>링크</span></button></div>`,
      );
    } else {
      bar.setAttribute('role', 'toolbar');
      bar.setAttribute('aria-label', '고른 글');
      mount(
        bar,
        html`<button type="button" data-act="mark">${icon('highlight')}<span>밑줄</span><kbd>H</kbd></button>
          <button type="button" data-act="note">${icon('note')}<span>메모</span><kbd>N</kbd></button>
          <button type="button" data-act="link" aria-label="이 대목 링크 복사">${icon('link')}<span>링크</span></button>`,
      );
    }
    place(pending.rects);
  }

  function showMarkBar(el, { focus = false } = {}) {
    const ch = getChapter();
    const m = ch && store.getMarks(ch.id).find((x) => x.id === el.dataset.mark);
    if (!m) return;
    mode = 'mark';
    shown = el;
    pending = null;
    bar.setAttribute('role', 'group');
    bar.setAttribute('aria-label', m.note ? '메모' : '밑줄');
    mount(
      bar,
      html`${m.note ? html`<p class="mark-note">${m.note}</p>` : ''}
        <div class="mark-bar-actions">
          <button type="button" data-act="edit">${icon('note')}<span>${m.note ? '메모 고치기' : '메모 쓰기'}</span></button>
          <button type="button" data-act="link" aria-label="이 대목 링크 복사">${icon('link')}<span>링크</span></button>
          <button type="button" data-act="remove">${icon('x')}<span>밑줄 지우기</span></button>
        </div>`,
    );
    const pieces = [...document.querySelectorAll(`mark.reader-mark[data-mark="${CSS.escape(m.id)}"]`)];
    place(pieces.flatMap((p) => [...p.getClientRects()]).filter((r) => r.width > 0));
    if (focus) bar.querySelector('button').focus();
  }

  function repaint() {
    const root = prose();
    const ch = getChapter();
    // A mark the reader was taken to keeps focus (and its glow) when marks are drawn again.
    const was = document.activeElement?.closest?.('#prose mark.reader-mark');
    const flashing = was?.classList.contains('is-flash');
    if (root && ch) lost = paintMarks(root, ch.id);
    const now = was && !was.isConnected ? document.getElementById(`mark-${was.dataset.mark}`) : null;
    if (now) {
      now.focus({ preventScroll: true });
      if (flashing) flash(now);
    }
    onChange();
  }

  /** Store a mark for chapter `chapterId` and say how it went. */
  function save(chapterId, mark, done) {
    const { rects: _r, range: _g, ...m } = mark;
    const result = store.saveMark(chapterId, m);
    repaint();
    if (result === 'ok') toast(done);
    else if (result === 'full') toast('이 장에는 밑줄을 더 그을 수 없습니다 (500개까지)');
    else toast('브라우저 저장 공간을 쓸 수 없어 저장하지 못했습니다');
  }

  /** Mark the current selection: { note: true } asks for a note first. */
  function markSelection({ note = false } = {}) {
    const ch = getChapter();
    const root = prose();
    const mark = pending ?? (root && ch && fromSelection(root));
    if (!mark || !ch) return false;
    if (mark.tooLong) {
      toast(TOO_LONG);
      return true;
    }
    getSelection()?.removeAllRanges();
    hide();
    // The chapter is fixed now: the reader may go elsewhere while writing the note.
    if (!note) save(ch.id, mark, '밑줄을 그었습니다');
    else editNote(mark.q, '', (text) => save(ch.id, { ...mark, note: text }, text ? '메모를 남겼습니다' : '밑줄을 그었습니다'));
    return true;
  }

  /**
   * Remove a mark, with 되돌리기 on the message for a few seconds: a note is
   * the reader's own writing, and there is no copy anywhere else.
   */
  function removeWithUndo(chapterId, m, after = () => {}, returnTo = null) {
    if (!store.removeMark(chapterId, m.id)) {
      toast('브라우저 저장 공간을 쓸 수 없어 지우지 못했습니다');
      return;
    }
    if (getChapter()?.id === chapterId) repaint();
    else onChange();
    after();
    toast(m.note ? '밑줄과 메모를 지웠습니다' : '밑줄을 지웠습니다', {
      returnTo,
      takeFocus: true,
      action: {
        label: '되돌리기',
        run: () => {
          store.saveMark(chapterId, m);
          if (getChapter()?.id === chapterId) repaint();
          else onChange();
          after();
          toast('되돌렸습니다');
        },
      },
    });
  }

  /**
   * A link that opens the chapter at this passage, highlighted by the browser:
   * the phone's share sheet (with the words), or else the clipboard.
   */
  async function sharePassage(ch, mark) {
    const range = mark.range ?? rangeOfMark(mark.id);
    const root = prose();
    const fragment = range && root ? fragmentFromRuns(runsOf(range, root)) : '';
    const url = `${new URL(chapterHref(ch.id), location.origin).href}${fragment}`;
    const quote = Array.from(mark.q);
    if (navigator.share && coarse.matches) {
      try {
        await navigator.share({ title: `${ch.title} · 연구 많이 된다`, text: `"${quote.length > 200 ? `${quote.slice(0, 200).join('')}…` : mark.q}"`, url });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return; // the reader closed the sheet
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      toast('이 대목으로 가는 링크를 복사했습니다');
    } catch {
      prompt('이 링크를 복사하세요', url);
    }
  }

  /** Ask for a note on `quote`; onSave(text) unless cancelled. */
  function editNote(quote, note, onSave, returnTo = null) {
    const dialog = document.createElement('dialog');
    dialog.className = 'help-dialog note-dialog';
    dialog.setAttribute('aria-labelledby', 'note-title');
    mount(
      dialog,
      html`<div class="help-head">
          <h2 id="note-title">메모</h2>
          <button class="icon-btn" type="button" data-cancel aria-label="닫기">${icon('x')}</button>
        </div>
        <blockquote class="note-quote">${quote.length > 300 ? `${quote.slice(0, 300)}…` : quote}</blockquote>
        <textarea class="note-text" rows="5" maxlength="${MAX_NOTE}" aria-label="메모 내용" placeholder="이 대목에 대한 생각, 할 일, 질문">${note}</textarea>
        <div class="dialog-actions">
          <span class="note-keys"><kbd>Ctrl</kbd> <kbd>Enter</kbd> 저장</span>
          <button class="btn btn-ghost btn-small" type="button" data-cancel>취소</button>
          <button class="btn btn-primary btn-small" type="button" data-save>저장</button>
        </div>`,
    );
    document.body.append(dialog);
    const text = dialog.querySelector('textarea');
    const submit = () => {
      onSave(text.value.trim().slice(0, MAX_NOTE));
      dialog.close();
    };
    dialog.addEventListener('close', () => {
      dialog.remove();
      returnTo?.isConnected && returnTo.focus({ preventScroll: true });
    });
    // The backdrop closes it only when pressed there too: a drag that selects
    // text in the note and ends outside must not throw the note away.
    let downOnBackdrop = false;
    dialog.addEventListener('pointerdown', (e) => (downOnBackdrop = e.target === dialog));
    dialog.addEventListener('click', (e) => {
      if ((e.target === dialog && downOnBackdrop) || e.target.closest('[data-cancel]')) dialog.close();
      if (e.target.closest('[data-save]')) submit();
    });
    text.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        submit();
      }
    });
    dialog.showModal();
    text.focus();
    text.setSelectionRange(text.value.length, text.value.length);
  }

  bar.addEventListener('pointerdown', (e) => {
    if (mode === 'select') e.preventDefault(); // keep the selection while a button is pressed
  });
  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const ch = getChapter();
    if (b.dataset.act === 'mark') markSelection();
    else if (b.dataset.act === 'note') markSelection({ note: true });
    else if (b.dataset.act === 'link' && mode === 'select') {
      if (ch && pending) sharePassage(ch, pending);
      getSelection()?.removeAllRanges();
      hide();
    } else if (ch && shown) {
      const id = shown.dataset.mark;
      const m = store.getMarks(ch.id).find((x) => x.id === id);
      const back = shown;
      // The mark goes away with its element: afterwards the reader is back on its paragraph.
      const block = back.closest('p, li, blockquote, td, th, dd, h2, h3, h4, figcaption');
      hide();
      if (!m) return;
      if (b.dataset.act === 'link') sharePassage(ch, m);
      else if (b.dataset.act === 'remove') removeWithUndo(ch.id, m, undefined, block);
      else {
        editNote(m.q, m.note, (text) => save(ch.id, { ...m, note: text }, text ? '메모를 저장했습니다' : '메모를 지웠습니다'), back);
      }
    }
  });
  bar.addEventListener('keydown', (e) => {
    const back = shown;
    if (e.key === 'Escape') {
      hide();
      back?.focus({ preventScroll: true });
      return;
    }
    // The bar sits at the end of the page: Tab past its ends goes back to the mark, not off the page.
    const buttons = [...bar.querySelectorAll('button')];
    const leaving = e.key === 'Tab' && (e.shiftKey ? document.activeElement === buttons[0] : document.activeElement === buttons.at(-1));
    if (leaving && back) {
      e.preventDefault();
      hide();
      back.focus({ preventScroll: true });
    }
  });

  // Selecting: wait until the pointer is up and the selection has settled.
  let pressed = false;
  let timer = 0;
  const check = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (pressed) return;
      const selected = getSelection()?.isCollapsed === false;
      if (mode === 'mark' && !selected) return; // the bar of a clicked mark stays
      const root = prose();
      const ch = getChapter();
      pending = selected && root && ch ? fromSelection(root) : null;
      if (pending) showSelectBar();
      else if (mode) hide();
    }, 160);
  };
  document.addEventListener('selectionchange', check);
  document.addEventListener('pointerdown', (e) => {
    if (bar.contains(e.target)) return;
    pressed = true;
    if (mode === 'mark' && !e.target.closest?.('mark.reader-mark')) hide();
  });
  document.addEventListener('pointerup', () => {
    pressed = false;
    check();
  });
  document.addEventListener('pointercancel', () => (pressed = false));

  // Clicking (or pressing Enter on) a mark opens its bar.
  document.addEventListener('click', (e) => {
    const el = e.target.closest?.('#prose mark.reader-mark');
    if (!el || e.target.closest('a') || !getSelection()?.isCollapsed) return;
    if (el.closest('label, summary')) e.preventDefault(); // not also a tick in a checklist, or a <details> folded
    showMarkBar(el);
  });
  document.addEventListener('keydown', (e) => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.target.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])') || document.querySelector('dialog[open]')) return;
    const el = e.target.closest?.('#prose mark.reader-mark');
    if (el && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      showMarkBar(el, { focus: true });
    } else if (mode === 'mark' && !bar.hidden && e.key === 'Escape') {
      const back = shown;
      hide();
      back?.focus({ preventScroll: true });
    } else if (mode === 'select' && !bar.hidden) {
      // H underlines the selection, N adds a note (by key position, so a Korean keyboard works too).
      const plain = !(e.metaKey || e.ctrlKey || e.altKey);
      if (e.key === 'Tab' && !e.shiftKey && !bar.contains(document.activeElement)) {
        // A keyboard selection (caret browsing): Tab reaches the bar's buttons, 링크 included.
        e.preventDefault();
        bar.querySelector('button')?.focus();
      } else if (e.key === 'Escape') hide();
      else if (plain && store.keysOn() && (e.code === 'KeyH' || e.code === 'KeyN')) {
        e.preventDefault();
        markSelection({ note: e.code === 'KeyN' });
      }
    }
  });
  // A mark's bar whose mark has scrolled out of sight would float over other text.
  addEventListener(
    'scroll',
    () => {
      if (mode !== 'mark' || !shown || bar.contains(document.activeElement)) return;
      const r = shown.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight) hide();
    },
    { passive: true },
  );
  // Focus gone to a field or a dialog (search, say): the bar no longer applies.
  document.addEventListener('focusin', (e) => {
    if (mode === 'select' && !bar.contains(e.target) && !e.target.closest?.('#prose')) hide();
  });
  // A narrower or wider page moves the words: the bar would point at the wrong place.
  let width = innerWidth;
  addEventListener('resize', () => {
    if (innerWidth !== width && !bar.hidden) hide();
    width = innerWidth;
  });

  // Marked in another tab: redraw this chapter's marks (the app redraws the rest).
  store.onExternalChange((key) => {
    const ch = getChapter();
    if (ch && (key === null || key === `marks:${ch.id}`)) repaint();
  });

  /* ---------- lists ---------- */

  const quoteText = (q, max = 160) => (q.length > max ? `${q.slice(0, max)}…` : q);

  /** "이 장의 밑줄" for the chapter outline dialog (empty when the chapter has none). */
  function chapterList() {
    const ch = getChapter();
    const marks = ch ? store.getMarks(ch.id) : [];
    if (!marks.length) return '';
    const lostIds = new Set(lost.map((m) => m.id));
    const found = marks.filter((m) => !lostIds.has(m.id));
    return html`<section class="mark-list" aria-labelledby="chapter-marks-title">
      <h3 id="chapter-marks-title">이 장의 밑줄 <span class="count">${marks.length}</span></h3>
      <ol>
        ${found.map(
          (m) => html`<li><a href="${chapterHref(ch.id, `mark-${m.id}`)}" data-mark-link><span class="mark-quote">${quoteText(m.q)}</span>${m.note ? html`<span class="mark-list-note">${quoteText(m.note, 120)}</span>` : ''}</a></li>`,
        )}
      </ol>
      ${
        lost.length
          ? html`<p class="mark-lost-title">본문이 고쳐져 자리를 찾지 못한 밑줄</p>
            <ol class="mark-lost">${lost.map((m) => html`<li><span class="mark-quote">${quoteText(m.q)}</span>${m.note ? html`<span class="mark-list-note">${quoteText(m.note, 120)}</span>` : ''}<button type="button" class="link-btn" data-remove-mark="${m.id}">지우기</button></li>`)}</ol>`
          : ''
      }
    </section>`;
  }

  function counts() {
    const book = getBook();
    const all = Object.entries(store.allMarks())
      .filter(([id]) => !book || book.chapter(id))
      .map(([, list]) => list);
    return { marks: all.reduce((n, l) => n + l.length, 0), notes: all.reduce((n, l) => n + l.filter((m) => m.note).length, 0), chapters: all.length };
  }

  /** Every chapter's marks, in book order: [{ ch, marks }]. */
  function byChapter() {
    const book = getBook();
    const all = store.allMarks();
    const known = book ? book.chapters.filter((c) => all[c.id]) : [];
    return known.map((ch) => ({ ch, marks: all[ch.id] }));
  }

  function markdown() {
    const today = new Date().toISOString().slice(0, 10).replaceAll('-', '.');
    return marksToMarkdown(
      byChapter().map(({ ch, marks }) => ({ title: ch.title, num: ch.num, url: new URL(chapterHref(ch.id), location.origin).href, marks })),
      { title: '연구 많이 된다: 밑줄과 메모', date: today },
    );
  }

  /** The dialog with every chapter's marks. */
  function openAll({ returnTo = document.activeElement } = {}) {
    const dialog = document.createElement('dialog');
    dialog.className = 'help-dialog marks-dialog';
    dialog.setAttribute('aria-labelledby', 'marks-title');
    const render = () => {
      const groups = byChapter();
      const c = counts();
      mount(
        dialog,
        html`<div class="help-head">
            <h2 id="marks-title">밑줄과 메모</h2>
            <button class="icon-btn" type="button" data-close aria-label="닫기">${icon('x')}</button>
          </div>
          ${
            groups.length
              ? html`<p class="help-note">${c.chapters}개 장에 밑줄 ${c.marks}개${c.notes ? `, 메모 ${c.notes}개` : ''}</p>
                <div class="marks-groups">
                  ${groups.map(
                    ({ ch, marks }) => html`<section class="mark-list">
                      <h3><a href="${chapterHref(ch.id)}">${ch.num ? `${ch.num}. ` : ''}${ch.title}</a></h3>
                      <ol>
                        ${marks.map(
                          (m) => html`<li>
                            <a href="${chapterHref(ch.id, `mark-${m.id}`)}"><span class="mark-quote">${quoteText(m.q, 220)}</span>${m.note ? html`<span class="mark-list-note">${m.note}</span>` : ''}</a>
                            <button type="button" class="icon-btn" data-remove="${ch.id}:${m.id}" aria-label="이 밑줄 지우기">${icon('x')}</button>
                          </li>`,
                        )}
                      </ol>
                    </section>`,
                  )}
                </div>
                <div class="dialog-actions">
                  <button class="btn btn-ghost btn-small" type="button" data-md="copy">${icon('copy')}<span>마크다운 복사</span></button>
                  <button class="btn btn-ghost btn-small" type="button" data-md="save">마크다운 파일로 저장</button>
                </div>`
              : html`<p class="dialog-text">아직 밑줄이 없습니다. 본문에서 문장을 고르면 밑줄을 긋고 메모를 남길 수 있습니다.</p>`
          }`,
      );
    };
    render();
    document.body.append(dialog);
    dialog.addEventListener('close', () => {
      dialog.remove();
      if (returnTo?.isConnected && !returnTo.closest('[hidden]') && !document.activeElement?.closest('#prose')) returnTo.focus({ preventScroll: true });
    });
    dialog.addEventListener('click', async (e) => {
      if (e.target.closest('a')) {
        // Off to the passage: 내 서재, which this list was opened from, would cover it.
        for (const d of document.querySelectorAll('dialog[open]')) d.close();
        return;
      }
      if (e.target === dialog || e.target.closest('[data-close]')) {
        dialog.close();
        return;
      }
      const rm = e.target.closest('[data-remove]');
      if (rm) {
        const [chId, id] = rm.dataset.remove.split(':');
        const m = store.getMarks(chId).find((x) => x.id === id);
        if (!m || !store.removeMark(chId, id)) {
          toast('브라우저 저장 공간을 쓸 수 없어 지우지 못했습니다');
          return;
        }
        if (getChapter()?.id === chId) repaint();
        else onChange();
        render();
        // The page behind a modal dialog cannot be clicked: 되돌리기 goes in the dialog.
        const undo = document.createElement('p');
        undo.className = 'marks-undo';
        undo.setAttribute('role', 'status');
        undo.append(m.note ? '밑줄과 메모를 지웠습니다. ' : '밑줄을 지웠습니다. ');
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'link-btn';
        back.textContent = '되돌리기';
        back.addEventListener('click', () => {
          store.saveMark(chId, m);
          if (getChapter()?.id === chId) repaint();
          else onChange();
          render();
          dialog.querySelector('[data-close]').focus();
        });
        undo.append(back);
        dialog.querySelector('.help-head').after(undo);
        back.focus();
        return;
      }
      const md = e.target.closest('[data-md]');
      if (md?.dataset.md === 'copy') {
        try {
          await navigator.clipboard.writeText(markdown());
          toast('마크다운으로 복사했습니다');
        } catch {
          toast('복사하지 못했습니다. 파일로 저장해 주세요');
        }
      } else if (md?.dataset.md === 'save') {
        const a = document.createElement('a');
        a.href = URL.createObjectURL(new Blob([markdown()], { type: 'text/markdown;charset=utf-8' }));
        a.download = `thinkmany-marks-${new Date().toISOString().slice(0, 10)}.md`;
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      }
    });
    dialog.showModal();
    dialog.querySelector('[data-close]').focus();
  }

  return {
    /** Draw the marks of the chapter just shown. */
    paint() {
      hide();
      repaint();
    },
    /** Draw them again where they are (the page's words changed: math rendered, search hits added). */
    refresh: repaint,
    /** Take them off the page for a moment (see refresh). */
    clear() {
      const root = prose();
      if (root) unpaint(root);
    },
    hide,
    chapterList,
    removeLost(id) {
      const ch = getChapter();
      if (!ch) return;
      store.removeMark(ch.id, id);
      repaint();
    },
    counts,
    openAll,
  };
}
