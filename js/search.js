/**
 * Search dialog. Chapter titles and headings are matched instantly from
 * index.json; body text is searched by a worker that indexes in the
 * background the first time the dialog opens.
 */
import { html, mount, icon } from './lib/html.js';
import { chapterHref } from './lib/paths.js';
import { chapterUrl, ROOT, versioned } from './book.js';
import { matchRanges, hasConsonant } from './lib/hangul.js';

const MAX_CHAPTERS = 5;
const MAX_HEADINGS = 10;

export function initSearch(book, { onOpenResult }) {
  const dialog = document.getElementById('search-dialog');
  const input = dialog.querySelector('#search-input');
  const list = dialog.querySelector('#search-results');
  const empty = dialog.querySelector('#search-empty');
  const status = dialog.querySelector('#search-status');
  // Screen readers hear the outcome of a search, once it settles, not every
  // step of the index filling in (that shows in #search-status only).
  const live = dialog.querySelector('#search-live');
  let announceTimer = 0;
  let announceText = '';
  function announce(text) {
    announceText = text;
    // At most one announcement per 0.7 s, with the latest text: results keep
    // re-rendering while the index fills in.
    announceTimer ||= setTimeout(() => {
      announceTimer = 0;
      if (live && live.textContent !== announceText) live.textContent = announceText;
    }, 700);
  }

  let worker = null;
  let indexState = { done: 0, total: book.chapters.length, ready: false };
  let seq = 0;
  let asked = ''; // the query of the body search under way
  let body = { q: '', total: 0, results: [] }; // q: the query these answer
  let renderedFor = '';
  let enterWaits = false; // Enter came before there was anything to open
  let active = -1;
  let timer = 0;

  function startIndexing() {
    if (worker) return;
    try {
      worker = new Worker(new URL('./search-worker.js', import.meta.url), { type: 'module' });
    } catch {
      indexState.ready = true;
      return;
    }
    // The worker failed to load or crashed: say the body search is unavailable
    // (the next opening of search tries again) instead of "indexing" forever.
    worker.onerror = () => {
      indexState = { ...indexState, ready: true, failed: book.chapters.length };
      renderStatus();
    };
    worker.onmessage = (e) => {
      const m = e.data;
      if (m.type === 'progress') {
        indexState = { ...indexState, done: m.done };
        if (value()) refreshSoon();
        else renderStatus();
      } else if (m.type === 'ready') {
        indexState = { ...indexState, ready: true, failed: m.failed ?? 0 };
        if (value()) query();
        else renderStatus();
      } else if (m.type === 'results' && m.seq === seq) {
        body = { ...m, q: asked };
        render();
        if (indexState.ready) enterWaits = false; // nothing found: a later redraw must not open anything
      }
    };
    worker.postMessage({
      type: 'index',
      chapters: book.chapters.map((c) => ({ id: c.id, order: c.order, url: chapterUrl(c) })),
      searchUrl: versioned('content/search.json', book.assets?.search).href,
    });
  }

  /** The query, composed: a word copied from a macOS file name has its letters in pieces. */
  const value = () => input.value.normalize('NFC').trim();

  function terms() {
    return value().toLowerCase().split(/\s+/).filter(Boolean);
  }

  function instantMatches(ts) {
    const hit = (s) => matchRanges(s, ts) !== null; // "ㄴㅁ" and "논ㅁ" find 논문 too
    // Titles with the words exactly as typed come before "연구 노트" for 연구노트.
    const best = (all, textOf, max) => {
      const hits = all.filter((x) => hit(textOf(x)));
      const exact = (x) => ts.every((t) => textOf(x).toLowerCase().includes(t));
      return [...hits.filter(exact), ...hits.filter((x) => !exact(x))].slice(0, max);
    };
    // "31장", "제31장", "31": that chapter first. Line breaks keep a term from matching across two fields.
    const n = Number(/^(?:제\s*)?(\d{1,2})\s*장?$/.exec(value())?.[1]);
    const numbered = book.chapters.filter((c) => c.num && Number(c.num) === n);
    const titled = best(book.chapters, (c) => `${c.id}\n${c.title}\n${c.lead}\n${c.part.title}`, MAX_CHAPTERS);
    return {
      chapters: [...new Set([...numbered, ...titled])].slice(0, MAX_CHAPTERS),
      headings: best(book.chapters.flatMap((c) => c.toc.map((h) => ({ c, h }))), ({ h }) => h.text, MAX_HEADINGS),
    };
  }

  function schedule(ms = 120) {
    clearTimeout(timer);
    timer = setTimeout(query, ms);
  }

  // Index progress refreshes body results at most every 400 ms, on its own
  // timer, so it never postpones the query the reader just typed.
  let refreshTimer = 0;
  function refreshSoon() {
    if (refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = 0;
      query();
    }, 400);
  }

  let limit = 40;
  let lastQuery = '';
  let moreAt = -1;

  function query() {
    const q = value();
    seq++;
    asked = q;
    // Body text is matched literally; a bare consonant would match nearly every line.
    if (q.length < 2 || !worker || hasConsonant(q)) {
      body = { q, total: 0, results: [] };
      render();
      return;
    }
    if (q !== lastQuery) limit = 40; // a new search starts from the first results again
    lastQuery = q;
    worker.postMessage({ type: 'query', q, seq, limit });
    render(); // show instant matches right away
  }

  function mark(text, ts) {
    const ranges = ts.length ? matchRanges(text, ts, { all: false }) : [];
    const out = [];
    let at = 0;
    for (const [a, b] of ranges) {
      out.push(html`${text.slice(at, a)}`, html`<mark>${text.slice(a, b)}</mark>`);
      at = b;
    }
    out.push(html`${text.slice(at)}`);
    return out;
  }

  function renderStatus(extra = '') {
    const { done, total, ready } = indexState;
    if (hasConsonant(value())) extra = extra || '초성은 장·섹션 제목에서 찾습니다';
    const indexing = worker && !ready ? `본문 색인 중… ${done}/${total}` : '';
    // Say so when part of the book could not be searched (offline and not saved, say).
    const missing = ready && indexState.failed ? `${indexState.failed}개 장은 불러오지 못해 본문 검색에서 빠졌습니다` : '';
    status.textContent = [extra, indexing, missing].filter(Boolean).join(' · ');
  }

  function showEmpty(message) {
    list.hidden = true;
    list.replaceChildren();
    input.setAttribute('aria-expanded', 'false');
    empty.hidden = false;
    mount(empty, message);
  }

  function render() {
    const ts = terms();
    const q = value();
    renderedFor = q;
    // Results re-render while the body index fills in; keep the reader's selection.
    const keep = options()[active]?.getAttribute('href');
    active = -1;
    input.removeAttribute('aria-activedescendant');

    if (!q) {
      showEmpty(html`챕터 제목, 섹션 제목, 본문을 모두 찾습니다.<br><span>예: 리뷰어, Zotero, 지도교수, PINN · 초성도 됩니다: ㄴㅁ → 논문</span>`);
      renderStatus();
      announce('');
      return;
    }

    const { chapters, headings } = instantMatches(ts);
    const seen = new Set(headings.map(({ c, h }) => `${c.id}/${h.id}`));
    const bodyHits = body.results.filter((r) => !seen.has(`${r.ch}/${r.id}`));

    const groups = [];
    if (chapters.length) {
      groups.push(group('장', '', chapters.map((c) => item(chapterHref(c.id), html`${Number(c.num)}장 · ${Number(c.part.number)}부 ${c.part.title}`, mark(c.title, ts), c.lead ? mark(c.lead, ts) : ''))));
    }
    if (headings.length) {
      groups.push(group('섹션', '', headings.map(({ c, h }) => item(chapterHref(c.id, h.id), html`${c.title}`, mark(h.text, ts), ''))));
    }
    const bodyItems = bodyHits
      .map((r) => [r, book.chapter(r.ch)])
      .filter(([, c]) => c)
      .map(([r, c]) => item(chapterHref(c.id, r.id), html`${c.title}`, r.title ? mark(r.title, ts) : html`들어가며`, mark(r.snippet, ts), true));
    if (bodyItems.length) {
      // More than shown: one more option at the end loads the next 40.
      const more = body.total > body.results.length ? html`<a role="option" id="sr-more-${++uid}" aria-selected="false" href="#" tabindex="-1" data-more="1"><span class="sr-title">본문 결과 더 보기</span><span class="sr-snippet">${body.total - body.results.length}곳 더</span></a>` : '';
      groups.push(group('본문', `${body.total}곳`, html`${bodyItems}${more}`));
    }

    const waiting = worker && !indexState.ready;
    if (!groups.length) {
      const text = waiting ? '본문을 색인하는 중입니다. 잠시 후 결과가 나타납니다.' : `“${q}”에 대한 결과가 없습니다.`;
      showEmpty(html`${text}`);
      announce(text);
    } else {
      empty.hidden = true;
      list.hidden = false;
      input.setAttribute('aria-expanded', 'true');
      mount(list, html`${groups}`);
      const i = moreAt >= 0 ? moreAt : keep ? options().findIndex((o) => o.getAttribute('href') === keep) : -1;
      if (i >= 0) setActive(i, moreAt >= 0);
      moreAt = -1;
      announce(`결과 ${options().length}개${waiting ? ', 본문 색인 중' : ''}`);
    }
    renderStatus();
    if (enterWaits) openChosen();
  }

  function group(label, count, items) {
    return html`<div role="group" aria-label="${label}${count ? ` ${count}` : ''}">
      <div class="search-group" aria-hidden="true">${label}${count ? html` <span>${count}</span>` : ''}</div>
      ${items}
    </div>`;
  }

  let uid = 0;
  function item(href, kicker, title, snippet, isBody = false) {
    const id = `sr-${++uid}`;
    return html`<a role="option" id="${id}" aria-selected="false" href="${href}" tabindex="-1" data-body="${isBody ? '1' : ''}">
      <span class="sr-kicker">${kicker}</span>
      <span class="sr-title">${title}</span>
      ${snippet ? html`<span class="sr-snippet">${snippet}</span>` : ''}
    </a>`;
  }

  function options() {
    return [...list.querySelectorAll('[role="option"]')];
  }

  function setActive(i, reveal = true) {
    const opts = options();
    if (!opts.length) return;
    active = (i + opts.length) % opts.length;
    opts.forEach((o, j) => o.setAttribute('aria-selected', String(j === active)));
    const el = opts[active];
    input.setAttribute('aria-activedescendant', el.id);
    if (reveal) el.scrollIntoView({ block: 'nearest' });
  }

  /**
   * Enter: open the selected result, or the first. Body results still shown
   * from the previous query do not count: then wait for this query's.
   */
  function openChosen() {
    const current = options().filter((o) => body.q === value() || !(o.dataset.body || o.dataset.more));
    const a = current.find((o) => o === options()[active]) ?? current[0];
    enterWaits = !a;
    choose(a);
  }

  function choose(a) {
    if (!a) return;
    if (a.dataset.more) {
      limit += 40;
      moreAt = options().indexOf(a); // the first of the new results takes the selection
      seq++;
      asked = value();
      worker.postMessage({ type: 'query', q: asked, seq, limit });
      return;
    }
    const ts = a.dataset.body ? terms() : [];
    close();
    onOpenResult(a.getAttribute('href'), ts);
  }

  input.addEventListener('input', () => {
    enterWaits = false;
    schedule();
  });
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive(active < 0 ? -1 : active - 1); // from the input, Up goes to the last result
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (value() !== renderedFor) {
        // Typed and entered at once: the list is still the one of the query before.
        clearTimeout(timer);
        query();
      }
      openChosen();
    } else if (e.key === 'Escape') {
      // A search field clears itself on the first Escape; close in one press, as the footer says.
      e.preventDefault();
      close();
    }
  });
  list.addEventListener('click', (e) => {
    const a = e.target.closest('a');
    if (!a) return;
    e.preventDefault();
    choose(a);
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) close();
  });
  dialog.addEventListener('close', () => (enterWaits = false));
  dialog.querySelector('[data-close]').addEventListener('click', close);
  dialog.querySelector('[data-close]').innerHTML = String(icon('x'));

  function open() {
    if (dialog.open) return;
    dialog.showModal();
    input.select();
    // An index that missed chapters (offline, say) is rebuilt on the next
    // open, so coming back online brings them back without a reload.
    if (worker && indexState.ready && indexState.failed) {
      worker.terminate();
      worker = null;
      indexState = { done: 0, total: book.chapters.length, ready: false };
      body = { q: '', total: 0, results: [] };
    }
    startIndexing();
    render();
    book.ensureToc?.().then(() => value() && render());
  }

  function close() {
    if (dialog.open) dialog.close();
  }

  return { open, close };
}
