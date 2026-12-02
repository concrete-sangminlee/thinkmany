import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { zip } from '../scripts/lib/zip.mjs';
import { toXhtml } from '../scripts/lib/xhtml.mjs';
import { adaptForEpub, EPUB_FILE } from '../scripts/lib/epub.mjs';
import { build } from '../scripts/build.mjs';

/** Read a ZIP back through its central directory: [{ name, method, data }]. */
function unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  const out = [];
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const size = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extra = buf.readUInt16LE(p + 30);
    const comment = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const body = buf.subarray(start, start + size);
    out.push({ name, method, localExtra: buf.readUInt16LE(local + 28), data: method ? zlib.inflateRawSync(body) : body });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

test('zip: entries round-trip, names stay UTF-8, output is the same every time', () => {
  const entries = [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    { name: '폴더/글.txt', data: '가나다'.repeat(100) },
  ];
  const a = zip(entries, { date: '2026-04-24T13:19:07Z' });
  assert.deepEqual(a, zip(entries, { date: '2026-04-24T13:19:07Z' }));
  const back = unzip(a);
  assert.deepEqual(back.map((e) => [e.name, e.method, e.data.toString()]), [
    ['mimetype', 0, 'application/epub+zip'],
    ['폴더/글.txt', 8, '가나다'.repeat(100)],
  ]);
});

test('toXhtml: void tags closed, attributes quoted, entities and stray characters made safe', () => {
  assert.equal(toXhtml('<p>a<br>b &nbsp;&amp; c & d < e</p>'), '<p>a<br/>b &#160;&amp; c &amp; d &lt; e</p>');
  assert.equal(toXhtml('<input type=checkbox checked disabled>'), '<input type="checkbox" checked="checked" disabled="disabled"/>');
  assert.equal(toXhtml('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>'), '<svg viewBox="0 0 1 1" xmlns="http://www.w3.org/2000/svg"><path d="M0 0"/></svg>', 'case kept for SVG, namespace added');
  assert.equal(toXhtml('<div><p>open<!-- note --></div>'), '<div><p>open</p></div>', 'an unclosed child is closed with its parent');
  assert.equal(toXhtml('<p>x</p></span>'), '<p>x</p>', 'a stray closing tag is dropped');
  assert.equal(toXhtml('<a title="a&b \'q\'">t</a>'), '<a title="a&amp;b \'q\'">t</a>');  assert.equal(toXhtml('<p title="a > b">x</p>'), '<p title="a &gt; b">x</p>', 'a > inside quotes does not end the tag');
  assert.equal(toXhtml('<p>a<p>b'), '<p>a</p><p>b</p>', 'implied end tags');
  assert.equal(toXhtml('<ul><li>a<li>b</ul>'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(toXhtml('<P>x</P>'), '<p>x</p>', 'HTML names in lower case');
  assert.equal(toXhtml('a &ndash; &eacute; &#0; &#xD800;'), 'a &#8211; &#233; &#xFFFD; &#xFFFD;', 'entities XML knows, characters it allows');
  assert.match(toXhtml('<svg viewBox="0 0 1 1"><linearGradient/></svg>'), /<svg viewBox="0 0 1 1" xmlns="http:\/\/www.w3.org\/2000\/svg"><linearGradient\/><\/svg>/);
});

test('adaptForEpub: tabs become labelled sections, checkboxes characters, chapter links point inside the book', () => {
  const html = `<div class="tab-container"><div class="tab-buttons"><button class="tab-btn active" data-tab="t-a">가</button><button class="tab-btn" data-tab="t-b">나</button></div>
<div class="tab-content active" id="t-a"><p>A</p></div><div class="tab-content" id="t-b"><p>B</p></div></div>
<label><input type="checkbox"> 할 일</label> <a href="/b/ch05/">ch05</a> <a href="/b/ch05/#3-pass">섹션</a> <a href="/b/ch99/">없음</a> <a href="https://x.y/">밖</a>`;
  const out = adaptForEpub(html, { base: '/b/', chapterIds: new Set(['ch05']) });
  assert.ok(!out.includes('tab-buttons') && !out.includes('<button'));
  assert.match(out, /<div class="tab-content" id="t-a"><p class="tab-label">가<\/p><p>A<\/p>/);
  assert.match(out, /<div class="tab-content" id="t-b"><p class="tab-label">나<\/p><p>B<\/p>/);
  assert.match(out, /<span class="box">☐<\/span> 할 일/);
  assert.match(out, /href="ch05\.xhtml">ch05/);
  assert.match(out, /href="ch05\.xhtml#3-pass"/);
  assert.match(out, /href="\/b\/ch99\/"/, 'a chapter the book does not have is left alone');
  assert.match(out, /href="https:\/\/x\.y\/"/);
});

test('the built EPUB: package, every chapter, well-formed XHTML', async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'thinkmany-epub-'));
  const { book } = await build({ out, siteUrl: 'https://example.test/book/', quiet: true });
  const files = unzip(fs.readFileSync(path.join(out, EPUB_FILE)));
  const byName = new Map(files.map((f) => [f.name, f.data.toString('utf8')]));
  assert.equal(files[0].name, 'mimetype');
  assert.equal(files[0].method, 0, 'mimetype stored, not compressed');
  assert.equal(files[0].localExtra, 0, 'and with no extra field');
  assert.equal(byName.get('mimetype'), 'application/epub+zip');
  assert.match(byName.get('META-INF/container.xml'), /full-path="OEBPS\/content\.opf"/);
  const opf = byName.get('OEBPS/content.opf');
  for (const ch of book.chapters) {
    assert.ok(byName.has(`OEBPS/${ch.id}.xhtml`), ch.id);
    assert.match(opf, new RegExp(`<itemref idref="${ch.id}"/>`), `${ch.id} in reading order`);
  }
  assert.match(opf, /<meta property="dcterms:modified">\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ<\/meta>/);
  assert.match(byName.get('OEBPS/nav.xhtml'), /<nav epub:type="toc"/);
  const math = book.chapters.filter((ch) => byName.get(`OEBPS/${ch.id}.xhtml`).includes('<math'));
  assert.ok(math.length >= 5, 'math as MathML');
  for (const ch of math) assert.match(opf, new RegExp(`id="${ch.id}" href="${ch.id}\\.xhtml" media-type="application/xhtml\\+xml" properties="mathml"`));
  for (const ch of math) {
    const doc = byName.get(`OEBPS/${ch.id}.xhtml`);
    assert.doesNotMatch(doc, /<annotation/, `${ch.id}: no TeX source left for readers without MathML`);
    assert.match(doc, /<math[^>]* alttext="/, `${ch.id}: TeX kept as alttext`);
  }
  assert.doesNotMatch(byName.get('OEBPS/style.css'), /background\s*:/, 'no backgrounds that night modes cannot recolour');
  for (const [name, text] of byName) assert.doesNotMatch(text, /[\u2013\u2014]/, name);
  // Every XML file parses (with Python's XML parser, where available).
  let python = true;
  try {
    execFileSync('python3', ['-c', 'pass']);
  } catch {
    python = false;
  }
  if (python) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thinkmany-epub-x-'));
    for (const f of files) if (/\.(xhtml|opf|ncx|xml)$/.test(f.name)) fs.writeFileSync(path.join(dir, f.name.replace(/\//g, '__')), f.data);
    const result = execFileSync('python3', ['-I', '-c', 'import sys,os,xml.dom.minidom as m\nbad=[]\nfor f in os.listdir(sys.argv[1]):\n  try: m.parse(os.path.join(sys.argv[1],f))\n  except Exception as e: bad.append(f+": "+str(e))\nprint("\\n".join(bad))', dir], { encoding: 'utf8' });
    assert.equal(result.trim(), '', 'XML errors');
  }
});
