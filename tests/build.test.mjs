import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { build, finishProse, withCsp } from '../scripts/build.mjs';
import crypto from 'node:crypto';
import { escapeHtml } from '../js/lib/escape.js';
import { missingChars } from '../scripts/lib/font-chars.mjs';

const SITE = 'https://example.test/book/';
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'thinkmany-build-'));
const { data, book } = await build({ out, siteUrl: SITE, quiet: true });
const read = (rel) => fs.readFileSync(path.join(out, rel), 'utf8');

test.after(() => fs.rmSync(out, { recursive: true, force: true }));

test('content validates without errors', () => {
  assert.deepEqual(data.errors, []);
  assert.equal(data.chapters.length, book.chapters.length);
});

test('every chapter gets a prerendered page with its own head', () => {
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    assert.ok(page.includes(`<link rel="canonical" href="${SITE}${ch.id}/">`), `${ch.id} canonical`);
    assert.ok(page.includes(`<title>${escapeHtml(ch.title)} · 연구 많이 된다</title>`), `${ch.id} title`);
    assert.ok(page.includes(`data-prerendered="${ch.id}"`), `${ch.id} hydration marker`);
    assert.ok(page.includes('"@type":"Chapter"'), `${ch.id} JSON-LD`);
    assert.doesNotMatch(page, /\{\{\w+(:\w+)?\}\}/, `${ch.id} has no unfilled placeholders`);
  }
});

test('deployed modules are versioned and the first load skips the markdown parser', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  // admin/ too: with another URL it would get a second copy of a module the rest shares (js/lib/paths.js).
  for (const f of ['js', 'admin'].flatMap((d) => walk(path.join(out, d))).filter((f) => /\.m?js$/.test(f))) {
    const unversioned = [...fs.readFileSync(f, 'utf8').matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bnew URL\(\s*)['"](\.{1,2}\/[^'"]+?\.m?js)['"]/g)];
    assert.deepEqual(unversioned.map((m) => m[1]), [], path.relative(out, f));
  }
  const preloads = [...read('ch05/index.html').matchAll(/rel="modulepreload" href="([^"]+)"/g)].map((m) => m[1]);
  assert.ok(preloads.some((h) => h.includes('/js/app.js?v=')));
  assert.ok(!preloads.some((h) => /marked|purify|markdown\.js|render\.js/.test(h)), 'parser and sanitizer load only when needed');
});

test('index.json stays small; outlines live in toc.json', () => {
  assert.ok(fs.statSync(path.join(out, 'content/index.json')).size < 30 * 1024);
  assert.ok(!/"toc":\[/.test(read('content/index.json')), 'no outlines in index.json');
  // The big data files' versions, so their URLs change only when they do.
  const { assets } = JSON.parse(read('content/index.json'));
  const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(out, f))).digest('hex').slice(0, 10);
  assert.deepEqual(assets, { toc: hash('content/toc.json'), search: hash('content/search.json') });
});

test('prerendered heading ids match content/toc.json', () => {
  const toc = JSON.parse(read('content/toc.json'));
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    const start = page.indexOf('id="prose"');
    const end = page.indexOf('<section class="connected"') > 0 ? page.indexOf('<section class="connected"') : page.indexOf('class="pager"');
    const prose = page.slice(start, end);
    const ids = [...prose.matchAll(/<h[23] id="([^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(ids, toc[ch.id].map((t) => t[2]), ch.id);
  }
});

test('chapter pages never skip a heading level (h1 title, then h2, h3, ...)', () => {
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    const start = page.indexOf('<h1 class="chapter-title"');
    const end = page.indexOf('<section class="connected"') > 0 ? page.indexOf('<section class="connected"') : page.indexOf('class="pager"');
    let prev = 0;
    for (const m of page.slice(start, end).matchAll(/<h([1-6])[\s>]/g)) {
      const level = Number(m[1]);
      assert.ok(level <= prev + 1, `${ch.id}: h${prev} followed by h${level}`);
      prev = level;
    }
  }
});

test('chapter pages carry Chapter and BreadcrumbList structured data', () => {
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    const ld = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/s.exec(page)[1]);
    const byType = Object.fromEntries(ld['@graph'].map((n) => [n['@type'], n]));
    assert.equal(byType.Chapter.url, `${SITE}${ch.id}/`, ch.id);
    const crumbs = byType.BreadcrumbList.itemListElement;
    assert.deepEqual(crumbs.map((c) => c.position), [1, 2]);
    assert.deepEqual(crumbs.map((c) => c.item), [SITE, `${SITE}${ch.id}/`], 'every crumb a real page (no #part fragment)');
    assert.equal(crumbs[1].name, ch.title);
  }
});

// Not a failure: an edit from the admin page may well use a syllable the book did not have,
// and it must not stop the deploy. The build warns, and the next test checks the fallback.
test('characters the book font lacks are reported (every page then pulls a CDN font)', (t) => {
  const gaps = missingChars(new URL('..', import.meta.url).pathname);
  assert.ok(Array.isArray(gaps), 'the font and its character list are in the repository');
  if (gaps.length) t.diagnostic(`${gaps.join(' ')}: run \`npm run fonts\`, or write a character only code needs as an escape (\\u2019)`);
});

test('pages load the book font from this site, and a CDN only while the font has gaps', () => {
  const gaps = missingChars(new URL('..', import.meta.url).pathname);
  // One URL for the font everywhere, with its own version: the preload, the stylesheet and the precache.
  const v = /thinkmany-sans\.woff2\?v=([0-9a-f]{10})/.exec(read('css/styles.css'))?.[1];
  assert.ok(v, 'the stylesheet asks for the versioned font');
  assert.equal(v, crypto.createHash('sha256').update(fs.readFileSync(path.join(out, 'assets/fonts/thinkmany-sans.woff2'))).digest('hex').slice(0, 10));
  assert.match(read('sw.js'), new RegExp(`"assets/fonts/thinkmany-sans\\.woff2\\?v=${v}"`), 'the font is precached for offline reading');
  for (const f of ['index.html', 'app.html', '404.html', 'ch01/index.html']) {
    const page = read(f);
    assert.equal((page.match(new RegExp(`rel="preload"[^>]*thinkmany-sans\\.woff2\\?v=${v}"`, 'g')) ?? []).length, 1, f);
    assert.equal(page.includes('cdn.jsdelivr.net/gh/orioncactus/pretendard'), gaps.length > 0, `${f}: CDN fallback only when the font lacks characters (${gaps.join(' ')})`);
  }
});

test('math is rendered by the build: no script needed, stylesheet only where there is math', () => {
  let withMath = 0;
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    const formulas = (page.match(/class="math[^"]*" data-rendered=""/g) ?? []).length;
    assert.ok(!/class="math[^"]*">/.test(page), `${ch.id}: TeX left for the browser`);
    assert.ok(!page.includes('katex-error'), `${ch.id}: a formula failed to render`);
    assert.equal(page.includes('js/vendor/katex/katex.min.css'), formulas > 0, `${ch.id}: KaTeX stylesheet`);
    assert.ok(!page.includes('cdn.jsdelivr.net/npm/katex'), ch.id);
    if (formulas) withMath++;
  }
  assert.ok(withMath >= 5, `${withMath} chapters with math`);
  assert.ok(fs.existsSync(path.join(out, 'js/vendor/katex/fonts/KaTeX_Main-Regular.woff2')));
  assert.ok(!read('sw.js').includes('vendor/katex'), 'KaTeX is not precached: most readers never need its script');
  assert.ok(!read('js/enhance.js').includes('cdn.jsdelivr.net/npm/katex'));
});

test('finishProse strips event handlers from tags and leaves the same words in text alone', () => {
  const html = '<p onclick="x()" class="a">once = true, online = "yes"</p><pre><code>only = 3</code></pre><img src="a.png" onerror=alert(1)>';
  assert.equal(finishProse(html), '<p class="a">once = true, online = "yes"</p><pre><code>only = 3</code></pre><img src="a.png">');
  assert.equal(finishProse('<h2 data-slug="가-나">가 나</h2><script>x</script><a href="javascript:x">y</a>'), '<h2 id="가-나">가 나</h2><a href="#">y</a>');
});

test('chapter pages carry the outline button and dialog for narrow screens', () => {
  const page = read('ch07/index.html');
  assert.match(page, /id="outline-btn"[^>]*aria-haspopup="dialog"/);
  assert.match(page, /<dialog class="help-dialog outline-dialog" id="outline-dialog" aria-labelledby="outline-title">/);
});

test('print styles reset the dark theme to paper colours', () => {
  const css = read('css/styles.css');
  const print = css.slice(css.indexOf('@media print'));
  assert.match(print, /:root,\s*:root\[data-theme='dark'\],\s*:root:not\(\[data-theme='light'\]\)\s*\{[^}]*--fg-body: #111;[^}]*color-scheme: light;/);
});

test('assets and links use the configured base path', () => {
  const home = read('index.html');
  assert.ok(home.includes('href="/book/css/styles.css?v='));
  assert.ok(home.includes('href="/book/ch01/"'));
  assert.ok(read('404.html').includes("var base = '/book/'"));
  const fonts = new Set(read('404.html').match(/[^"']+\.woff2[^"']*/g));
  assert.equal(fonts.size, 1, 'the 404 page preloads the font it uses: one address, one download');
});

test('sitemap, robots and service worker are generated', () => {
  const sitemap = read('sitemap.xml');
  assert.equal((sitemap.match(/<loc>/g) ?? []).length, book.chapters.length + 1);
  assert.ok(read('robots.txt').includes(`Sitemap: ${SITE}sitemap.xml`));
  const sw = read('sw.js');
  assert.doesNotMatch(sw, /__VERSION__|__PRECACHE__/);
  assert.match(sw, /"app\.html"/);
  // Precached exactly as pages request them, so the install reuses the page's downloads.
  const version = /href="[^"]*css\/styles\.css\?v=([^"]+)"/.exec(read('index.html'))[1];
  assert.match(sw, new RegExp(`"css/styles\\.css\\?v=${version}"`));
  assert.match(sw, new RegExp(`"js/app\\.js\\?v=${version}"`));
  assert.match(sw, new RegExp(`"js/offline\\.js\\?v=${version}"`));
  assert.doesNotMatch(sw, /"js\/app\.js"/, 'no unversioned duplicate');
  assert.doesNotMatch(sw, /"content\/(toc|search)\.json"/, 'search data is fetched when search opens, not at install');
  for (const m of sw.matchAll(/"([^"]+\?v=[^"]+)"/g)) assert.ok(fs.existsSync(path.join(out, m[1].split('?')[0])), m[1]);
});

test('search data: every chapter, split into the same sections as the outline', () => {
  const data = JSON.parse(read('content/search.json'));
  assert.deepEqual(data.chapters.map((c) => c.id), book.chapters.map((c) => c.id));
  const toc = JSON.parse(read('content/toc.json'));
  for (const c of data.chapters) {
    const ids = c.sections.map(([id]) => id).filter(Boolean);
    assert.deepEqual(ids, toc[c.id].map(([, , id]) => id), c.id);
    for (const [, , text] of c.sections) assert.equal(typeof text, 'string');
  }
});

test('the offline save panel knows the book size and the cache it fills', () => {
  const { totals } = JSON.parse(read('content/index.json'));
  assert.ok(totals.bytes > 1e6, 'markdown size for the estimate');
  assert.ok(read('ch01/index.html').includes('data-offline-panel'));
  const cacheName = (file) => /'(thinkmany-pages)'/.exec(fs.readFileSync(new URL(file, import.meta.url), 'utf8'))?.[1];
  assert.equal(cacheName('../js/offline.js'), cacheName('../sw.js'), 'offline.js and sw.js share the pages cache');
});

test('reference graph is symmetric and rendered as connected chapters', () => {
  for (const ch of book.chapters) {
    for (const r of ch.refs) assert.ok(r.backrefs.includes(ch), `${ch.id} -> ${r.id} has a backref`);
    assert.ok(!ch.refs.includes(ch), `${ch.id} does not reference itself`);
    if (ch.refs.length || ch.backrefs.length) assert.ok(read(`${ch.id}/index.html`).includes('class="connected"'), `${ch.id} connected block`);
  }
});

test('chapter pages use their own share card when it exists', () => {
  for (const ch of book.chapters) {
    const card = fs.existsSync(new URL(`../assets/og/${ch.id}.jpg`, import.meta.url));
    const expected = card ? `${SITE}assets/og/${ch.id}.jpg` : `${SITE}assets/og-image.jpg`;
    assert.ok(read(`${ch.id}/index.html`).includes(`<meta property="og:image" content="${expected}">`), ch.id);
  }
});

test('feed.xml is a well-formed Atom feed linked from every page', () => {
  const feed = read('feed.xml');
  assert.match(feed, /^<\?xml version="1.0" encoding="utf-8"\?>\n<feed xmlns="http:\/\/www.w3.org\/2005\/Atom"/);
  assert.equal((feed.match(/<entry>/g) ?? []).length, (feed.match(/<\/entry>/g) ?? []).length);
  for (const m of feed.matchAll(/<link href="([^"]+)"\/>/g)) assert.ok(m[1].startsWith(SITE), m[1]);
  assert.ok(read('index.html').includes(`href="${SITE}feed.xml"`));
});

test('reformatting commits in .git-blame-ignore-revs never count as an update', (t) => {
  const revs = fs.readFileSync(new URL('../.git-blame-ignore-revs', import.meta.url), 'utf8')
    .split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);
  assert.ok(revs.length > 0);
  const index = JSON.parse(read('content/index.json'));
  const feed = read('feed.xml');
  for (const rev of revs) {
    let date;
    try {
      date = execFileSync('git', ['show', '-s', '--format=%cI', rev], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    } catch {
      t.skip(`${rev} is not in this checkout`);
      continue;
    }
    for (const [id, c] of Object.entries(index.chapters)) assert.notEqual(c.updated, date, `${id} dated by ${rev}`);
    assert.ok(!feed.includes(rev.slice(0, 7)), `feed lists ${rev}`);
  }
});

test('no markdown syntax leaks into the text readers see (** or `)', () => {
  for (const ch of book.chapters) {
    const page = read(`${ch.id}/index.html`);
    // The prose only: a chapter title is plain text and shows its characters as typed.
    const end = page.indexOf('<section class="connected"') > 0 ? page.indexOf('<section class="connected"') : page.indexOf('class="pager"');
    const prose = page
      .slice(page.indexOf('id="prose"'), end)
      .replace(/<pre[\s\S]*?<\/pre>/g, '')
      .replace(/<code[\s\S]*?<\/code>/g, '')
      .replace(/<span class="katex[\s\S]*?<\/annotation>/g, '')
      .replace(/<[^>]+>/g, '');
    assert.ok(!prose.includes('**'), `${ch.id}: literal ** (bold that did not close)`);
    assert.doesNotMatch(prose, /`[^`\n]{1,60}`/, `${ch.id}: literal backticks (code inside raw HTML is not parsed: use <code>)`);
  }
});

test('no long dashes anywhere in the output pages', () => {
  for (const f of ['index.html', 'app.html', '404.html', 'feed.xml', ...book.chapters.map((c) => `${c.id}/index.html`)]) {
    assert.doesNotMatch(read(f), /[\u2013\u2014]/, f);
  }
});

test('build messages become GitHub annotations in Actions, plain lines elsewhere', async () => {
  const { report } = await import('../scripts/build.mjs');
  const lines = [];
  const log = console.log;
  console.log = (l) => lines.push(l);
  try {
    report('error', 'content/ch05-x.md:12: 문제\n둘째 줄 100%', { GITHUB_ACTIONS: 'true' });
    report('warning', 'content/ch05-x.md: 짝이 맞지 않음', { GITHUB_ACTIONS: 'true' });
    report('warning', 'README.md: 갱신하세요', { GITHUB_ACTIONS: 'true' });
    report('warning', '글꼴 없음', { GITHUB_ACTIONS: 'true' });
  } finally {
    console.log = log;
  }
  assert.deepEqual(lines, [
    '::error file=content/ch05-x.md,line=12::content/ch05-x.md:12: 문제%0A둘째 줄 100%25',
    '::warning file=content/ch05-x.md::content/ch05-x.md: 짝이 맞지 않음',
    '::warning file=README.md::README.md: 갱신하세요',
    '::warning::글꼴 없음',
  ]);
});

test('the web app manifest offers a maskable icon, and pages link the iOS icon', () => {
  const manifest = JSON.parse(read('manifest.webmanifest'));
  const maskable = manifest.icons.find((i) => i.purpose === 'maskable');
  assert.ok(maskable && fs.existsSync(path.join(out, maskable.src)), 'maskable icon present');
  for (const i of manifest.icons) assert.ok(fs.existsSync(path.join(out, i.src)), i.src);
  const png = fs.readFileSync(path.join(out, 'assets/icon-180.png'));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  assert.match(read('index.html'), /<link rel="apple-touch-icon" href="[^"]*assets\/icon-180\.png">/);
});

test('reader pages carry a Content-Security-Policy that allows their own inline scripts by hash only', () => {
  for (const f of ['index.html', 'app.html', '404.html', 'ch01/index.html', 'ch19/index.html']) {
    const page = read(f);
    const policy = /<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(page)?.[1];
    assert.ok(policy, f);
    assert.ok(page.indexOf('Content-Security-Policy') < page.indexOf('<script'), `${f}: the policy comes before any script`);
    const scriptSrc = policy.split('; ').find((d) => d.startsWith('script-src '));
    assert.ok(!scriptSrc.includes('unsafe-inline') && !scriptSrc.includes('unsafe-eval'), f);
    for (const m of page.matchAll(/<script(?![^>]*\bsrc=)(?![^>]*application\/ld\+json)[^>]*>([\s\S]*?)<\/script>/g)) {
      const hash = crypto.createHash('sha256').update(m[1]).digest('base64');
      assert.ok(scriptSrc.includes(`'sha256-${hash}'`), `${f}: inline script allowed by its hash`);
    }
  }
  // The admin page has its own policy (written in its file, not by the build): no inline scripts, the token only to GitHub.
  const admin = read('admin/index.html');
  assert.match(admin, /Content-Security-Policy" content="default-src 'self'; script-src 'self' https:\/\/cdn\.jsdelivr\.net\/npm\/easymde@2\.21\.0\/;[^"]*connect-src https:\/\/api\.github\.com;/);
  assert.doesNotMatch(admin, /<script(?![^>]*\bsrc=)[^>]*>/, 'no inline script on the admin page');
  assert.doesNotMatch(admin, /\son[a-z]+=/, 'no inline event handlers on the admin page');
  assert.match(read('admin/preview.html'), /Content-Security-Policy" content="default-src 'self'; script-src 'self';/);
  assert.match(withCsp('<meta charset="UTF-8"><link href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/x.css">'), /style-src 'self' 'unsafe-inline' https:\/\/cdn\.jsdelivr\.net; font-src 'self' https:\/\/cdn\.jsdelivr\.net/, 'the CDN only with the font fallback');
});

test('finishProse sees through character references and SVG animation in URLs', () => {
  for (const bad of ['<a href="&#106;avascript:alert(1)">x</a>', '<a href="javascript&colon;alert(1)">x</a>', '<a href="java&Tab;script:alert(1)">x</a>', '<a href="&#x6a;avascript:alert(1)">x</a>', '<svg><a xlink:href="javascript:alert(1)">x</a></svg>']) {
    assert.doesNotMatch(finishProse(bad), /javascript|&#|&colon;|&Tab;/i, bad);
  }
  assert.equal(finishProse('<svg><set attributeName="href" to="javascript:alert(1)"/></svg>'), '<svg></svg>');
  assert.equal(finishProse('<a href="https://example.com/?a=1&amp;b=2">ok</a>'), '<a href="https://example.com/?a=1&amp;b=2">ok</a>');
});
