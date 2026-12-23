/**
 * Browser side of the book model: fetches config.json + index.json once and
 * caches chapter markdown for the session.
 */
import { createBook, applyToc } from './lib/book-model.js';

/** Site root, derived from where this module is served (…/js/book.js -> …/). */
export const ROOT = new URL('../', import.meta.url);

export async function loadBook() {
  const configUrl = new URL('content/config.json', ROOT);
  const indexUrl = new URL('content/index.json', ROOT);
  let [config, index] = await Promise.all([fetchJSON(configUrl), fetchJSON(indexUrl).catch(() => null)]);
  // The browser may keep both for 10 minutes (GitHub Pages' max-age): after a
  // deploy they can lack the new chapter this very page holds. Ask once more,
  // past that cache; if it fails (offline), go on with what there is.
  const here = document.querySelector('#view')?.dataset.prerendered;
  if (here && here !== 'home' && !config.sections.some((s) => s.subsections.some((c) => c.id === here))) {
    const fresh = { cache: 'reload' };
    [config, index] = await Promise.all([fetchJSON(configUrl, fresh), fetchJSON(indexUrl, fresh)]).catch(() => [config, index]);
  }
  const book = createBook(config, index);
  // Versions of the big data files (see the build): the URL changes only when the file does.
  book.assets = index?.assets ?? {};
  let tocLoad = null;
  /** Outlines of every chapter, for heading search. Fetched once, on demand. */
  book.ensureToc = () => (tocLoad ??= fetchJSON(versioned('content/toc.json', book.assets.toc)).then((toc) => applyToc(book, toc)).catch(() => {}));
  return book;
}

/** A data file's URL, with its version when the book knows it. */
export function versioned(file, v) {
  const url = new URL(file, ROOT);
  if (v) url.searchParams.set('v', v);
  return url;
}

const cache = new Map();

export function chapterUrl(ch) {
  return new URL(`content/${ch.file}`, ROOT).href;
}

/** Fetch a chapter's markdown once per session. */
export function fetchChapter(ch) {
  if (!cache.has(ch.id)) {
    const p = fetch(chapterUrl(ch)).then((r) => {
      if (!r.ok) throw new Error(`${r.status} ${ch.file}`);
      return r.text();
    });
    p.catch(() => cache.delete(ch.id));
    cache.set(ch.id, p);
  }
  return cache.get(ch.id);
}

async function fetchJSON(url, init) {
  const r = await fetch(url, init);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  return r.json();
}
