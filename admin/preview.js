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
parent.postMessage({ type: 'preview-ready' }, location.origin);
