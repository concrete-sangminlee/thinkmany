/** The admin editor's preview frame (admin/preview.html): renders what the editor sends. */
import { renderMarkdown } from '../js/render.js';
import { enhance } from '../js/enhance.js';
import { setBase } from '../js/lib/paths.js';

setBase(new URL('../', location.href).pathname);
const prose = document.getElementById('prose');

addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.source !== parent) return;
  const { md, id, titles } = e.data ?? {};
  if (typeof md !== 'string') return;
  const { html } = renderMarkdown(md, { titles: new Map(titles ?? []), current: id ?? '' });
  prose.innerHTML = html;
  delete prose.dataset.enhanced; // a fresh render: enhance it again
  enhance(prose, id ?? 'preview');
});

// A link must not take the frame away from the preview: other pages open in a new tab
// (noopener: it gets no copy of this tab's sessionStorage, where the token is).
document.addEventListener('click', (e) => {
  const a = e.target.closest('a[href]');
  if (!a) return;
  const url = new URL(a.getAttribute('href'), location.href);
  // A heading's copy link and a link to a place in this text (#...) scroll to it.
  const here = a.classList.contains('anchor') || (url.hash && url.href.split('#')[0] === location.href.split('#')[0]);
  e.preventDefault();
  if (here) document.getElementById(decodeURIComponent(url.hash.slice(1)))?.scrollIntoView();
  else window.open(url.href, '_blank', 'noopener');
});
parent.postMessage({ type: 'preview-ready' }, location.origin);
