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
  ndash: 8211, mdash: 8212, minus: 8722, lsaquo: 8249, rsaquo: 8250, sbquo: 8218, bdquo: 8222,
  dagger: 8224, Dagger: 8225, permil: 8240, prime: 8242, Prime: 8243, euro: 8364, pound: 163,
  yen: 165, cent: 162, sect: 167, para: 182, micro: 181, frac12: 189, frac14: 188, frac34: 190,
  sup1: 185, sup2: 178, sup3: 179, ordf: 170, ordm: 186, iexcl: 161, iquest: 191, shy: 173,
  ensp: 8194, emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, rArr: 8658, lArr: 8656,
  hArr: 8660, forall: 8704, exist: 8707, isin: 8712, notin: 8713, sub: 8834, sup: 8835, cap: 8745,
  cup: 8746, and: 8743, or: 8744, not: 172, there4: 8756, sim: 8764, cong: 8773, equiv: 8801,
  part: 8706, nabla: 8711, int: 8747, prop: 8733, ang: 8736, perp: 8869, sdot: 8901, lowast: 8727,
  agrave: 224, aacute: 225, acirc: 226, auml: 228, ccedil: 231, egrave: 232, eacute: 233,
  ecirc: 234, euml: 235, iacute: 237, ntilde: 241, oacute: 243, ouml: 246, uacute: 250, uuml: 252,
  szlig: 223, Auml: 196, Ouml: 214, Uuml: 220, Eacute: 201, eta: 951, kappa: 954, rho: 961,
  chi: 967, psi: 968, xi: 958, zeta: 950, iota: 953, nu: 957, upsilon: 965, Gamma: 915,
  Theta: 920, Lambda: 923, Pi: 928, Phi: 934, Psi: 936, Xi: 926,
};
// Characters XML forbids, even as references.
const badChar = (n) => n === 0 || (n < 32 && n !== 9 && n !== 10 && n !== 13) || (n >= 0xd800 && n <= 0xdfff) || n === 0xfffe || n === 0xffff || n > 0x10ffff;

/** Text (or an attribute value) with every & and < made safe for XML. */
function fixText(text, { quote = false } = {}) {
  let out = text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '');
  out = out.replace(/&(#(\d+);|#[xX]([0-9a-fA-F]+);|([a-zA-Z][a-zA-Z0-9]*);)?/g, (m, ref, dec, hex, name) => {
    if (!ref) return '&amp;';
    if (dec || hex) return badChar(dec ? Number(dec) : parseInt(hex, 16)) ? '&#xFFFD;' : m;
    if (XML_ENTITIES.has(name)) return m;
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

// Opening one of these closes an open <p> (HTML's implied end tags).
const CLOSES_P = new Set(['address', 'article', 'aside', 'blockquote', 'details', 'div', 'dl', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'main', 'nav', 'ol', 'p', 'pre', 'section', 'table', 'ul']);
const LIST_ITEM = { li: ['li'], dt: ['dt', 'dd'], dd: ['dt', 'dd'], tr: ['tr'], td: ['td', 'th'], th: ['td', 'th'], option: ['option'] };

export function toXhtml(html) {
  const out = [];
  const open = [];
  // Attribute values are matched whole, so a ">" inside quotes does not end the tag.
  const TOKEN = /<!--[\s\S]*?-->|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+(?:[^>"'/]|\/(?!>)|"[^"]*"|'[^']*')*?)?)\s*(\/?)>/g;
  const foreign = () => open.some((n) => n === 'svg' || n === 'math');
  const closeTo = (at) => {
    while (open.length > at) out.push(`</${open.pop()}>`);
  };
  let last = 0;
  for (const m of html.matchAll(TOKEN)) {
    if (m.index > last) out.push(fixText(html.slice(last, m.index)));
    last = m.index + m[0].length;
    if (m[0].startsWith('<!--')) continue;
    if (m[1]) {
      // A closing tag: close anything left open inside it; ignore one that matches nothing open.
      const name = foreign() ? m[1] : m[1].toLowerCase();
      const at = open.lastIndexOf(name);
      if (at !== -1) closeTo(at);
      continue;
    }
    // XHTML is case-sensitive: HTML element names in lower case (SVG and MathML keep theirs).
    const name = foreign() ? m[2] : m[2].toLowerCase();
    if (!foreign()) {
      if (CLOSES_P.has(name) && open.at(-1) === 'p') closeTo(open.length - 1);
      const siblings = LIST_ITEM[name];
      if (siblings && siblings.includes(open.at(-1))) closeTo(open.length - 1);
    }
    const selfClose = Boolean(m[4]) || VOID.has(name);
    let attrs = m[3] ?? '';
    if ((name === 'svg' || name === 'math') && !/\sxmlns=/.test(attrs)) {
      attrs += name === 'svg' ? ' xmlns="http://www.w3.org/2000/svg"' : ' xmlns="http://www.w3.org/1998/Math/MathML"';
    }
    out.push(fixTag(name, attrs, selfClose));
    if (!selfClose) open.push(name);
  }
  if (last < html.length) out.push(fixText(html.slice(last)));
  while (open.length) out.push(`</${open.pop()}>`);
  return out.join('');
}
