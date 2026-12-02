/**
 * HTML fragment -> well-formed XHTML, for the EPUB edition. The input is the
 * site's own rendered chapter HTML (marked output plus the authors' raw HTML
 * blocks), so this is a careful tokenizer, not a full HTML parser:
 *
 * - void elements are self-closed (<br/>), attributes are always quoted,
 *   boolean attributes get a value (checked="checked");
 * - named entities XML does not know become numeric (&nbsp; -> &#160;),
 *   and a stray & or < in text is escaped;
 * - comments are dropped;
 * - an element still open when its parent closes (an unclosed <p> in raw
 *   HTML) is closed there, and a stray closing tag is dropped.
 */
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const XML_ENTITIES = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);
const NAMED = {
  nbsp: 160, middot: 183, hellip: 8230, rarr: 8594, larr: 8592, harr: 8596, uarr: 8593, darr: 8595,
  times: 215, divide: 247, plusmn: 177, deg: 176, copy: 169, reg: 174, trade: 8482, bull: 8226,
  lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, laquo: 171, raquo: 187, le: 8804, ge: 8805,
  ne: 8800, asymp: 8776, infin: 8734, sum: 8721, prod: 8719, radic: 8730, alpha: 945, beta: 946,
  gamma: 947, delta: 948, epsilon: 949, theta: 952, lambda: 955, mu: 956, pi: 960, sigma: 963,
  tau: 964, phi: 966, omega: 969, Delta: 916, Sigma: 931, Omega: 937, check: 10003, cross: 10007,
};

/** Text (or an attribute value) with every & and < made safe for XML. */
function fixText(text, { quote = false } = {}) {
  let out = text.replace(/&(#\d+;|#x[0-9a-fA-F]+;|([a-zA-Z][a-zA-Z0-9]*);)?/g, (m, ref, name) => {
    if (!ref) return '&amp;';
    if (!name || XML_ENTITIES.has(name)) return m;
    return NAMED[name] ? `&#${NAMED[name]};` : `&amp;${name};`;
  });
  out = out.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return quote ? out.replace(/"/g, '&quot;') : out;
}

const ATTR = /([^\s"'=<>`/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function fixTag(name, attrText, selfClose) {
  const attrs = [];
  const seen = new Set();
  for (const m of attrText.matchAll(ATTR)) {
    const key = m[1];
    if (seen.has(key)) continue;
    seen.add(key);
    const value = m[2] ?? m[3] ?? m[4] ?? key; // a bare attribute names itself
    attrs.push(` ${key}="${fixText(value, { quote: true })}"`);
  }
  return `<${name}${attrs.join('')}${selfClose ? '/' : ''}>`;
}

export function toXhtml(html) {
  const out = [];
  const open = [];
  const TOKEN = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^>]*?)?)\s*(\/?)>/g;
  let last = 0;
  for (const m of html.matchAll(TOKEN)) {
    if (m.index > last) out.push(fixText(html.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      // A closing tag: close anything left open inside it; ignore one that matches nothing open.
      const name = m[1];
      const at = open.lastIndexOf(name);
      if (at === -1) continue;
      while (open.length > at) out.push(`</${open.pop()}>`);
      continue;
    }
    const name = m[2];
    const selfClose = Boolean(m[4]) || VOID.has(name.toLowerCase());
    out.push(fixTag(name, m[3] ?? '', selfClose));
    if (!selfClose) open.push(name);
  }
  if (last < html.length) out.push(fixText(html.slice(last)));
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('');
}
