/** While a deploy is under way: /404.html ("updating") and what sw.js does with it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const updating = read('404.html');
const SCOPE = 'https://example.org/thinkmany/';

/** sw.js in a sandbox: `saved` is what its caches hold, `answer` what the network says. */
function worker({ source = read('sw.js'), saved = {}, answer } = {}) {
  const on = {};
  const store = new Map(Object.entries(saved));
  const cache = { put: async (k, r) => store.set(k.url ?? k, await r.text()), addAll: async () => {}, keys: async () => [] };
  const caches = {
    open: async () => cache,
    keys: async () => [],
    match: async (k) => (store.has(k.url ?? k) ? new Response(store.get(k.url ?? k)) : undefined),
  };
  const self = { registration: { scope: SCOPE }, addEventListener: (type, fn) => (on[type] = fn), skipWaiting: async () => {} };
  vm.runInNewContext(source, { self, caches, fetch: async () => answer, URL, Response, setTimeout: () => {}, Promise });
  const open = async (path) => {
    let reply;
    on.fetch({ request: { method: 'GET', mode: 'navigate', url: SCOPE + path }, respondWith: (r) => (reply = r) });
    return reply;
  };
  return { on, open, store };
}

const html = (body, status) => new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

test('during a deploy a page opened before comes from the cache', async () => {
  const sw = worker({ saved: { [`${SCOPE}ch05/`]: 'saved ch05' }, answer: html(updating, 404) });
  const r = await sw.open('ch05/');
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'saved ch05');
});

test('a page never opened shows the updating page, and it is not saved', async () => {
  const sw = worker({ answer: html(updating, 404) });
  const r = await sw.open('ch06/');
  assert.equal(r.status, 404);
  assert.match(await r.text(), /새 내용을 올리는 중입니다/);
  assert.equal(sw.store.size, 0);
});

test("the site's own 404 is shown even when an old copy is saved", async () => {
  const sw = worker({ saved: { [`${SCOPE}ch99/`]: 'old' }, answer: html(read('templates/404.html'), 404) });
  assert.equal((await sw.open('ch99/')).status, 404);
});

test('sw.js as it is in the repository refuses to install; built, it installs', async () => {
  assert.throws(() => worker().on.install({ waitUntil() {} }), /has not been built/);
  let done;
  worker({ source: read('sw.js').replace('/*__PRECACHE__*/', '"app.html"') }).on.install({ waitUntil: (p) => (done = p) });
  await done;
});

test("the updating page waits for the built site at the site's address", () => {
  const { pathname } = new URL(JSON.parse(read('content/config.json')).siteUrl);
  assert.ok(updating.includes(`fetch('${pathname}app.html?`));
});
