/**
 * Browser checks of the built site (_site/), run in CI after the build:
 *
 *   npm run build && npm run e2e
 *
 * Needs Playwright with Chromium and axe-core, which the repository does not
 * depend on (CI installs them for this step only):
 *
 *   npm i --no-save playwright axe-core && npx playwright install --with-deps chromium
 *
 * Covers what unit tests cannot: hydration of a prerendered page, moving
 * between chapters in the app, search, marks, the skip link, the page's
 * Content-Security-Policy (nothing blocked), and axe (WCAG A/AA) on the main
 * page types.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE = process.env.AXE_PATH ?? require.resolve('axe-core/axe.min.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE = path.join(ROOT, '_site');
const BASE = '/thinkmany/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' };

/** A static server for _site at /thinkmany/, like GitHub Pages (404.html for what is missing). */
function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!url.pathname.startsWith(BASE)) return res.writeHead(404).end();
    let file = path.join(SITE, decodeURIComponent(url.pathname.slice(BASE.length)));
    if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
      if (!url.pathname.endsWith('/')) return res.writeHead(301, { location: url.pathname + '/' }).end();
      file = path.join(file, 'index.html');
    }
    const found = fs.existsSync(file);
    if (!found) file = path.join(SITE, '404.html');
    res.writeHead(found ? 200 : 404, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(fs.readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

let failures = 0;
function check(ok, what, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${!ok && detail ? `: ${detail}` : ''}`);
  if (!ok) failures++;
}

const server = await serve();
const origin = `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch();

async function page({ viewport = { width: 1280, height: 900 }, bypassCSP = false } = {}) {
  const ctx = await browser.newContext({ viewport, bypassCSP });
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/status of 404/.test(m.text())) p.errors.push(m.text());
  });
  return p;
}

try {
  // 1. Hydration, in-app navigation, no errors, nothing blocked by the CSP.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}ch05/`, { waitUntil: 'networkidle' });
    check(await p.$eval('#prose', (el) => el.querySelectorAll('h2[id]').length > 3), 'a prerendered chapter has its sections');
    await p.click('.pager a[rel="next"]');
    await p.waitForFunction(() => !location.pathname.endsWith('/ch05/') && document.querySelector('#prose h2[id]'));
    check(true, 'moving to the next chapter renders it in the app');
    await p.goBack();
    await p.waitForFunction(() => location.pathname.endsWith('/ch05/'));
    check(p.errors.length === 0, 'no page errors or CSP violations', p.errors.join(' | '));
  }

  // 2. Search: titles and body text.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}`, { waitUntil: 'networkidle' });
    await p.keyboard.press('/');
    await p.fill('#search-input', '논문 읽기');
    await p.waitForFunction(() => document.querySelectorAll('#search-results [role="option"]').length > 3, null, { timeout: 15000 });
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => /\/ch\d\d\//.test(location.pathname));
    check(true, 'search finds and opens a result');
  }

  // 3. Marks: select, underline, survives a reload.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}ch05/`, { waitUntil: 'networkidle' });
    await p.evaluate(() => {
      const t = [...document.querySelectorAll('#prose p')].map((x) => x.firstChild).find((n) => n?.nodeType === 3 && n.data.length > 40);
      const r = document.createRange();
      r.setStart(t, 2);
      r.setEnd(t, 30);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
    });
    await p.waitForSelector('.mark-bar:not([hidden]) [data-act="mark"]');
    await p.keyboard.press('h');
    await p.reload({ waitUntil: 'networkidle' });
    check((await p.$$('#prose mark.reader-mark')).length > 0, 'a mark survives a reload');
  }

  // 4. The skip link moves focus to the content without an error message.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}ch05/`, { waitUntil: 'networkidle' });
    await p.evaluate(() => scrollTo(0, 3000));
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(300);
    const toast = await p.$eval('#toast', (t) => (t.classList.contains('is-visible') ? t.textContent : ''));
    check(!toast, 'the skip link shows no error', toast);
  }

  // 5. axe on the main page types, light and dark.
  for (const [where, dark] of [['', false], ['ch03/', false], ['ch19/', true], ['nope/', false]]) {
    const p = await page({ bypassCSP: true });
    if (dark) await p.emulateMedia({ colorScheme: 'dark' });
    await p.goto(`${origin}${BASE}${where}`, { waitUntil: 'networkidle' });
    await p.addScriptTag({ path: AXE });
    const r = await p.evaluate(() => axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
    check(!r.violations.length, `axe: /${where || ''}${dark ? ' (dark)' : ''}`, r.violations.map((v) => `${v.id} x${v.nodes.length}`).join(', '));
  }
} finally {
  await browser.close();
  server.close();
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
