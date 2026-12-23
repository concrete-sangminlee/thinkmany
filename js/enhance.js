/**
 * Progressive enhancements for rendered chapter HTML (prerendered or
 * client-rendered): heading anchors, scrollable tables, code copy, tabs,
 * checklists, external links, math and diagrams. No markdown parser here, so
 * a prerendered page becomes interactive without downloading one.
 */
import { getChecks, setChecks } from './lib/store.js';
import { icon } from './lib/html.js';
import { chapterHref } from './lib/paths.js';
import { termPattern } from './lib/hangul.js';


const mathDone = new WeakMap();

/* Tables and code blocks scroll sideways when they are too wide. Only then are
   they tab stops (to scroll by keyboard), and only then is a table a named
   region: a book full of boxes with nothing to do in them is tiring to tab through. */
const tableNames = new WeakMap(); // .table-wrap -> its aria-label
let boxes = []; // the scroll boxes of the chapter shown

function fitBox(box, scrolls) {
  // Never take focus away from the reader: look again when it has left.
  if (!scrolls && box === document.activeElement) {
    box.addEventListener('blur', refit, { once: true });
    return;
  }
  const name = tableNames.get(box);
  if (scrolls) {
    box.tabIndex = 0;
    if (name) {
      box.setAttribute('role', 'region');
      box.setAttribute('aria-label', name);
    }
  } else {
    for (const a of name ? ['tabindex', 'role', 'aria-label'] : ['tabindex']) box.removeAttribute(a);
  }
}

/** Measure all first, then write, so the page is laid out once. */
function fitBoxes(list) {
  const wide = list.map((b) => b.scrollWidth > b.clientWidth + 1);
  list.forEach((b, i) => fitBox(b, wide[i]));
}

const refit = (e) => fitBoxes([e.currentTarget]);

function scrollBoxes(root) {
  boxes = [...root.querySelectorAll('.table-wrap, .codeblock > pre')];
  const ro = new ResizeObserver((entries) => fitBoxes([...new Set(entries.map((e) => e.target.closest('.table-wrap, pre')))]));
  for (const b of boxes) {
    ro.observe(b);
    // A table can grow inside its wrapper (math drawn late).
    if (b.firstElementChild?.tagName === 'TABLE') ro.observe(b.firstElementChild);
  }
}

// A font that arrives late changes how wide the lines are, not the size of the boxes.
globalThis.document?.fonts?.addEventListener('loadingdone', () => fitBoxes(boxes));

/**
 * Upgrade rendered markdown inside `root` for chapter `chapterId`. When the
 * browser has math to render, returns a promise that settles once it is on
 * the page (the page's words change then: TeX source becomes KaTeX output);
 * otherwise null.
 */
export function enhance(root, chapterId) {
  if (root.dataset.enhanced === chapterId) return mathDone.get(root) ?? null;
  root.dataset.enhanced = chapterId;
  anchors(root, chapterId);
  tables(root);
  codeBlocks(root);
  scrollBoxes(root);
  tabs(root);
  checklists(root, chapterId);
  links(root);
  for (const img of root.querySelectorAll('img')) {
    img.loading = 'lazy';
    img.decoding = 'async';
  }
  const done = root.querySelector('.math:not([data-rendered])') ? math(root) : null;
  mathDone.set(root, done);
  return done;
}

function anchors(root, chapterId) {
  for (const h of root.querySelectorAll('[data-slug]')) {
    h.id = h.dataset.slug;
    h.removeAttribute('data-slug');
  }
  for (const h of root.querySelectorAll('h2[id], h3[id]')) {
    // The heading is named by its own words only, not by the copy link inside it.
    const label = document.createElement('span');
    label.id = `${h.id}__label`;
    label.append(...h.childNodes);
    h.append(label);
    h.setAttribute('aria-labelledby', label.id);
    const a = document.createElement('a');
    a.className = 'anchor';
    a.href = chapterHref(chapterId, h.id);
    a.setAttribute('aria-label', '이 섹션 링크 복사');
    a.title = '이 섹션 링크 복사';
    a.innerHTML = String(icon('hash'));
    h.append(a);
  }
}

function tables(root) {
  let n = 0;
  for (const table of root.querySelectorAll('table')) {
    if (table.parentElement.classList.contains('table-wrap')) continue;
    n++;
    // Each scrollable region needs its own name (see fitBox): use the column headers.
    const cols = [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim()).filter(Boolean).slice(0, 4);
    const wrap = document.createElement('div');
    wrap.className = 'table-wrap';
    tableNames.set(wrap, cols.length ? `표 ${n}: ${cols.join(', ')}` : `표 ${n}`);
    table.before(wrap);
    wrap.append(table);
  }
}

function codeBlocks(root) {
  for (const pre of root.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const lang = [...code.classList].find((c) => c.startsWith('language-'))?.slice(9) ?? '';

    const figure = document.createElement('figure');
    figure.className = 'codeblock';
    const bar = document.createElement('figcaption');
    bar.innerHTML = `<span class="codeblock-lang"></span>`;
    bar.firstChild.textContent = lang || 'text';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'codeblock-copy';
    btn.innerHTML = `${icon('copy')}<span aria-live="polite">복사</span>`; // "복사됨" is announced
    btn.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        btn.classList.add('is-done');
        btn.lastChild.textContent = '복사됨';
      } catch {
        btn.lastChild.textContent = '복사 실패';
      }
      setTimeout(() => {
        btn.classList.remove('is-done');
        btn.lastChild.textContent = '복사';
      }, 1800);
    });
    bar.append(btn);

    pre.before(figure);
    figure.append(bar, pre);
  }
}

/* Content tabs: <div class="tab-container"> with .tab-btn[data-tab] + .tab-content#id */
function tabs(root) {
  for (const box of root.querySelectorAll('.tab-container')) {
    const list = box.querySelector('.tab-buttons');
    const buttons = [...box.querySelectorAll('.tab-btn[data-tab]')];
    if (!list || !buttons.length) continue;
    list.setAttribute('role', 'tablist');

    const select = (btn, focus = false) => {
      for (const b of buttons) {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
        b.tabIndex = on ? 0 : -1;
        const panel = box.querySelector(`#${CSS.escape(b.dataset.tab)}`);
        if (panel) {
          panel.classList.toggle('active', on);
          panel.hidden = !on;
        }
      }
      if (focus) btn.focus();
    };

    buttons.forEach((b, i) => {
      b.type = 'button';
      b.setAttribute('role', 'tab');
      b.id ||= `${b.dataset.tab}-tab`;
      const panel = box.querySelector(`#${CSS.escape(b.dataset.tab)}`);
      if (panel) {
        b.setAttribute('aria-controls', panel.id);
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', b.id);
        panel.dataset.label = b.textContent.trim(); // shown when printing
      }
      b.addEventListener('click', () => select(b));
      b.addEventListener('keydown', (e) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
        if (step) {
          e.preventDefault();
          select(buttons[(i + step + buttons.length) % buttons.length], true);
        }
      });
    });

    select(buttons.find((b) => b.classList.contains('active')) ?? buttons[0]);
  }
}

/* Checklists keep their state per chapter. */
const boxKeys = new WeakMap(); // checkbox -> its key, kept from before math in its label is drawn (that changes the words)
const checkboxes = (root) => [...root.querySelectorAll('.check-list input[type="checkbox"], li input[type="checkbox"]')];

/** The chapter's ticks as keys. Ticks saved by position (before keys) are converted once, by today's order. */
function readChecks(boxes, chapterId) {
  const checked = getChecks(chapterId);
  if (![...checked].some((v) => typeof v === 'number')) return checked;
  const now = new Set([...checked].map((v) => (typeof v === 'number' ? boxKeys.get(boxes[v]) : v)).filter(Boolean));
  setChecks(chapterId, now);
  return now;
}

/** Tick the boxes on the page as they are stored now (after an import, or a change in another tab). */
export function refreshChecks(root, chapterId) {
  const boxes = checkboxes(root).filter((box) => boxKeys.has(box));
  if (!boxes.length) return; // none, or the chapter is still loading
  const checked = readChecks(boxes, chapterId);
  for (const box of boxes) box.checked = checked.has(boxKeys.get(box));
}

function checklists(root, chapterId) {
  const boxes = checkboxes(root);
  if (!boxes.length) return;
  boxes.forEach(labelTaskItem);
  // Each box's key: a hash of its label's words (a second box with the same words gets ".2").
  const seen = new Map();
  for (const box of boxes) {
    const h = checkKey(box.closest('label')?.textContent ?? box.parentElement?.textContent ?? '');
    const n = (seen.get(h) ?? 0) + 1;
    seen.set(h, n);
    boxKeys.set(box, n === 1 ? h : `${h}.${n}`);
  }
  for (const box of boxes) {
    box.disabled = false;
    box.addEventListener('change', () => {
      // Read again first: another tab may have ticked other boxes of this chapter.
      const now = getChecks(chapterId);
      if (box.checked) now.add(boxKeys.get(box));
      else now.delete(boxKeys.get(box));
      setChecks(chapterId, now);
    });
  }
  refreshChecks(root, chapterId);
}

/** A short, stable key for a checklist item's words (FNV-1a, base 36). */
export function checkKey(text) {
  let h = 0x811c9dc5;
  for (const ch of text.replace(/\s+/g, ' ').trim()) {
    h ^= ch.codePointAt(0);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

/**
 * Markdown task lists render as <li><input> text</li> with no label. Wrap the
 * box and its inline text in a <label> so the text names it and toggles it.
 */
function labelTaskItem(box) {
  if (box.closest('label')) return;
  const label = document.createElement('label');
  label.className = 'task-item';
  box.before(label);
  let node = box;
  while (node && !(node.nodeType === 1 && /^(UL|OL|DIV|P|TABLE|PRE|FIGURE)$/.test(node.tagName))) {
    const next = node.nextSibling;
    label.append(node);
    node = next;
  }
}

function links(root) {
  for (const a of root.querySelectorAll('a[href]')) {
    if (/^https?:\/\//.test(a.getAttribute('href')) && a.host !== location.host) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    }
  }
}

/* ---------- lazy third-party renderers ---------- */

let katexReady;
/** KaTeX from js/vendor, with its stylesheet (already in the head of prerendered math chapters). */
function loadKatex() {
  katexReady ??= (async () => {
    if (!document.querySelector('link[data-katex]')) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = new URL('./vendor/katex/katex.min.css', import.meta.url).href;
      link.dataset.katex = '';
      document.head.append(link);
    }
    return (await import('./vendor/katex/katex.mjs')).default;
  })();
  katexReady.catch(() => (katexReady = undefined)); // let the next chapter try again
  return katexReady;
}

/**
 * Render TeX left in the page. Prerendered chapters arrive with their math
 * already rendered by the build, so this only runs for chapters rendered in
 * the browser, and only then is KaTeX downloaded.
 */
async function math(root) {
  const pending = [...root.querySelectorAll('.math:not([data-rendered])')];
  if (!pending.length) return;
  let katex;
  try {
    katex = await loadKatex();
  } catch {
    return; // offline and not saved: the TeX source stays readable
  }
  for (const el of pending) {
    if (!el.isConnected || el.dataset.rendered !== undefined) continue;
    const tex = el.textContent;
    el.dataset.rendered = '';
    try {
      katex.render(tex, el, {
        displayMode: el.classList.contains('math-display'),
        throwOnError: false,
        output: 'htmlAndMathml',
      });
      el.title = tex;
    } catch {
      el.textContent = tex;
    }
  }
}


/**
 * Highlight `terms` inside the section that starts at `heading` (or the
 * chapter intro when null) up to the next h2/h3, and return the first hit (as
 * typed, if there is one: 대학원생 before 대학원 생활) so a search result lands
 * on the match its snippet shows.
 */
export function highlightTerms(root, heading, terms) {
  if (!terms.length) return null;
  const re = new RegExp(terms.map((t) => termPattern(t)).join('|'), 'gi');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) =>
      n.parentElement.closest('.anchor, mark.search-hit, .katex, svg, figcaption')
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  walker.currentNode = heading ?? root;

  const hits = [];
  for (let n = walker.nextNode(); n && hits.length < 60; n = walker.nextNode()) {
    const h = n.parentElement.closest('h2, h3');
    if (h && h !== heading) break;
    re.lastIndex = 0;
    if (re.test(n.nodeValue)) hits.push(n);
  }

  re.lastIndex = 0; // matchAll starts from it, and a hit in the last text leaves it set
  let first = null;
  for (const textNode of hits) {
    const value = textNode.nodeValue;
    const frag = document.createDocumentFragment();
    let last = 0;
    for (const m of value.matchAll(re)) {
      frag.append(value.slice(last, m.index));
      const mark = document.createElement('mark');
      mark.className = 'search-hit';
      mark.textContent = m[0];
      frag.append(mark);
      first ??= mark;
      last = m.index + m[0].length;
    }
    frag.append(value.slice(last));
    textNode.replaceWith(frag);
  }
  // Prefer a hit in the body over the heading itself.
  const body = [...root.querySelectorAll('mark.search-hit')].filter((m) => !m.closest('h2, h3'));
  const typed = new RegExp(`^(?:${terms.map((t) => termPattern(t, { spaces: false })).join('|')})$`, 'i');
  return body.find((m) => typed.test(m.textContent)) ?? body[0] ?? first;
}

export function clearHighlights(root) {
  // Children, not text: a reader's mark may sit inside a search hit.
  for (const mark of root.querySelectorAll('mark.search-hit')) mark.replaceWith(...mark.childNodes);
  root.normalize();
}
