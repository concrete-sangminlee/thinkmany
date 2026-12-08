/**
 * Listening to a chapter: the browser's own speech (speechSynthesis) reads it
 * aloud, from the passage on screen, block by block. The block being read is
 * lit and kept in view (unless the reader is scrolling elsewhere), and a bar
 * at the bottom pauses, skips a block back or ahead, and sets the speed.
 *
 * Read: headings, paragraphs, list items, the text of cards, timelines and
 * pipelines, checklist items. Not read: code, tables, display math, diagrams,
 * closed tabs; emoji and arrows are left out of the words.
 */
import { cleanForSpeech, speechChunks } from './lib/speech-text.js';
import { html, mount, icon } from './lib/html.js';

const SPEAK = [
  'h2', 'h3', 'h4', 'p', 'li', 'dt', 'dd', 'figcaption', 'blockquote', 'label',
  '.card-title', '.card-desc', '.pipeline-step-title', '.pipeline-step-desc',
  '.timeline-label', '.timeline-title', '.timeline-desc', '.highlight-box-content',
].join(', ');
const SKIP = '.codeblock, pre, table, .table-wrap, .math-display, .tab-buttons, .anchor, button, svg, script, style, .katex-mathml';
const RATES = [0.8, 1, 1.2, 1.5, 1.8];
const NO_VOICE = '이 기기에 한국어 음성이 없습니다. 휴대폰은 설정의 텍스트 음성 변환(또는 손쉬운 사용 > 읽기 및 말하기)에서, 컴퓨터는 시스템의 음성 설정에서 한국어 음성을 더해 주세요';
const RATE_KEY = 'tm:listen-rate';

export const canListen = () => typeof speechSynthesis !== 'undefined' && typeof SpeechSynthesisUtterance === 'function';

/** A block's own words: without the blocks inside it (read on their own) and what is not read. */
function ownText(el) {
  const copy = el.cloneNode(true);
  for (const x of copy.querySelectorAll(`${SPEAK}, ${SKIP}`)) x.remove();
  return cleanForSpeech(copy.textContent);
}

/** The blocks of a chapter to read, in order, each with its words. */
function readable(prose) {
  const out = [];
  for (const el of prose.querySelectorAll(SPEAK)) {
    if (el.closest(SKIP) || el.closest('.tab-content[hidden], details:not([open]) > :not(summary)')) continue;
    const text = ownText(el);
    if (text) out.push({ el, text });
  }
  return out;
}

/** An English voice if the system has one (local voices first). */
function englishVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => /^en(-|_|$)/i.test(v.lang));
  return voices.find((v) => v.localService) ?? voices[0] ?? null;
}

/** A Korean voice if the system has one (the best known ones first). */
function koreanVoice() {
  const voices = speechSynthesis.getVoices().filter((v) => /^ko(-|_|$)/i.test(v.lang));
  const rank = (v) => (/google|natural|neural|yuna|heami|sora/i.test(v.name) ? 0 : 1) + (v.localService ? 0 : 0.5);
  return voices.sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/**
 * `getProse()`: the chapter's #prose, or null. `getTitle()`: the chapter's title.
 * `onState(playing)`: to show the chapter's listen button pressed.
 */
export function initListen({ toast, getProse, getTitle, onState = () => {} }) {
  if (!canListen()) return null;
  let rate = Number(safeGet(RATE_KEY)) || 1;
  if (!RATES.includes(rate)) rate = 1;

  let blocks = [];
  let i = 0; // the block being read
  let pieces = [];
  let j = 0; // the piece of it
  let playing = false;
  let session = 0; // bumped on every stop, so a late onend from an old utterance is ignored
  let userScrolledAt = 0;

  const bar = document.createElement('div');
  bar.className = 'listen-bar';
  bar.setAttribute('role', 'region');
  bar.setAttribute('aria-label', '듣기');
  bar.hidden = true;
  document.body.append(bar);

  // Built once; render() only changes words, labels and the play icon, so a
  // button with keyboard focus keeps it while reading moves on.
  mount(
    bar,
    html`<div class="listen-now"><span class="listen-label"></span><span class="listen-where"></span></div>
      <div class="listen-controls">
        <button type="button" class="icon-btn" data-listen="prev" aria-label="앞 문단">${icon('skipBack')}</button>
        <button type="button" class="icon-btn listen-main" data-listen="toggle"></button>
        <button type="button" class="icon-btn" data-listen="next" aria-label="다음 문단">${icon('skipForward')}</button>
        <button type="button" class="listen-rate" data-listen="rate"></button>
        <button type="button" class="icon-btn" data-listen="close" aria-label="듣기 끝내기">${icon('x')}</button>
      </div>`,
  );
  const $ = (sel) => bar.querySelector(sel);

  function render() {
    $('.listen-label').textContent = playing ? '읽는 중' : '멈춤';
    $('.listen-where').textContent = (blocks[i] && sectionOf(blocks[i].el)) || getTitle();
    const main = $('[data-listen="toggle"]');
    main.setAttribute('aria-label', playing ? '일시 정지' : '이어 듣기');
    main.innerHTML = String(icon(playing ? 'pause' : 'play'));
    const r = $('[data-listen="rate"]');
    r.textContent = `${rate}×`;
    r.setAttribute('aria-label', `${rate}× 읽는 속도, 바꾸기`); // the name starts with what it shows
  }

  /** The heading of the section a block is in. */
  function sectionOf(el) {
    const prose = getProse();
    let found = '';
    if (!prose) return found;
    for (const h of prose.querySelectorAll('h2[id], h3[id]')) {
      if (h === el || h.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) found = h.textContent.trim();
      else break;
    }
    return found;
  }

  function light() {
    for (const el of document.querySelectorAll('.is-speaking')) el.classList.remove('is-speaking');
    const el = blocks[i]?.el;
    if (!el) return;
    el.classList.add('is-speaking');
    // Follow along, unless the reader has scrolled away on their own in the last few seconds.
    if (Date.now() - userScrolledAt > 4000) {
      const r = el.getBoundingClientRect();
      const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 56;
      if (r.top < top + 8 || r.bottom > innerHeight - bar.offsetHeight - 16) {
        el.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
      }
    }
  }

  function speakNext(id) {
    if (id !== session || !playing) return;
    if (j >= pieces.length) {
      i++;
      j = 0;
      if (i >= blocks.length) {
        stop();
        toast('이 장을 끝까지 읽었습니다');
        return;
      }
      pieces = speechChunks(blocks[i].text);
      light();
      render();
    }
    const u = new SpeechSynthesisUtterance(pieces[j]);
    // A paragraph marked as English (lang="en") is read by an English voice.
    const english = blocks[i].el?.closest?.('[lang]')?.getAttribute('lang')?.startsWith('en');
    u.lang = english ? 'en-US' : 'ko-KR';
    const voice = english ? englishVoice() : koreanVoice();
    if (voice) u.voice = voice;
    u.rate = rate;
    u.onend = () => {
      if (id !== session) return;
      j++;
      speakNext(id);
    };
    u.onerror = (e) => {
      if (id !== session || e.error === 'interrupted' || e.error === 'canceled') return;
      stop();
      toast(koreanVoice() ? '이 브라우저에서 읽어 주기를 시작하지 못했습니다' : NO_VOICE);
    };
    speechSynthesis.speak(u);
  }

  /** Read from block `from` (the start of it). */
  function playFrom(from) {
    session++;
    speechSynthesis.cancel();
    i = Math.max(0, Math.min(from, blocks.length - 1));
    j = 0;
    pieces = speechChunks(blocks[i].text);
    playing = true;
    bar.hidden = false;
    document.body.classList.add('is-listening');
    light();
    render();
    onState(true);
    speakNext(session);
  }

  /** Pause keeps the place (block and piece); it cancels rather than pauses, which some browsers do badly. */
  function pause() {
    session++;
    playing = false;
    speechSynthesis.cancel();
    render();
    onState(false);
  }

  function resume() {
    session++;
    playing = true;
    render();
    onState(true);
    light();
    speakNext(session);
  }

  function stop() {
    // Focus inside the bar would be lost with it: back to the chapter's listen button.
    const hadFocus = bar.contains(document.activeElement);
    session++;
    playing = false;
    speechSynthesis.cancel();
    bar.hidden = true;
    document.body.classList.remove('is-listening');
    for (const el of document.querySelectorAll('.is-speaking')) el.classList.remove('is-speaking');
    blocks = [];
    onState(false);
    if (hadFocus) document.querySelector('[data-action="listen"]')?.focus({ preventScroll: true });
  }

  /** The first block at or below the top of the screen: where the reader is. */
  function firstOnScreen() {
    const top = (parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 56) + 8;
    const k = blocks.findIndex(({ el }) => el.getBoundingClientRect().bottom > top);
    return k === -1 ? 0 : k;
  }

  bar.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      stop();
    }
  });

  bar.addEventListener('click', (e) => {
    const b = e.target.closest('[data-listen]');
    if (!b) return;
    const act = b.dataset.listen;
    if (act === 'toggle') (playing ? pause : resume)();
    else if (act === 'prev') playFrom(j > 0 ? i : i - 1);
    else if (act === 'next') playFrom(i + 1);
    else if (act === 'rate') {
      rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
      safeSet(RATE_KEY, String(rate));
      if (playing) playFrom(i);
      else render();
    } else if (act === 'close') {
      stop();
      document.querySelector('[data-action="listen"]')?.focus();
    }
  });

  // The reader scrolling on their own: stop following for a while.
  for (const type of ['wheel', 'touchmove']) addEventListener(type, () => (userScrolledAt = Date.now()), { passive: true });
  addEventListener('keydown', (e) => {
    if (['PageDown', 'PageUp', 'ArrowDown', 'ArrowUp', 'Home', 'End', ' '].includes(e.key)) userScrolledAt = Date.now();
  });
  // Leaving the page stops the voice (it would go on reading a page no longer shown).
  addEventListener('pagehide', () => playing && stop());

  return {
    /** Start reading this chapter from where the reader is, or stop if already reading. */
    toggle() {
      if (!bar.hidden) {
        stop();
        return;
      }
      // Voices are listed, none of them Korean: an English voice would spell the text out.
      if (speechSynthesis.getVoices().length && !koreanVoice()) {
        toast(NO_VOICE);
        return;
      }
      const prose = getProse();
      blocks = prose ? readable(prose) : [];
      if (!blocks.length) return;
      playFrom(firstOnScreen());
      // The controls are at the end of the page: take the keyboard there.
      $('[data-listen="toggle"]').focus({ preventScroll: true });
      toast('읽어 드립니다. 아래 막대에서 멈추거나 건너뛸 수 있습니다 (Esc: 끝내기)');
    },
    stop,
    isOn: () => !bar.hidden,
  };
}

function safeGet(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}

function safeSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* not remembered */
  }
}
