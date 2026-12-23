/**
 * Service worker: offline reading for 연구 많이 된다.
 *
 * scripts/build.mjs fills in VERSION and PRECACHE. Every path is resolved
 * against the registration scope, so the same file works at
 * https://concrete-sangminlee.github.io/thinkmany/ and on the dev server.
 *
 * - Files whose URL carries a "?v=" never change: the cache answers them
 *   first (the install step stores this deploy's; the last few deploys' are
 *   kept, so a page saved earlier runs with its own code).
 * - Everything else same-origin is network-first, so a deploy is visible on
 *   the next load; responses are cached as they arrive.
 * - Pages, chapter markdown and the search data go to a cache that outlives
 *   deploys (a book saved for offline reading), keyed without query strings
 *   so links with ?utm=... do not pile up copies.
 * - Offline, a chapter page or markdown file opened before is served from
 *   the cache (and on a connection slower than 4 s, too). Any other page
 *   falls back to app.html, the empty reader shell.
 * - While a deploy is under way GitHub Pages may answer every page with the
 *   repository's 404.html ("updating"): a saved copy is shown instead.
 * - Fonts and KaTeX are served from this site, so they follow the same rules.
 *   Cross-origin requests are left alone.
 */
const VERSION = '__VERSION__';
const PRECACHE = [/*__PRECACHE__*/];

const SHELL = `thinkmany-shell-${VERSION}`;
const PAGES = 'thinkmany-pages';
// Earlier deploys' code is kept a while: a page saved before a deploy goes on
// running the code it was built with (old HTML with new code can break).
const KEEP_SHELLS = 3;
const scope = new URL(self.registration.scope);
const shellUrl = new URL('app.html', scope).href;

self.addEventListener('install', (event) => {
  // The source file, not the build's (served for a moment during a deploy): keep the worker in charge.
  // Only a rejected waitUntil stops an install: an error thrown here would not.
  if (!PRECACHE.length) return event.waitUntil(Promise.reject(new Error('sw.js has not been built')));
  event.waitUntil(
    caches
      .open(SHELL)
      .then((cache) => cache.addAll(PRECACHE.map((p) => new URL(p, scope).href)))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Shell caches in the order they were made (oldest first): keep the newest few.
      const keys = await caches.keys();
      const shells = keys.filter((k) => k.startsWith('thinkmany-shell-') && k !== SHELL);
      const order = JSON.parse((await (await caches.match(new URL('__shells__', scope).href))?.text()) ?? '[]').filter((k) => shells.includes(k));
      const known = [...order, ...shells.filter((k) => !order.includes(k)), SHELL];
      const keep = known.slice(-KEEP_SHELLS);
      await Promise.all(keys.filter((k) => k.startsWith('thinkmany-') && k !== PAGES && !keep.includes(k)).map((k) => caches.delete(k)));
      const pages = await caches.open(PAGES);
      await pages.put(new URL('__shells__', scope).href, new Response(JSON.stringify(keep)));
      await self.clients.claim();
    })(),
  );
});

/** Files a saved book needs (math, search data): kept with the pages, across deploys. */
const KEPT = /\/js\/vendor\/katex\/|\/content\/(search|toc)\.json$/;

/** One cache key per page: /ch05, /ch05/ and /ch05/index.html are the same page. */
function pageKey(url) {
  let path = url.pathname.replace(/index\.html$/, '');
  if (!path.endsWith('/') && !/\.[a-z0-9]+$/i.test(path.split('/').pop())) path += '/';
  return url.origin + path;
}

const keyFor = (request, url) => (request.mode === 'navigate' ? pageKey(url) : url.origin + url.pathname);

/**
 * This deploy's shell first: caches.match() alone asks the oldest cache first,
 * and an earlier deploy's index.json does not know the newest chapters.
 */
async function fromShells(request) {
  return (await (await caches.open(SHELL)).match(request)) ?? (await caches.match(request));
}

async function fromCache(request, url) {
  if (request.mode === 'navigate') return caches.match(pageKey(url));
  return (await fromShells(request)) ?? (await caches.match(request, { ignoreSearch: true }));
}

/** The "updating" page a deploy may show for a moment (404.html at the repository root). */
async function isUpdating(response) {
  if (response.status !== 404 || !/html/.test(response.headers.get('content-type') ?? '')) return false;
  return (await response.clone().text()).includes('name="thinkmany-updating"');
}

async function networkFirst(request) {
  const url = new URL(request.url);
  // A versioned file never changes: any deploy's copy, from the cache first.
  if (url.searchParams.has('v')) {
    const hit = await caches.match(request);
    if (hit) return hit;
  }
  const keep = request.mode === 'navigate' || /\.md$/.test(url.pathname) || KEPT.test(url.pathname);
  const network = fetch(request).then(async (response) => {
    if (await isUpdating(response)) return (await fromCache(request, url)) ?? response;
    if (response.ok) {
      const stored = response.clone();
      caches.open(keep ? PAGES : SHELL).then(async (cache) => {
        if (keep && url.searchParams.has('v')) {
          // A versioned file kept across deploys (search data): this version only, not the old ones.
          for (const old of await cache.keys()) if (new URL(old.url).pathname === url.pathname) await cache.delete(old);
          return cache.put(request, stored);
        }
        // Long-lived entries are stored without their query string.
        return cache.put(keep ? keyFor(request, url) : request, stored);
      });
    }
    return response;
  });
  network.catch(() => {}); // a late failure after the cache answered is not an error
  // On a weak connection, a page saved before answers after a few seconds instead of hanging.
  const slow = request.mode === 'navigate' ? new Promise((resolve) => setTimeout(resolve, 4000)).then(() => fromCache(request, url)) : null;
  try {
    const first = slow ? await Promise.race([network, slow.then((r) => r ?? network)]) : await network;
    return first;
  } catch (err) {
    const cached = await fromCache(request, url);
    if (cached) return cached;
    if (request.mode === 'navigate') {
      const shell = await fromShells(shellUrl);
      if (shell) return shell;
    }
    throw err;
  }
}

// The app asks for the page it was opened on (fetched before this worker was
// in charge) and what that page used, so a first visit can be read offline.
self.addEventListener('message', (event) => {
  if (event.data?.type !== 'keep' || !Array.isArray(event.data.urls)) return;
  event.waitUntil(
    caches.open(PAGES).then((cache) =>
      Promise.all(
        event.data.urls.slice(0, 40).map(async (href) => {
          const url = new URL(href, scope);
          if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
          const page = url.pathname.endsWith('/') || url.pathname.endsWith('.html');
          // A versioned file is stored the way a page load stores it: with its ?v=, one version only.
          const versioned = !page && url.searchParams.has('v');
          const key = page ? pageKey(url) : versioned ? url.href : url.origin + url.pathname;
          if (await cache.match(key)) return;
          const response = await fetch(page ? url.origin + url.pathname : url.href).catch(() => null);
          if (!response?.ok) return;
          if (versioned) for (const old of await cache.keys()) if (new URL(old.url).pathname === url.pathname) await cache.delete(old);
          await cache.put(key, response);
        }),
      ),
    ),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(scope.pathname)) return;
  if (url.pathname.startsWith(new URL('admin/', scope).pathname)) return;
  if (url.pathname.endsWith('.epub')) return; // a download, not part of reading (and 2.7 MB)
  event.respondWith(networkFirst(request));
});
