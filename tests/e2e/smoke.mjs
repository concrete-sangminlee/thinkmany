/**
 * Browser checks of the built site (_site/), run in CI after the build:
 *
 *   npm run build && npm run e2e
 *
 * Needs Playwright with Chromium, axe-core and EasyMDE (the admin page's
 * editor), which the repository does not depend on (CI installs them for this
 * step only):
 *
 *   npm i --no-save playwright axe-core easymde@2.21.0 && npx playwright install --with-deps chromium
 *
 * Covers what unit tests cannot: hydration of a prerendered page, moving
 * between chapters in the app, search, marks, the skip link, where focus and
 * the page go after a key or button, what dialogs leave behind, text size (screen and paper), the page's
 * Content-Security-Policy (nothing blocked), axe (WCAG A/AA) on the main
 * page types, and the admin page against a stand-in for GitHub's API.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const AXE = process.env.AXE_PATH ?? require.resolve('axe-core/axe.min.js');
/** A file of the editor: the installed one, else the one the page itself loads (its integrity hash checks either). */
function easymde(name) {
  try {
    return fs.readFileSync(require.resolve(`easymde/dist/${name}`));
  } catch {
    return execFileSync('curl', ['-fsSL', '--retry', '2', `https://cdn.jsdelivr.net/npm/easymde@2.21.0/dist/${name}`], { maxBuffer: 8 * 1024 * 1024 });
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SITE = path.join(ROOT, '_site');
const BASE = '/thinkmany/';
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.md': 'text/markdown; charset=utf-8', '.xml': 'application/xml', '.webmanifest': 'application/manifest+json' };

/**
 * What the server says instead of _site's files, to stand in for another deploy:
 * path -> body, sent with GitHub Pages' max-age. `down`: no answer at all.
 */
const other = new Map();
let down = false;

/** A static server for _site at /thinkmany/, like GitHub Pages (404.html for what is missing). */
function serve() {
  const server = http.createServer((req, res) => {
    if (down) return req.socket.destroy();
    const url = new URL(req.url, 'http://x');
    const instead = other.get(url.pathname.slice(BASE.length));
    if (instead) return res.writeHead(200, { 'content-type': TYPES[path.extname(url.pathname)], 'cache-control': 'max-age=600' }).end(instead);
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

async function page({ viewport = { width: 1280, height: 900 }, ...options } = {}) {
  const ctx = await browser.newContext({ viewport, ...options });
  const p = await ctx.newPage();
  p.errors = [];
  p.on('pageerror', (e) => p.errors.push(e.message));
  p.on('console', (m) => {
    if (m.type() === 'error' && !/status of 404/.test(m.text())) p.errors.push(m.text());
  });
  return p;
}

// The checks go where the manuscript has what they need: a chapter edited, moved
// or taken out on the admin page must not stop the deploy. `usual` is the
// chapter a check was written on; without it, the first one that will do.
const chapters = JSON.parse(fs.readFileSync(path.join(SITE, 'content/config.json'), 'utf8')).sections.flatMap((s) => s.subsections.map((c) => c.id));
const next = (id) => chapters[chapters.indexOf(id) + 1];
const facts = new Map();
const pick = (usual, ok = () => true) => [usual, ...chapters].find((id) => facts.has(id) && ok(facts.get(id), id));
/** Wait until the app shows chapter `id`. */
const shown = (p, id) => p.waitForFunction((id) => location.pathname.endsWith(`/${id}/`) && document.querySelector(`#prose[data-enhanced="${id}"]`), id);

try {
  {
    const p = await page();
    await p.goto(`${origin}${BASE}`);
    const found = await p.evaluate(
      ([base, ids]) =>
        Promise.all(
          ids.map(async (id) => {
            const doc = new DOMParser().parseFromString(await (await fetch(`${base}${id}/`)).text(), 'text/html');
            const all = (sel) => [...doc.querySelectorAll(`#prose ${sel}`)];
            return {
              sections: all('h2[id]').length,
              paragraphs: all('> p').filter((x) => x.firstChild?.nodeType === 3 && x.firstChild.data.length > 40).length,
              code: all('pre').length,
              boxes: all('pre, table').length,
              ticks: (all('.check-list label')[0]?.textContent.trim().length ?? 0) > 10,
              formula: all('p .math').some((x) => x.previousSibling?.nodeType === 3 && x.previousSibling.data.trim().length > 3),
            };
          }),
        ),
      [BASE, chapters],
    );
    chapters.forEach((id, i) => facts.set(id, found[i]));
  }
  /** An ordinary chapter, with one after it. */
  const main = pick('ch05', (f, id) => next(id) && f.sections > 4 && f.paragraphs > 2);
  const ticks = pick('ch05', (f) => f.ticks);
  const formula = pick('ch24', (f) => f.formula);

  // 1. Hydration, in-app navigation, no errors, nothing blocked by the CSP.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    check(await p.$eval('#prose', (el) => el.querySelectorAll('h2[id]').length > 3), 'a prerendered chapter has its sections');
    await p.click('.pager a[rel="next"]');
    await shown(p, next(main));
    check(true, 'moving to the next chapter renders it in the app');
    await p.goBack();
    await shown(p, main);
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
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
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
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    await p.evaluate(() => scrollTo(0, 3000));
    await p.keyboard.press('Tab');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(300);
    const toast = await p.$eval('#toast', (t) => (t.classList.contains('is-visible') ? t.textContent : ''));
    check(!toast, 'the skip link shows no error', toast);
  }

  // 5. J and K step through the sections, stop them under the top bar and take focus along.
  const quiet = { reducedMotion: 'reduce' }; // scrolling is done at once
  const focused = (p) => p.evaluate(() => document.activeElement.id || document.activeElement.className || document.activeElement.tagName);
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${pick('ch33', (f) => f.sections > 3)}/`, { waitUntil: 'networkidle' });
    const at = () => p.evaluate(() => [...document.querySelectorAll('#prose h2[id]')].indexOf(document.activeElement));
    const steps = [];
    for (const key of ['j', 'j', 'j', 'k']) {
      await p.keyboard.press(key);
      await p.waitForTimeout(150);
      steps.push(await at());
    }
    check(steps.join() === '0,1,2,1', 'J and K step through the sections, focus with them', steps.join());
    const top = await p.evaluate(() => Math.round(document.activeElement.getBoundingClientRect().top));
    check(Math.abs(top - 72) <= 2, 'a section stops right under the top bar', `${top}px`);
  }

  // 6. Another text size keeps the paragraph being read in place; code follows it; paper does not.
  const code = pick('ch22', (f) => f.code && f.sections > 3);
  if (!code) console.log('skip a larger text size: no chapter has code');
  else {
    const p = await page({ ...quiet, viewport: { width: 390, height: 844 } });
    await p.goto(`${origin}${BASE}${code}/`, { waitUntil: 'networkidle' });
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight / 2));
    await p.waitForTimeout(400);
    await p.evaluate(() => {
      window.block = [...document.querySelector('#prose').children].find((el) => el.getBoundingClientRect().bottom > 72);
    });
    const top = () => p.evaluate(() => window.block.getBoundingClientRect().top);
    const size = (sel) => p.$eval(sel, (el) => parseFloat(getComputedStyle(el).fontSize));
    const before = await top();
    const small = await size('.prose pre');
    await p.keyboard.press('=');
    await p.keyboard.press('=');
    await p.waitForTimeout(400);
    const after = await top();
    check(Math.abs(after - before) < 5, 'a larger text size keeps the reading place', `${before} -> ${after}`);
    check((await size('.prose pre')) > small * 1.15, 'code grows with the text size');
    await p.emulateMedia({ media: 'print' });
    check(Math.abs((await size('.prose')) - 14) < 0.1, 'paper has one text size', `${await size('.prose')}px`);
  }

  // 7. Finishing a chapter with Space never puts focus on the message's button.
  {
    const p = await page(quiet);
    const id = pick('ch48', (f) => f.sections > 3);
    await p.addInitScript((id) => localStorage.setItem('tm:progress', JSON.stringify({ [id]: { p: 0.9, done: false, s: 99999, at: '', t: 1 } })), id);
    await p.goto(`${origin}${BASE}${id}/`, { waitUntil: 'networkidle' });
    await p.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    await p.waitForSelector('#toast.is-visible .toast-action');
    for (let i = 0; i < 3; i++) await p.keyboard.press('Space');
    await p.waitForTimeout(300);
    const done = await p.evaluate((id) => JSON.parse(localStorage.getItem('tm:progress'))[id].done, id);
    check(done === true && (await focused(p)) !== 'toast-action', 'Space at the end of a chapter does not undo 완독');
  }

  // 8. A message from inside a dialog is shown in it, also after the dialog was drawn again.
  {
    const p = await page({ ...quiet, permissions: ['clipboard-read', 'clipboard-write'] });
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    for (const n of [0, 1]) {
      await p.evaluate((k) => {
        const t = [...document.querySelectorAll('#prose > p')].map((x) => x.firstChild).filter((x) => x?.nodeType === 3 && x.data.length > 40)[k * 2];
        const r = document.createRange();
        r.setStart(t, 2);
        r.setEnd(t, 20);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
      }, n);
      await p.waitForSelector('.mark-bar:not([hidden]) [data-act="mark"]');
      await p.keyboard.press('h');
    }
    await p.click('#display-btn');
    await p.click('[data-open-library]');
    await p.click('[data-marks="open"]');
    const inDialog = () =>
      p.evaluate(() => {
        const t = document.querySelector('#toast');
        const r = t?.getBoundingClientRect();
        // The toast lets clicks through: look at what holds it, not at the point.
        return Boolean(t?.closest('dialog.marks-dialog') && t.classList.contains('is-visible') && t.textContent.includes('복사') && r.height > 20);
      });
    await p.click('[data-md="copy"]');
    await p.waitForTimeout(200);
    const first = await inDialog();
    await p.click('.marks-dialog [data-remove]'); // draws the dialog again
    await p.click('[data-md="copy"]');
    await p.waitForTimeout(200);
    check(first && (await inDialog()), 'a message from a dialog shows in the dialog', `${first}`);
    await p.click('.marks-dialog [data-close]');
    await p.waitForTimeout(100);
    // Closed with the library still open: the toast goes there, then back to the page.
    check(await p.evaluate(() => document.querySelector('#toast')?.parentElement.id === 'library-dialog'), 'the message moves on when its dialog closes');
    await p.click('#library-dialog [data-close]');
    await p.waitForTimeout(100);
    check(await p.evaluate(() => document.querySelector('#toast')?.parentElement === document.body), 'and back to the page');
    check(p.errors.length === 0, 'no page errors around dialogs', p.errors.join(' | '));
  }

  // 9. Controls that hide or redraw themselves hand focus on; Esc closes the settings from their button.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    await p.focus('[data-filter="bookmarks"]');
    await p.keyboard.press('Enter');
    check(await p.evaluate(() => document.activeElement.matches('[data-filter="bookmarks"][aria-pressed="true"]')), 'the sidebar filter keeps focus');
    await p.focus('[data-filter="all"]');
    await p.keyboard.press('t');
    check((await focused(p)) === 'menu-btn', 'folding the sidebar hands focus to its button', await focused(p));
    await p.evaluate(() => scrollTo(0, 4000));
    await p.waitForTimeout(100);
    await p.evaluate(() => scrollTo(0, 3500));
    await p.waitForSelector('#to-top.is-visible');
    await p.focus('#to-top');
    await p.keyboard.press('Enter');
    check((await focused(p)) === 'main', '"to top" hands focus to the content', await focused(p));
    await p.focus('#display-btn');
    await p.keyboard.press('Enter');
    await p.focus('#display-btn'); // Shift+Tab back to it
    const open = await p.$eval('#display-menu', (m) => !m.hidden);
    await p.keyboard.press('Escape');
    check(open && (await p.$eval('#display-menu', (m) => m.hidden)), 'Esc closes the settings from their button');
  }

  // 10. The resume box: both ways out leave focus in the text.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    const id = await p.$$eval('#prose h2[id]', (hs) => hs[4].id);
    const resume = async () => {
      await p.goto(`${origin}${BASE}`, { waitUntil: 'networkidle' });
      await p.evaluate(([ch, at]) => localStorage.setItem('tm:progress', JSON.stringify({ [ch]: { p: 0.4, done: false, s: 60, at, t: 1 } })), [main, id]);
      await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    };
    await resume();
    await p.focus('#resume [data-go]');
    await p.keyboard.press('Enter');
    check((await focused(p)) === id, '이어 읽기 moves focus to the section', await focused(p));
    await resume();
    await p.focus('#resume [data-dismiss]');
    await p.keyboard.press('Enter');
    check((await focused(p)) === 'chapter-title', 'closing the resume box leaves focus on the title', await focused(p));
  }

  // 11. Phones: the open drawer takes all it covers out of the tab order; its links are a finger tall.
  {
    const p = await page({ ...quiet, viewport: { width: 390, height: 800 }, hasTouch: true, isMobile: true });
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    await p.click('#menu-btn');
    const inert = () => p.evaluate(() => ['#main', '.topbar', '.skip-link', '#to-top', '.listen-bar', '.mark-bar'].filter((s) => document.querySelector(s)?.inert).length);
    const covered = await p.evaluate(() => (document.querySelector('.listen-bar') ? 6 : 5)); // no bar where the browser cannot speak
    check((await inert()) === covered, 'the open drawer makes what it covers inert', `${await inert()} of ${covered}`);
    const small = await p.$$eval('.toc-link, .sidebar .segmented button', (els) => els.filter((el) => el.getBoundingClientRect().height < 39.5).length);
    check(!small, 'drawer links are 40 px tall on touch screens', `${small} smaller`);
    await p.setViewportSize({ width: 1280, height: 900 });
    await p.waitForTimeout(100);
    check((await inert()) === 0, 'a window grown to desktop width leaves nothing inert', `${await inert()}`);
  }

  // 12. Tables and code are tab stops only where they scroll.
  const most = Math.max(...[...facts.values()].map((f) => f.boxes));
  for (const width of [1366, 390]) {
    const p = await page({ ...quiet, viewport: { width, height: 844 } });
    await p.goto(`${origin}${BASE}${pick('ch16', (f) => f.boxes >= Math.min(8, most))}/`, { waitUntil: 'networkidle' });
    await p.addStyleTag({ content: '#prose, #prose * { content-visibility: visible !important; }' }); // lay out all of it
    await p.waitForTimeout(300);
    const r = await p.$$eval('.table-wrap, .codeblock > pre', (els) => {
      const seen = els.filter((el) => el.clientWidth);
      const scrolls = (el) => el.scrollWidth > el.clientWidth + 1;
      return { n: seen.filter(scrolls).length, wrong: seen.filter((el) => scrolls(el) !== (el.tabIndex === 0 && el.hasAttribute('tabindex'))).length };
    });
    check(!r.wrong && (width > 1000 || r.n > 0), `boxes that scroll, and only those, are tab stops (${width}px)`, JSON.stringify(r));
  }

  // 13. Forced colours, dark: marks have an opaque system background, the passage read aloud an outline.
  {
    const p = await page({ ...quiet, forcedColors: 'active', colorScheme: 'dark' });
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    const r = await p.evaluate(() => {
      const el = document.querySelector('#prose p');
      el.innerHTML = '<mark class="reader-mark">a</mark><mark class="search-hit">b</mark>';
      el.classList.add('is-speaking');
      return { marks: [...el.children].map((m) => getComputedStyle(m).backgroundColor), outline: getComputedStyle(el).outlineStyle };
    });
    check(r.marks.every((c) => /^rgb\(/.test(c)) && r.outline === 'solid', 'forced colours keep marks readable', JSON.stringify(r));
  }

  // 14. J pressed again while the page still scrolls goes on from where it was going.
  {
    const p = await page();
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    for (let i = 0; i < 4; i++) {
      await p.keyboard.press('j');
      await p.waitForTimeout(150);
    }
    const at = () => p.evaluate(() => [...document.querySelectorAll('#prose h2[id]')].indexOf(document.activeElement));
    const down = await at();
    await p.keyboard.press('k');
    check(down === 3 && (await at()) === 2, 'quick J presses are not lost', `${down}, ${await at()}`);
  }

  // The same on a phone at an unhurried pace: a long scroll takes about a second there.
  {
    const p = await page({ viewport: { width: 390, height: 844 } });
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    const steps = [];
    for (let i = 0; i < 5; i++) {
      await p.keyboard.press('j');
      steps.push(await p.evaluate(() => [...document.querySelectorAll('#prose h2[id]')].indexOf(document.activeElement)));
      await p.waitForTimeout(850);
    }
    check(steps.join() === '0,1,2,3,4', 'nor are presses while a long scroll ends', steps.join());
  }
  // But a page scrolled with another key in between goes on from where it is.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    await p.keyboard.press('j');
    await p.waitForTimeout(100);
    await p.keyboard.press('End');
    await p.waitForTimeout(300);
    await p.keyboard.press('k');
    await p.waitForTimeout(100);
    const at = await p.evaluate(() => [...document.querySelectorAll('#prose h2[id]')].indexOf(document.activeElement));
    check(at > 1, 'J, End, K goes to a section near the end', `${at}`);
  }

  const openDialogs = (p) => p.$$eval('dialog[open]', (ds) => ds.map((d) => d.id || d.className).join());
  const select = (p, sel, a, b) =>
    p.evaluate(
      ([sel, a, b]) => {
        const el = document.querySelector(sel);
        const t = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, (n) => (n.data.trim().length >= b ? 1 : 3)).nextNode();
        el.scrollIntoView({ block: 'center' });
        const r = document.createRange();
        if (t) {
          const from = t.data.search(/\S/);
          r.setStart(t, from + a);
          r.setEnd(t, from + b);
        } else r.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
      },
      [sel, a, b],
    );

  // 15. A mark opened from 내 서재 is not left under the library, here or from another chapter.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    await select(p, '#prose > p', 2, 20);
    await p.waitForSelector('.mark-bar:not([hidden]) [data-act="mark"]');
    await p.keyboard.press('h');
    for (const from of [main, next(main)]) {
      await p.goto(`${origin}${BASE}${from}/`, { waitUntil: 'networkidle' });
      await p.click('#display-btn');
      await p.click('[data-open-library]');
      await p.click('[data-marks="open"]');
      await p.click('.marks-dialog .mark-list li a');
      await shown(p, main);
      await p.waitForSelector('#prose mark.reader-mark');
      await p.waitForTimeout(300);
      const open = await openDialogs(p);
      const on = await p.evaluate(() => document.activeElement.matches('mark.reader-mark'));
      check(!open && on, `a mark opened from the library is in view (from ${from})`, `${open} ${await focused(p)}`);
    }
  }

  // 16. A click on a mark in a checklist opens its bar and leaves the tick alone.
  if (!ticks) console.log('skip marks and ticks in a checklist: no chapter has one');
  else {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${ticks}/`, { waitUntil: 'networkidle' });
    await select(p, '#prose .check-list label', 0, 6);
    await p.waitForSelector('.mark-bar:not([hidden]) [data-act="mark"]');
    await p.keyboard.press('h');
    await p.waitForSelector('.check-list label mark.reader-mark');
    await p.evaluate(() => getSelection().removeAllRanges());
    await p.waitForTimeout(300);
    await p.click('.check-list label mark.reader-mark');
    const ticked = () => p.$eval('.check-list label input', (b) => b.checked);
    const bar = await p.$eval('.mark-bar', (b) => !b.hidden);
    check(bar && !(await ticked()), 'a mark in a checklist opens without ticking the box', `bar ${bar}`);
    await p.click('.check-list label input');
    check(await ticked(), 'the box itself still ticks');
  }

  // 17. A formula alone offers no underline (none could be drawn); with words around it, it does.
  if (!formula) console.log('skip a formula alone: no chapter has one in a sentence');
  else {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${formula}/`, { waitUntil: 'networkidle' });
    const offered = async (words) => {
      await p.evaluate((words) => {
        const m = [...document.querySelectorAll('#prose p .math')].find((x) => x.previousSibling?.nodeType === 3 && x.previousSibling.data.trim().length > 3);
        m.scrollIntoView({ block: 'center' });
        const r = document.createRange();
        r.selectNode(m);
        if (words) r.setStart(m.previousSibling, 0);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
      }, words);
      await p.waitForTimeout(400);
      return p.$eval('.mark-bar', (b) => !b.hidden);
    };
    const alone = await offered(false);
    check(!alone && (await offered(true)), 'a formula alone cannot be underlined', `${alone}`);
  }

  // 18. Ticks and 완독 from another tab, or from an imported file, show on the open chapter.
  if (ticks) {
    const a = await page(quiet);
    await a.goto(`${origin}${BASE}${ticks}/`, { waitUntil: 'networkidle' });
    const b = await a.context().newPage();
    await b.goto(`${origin}${BASE}${ticks}/`, { waitUntil: 'networkidle' });
    await b.click('.check-list label input');
    await b.click('[data-done="true"]');
    const synced = await a.waitForFunction(() => document.querySelector('.check-list label input').checked && document.querySelector('[data-done="false"]'), null, { timeout: 3000 }).catch(() => null);
    check(synced, 'a tick and 완독 in one tab show in the other');
    const keys = await a.evaluate((id) => JSON.parse(localStorage.getItem(`tm:checks:${id}`)), ticks);
    const load = async (p) => {
      await p.click('#display-btn');
      await p.click('[data-open-library]');
      await p.waitForTimeout(300); // the module behind the panel loads now
      await p.setInputFiles('[data-sync-file]', { name: 'h.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ app: 'thinkmany', v: 1, checks: { [ticks]: keys }, marks: { [ticks]: [{ id: 'aaaa1111', q: '없는 문장', note: '메모', t: 1 }] } })) });
      await p.click('[data-merge]');
      await p.waitForTimeout(200);
    };
    const c = await page(quiet);
    await c.goto(`${origin}${BASE}${ticks}/`, { waitUntil: 'networkidle' });
    await load(c);
    check(await c.$eval('.check-list label input', (x) => x.checked), 'imported ticks show at once');
    // Storage full: say that not all of it was saved.
    const d = await page(quiet);
    await d.goto(`${origin}${BASE}${ticks}/`, { waitUntil: 'networkidle' });
    await d.evaluate(() => {
      for (let size = 1 << 22; size; size >>= 1) {
        try {
          for (let i = 0; ; i++) localStorage.setItem(`fill${size}-${i}`, 'x'.repeat(size));
        } catch {}
      }
    });
    await load(d);
    check(/다 저장하지 못했습니다/.test(await d.$eval('#toast', (t) => t.textContent)), 'an import that does not fit says so');
  }

  // 19. Back closes an open dialog along with the page it was about.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}${main}/`, { waitUntil: 'networkidle' });
    for (const [name, key] of [['search', '/'], ['help', 'Shift+?']]) {
      await p.click('.pager a[rel="next"]');
      await shown(p, next(main));
      await p.keyboard.press(key);
      const open = await openDialogs(p);
      await p.goBack();
      await shown(p, main);
      check(open === `${name}-dialog` && !(await openDialogs(p)), `Back closes the ${name} dialog`, `${open} ${await openDialogs(p)}`);
    }
  }

  // 20. Search: compounds without a space, chapter numbers, decomposed Hangul, and Enter before the list has caught up.
  {
    const p = await page(quiet);
    await p.goto(`${origin}${BASE}`, { waitUntil: 'networkidle' });
    const first = () => p.$eval('#search-results [role="option"]', (a) => new URL(a.href).pathname).catch(() => '');
    const type = async (q) => {
      if (!(await openDialogs(p))) await p.keyboard.press('/');
      await p.fill('#search-input', q);
      await p.waitForTimeout(500);
    };
    await type('논문');
    await p.waitForSelector('#search-results [data-body="1"]', { timeout: 15000 });
    const [a, b, c] = ['ch31', 'ch05', 'ch08'].map((id) => pick(id));
    const number = (id) => Number(id.slice(2));
    for (const [q, where] of [[`${number(a)}장`, a], [`제${number(b)}장`, b], [`${number(c)}`, c]]) {
      await type(q);
      check((await first()) === `${BASE}${where}/`, `searching ${q} finds that chapter first`, await first());
    }
    await type('논문'.normalize('NFD'));
    check((await p.$$('#search-results [data-body="1"]')).length > 5, 'decomposed Hangul finds the same');
    await type('연구노트');
    const lit = await p.$$eval('#search-results mark', (ms) => ms.map((m) => m.textContent));
    check(lit.includes('연구 노트'), 'a compound without a space is found, and lit whole', lit.slice(0, 5).join());
    await p.click('#search-results [data-body="1"]');
    await p.waitForSelector('#prose mark.search-hit');
    check(/^연구 ?노트$/.test(await p.$eval('#prose mark.search-hit', (m) => m.textContent)), 'and lit on the page it opens');

    // Landing on the word as typed, past a looser match before it. Not on a chapter: any may lose its words.
    const landed = await p.evaluate(async (base) => {
      const { highlightTerms } = await import(`${base}js/enhance.js`);
      const root = document.createElement('div');
      root.innerHTML = '<p>대학원 생활</p><p>모든 대학원생에게</p>';
      const hit = highlightTerms(root, null, ['대학원생']);
      return `${hit.textContent} of ${root.querySelectorAll('mark').length}`;
    }, BASE);
    check(landed === '대학원생 of 2', 'a result opens on the word as typed, not on a looser match', landed);

    await type('가'.repeat(5000)); // a paste gone wrong: the errors are looked at below
    check((await p.$$('#search-results [role="option"]')).length === 0, 'a very long word finds nothing, quietly');
    await type('논문');
    await p.fill('#search-input', 'Zotero');
    await p.keyboard.press('Enter');
    await p.waitForFunction(() => !document.querySelector('dialog[open]'));
    await p.waitForFunction(() => /zotero/i.test(document.activeElement?.closest('h1, h2, h3, mark.search-hit')?.textContent ?? ''), null, { timeout: 5000 }).then(
      () => check(true, 'Enter right after typing opens a result of what was typed'),
      async () => check(false, 'Enter right after typing opens a result of what was typed', `${p.url()} ${await focused(p)}`),
    );
    const url = p.url();
    await type('논문');
    await p.fill('#search-input', '없는낱말조합');
    await p.keyboard.press('Enter');
    await p.waitForTimeout(500);
    check(p.url() === url && (await openDialogs(p)) === 'search-dialog', 'and nothing when there is none', p.url());
    check(p.errors.length === 0, 'no page errors in search', p.errors.join(' | '));
  }

  // 21. A deploy adds a chapter: a reader who was here before can open it at once, and offline later.
  {
    const file = (f) => fs.readFileSync(path.join(SITE, f), 'utf8');
    const config = JSON.parse(file('content/config.json'));
    const index = JSON.parse(file('content/index.json'));
    const added = config.sections.findLast((s) => s.subsections.length).subsections.pop();
    for (const x of config.paths ?? []) x.chapters = x.chapters.filter((id) => id !== added.id);
    delete index.chapters[added.id];
    const before = () => {
      other.set('content/config.json', JSON.stringify(config));
      other.set('content/index.json', JSON.stringify(index));
    };
    const shows = (p) => p.evaluate((id) => !!document.querySelector('#prose') && !!document.querySelector(`#sidebar a[href*="/${id}/"]`), added.id);
    const shells = (p) => p.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('thinkmany-shell-')));

    const a = await page(quiet);
    before();
    await a.goto(`${origin}${BASE}`, { waitUntil: 'networkidle' });
    const had = await a.evaluate((id) => !!document.querySelector(`#sidebar a[href*="/${id}/"]`), added.id);
    other.clear();
    await a.goto(`${origin}${BASE}${added.id}/`, { waitUntil: 'networkidle' });
    check(!had && (await shows(a)), 'a new chapter opens while the browser still holds the old index', await a.title());

    const b = await page(quiet);
    before();
    other.set('sw.js', file('sw.js').replace(/VERSION = '\w+'/, "VERSION = 'before'"));
    await b.goto(`${origin}${BASE}`, { waitUntil: 'networkidle' });
    // The app registers the worker over HTTPS only; here the test does.
    await b.evaluate(async (base) => {
      await navigator.serviceWorker.register(`${base}sw.js`);
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
    }, BASE);
    other.clear();
    await b.goto(`${origin}${BASE}${added.id}/`, { waitUntil: 'networkidle' });
    await b.evaluate(async () => {
      const taken = new Promise((resolve) => navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true }));
      await (await navigator.serviceWorker.getRegistration()).update();
      await taken;
    });
    await b.reload({ waitUntil: 'networkidle' });
    // The source files, published for a moment before a deploy: their sw.js must not take over.
    other.set('sw.js', fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8'));
    const refused = await b.evaluate(async () => {
      const reg = await navigator.serviceWorker.getRegistration();
      const worker = await reg.update().then((r) => r.installing ?? r.waiting, () => null);
      if (worker?.state === 'installing') await new Promise((resolve) => worker.addEventListener('statechange', resolve, { once: true }));
      return !reg.waiting && (!worker || worker.state === 'redundant');
    });
    other.clear();
    check(refused, 'the unbuilt sw.js is not installed');
    down = true;
    await b.reload({ waitUntil: 'load' });
    await b.waitForTimeout(500);
    check((await shells(b)).length === 2 && (await shows(b)), 'offline, a saved new chapter opens although an older deploy is cached too', `${await b.title()} ${await shells(b)}`);
    down = false;
    await a.context().close();
    await b.context().close();
  }

  // 22. axe on the main page types, light and dark.
  for (const [where, dark] of [['', false], [`${pick('ch03')}/`, false], [`${pick('ch19')}/`, true], ['nope/', false]]) {
    const p = await page({ bypassCSP: true });
    if (dark) await p.emulateMedia({ colorScheme: 'dark' });
    await p.goto(`${origin}${BASE}${where}`, { waitUntil: 'networkidle' });
    await p.addScriptTag({ path: AXE });
    const r = await p.evaluate(() => axe.run({ runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] }));
    check(!r.violations.length, `axe: /${where || ''}${dark ? ' (dark)' : ''}`, r.violations.map((v) => `${v.id} x${v.nodes.length}`).join(', '));
  }

  // 23. The admin page against a stand-in for GitHub's API: files in memory, a new sha for each write.
  {
    const MDE = 'https://cdn.jsdelivr.net/npm/easymde@2.21.0/dist/';
    const config = fs.readFileSync(path.join(SITE, 'content/config.json'), 'utf8');
    const [one, two] = JSON.parse(config).sections.flatMap((s) => s.subsections);
    const third = chapters[2]; // what their text links to

    /** The page logged in, its GitHub (`gh`), and what it asked (`p.dialogs`, all accepted unless p.answer is false). */
    const admin = async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });
      let n = 0;
      const gh = {
        files: new Map(),
        puts: [], // { name, content, sha, message, status }
        gate: null, // a promise: writes wait for it
        reads: null, // the same for reads of chapters
        down: false,
        status: 0, // answer every request with this instead
        put(name, content) {
          gh.files.set(name, { content, sha: `sha-${++n}` });
          return gh.files.get(name).sha;
        },
        /** Hold requests of a kind until the returned function is called. */
        hold(kind) {
          let go;
          gh[kind] = new Promise((resolve) => (go = resolve));
          return () => {
            gh[kind] = null;
            go();
          };
        },
      };
      gh.put('config.json', config);
      for (const c of [one, two]) gh.put(c.file, `# 리드\n\n## 절\n\n${c.id} 원래 글, ${third}를 보라.\n`);
      // Nothing here may reach the real GitHub: every other host is refused. The last matching route wins.
      await ctx.route((url) => url.origin !== origin, (r) => r.abort());
      await ctx.route((url) => url.href.startsWith(MDE), async (r) => {
        const name = path.basename(new URL(r.request().url()).pathname);
        await r.fulfill({ body: easymde(name), contentType: TYPES[path.extname(name)], headers: { 'access-control-allow-origin': '*' } });
      });
      await ctx.route(/^https:\/\/api\.github\.com\//, async (r) => {
        if (gh.down) return r.abort();
        const req = r.request();
        const url = new URL(req.url());
        const json = (status, body) => r.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
        if (gh.status) return json(gh.status, { message: 'no' });
        if (url.pathname === '/user') return json(200, { login: 'concrete-sangminlee' });
        const name = /\/contents\/content\/?(.*)$/.exec(url.pathname)[1];
        if (req.method() === 'PUT') {
          const { content, sha, message } = req.postDataJSON();
          const text = Buffer.from(content, 'base64').toString('utf8');
          await gh.gate;
          const conflict = gh.files.get(name)?.sha !== sha;
          gh.puts.push({ name, content: text, sha, message, status: conflict ? 409 : 200 });
          return conflict ? json(409, { message: 'conflict' }) : json(200, { content: { sha: gh.put(name, text) } });
        }
        if (!name) return json(200, [...gh.files.keys()].map((f) => ({ name: f })));
        const f = gh.files.get(name); // as it is when asked for, however late the answer
        if (name.endsWith('.md')) await gh.reads;
        return f ? json(200, { content: Buffer.from(f.content).toString('base64'), sha: f.sha }) : json(404, { message: 'Not Found' });
      });
      const p = await ctx.newPage();
      p.dialogs = [];
      p.answer = true;
      p.on('dialog', (d) => {
        p.dialogs.push(d.type() === 'beforeunload' ? 'beforeunload' : d.message());
        return p.answer ? d.accept() : d.dismiss();
      });
      await p.goto(`${origin}${BASE}admin/`, { waitUntil: 'load' });
      await p.fill('#token-input', 'test-token');
      await p.click('#login-btn');
      await p.waitForSelector('#app:not([hidden])');
      return { p, gh };
    };
    const open = async (p, ch) => {
      await p.click(`.file-item[data-file="${ch.file}"]`);
      await opened(p, ch);
    };
    const opened = (p, ch) => p.waitForFunction((f) => document.querySelector('#editor-filename').textContent === f, ch.file);
    const text = (p) => p.$eval('.CodeMirror', (el) => el.CodeMirror.getValue());
    const append = (p, s) => p.$eval('.CodeMirror', (el, s) => el.CodeMirror.replaceRange(s, { line: el.CodeMirror.lineCount(), ch: 0 }), s);
    const toast = (p, words) => p.waitForFunction((w) => [...document.querySelectorAll('.toast')].some((t) => t.textContent.includes(w)), words);
    const until = async (what) => {
      for (let i = 0; i < 100 && !what(); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    };
    const title = (id) => `input[aria-label="${id} 제목"]`;

    // Saving a chapter; opening another before the save ends.
    {
      const { p, gh } = await admin();
      await open(p, one);
      const sha = gh.files.get(one.file).sha;
      await append(p, '더한 글\n');
      await p.fill('#save-summary', '예시 추가');
      await p.check('#save-boost');
      const release = gh.hold('gate');
      await p.click('#save-btn');
      await p.click(`.file-item[data-file="${two.file}"]`);
      await p.waitForTimeout(300);
      release();
      await opened(p, two);
      const [put] = gh.puts;
      check(put.sha === sha && put.message === `docs: ${one.id} 보강 - 예시 추가` && put.content.endsWith('더한 글\n'), 'admin: a chapter is saved with its sha and message', JSON.stringify(put));
      const status = await p.textContent('#editor-status');
      check(!p.dialogs.length && !status && (await p.isDisabled('#save-btn')), 'admin: a chapter opened during a save asks nothing and is unmodified', `${p.dialogs} ${status}`);
      await append(p, '둘째 글\n');
      await p.click('#save-btn');
      await toast(p, '저장되었습니다');
      await until(() => gh.puts.length === 2);
      check(gh.puts[1]?.name === two.file && gh.puts[1].status === 200, 'admin: and saves with its own sha', JSON.stringify(gh.puts[1]));

      // The other order: the save starts while the next chapter is already loading.
      const read = gh.hold('reads');
      await p.click(`.file-item[data-file="${one.file}"]`);
      await append(p, '셋째 글\n');
      const write = gh.hold('gate');
      await p.click('#save-btn');
      read();
      await p.waitForTimeout(300);
      write();
      await opened(p, one);
      await append(p, '넷째 글\n');
      await p.click('#save-btn');
      await until(() => gh.puts.length === 4);
      check(!p.dialogs.length && gh.puts[3]?.status === 200, 'admin: also when the save starts while the next chapter loads', `${p.dialogs} ${JSON.stringify(gh.puts.slice(2))}`);

      // The open chapter clicked again, and saved before that older reading arrives.
      const late = gh.hold('reads');
      await p.click(`.file-item[data-file="${one.file}"]`);
      await append(p, '읽는 동안 쓴 글\n');
      await p.click('#save-btn');
      await until(() => gh.puts.length === 5);
      await p.waitForSelector('#editor-status.saved');
      late();
      await p.waitForTimeout(300);
      const kept = (await text(p)).includes('읽는 동안 쓴 글');
      await append(p, '그 뒤에 쓴 글\n');
      await p.click('#save-btn');
      await until(() => gh.puts.length === 6);
      check(kept && !p.dialogs.length && gh.puts[5]?.status === 200, 'admin: a late reading of the open chapter does not undo a save', `${kept} ${p.dialogs} ${gh.puts[5]?.status}`);

      // Changed elsewhere, and text the build would reject.
      gh.put(one.file, '# 리드\n\n다른 곳에서 고침\n');
      await append(p, '다섯째 글\n');
      await p.click('#save-btn');
      await toast(p, '다른 곳에서 먼저 수정');
      const mine = await text(p);
      check(mine.includes('다섯째 글') && (await p.evaluate(() => navigator.clipboard.readText())) === mine, 'admin: a conflict keeps the text and copies it');
      const before = gh.puts.length;
      await append(p, '\n<div class="highlight-box">\n**굵게** $x$\n</div>\n\n$\\frac{a}{b$\n');
      await p.click('#save-btn');
      await until(() => p.dialogs.length);
      check(gh.puts.length === before && /\*\*굵게\*\*/.test(p.dialogs[0]) && /수식/.test(p.dialogs[0]), 'admin: text the build would reject is not saved', p.dialogs[0]);
      await p.context().close();
    }

    // The table of contents: an edit during a save, a conflict, a chapter number that was in use.
    {
      const { p, gh } = await admin();
      await p.click('[data-mode="toc"]');
      const saved = () => JSON.parse(gh.files.get('config.json').content).sections.flatMap((s) => s.subsections);
      for (const c of saved()) if (!gh.files.has(c.file)) gh.put(c.file, '# 글\n');
      await p.fill(title(one.id), '첫 제목');
      const release = gh.hold('gate');
      await p.click('#save-toc-btn');
      await p.fill(title(two.id), '둘째 제목');
      await p.waitForTimeout(200);
      release();
      await toast(p, '목차가 저장되었습니다');
      check(saved()[0].title === '첫 제목' && saved()[1].title === two.title, 'admin: the table of contents is saved as it was when asked');
      p.answer = false; // stay on the page
      await p.evaluate(() => setTimeout(() => location.reload()));
      await until(() => p.dialogs.length);
      check(p.dialogs.includes('beforeunload') && (await p.inputValue(title(two.id))) === '둘째 제목', 'admin: an edit typed during the save still counts as unsaved', p.dialogs.join());

      const elsewhere = JSON.parse(gh.files.get('config.json').content);
      elsewhere.sections[0].title = '밖에서 고친 파트';
      gh.put('config.json', JSON.stringify(elsewhere));
      p.answer = true;
      p.dialogs.length = 0;
      await p.click('#save-toc-btn');
      await toast(p, '최신 목차를 불러왔습니다');
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      check(/클립보드에 복사해/.test(p.dialogs[0]) && copied.includes('둘째 제목'), 'admin: a conflict copies the edited table of contents', p.dialogs[0]);
      await p.fill(title(two.id), '다시 고친 제목');
      await p.click('#save-toc-btn');
      await until(() => saved()[1].title === '다시 고친 제목');
      check(saved()[1].title === '다시 고친 제목' && gh.files.get('config.json').content.includes('밖에서 고친 파트'), 'admin: and the next save works, with the other change kept');

      const save = async (done) => {
        await p.waitForSelector('#save-toc-btn:not([disabled])');
        await p.click('#save-toc-btn');
        await until(done);
      };
      const had = new Set(saved().map((c) => c.id)); // by id: the book may have a chapter still called 새 장
      const last = [...had].sort().at(-1);
      const add = () => p.click('[data-act="add-sub"][data-si="0"]');
      const added = () => saved().filter((c) => !had.has(c.id)).map((c) => c.id).join();
      await add();
      await save(() => added());
      const first = added();
      await p.click(`.toc-sub-item:has(${title(first)}) [data-act="delete-sub"]`);
      await save(() => !added());
      await add();
      await save(() => added());
      check(first > last && added() > first && gh.files.has(`${added()}-new.md`), 'admin: the number of a removed chapter is not given out again', `${last} ${first} ${added()}`);
      await p.context().close();
    }

    // The token outlives a dropped connection, not a refusal.
    {
      const { p, gh } = await admin();
      const kept = () => p.evaluate(() => sessionStorage.length);
      for (const [what, value] of [['down', true], ['status', 502]]) {
        gh[what] = value;
        await p.reload();
        await p.waitForSelector('#login-retry:not([hidden])');
        check((await kept()) === 1 && (await p.isVisible('#login-error')) && !/Failed to fetch/.test(await p.textContent('#login-error')), `admin: the token survives a failed request (${what})`, await p.textContent('#login-error'));
        gh[what] = 0;
        await p.click('#login-retry');
        await p.waitForSelector('#app:not([hidden])');
      }
      gh.status = 401;
      await p.reload();
      await p.waitForFunction(() => document.querySelector('#login-error').textContent);
      check((await kept()) === 0 && !(await p.isVisible('#login-retry')), 'admin: a refused token is dropped');
      await p.context().close();
    }

    // The preview: the site's own links, and it stays when one is followed.
    {
      const { p } = await admin();
      await open(p, one);
      await p.click('.editor-toolbar button.side-by-side');
      const frame = p.frameLocator('iframe.site-preview');
      const link = frame.locator('a.xref');
      const href = await link.getAttribute('href');
      const [tab] = await Promise.all([p.context().waitForEvent('page'), link.click()]);
      await tab.waitForLoadState();
      check(href === `${BASE}${third}/` && new URL(tab.url()).pathname === href, 'admin: a chapter link in the preview opens that chapter in a new tab', `${href} ${tab.url()}`);
      check((await tab.evaluate(() => sessionStorage.getItem('tm_admin_token'))) === null, 'admin: which does not get the token');
      await frame.locator('h2 a.anchor').first().click({ force: true });
      await append(p, '\n미리 보기에 나올 글\n');
      await frame.getByText('미리 보기에 나올 글').waitFor({ timeout: 5000 }).then(
        () => check(p.context().pages().length === 2, 'admin: the preview goes on after a link'),
        () => check(false, 'admin: the preview goes on after a link'),
      );
      await p.context().close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
