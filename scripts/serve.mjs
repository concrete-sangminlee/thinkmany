#!/usr/bin/env node
/**
 * Local preview: builds _site/ and serves it at http://localhost:8000/thinkmany/,
 * the same path layout as GitHub Pages. Rebuilds when sources change.
 *
 *   node scripts/serve.mjs [--port 8000] [--host 0.0.0.0]
 *
 * It listens on this computer only (127.0.0.1) unless --host says otherwise,
 * for example to open the preview from a phone on the same network.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_site');
const args = process.argv.slice(2);
const PORT = Number(args.includes('--port') ? args[args.indexOf('--port') + 1] : process.env.PORT || 8000);
const HOST = args.includes('--host') ? args[args.indexOf('--host') + 1] : '127.0.0.1';
const BASE = '/thinkmany/';
const SITE_URL = `http://localhost:${PORT}${BASE}`;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.epub': 'application/epub+zip',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

/**
 * Each build runs in a fresh process, so edits to the build scripts and to
 * the modules the build shares with the browser (js/views.js, js/lib/) show
 * up too, not only content. Changes during a build queue one more build.
 */
let building = null;
let again = false;
function rebuild() {
  if (building) {
    again = true;
    return building;
  }
  building = new Promise((resolve) => {
    execFile(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, env: { ...process.env, SITE_URL } }, (err, _stdout, stderr) => {
      if (err) console.error(`빌드 실패\n${stderr.trim() || err.message}`);
      else {
        if (stderr.trim()) console.warn(stderr.trim());
        console.log(`[${new Date().toLocaleTimeString('ko-KR')}] 빌드 완료`);
      }
      resolve();
    });
  }).then(() => {
    building = null;
    if (again) {
      again = false;
      return rebuild();
    }
  });
  return building;
}

await rebuild();

let timer = null;
const schedule = () => {
  clearTimeout(timer);
  timer = setTimeout(rebuild, 150);
};
const WATCHED = ['content', 'css', 'js', 'templates', 'assets', 'admin', 'scripts', 'sw.js', 'manifest.webmanifest'];
for (const item of WATCHED) {
  try {
    fs.watch(path.join(ROOT, item), { recursive: true }, schedule).on('error', () => {});
  } catch {
    /* missing: the poll below still covers it */
  }
}

/**
 * fs.watch can stop reporting after a branch switch replaces watched folders,
 * leaving a preview that silently never rebuilds. A cheap poll of every
 * file's size and mtime (a few hundred files) catches what it misses.
 */
function signature() {
  let sig = '';
  const walk = (p) => {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      return;
    }
    if (st.isDirectory()) for (const f of fs.readdirSync(p).sort()) walk(path.join(p, f));
    else sig += `${p}:${st.size}:${st.mtimeMs};`;
  };
  for (const item of WATCHED) walk(path.join(ROOT, item));
  return sig;
}
let lastSignature = signature();
setInterval(() => {
  const now = signature();
  if (now !== lastSignature) {
    lastSignature = now;
    schedule();
  }
}, 2000).unref();

http
  .createServer((req, res) => {
    const url = new URL(req.url, SITE_URL);
    if (!url.pathname.startsWith(BASE)) {
      res.writeHead(302, { location: BASE });
      return res.end();
    }
    let rel;
    try {
      rel = decodeURIComponent(url.pathname.slice(BASE.length));
    } catch {
      res.writeHead(400); // a malformed %-escape must not take the server down
      return res.end();
    }
    let file = path.join(OUT, rel);
    // Inside _site only: "_site2/..." shares the prefix but is another folder.
    if (file !== OUT && !file.startsWith(OUT + path.sep)) {
      res.writeHead(403);
      return res.end();
    }
    let found;
    let body;
    try {
      if (fs.existsSync(file) && fs.statSync(file).isDirectory()) {
        if (!url.pathname.endsWith('/')) {
          res.writeHead(301, { location: `${url.pathname}/${url.search}` });
          return res.end();
        }
        file = path.join(file, 'index.html');
      }
      found = fs.existsSync(file);
      if (!found) file = path.join(OUT, '404.html');
      body = fs.readFileSync(file);
    } catch {
      // _site is being rebuilt (it is emptied first): ask the browser to come back in a moment.
      res.writeHead(503, { 'content-type': 'text/plain; charset=utf-8', 'retry-after': '1', 'cache-control': 'no-cache' });
      return res.end('다시 빌드하는 중입니다. 잠시 뒤 새로고침하세요.');
    }
    res.writeHead(found ? 200 : 404, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  })
  .listen(PORT, HOST, () => console.log(`${SITE_URL} 에서 보는 중 (Ctrl+C로 종료)`));
