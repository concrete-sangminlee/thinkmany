/**
 * The house rules for a chapter's markdown, shared by the build
 * (scripts/lib/book-data.mjs, which fails on errors) and the admin page
 * (which refuses to save what the build would reject).
 *
 *   lintChapter(md, outline, { chapterIds }) -> { errors: [{ line?, message }], warnings: [...] }
 *
 * `outline` is analyzeChapter(md).outline from js/lib/markdown.js: every
 * heading, any depth, in document order. `chapterIds`, when given, are the
 * book's chapters, so a reference to one that does not exist is reported.
 */
import katex from '../vendor/katex/katex.mjs';
import { lexChapter, walkTokens, renderTokens, decodeEntities } from './markdown.js';

const DASH = /[\u2013\u2014]/;

/** The component classes the stylesheet knows (a typo such as "infoo" renders as a plain box). */
export const COMPONENT_CLASSES = new Set([
  'active', 'card', 'card-desc', 'card-grid', 'card-icon', 'card-title', 'check-list', 'do-box', 'do-dont',
  'do-dont-title', 'dont-box', 'highlight-box', 'highlight-box-content', 'highlight-box-icon', 'highlight-important',
  'highlight-info', 'highlight-tip', 'highlight-warning', 'important', 'info', 'pipeline', 'pipeline-arrow',
  'pipeline-step', 'pipeline-step-desc', 'pipeline-step-icon', 'pipeline-step-title', 'tab-btn', 'tab-buttons',
  'tab-container', 'tab-content', 'tab-title', 'timeline', 'timeline-desc', 'timeline-item', 'timeline-label',
  'timeline-title', 'tip', 'warning',
]);

/** Blocks whose markdown headings would become sections the reader cannot see or reach. */
const LABEL_ONLY = /<div class="(?:tab-content|card|do-box|dont-box|timeline-item|pipeline-step)\b/;

/**
 * HTML a chapter must not carry: the build and the reader's sanitizer remove
 * it, so writing it is a mistake (or an attack through the admin page).
 */
const UNSAFE_TAG = /<(script|iframe|object|embed|meta|style|form|link|base|set|animate|animatemotion|animatetransform|handler|listener)\b/i;

/**
 * A whole tag, over several lines if need be (not over a blank one). A ">" in
 * a quoted value does not end it. Each character fits one branch only, so a
 * "<" that opens no tag costs no backtracking.
 */
const TAG = /<[a-zA-Z](?:[^>=\n]|\n(?![ \t]*\n)|=\s*"[^"]*"|=\s*'[^']*'|=(?!\s*["']))*>/g;
/** An event handler, looked for inside tags only: a sentence may well say "online = true". */
const EVENT_ATTR = /\son[a-z]+\s*=/i;

/** Attributes a browser follows as a URL (SVG animation's to/values/from/by included). */
export const URL_ATTRS = /\s((?:xlink:)?href|src|action|formaction|poster|background|to|values|from|by)\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi;
export const UNSAFE_URL = /^["']?(javascript|vbscript|data):/i;

/**
 * An attribute value the way a browser reads it as a URL: character references
 * decoded (with or without the closing ";"), then the whitespace and control
 * characters it ignores taken out. "&#106;ava&Tab;script&colon;" is "javascript:".
 */
export function urlForCheck(value) {
  const named = { colon: ':', tab: '', newline: '', nbsp: '', lpar: '(', rpar: ')', sol: '/', period: '.' };
  let v = value;
  for (let prev = null; prev !== v; ) {
    prev = v;
    v = v
      .replace(/&#x([0-9a-f]+);?/gi, (_, n) => String.fromCodePoint(Math.min(0x10ffff, parseInt(n, 16))))
      .replace(/&#(\d+);?/g, (_, n) => String.fromCodePoint(Math.min(0x10ffff, Number(n))))
      .replace(/&([a-z]+);/gi, (all, n) => named[n.toLowerCase()] ?? all);
  }
  return v.replace(/[\s\u0000-\u001f\u007f-\u00a0\u200b-\u200f\ufeff]/g, '');
}

/** `md` with its indented code blocks blanked, line numbers kept. Marked decides: the same indent under a list item or in a tag is live HTML. */
function blankIndentedCode(md, tokens) {
  let out = md;
  let at = 0;
  for (const t of tokens) {
    const from = md.indexOf(t.raw, at);
    if (from < 0) continue;
    at = from + t.raw.length;
    if (t.type === 'code' && t.codeBlockStyle === 'indented') out = out.slice(0, from) + t.raw.replace(/[^\n]/g, ' ') + out.slice(at);
  }
  return out;
}

/** The lines of `md` with what is not prose blanked: fenced code, inline code spans. */
function proseLines(md) {
  let fence = null;
  return md.split('\n').map((l) => {
    const f = /^\s*(```+|~~~+)(.*)$/.exec(l);
    if (fence) {
      if (f && closesFence(f, fence)) fence = null;
      return '';
    }
    if (f && opensFence(f)) {
      fence = f[1];
      return '';
    }
    return l.replace(/(`+)[^`\n]*?\1/g, '');
  });
}

/** "```code``` 는" is inline code, not a fence: after backticks, an info string holds no backtick (CommonMark). */
function opensFence(f) {
  return f[1][0] === '~' || !f[2].includes('`');
}

/** A closing fence uses the opener's character, at least as many of it, and no info string (CommonMark). */
function closesFence(f, fence) {
  return f[1][0] === fence[0] && f[1].length >= fence.length && !f[2].trim();
}

/**
 * Fences that look nested: inside a ``` block, a line like ```bash opens nothing, so the
 * next bare ``` closes the outer block early and the rest of the example leaks into prose.
 * Returns [{ line, outer }] for each such line, plus { line, unclosed: true } for a block never closed.
 */
export function nestedFences(md) {
  const out = [];
  let fence = null;
  let start = 0;
  md.split('\n').forEach((l, i) => {
    const f = /^\s{0,3}(```+|~~~+)(.*)$/.exec(l);
    if (!f || !opensFence(f)) return; // a bare closing fence passes: it has no info string
    if (!fence) {
      fence = f[1];
      start = i + 1;
    } else if (closesFence(f, fence)) fence = null;
    else if (f[1][0] === fence[0] && f[1].length >= fence.length) out.push({ line: i + 1, outer: start });
  });
  if (fence) out.push({ line: start, unclosed: true });
  return out;
}

/** Raw HTML heading tags outside fenced code: [{ line, tag }]. */
export function rawHeadings(md) {
  const out = [];
  proseLines(md).forEach((l, i) => {
    for (const m of l.matchAll(/<(h[1-6])[\s>]/gi)) out.push({ line: i + 1, tag: m[1].toLowerCase() });
  });
  return out;
}

export function countOutsideCode(md, re) {
  return (proseLines(md).join('\n').match(re) ?? []).length;
}

/** Lines with an em dash or en dash (the house style uses commas, colons or brackets). */
export function dashLines(text) {
  const out = [];
  text.split('\n').forEach((l, i) => DASH.test(l) && out.push(i + 1));
  return out;
}

/** Formulas KaTeX cannot draw: [{ line, message }]. The build only finds out after writing half the site. */
function brokenMath(md, tokens) {
  const out = [];
  walkTokens(tokens, (t) => {
    if (t.type !== 'mathBlock' && t.type !== 'mathInline') return;
    try {
      // throwOnError: an unknown command would otherwise be drawn in red and pass for a formula.
      katex.renderToString(t.text, { displayMode: t.type === 'mathBlock' || t.display, throwOnError: true, strict: 'ignore' });
    } catch (err) {
      out.push({ line: lineOf(md, t.raw), message: `그려지지 않는 수식 ${t.raw.trim()} (${err.message})` });
    }
  });
  return out;
}

/** Markdown a reader would see as typed: ** that closed nowhere, and ** or `code` inside an HTML block, where markdown is not read. */
function leakedMarkdown(md, tokens) {
  const text = renderTokens(tokens)
    .replace(/<pre[\s\S]*?<\/pre>/g, '')
    .replace(/<code[\s\S]*?<\/code>/g, '')
    .replace(/<(span|div) class="math[^>]*>[^<]*<\/\1>/g, '')
    .replace(/<[^>]+>/g, '');
  const seen = new Set((text.match(/\*\*[^*\n]{0,40}(?:\*\*)?|`[^`\n]{1,60}`/g) ?? []).map((s) => decodeEntities(s).trim()));
  return [...seen].map((s) => ({
    line: s.length > 2 ? lineOf(md, s) : undefined,
    message: `${s} 부분의 마크다운 기호가 글자 그대로 보입니다. HTML 블록 안에서는 <strong>, <code>를 쓰고, 본문에서는 **의 짝을 맞추세요`,
  }));
}

/** The line `text` first appears on, if it is there as it is. */
function lineOf(md, text) {
  const at = md.indexOf(text);
  return at < 0 ? undefined : md.slice(0, at).split('\n').length;
}

export function lintChapter(source, outline, { chapterIds } = {}) {
  const errors = [];
  const warnings = [];
  const original = source.replace(/\r\n?/g, '\n');
  if (!original.trim()) warnings.push({ message: '내용이 비어 있음' });
  const { tokens } = lexChapter(original);
  const md = blankIndentedCode(original, tokens);

  const opens = countOutsideCode(md, /<div\b/gi);
  const closes = countOutsideCode(md, /<\/div>/gi);
  if (opens !== closes) warnings.push({ message: `<div> ${opens}개 / </div> ${closes}개, 짝이 맞지 않음` });

  // Headings: the page title is the h1, sections go ## then ###, never skipping a level.
  // Card, Do/Don't and tab titles are labels (class="card-title" etc.), not headings.
  let prev = 1;
  for (const h of outline) {
    if (h.depth === 1) errors.push({ message: `본문 중간의 # 제목 "${h.text}" (장 제목이 h1이므로 ##부터 쓰세요)` });
    else if (h.depth > prev + 1) errors.push({ message: `제목 단계를 건너뜀 (${'#'.repeat(prev)} 다음 ${'#'.repeat(h.depth)}) "${h.text}"` });
    prev = h.depth;
  }
  for (const { line, tag } of rawHeadings(md)) {
    errors.push({ line, message: `HTML <${tag}> 제목 대신 class="card-title", "do-dont-title", "tab-title" 같은 이름표를 쓰세요` });
  }
  for (const { line, outer, unclosed } of nestedFences(md)) {
    errors.push({
      line,
      message: unclosed
        ? '닫히지 않은 코드 블록 (``` 짝이 맞지 않음)'
        : `${outer}번째 줄에서 연 코드 블록 안에 또 코드 블록이 있어 앞 블록이 일찍 끝납니다. 감싸는 블록을 \`\`\`\`처럼 백틱 4개로 여닫으세요`,
    });
  }
  for (const line of dashLines(original)) {
    errors.push({ line, message: '긴 줄표(U+2014, U+2013) 사용 금지, 쉼표·콜론·괄호로 바꾸세요' });
  }
  errors.push(...brokenMath(original, tokens), ...leakedMarkdown(original, tokens));

  const lines = proseLines(md);
  let depth = 0;
  let labelOnly = -1; // the div depth of an enclosing tab panel, card, etc.
  lines.forEach((l, i) => {
    const line = i + 1;
    if (labelOnly === -1 && LABEL_ONLY.test(l)) labelOnly = depth;
    depth += (l.match(/<div\b/gi) ?? []).length - (l.match(/<\/div>/gi) ?? []).length;
    if (labelOnly !== -1 && depth <= labelOnly) labelOnly = -1;
    if (labelOnly !== -1 && /^#{1,6}\s/.test(l)) {
      errors.push({ line, message: '탭·카드 같은 구성 요소 안의 # 제목은 숨은 섹션이 됩니다. <p class="tab-title">이름표</p>를 쓰세요' });
    }
    // A numbered list that starts past 1 cannot interrupt a paragraph: it would run into it.
    const n = /^(\d+)[.)]\s/.exec(l);
    const before = lines[i - 1] ?? '';
    if (n && n[1] !== '1' && before.trim() && !/^\s*(\d+[.)]|[-*+])\s/.test(before) && !/^\s*[<|>#]/.test(before) && !/^\s/.test(before)) {
      errors.push({ line, message: `${n[1]}번부터 시작하는 목록이 앞 문단에 붙어 한 문단으로 보입니다. 앞에 빈 줄을 넣으세요` });
    }
    if (/\[[ xX]\]/.test(l) && /<br\s*\/?>/i.test(l)) {
      errors.push({ line, message: '"[ ]"를 글자로 쓴 체크리스트는 체크할 수 없습니다. <div class="check-list"><label><input type="checkbox"> ...</label></div>를 쓰세요' });
    }
    const unsafe = UNSAFE_TAG.exec(l);
    if (unsafe) errors.push({ line, message: `<${unsafe[1].toLowerCase()}> 태그는 쓸 수 없습니다` });
    for (const m of l.matchAll(/<div class="([^"]+)"/g)) {
      const unknown = m[1].split(/\s+/).filter((c) => !COMPONENT_CLASSES.has(c));
      if (unknown.length) warnings.push({ line, message: `알 수 없는 구성 요소 class "${unknown.join(' ')}"` });
    }
    if (chapterIds) {
      for (const m of l.matchAll(/(?<![\w/#-])(ch\d{2})(?![\w-])/g)) {
        if (!chapterIds.has(m[1])) warnings.push({ line, message: `없는 장 ${m[1]}을 가리킴 (링크가 되지 않음)` });
      }
    }
  });

  const prose = lines.join('\n');
  for (const { 0: tag, index } of prose.matchAll(TAG)) {
    const refuse = (message) => errors.push({ line: prose.slice(0, index).split('\n').length, message });
    if (EVENT_ATTR.test(tag.replace(/=\s*(?:"[^"]*"|'[^']*')/g, '= '))) refuse('onclick 같은 이벤트 속성은 쓸 수 없습니다');
    if ([...tag.matchAll(URL_ATTRS)].some((a) => UNSAFE_URL.test(urlForCheck(a[2])))) refuse('javascript:, data: 주소는 쓸 수 없습니다');
  }

  // Tabs: every button opens a panel and every panel has a button; one is active.
  for (const box of prose.matchAll(/<div class="tab-container">([\s\S]*?)(?=<div class="tab-container">|$)/g)) {
    const line = prose.slice(0, box.index).split('\n').length;
    const targets = [...box[1].matchAll(/data-tab="([^"]+)"/g)].map((m) => m[1]);
    const panels = [...box[1].matchAll(/<div class="tab-content[^"]*" id="([^"]+)"/g)].map((m) => m[1]);
    const missing = targets.filter((t) => !panels.includes(t));
    const orphan = panels.filter((p) => !targets.includes(p));
    if (missing.length || orphan.length) {
      errors.push({ line, message: `탭 버튼과 내용이 맞지 않음 (내용 없는 버튼: ${missing.join(', ') || '없음'}, 버튼 없는 내용: ${orphan.join(', ') || '없음'})` });
    }
    const active = (box[1].match(/class="tab-btn active"/g) ?? []).length;
    if (targets.length && active !== 1) warnings.push({ line, message: `처음 열린 탭(class="tab-btn active")이 ${active}개 (하나여야 함)` });
  }

  const seen = new Map();
  for (const h of outline) {
    if (h.depth < 2) continue;
    if (seen.has(h.text)) warnings.push({ message: `같은 제목 "${h.text}"이 두 번 (두 번째 링크는 -2가 붙어 알아보기 어렵습니다)` });
    seen.set(h.text, true);
  }

  const ids = [...md.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  const dupIds = ids.filter((id, i) => ids.indexOf(id) !== i);
  if (dupIds.length) warnings.push({ message: `중복 HTML id ${[...new Set(dupIds)].join(', ')}` });
  return { errors, warnings };
}
