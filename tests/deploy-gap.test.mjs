/** While a deploy is under way: /404.html ("updating") and what sw.js does with it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');
const updating = read('404.html');
const SCOPE = 'https://example.org/thinkmany/';

/**
 * sw.js in a sandbox: `saved` is what its page cache holds, `shells` the shell
 * caches of several deploys (oldest first), `answer` what the network says
 * (nothing: offline).
 */
function worker({ source = read('sw.js'), saved = {}, shells = {}, answer } = {}) {
  const on = {};
  const stores = new Map(Object.entries({ ...shells, 'thinkmany-pages': saved }).map(([name, files]) => [name, new Map(Object.entries(files))]));
  const store = stores.get('thinkmany-pages');
  const find = (s, k) => (s.has(k.url ?? k) ? new Response(s.get(k.url ?? k)) : undefined);
  const caches = {
    open: async (name) => {
      if (!stores.has(name)) stores.set(name, new Map());
      const s = stores.get(name);
      return { put: async (k, r) => s.set(k.url ?? k, await r.text()), match: async (k) => find(s, k), addAll: async () => {}, keys: async () => [] };
    },
    keys: async () => [...stores.keys()],
    // Like the browser: the cache made first answers first.
    match: async (k) => [...stores.values()].map((s) => find(s, k)).find(Boolean),
  };
  const network = async () => {
    if (!answer) throw new TypeError('offline');
    return answer;
  };
  const self = { registration: { scope: SCOPE }, addEventListener: (type, fn) => (on[type] = fn), skipWaiting: async () => {} };
  vm.runInNewContext(source, { self, caches, fetch: network, URL, Response, setTimeout: () => {}, Promise });
  const open = async (path, mode = 'navigate') => {
    let reply;
    on.fetch({ request: { method: 'GET', mode, url: SCOPE + path }, respondWith: (r) => (reply = r) });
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

test("offline, this deploy's shell answers before an older one", async () => {
  const shell = (which) => ({ [`${SCOPE}content/index.json`]: `${which} index`, [`${SCOPE}app.html`]: `${which} app` });
  const sw = worker({ shells: { 'thinkmany-shell-old': { ...shell('old'), [`${SCOPE}js/app.js?v=old`]: 'old code' }, 'thinkmany-shell-__VERSION__': shell('new') } });
  assert.equal(await (await sw.open('content/index.json', 'cors')).text(), 'new index');
  assert.equal(await (await sw.open('ch07/')).text(), 'new app', 'a page never opened');
  assert.equal(await (await sw.open('js/app.js?v=old', 'cors')).text(), 'old code', 'an older page still finds its own code');
});

test('sw.js as it is in the repository refuses to install; built, it installs', async () => {
  // Refused through waitUntil: a browser installs a worker whose listener merely throws.
  let done;
  worker().on.install({ waitUntil: (p) => (done = p) });
  await assert.rejects(done, /has not been built/);
  worker({ source: read('sw.js').replace('/*__PRECACHE__*/', '"app.html"') }).on.install({ waitUntil: (p) => (done = p) });
  await done;
});

test("the updating page waits for the built site at the site's address", () => {
  const { pathname } = new URL(JSON.parse(read('content/config.json')).siteUrl);
  assert.ok(updating.includes(`fetch('${pathname}app.html?`));
});

test('cancelling the source-file deploy never waits for an earlier run', () => {
  const workflow = read('.github/workflows/keep-online.yml').replace(/^\s*#.*$/gm, '');
  assert.match(workflow, /pages-build-deployment/);
  assert.doesNotMatch(workflow, /concurrency:/);
});
