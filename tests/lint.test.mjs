import test from 'node:test';
import assert from 'node:assert/strict';
import { lintChapter, rawHeadings, dashLines, nestedFences } from '../js/lib/lint.js';
import { analyzeChapter } from '../js/lib/markdown.js';

const lint = (md) => lintChapter(md, analyzeChapter(md).outline);

test('a clean chapter passes', () => {
  assert.deepEqual(lint('# 리드\n\n## 하나\n\n본문\n\n### 둘\n\n<div class="card"><div class="card-title">이름표</div></div>\n'), { errors: [], warnings: [] });
});

test('the rules the build enforces, with lines where they are known', () => {
  const md = '# 리드\n\n## 하나\n\n#### 건너뜀\n\n# 본문의 h1\n\n<h4>카드 제목</h4>\n\n쉼표 대신 \u2014 줄표\n';
  const { errors } = lint(md);
  assert.equal(errors.length, 4);
  assert.match(errors[0].message, /제목 단계를 건너뜀 \(## 다음 ####\)/);
  assert.match(errors[1].message, /본문 중간의 # 제목 "본문의 h1"/);
  assert.deepEqual([errors[2].line, errors[3].line], [9, 11]);
  assert.match(errors[2].message, /HTML <h4>/);
  assert.match(errors[3].message, /긴 줄표/);
});

test('code is not checked for headings, and warnings do not block', () => {
  assert.deepEqual(rawHeadings('```html\n<h2>예시</h2>\n```\n'), []);
  assert.deepEqual(dashLines('a\nb \u2013 c\n'), [2]);
  const { errors, warnings } = lint('## 하나\n\n<div>\n\n<span id="x"></span><span id="x"></span>\n');
  assert.deepEqual(errors, []);
  assert.equal(warnings.length, 2);
});

test('lint: hidden sections, merged lists, fake checklists, unsafe HTML, broken tabs, unknown chapters', () => {
  const errs = (md, opts) => lintChapter(md, analyzeChapter(md).outline, opts).errors.map((e) => e.message);
  const warns = (md, opts) => lintChapter(md, analyzeChapter(md).outline, opts).warnings.map((e) => e.message);
  const tabs = (inner) => `<div class="tab-container">\n<div class="tab-buttons">\n<button class="tab-btn active" data-tab="t-a">A</button>\n</div>\n<div class="tab-content active" id="t-a">\n\n${inner}\n\n</div>\n</div>\n`;
  assert.ok(errs(`## 하나\n\n${tabs('### 숨은 제목\n\n본문')}`).some((m) => /숨은 섹션/.test(m)));
  assert.deepEqual(errs(`## 하나\n\n${tabs('<p class="tab-title">이름표</p>\n\n본문')}`), []);
  assert.ok(errs('## 하나\n\n**Day 1**:\n5. 다섯째\n6. 여섯째\n').some((m) => /5번부터/.test(m)));
  assert.deepEqual(errs('## 하나\n\n**Day 1**:\n\n5. 다섯째\n'), []);
  assert.ok(errs('## 하나\n\n<div class="highlight-box">\n1. [ ] 확인<br>\n</div>\n').some((m) => /체크할 수 없습니다/.test(m)));
  for (const bad of ['<script>x</script>', '<a href="javascript:alert(1)">x</a>', '<img src=x onerror=alert(1)>', '<meta http-equiv="refresh" content="0">', '<style>p{}</style>']) {
    assert.ok(errs(`## 하나\n\n${bad}\n`).length, bad);
  }
  assert.deepEqual(errs('## 하나\n\n`<script>`와 `<h2>`는 코드 안의 글자일 뿐\n'), [], 'inline code is not HTML');
  assert.ok(errs('## 하나\n\n<div class="tab-container">\n<button class="tab-btn active" data-tab="t-a">A</button>\n<div class="tab-content" id="t-b">x</div>\n</div>\n').some((m) => /탭 버튼과 내용/.test(m)));
  assert.ok(warns('## 하나\n\n<div class="highlight-box infoo">x</div>\n').some((m) => /infoo/.test(m)));
  assert.ok(warns('## 하나\n\nch99를 보라\n', { chapterIds: new Set(['ch01']) }).some((m) => /ch99/.test(m)));
  assert.deepEqual(warns('## 하나\n\nch01을 보라\n', { chapterIds: new Set(['ch01']) }), []);
});

test('config: written back exactly as the repository keeps it, and checked before the admin page saves it', async () => {
  const fs = await import('node:fs');
  const { formatConfig, checkConfig } = await import('../js/lib/config-format.js');
  const file = fs.readFileSync(new URL('../content/config.json', import.meta.url), 'utf8');
  const config = JSON.parse(file);
  assert.equal(formatConfig(config), file, 'a save that changes nothing changes no byte');
  assert.deepEqual(checkConfig(config), []);
  const broken = structuredClone(config);
  broken.sections[0].title = '파트 \u2014 하나';
  broken.sections[0].subsections.push({ ...broken.sections[0].subsections[0] });
  broken.paths[0].chapters.push('ch99');
  const problems = checkConfig(broken).join('\n');
  assert.match(problems, /긴 줄표/);
  assert.match(problems, /두 번/);
  assert.match(problems, /ch99/);
});

test('lint rejects script URLs hidden behind character references', () => {
  for (const bad of ['<a href="&#106;avascript:alert(1)">x</a>', '<a href="javascript&colon;x">x</a>', '<svg><set attributeName="href" to="x"/></svg>']) {
    const md = `## 절\n\n${bad}\n`;
    assert.ok(lintChapter(md, analyzeChapter(md).outline).errors.length, bad);
  }
});

test('nested code fences are caught, four-backtick outer fences pass', () => {
  const bad = '```markdown\n## Quick Start\n```bash\nrun\n```\n...\n```\n';
  assert.deepEqual(nestedFences(bad), [{ line: 3, outer: 1 }, { line: 7, unclosed: true }]);
  assert.deepEqual(nestedFences('````markdown\n```bash\nrun\n```\n````\n'), []);
  assert.deepEqual(nestedFences('```\na\n```\n~~~\n```js\n~~~\n'), []);
  const { errors } = lintChapter(bad, []);
  assert.ok(errors.some((e) => e.line === 3 && /백틱 4개/.test(e.message)));
});
