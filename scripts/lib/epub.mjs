/**
 * The EPUB 3 edition of the book, written by the build next to the site
 * (_site/thinkmany.epub), so a reader can take the whole book to an e-reader
 * or a reading app and read it there, with that app's own fonts and notes.
 *
 * It is made from the same rendered chapters as the site, adapted to e-readers:
 * math as MathML, tabs laid out one after another under their labels,
 * checkboxes as ☐, links between chapters pointing inside the book.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zip } from './zip.mjs';
import { toXhtml } from './xhtml.mjs';
import { escapeHtml } from '../../js/lib/markdown.js';

export const EPUB_FILE = 'thinkmany.epub';

const BOOK = {
  title: '연구 많이 된다. 잘 때도 생각날 거야',
  subtitle: '대학원생 연구 가이드',
  author: 'Sang Min Lee',
};

const xml = (s) => escapeHtml(String(s ?? ''));

/** A stable urn:uuid for the book (same site, same id across editions, as readers expect). */
function bookId(site) {
  const h = crypto.createHash('sha1').update(`thinkmany:${site}`).digest('hex');
  return `urn:uuid:${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${((parseInt(h[16], 16) & 3) | 8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** "2026-04-24T22:19:07+09:00" -> "2026-04-24T13:19:07Z" (the form dcterms:modified requires). */
const utc = (iso) => new Date(iso).toISOString().replace(/\.\d{3}Z$/, 'Z');

const page = (title, body, { bodyClass = '' } = {}) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="ko" xml:lang="ko">
<head>
  <meta charset="UTF-8"/>
  <title>${xml(title)}</title>
  <link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
${body}
</body>
</html>
`;

/**
 * Site HTML -> e-reader HTML (still HTML; toXhtml makes it XML after this).
 * `base` is the site's path prefix ("/thinkmany/"), used to find its links.
 */
export function adaptForEpub(html, { base, chapterIds }) {
  let out = html;
  // Tabs: no script in a book, so every panel shows, each under its tab's label.
  out = out.replace(/<div class="tab-buttons">([\s\S]*?)<\/div>\s*/g, (_, buttons) => {
    const labels = {};
    for (const m of buttons.matchAll(/<button[^>]*data-tab="([^"]+)"[^>]*>([\s\S]*?)<\/button>/g)) labels[m[1]] = m[2].trim();
    return `<!--tabs:${encodeURIComponent(JSON.stringify(labels))}-->`;
  });
  out = out.replace(/<!--tabs:([^>]*?)-->([\s\S]*?)(?=<!--tabs:|$)/g, (_, json, rest) => {
    const labels = JSON.parse(decodeURIComponent(json));
    return rest.replace(/<div class="tab-content( active)?" id="([^"]+)">/g, (m, active, id) =>
      labels[id] ? `<div class="tab-content" id="${id}"><p class="tab-label">${labels[id]}</p>` : m,
    );
  });
  // Checkboxes cannot be ticked in most readers: show the box as a character.
  out = out.replace(/<input\b[^>]*type="checkbox"[^>]*>/g, (m) => `<span class="box">${/\schecked(?=[\s=/>])/.test(m) ? '☑' : '☐'}</span>`);
  // Math: readers without MathML show unknown elements' text, so the TeX
  // source kept in <annotation> would be read as part of the sentence. Move
  // it to alttext (what MathML readers and screen readers use instead).
  out = out.replace(/<math([^>]*)>([\s\S]*?)<\/math>/g, (_, attrs, inner) => {
    const tex = /<annotation encoding="application\/x-tex">([\s\S]*?)<\/annotation>/.exec(inner)?.[1];
    const body = inner.replace(/<annotation\b[\s\S]*?<\/annotation>/g, '');
    return `<math${attrs}${tex && !/\salttext=/.test(attrs) ? ` alttext="${tex.replace(/"/g, '&quot;')}"` : ''}>${body}</math>`;
  });
  // The site's math wrappers carry the TeX as a tooltip: noise in a book.
  out = out.replace(/(<(?:span|div) class="math[^"]*")([^>]*)>/g, (_, open, attrs) => `${open}${attrs.replace(/\s(?:title|data-rendered)(?:="[^"]*")?/g, '')}>`);
  // Links into the site: to the chapter files of this book; the rest to the web site.
  out = out.replace(/href="([^"]*)"/g, (m, href) => {
    if (!href.startsWith(base)) return m;
    const rest = href.slice(base.length);
    const hit = /^(ch\d{2})\/(?:#(.*))?$/.exec(rest);
    if (hit && chapterIds.has(hit[1])) return `href="${hit[1]}.xhtml${hit[2] ? `#${hit[2]}` : ''}"`;
    return m;
  });
  return out;
}

/**
 * Build the .epub. `chapters`: [{ id, num, title, lead, html, updated, part }]
 * in book order (html: the chapter's rendered prose with math as MathML).
 * `edited`: when the text last changed in any way (corrections too), which is
 * this edition's date; without it, the newest chapter update.
 */
export function makeEpub({ book, chapters, site, base, root, edited = '' }) {
  const chapterIds = new Set(chapters.map((c) => c.id));
  const newest = edited || chapters.map((c) => c.updated).filter(Boolean).sort().at(-1);
  const modified = newest ? utc(newest) : '2026-01-01T00:00:00Z';
  const files = []; // [name, data, { id, properties, linear, mediaType }]
  const add = (name, data, opts = {}) => files.push({ name, data, ...opts });

  const style = fs.readFileSync(path.join(root, 'templates/epub.css'), 'utf8');
  add('style.css', style, { id: 'style', mediaType: 'text/css' });

  const cover = path.join(root, 'assets/cover.jpg');
  const hasCover = fs.existsSync(cover);
  if (hasCover) {
    add('cover.jpg', fs.readFileSync(cover), { id: 'cover-image', mediaType: 'image/jpeg', properties: 'cover-image' });
    add('cover.xhtml', page(BOOK.title, `<section epub:type="cover" class="cover"><img src="cover.jpg" alt="${xml(BOOK.title)} 표지"/></section>`, { bodyClass: 'cover-page' }), {
      id: 'cover',
      spine: true,
    });
  }

  const date = modified.slice(0, 10).replaceAll('-', '.');
  add(
    'title.xhtml',
    page(
      BOOK.title,
      `<section epub:type="titlepage" class="titlepage">
  <h1>${xml(BOOK.title)}</h1>
  <p class="subtitle">${xml(BOOK.subtitle)}</p>
  <p class="author">${xml(BOOK.author)}</p>
  <p class="about">박사 과정의 시행착오를 줄이기 위한 ${chapters.length}개의 장. 논문, 실험, AI, 멘탈, 커리어를 한국 공학 대학원 현실에 맞춰 정리한 실전 가이드.</p>
  <p class="edition">${xml(date)} 판 · 웹에서 읽기: <a href="${xml(site)}">${xml(site.replace(/^https?:\/\//, ''))}</a></p>
</section>`,
    ),
    { id: 'titlepage', spine: true },
  );

  const navItems = [];
  for (const part of book.parts) {
    const chs = chapters.filter((c) => c.part === part);
    if (!chs.length) continue;
    const partFile = `${part.id}.xhtml`;
    add(
      partFile,
      page(
        `${Number(part.number)}부. ${part.title}`,
        `<section epub:type="part" role="doc-part" class="part" aria-labelledby="t">
  <p class="part-num">${Number(part.number)}부</p>
  <h1 id="t">${xml(part.title)}</h1>
  ${part.desc ? `<p class="part-desc">${xml(part.desc)}</p>` : ''}
  <ol class="part-toc">${chs.map((c) => `<li><a href="${c.id}.xhtml">${xml(c.num)}. ${xml(c.title)}</a></li>`).join('')}</ol>
</section>`,
      ),
      { id: part.id, spine: true },
    );
    for (const c of chs) {
      const body = toXhtml(adaptForEpub(c.html, { base, chapterIds }));
      const doc = page(
        c.title,
        `<section epub:type="chapter" role="doc-chapter" aria-labelledby="t">
  <p class="chapter-num">${Number(c.num)}장</p>
  <h1 id="t">${xml(c.title)}</h1>
  ${c.lead ? `<p class="lead">${xml(c.lead)}</p>` : ''}
  ${body}
</section>`,
      );
      add(`${c.id}.xhtml`, doc, { id: c.id, spine: true, properties: doc.includes('<math') ? 'mathml' : '' });
    }
    navItems.push({ href: partFile, label: `${Number(part.number)}부. ${part.title}`, children: chs.map((c) => ({ href: `${c.id}.xhtml`, label: `${c.num}. ${c.title}` })) });
  }

  const firstChapter = chapters[0]?.id;
  add(
    'nav.xhtml',
    page(
      '차례',
      `<nav epub:type="toc" role="doc-toc" id="toc">
  <h1>차례</h1>
  <ol>
${navItems.map((p) => `    <li><a href="${p.href}">${xml(p.label)}</a>
      <ol>${p.children.map((c) => `<li><a href="${c.href}">${xml(c.label)}</a></li>`).join('')}</ol>
    </li>`).join('\n')}
  </ol>
</nav>
<nav epub:type="landmarks" id="landmarks" hidden="hidden">
  <ol>
    ${hasCover ? '<li><a epub:type="cover" href="cover.xhtml">표지</a></li>' : ''}
    <li><a epub:type="titlepage" href="title.xhtml">속표지</a></li>
    <li><a epub:type="toc" href="nav.xhtml">차례</a></li>
    ${firstChapter ? `<li><a epub:type="bodymatter" href="${firstChapter}.xhtml">본문</a></li>` : ''}
  </ol>
</nav>`,
    ),
    { id: 'nav', properties: 'nav', spine: true },
  );

  // EPUB 2 table of contents, for older readers.
  let playOrder = 0;
  const navPoint = (href, label, inner = '') =>
    `<navPoint id="np${++playOrder}" playOrder="${playOrder}"><navLabel><text>${xml(label)}</text></navLabel><content src="${href}"/>${inner}</navPoint>`;
  const id = bookId(site);
  add(
    'toc.ncx',
    `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1" xml:lang="ko">
  <head><meta name="dtb:uid" content="${id}"/><meta name="dtb:depth" content="2"/></head>
  <docTitle><text>${xml(BOOK.title)}</text></docTitle>
  <navMap>${navItems.map((p) => navPoint(p.href, p.label, p.children.map((c) => navPoint(c.href, c.label)).join(''))).join('')}</navMap>
</ncx>
`,
    { id: 'ncx', mediaType: 'application/x-dtbncx+xml' },
  );

  const mediaType = (f) => f.mediaType ?? 'application/xhtml+xml';
  const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="ko">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:identifier id="book-id">${id}</dc:identifier>
    <dc:title>${xml(BOOK.title)}</dc:title>
    <dc:creator id="author">${xml(BOOK.author)}</dc:creator>
    <dc:language>ko</dc:language>
    <dc:date>${modified.slice(0, 10)}</dc:date>
    <dc:description>${xml(`박사 과정의 시행착오를 줄이기 위한 ${chapters.length}개의 장.`)}</dc:description>
    <dc:source>${xml(site)}</dc:source>
    <meta property="dcterms:modified">${modified}</meta>
    ${hasCover ? '<meta name="cover" content="cover-image"/>' : ''}
  </metadata>
  <manifest>
${files.map((f) => `    <item id="${f.id}" href="${f.name}" media-type="${mediaType(f)}"${f.properties ? ` properties="${f.properties}"` : ''}/>`).join('\n')}
  </manifest>
  <spine toc="ncx">
${files.filter((f) => f.spine).map((f) => `    <itemref idref="${f.id}"${f.id === 'nav' ? ' linear="no"' : ''}/>`).join('\n')}
  </spine>
</package>
`;

  const container = `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
`;
  return zip(
    [
      { name: 'mimetype', data: 'application/epub+zip', store: true },
      { name: 'META-INF/container.xml', data: container },
      { name: 'OEBPS/content.opf', data: opf },
      ...files.map((f) => ({ name: `OEBPS/${f.name}`, data: f.data, store: /\.jpg$/.test(f.name) })),
    ],
    { date: modified },
  );
}
