/**
 * content/config.json, written the way the repository keeps it (one line per
 * chapter and per reading path), and checked before the admin page saves it:
 * a config the build would reject is never committed.
 *
 *   formatConfig(config) -> string    (formatConfig(JSON.parse(file)) === file)
 *   checkConfig(config)  -> [message] (empty when the build would accept it)
 */
const DASH = /[\u2013\u2014]/;
const j = (v) => JSON.stringify(v);
const inline = (obj) => `{ ${Object.entries(obj).map(([k, v]) => `${j(k)}: ${Array.isArray(v) ? `[${v.map(j).join(', ')}]` : j(v)}`).join(', ')} }`;

export function formatConfig(config) {
  const out = ['{'];
  const keys = Object.keys(config);
  keys.forEach((key, ki) => {
    const last = ki === keys.length - 1 ? '' : ',';
    const value = config[key];
    if (key === 'sections' && Array.isArray(value)) {
      out.push(`  "sections": [`);
      value.forEach((sec, si) => {
        out.push('    {');
        const fields = Object.keys(sec);
        fields.forEach((f, fi) => {
          const end = fi === fields.length - 1 ? '' : ',';
          if (f === 'subsections' && Array.isArray(sec[f])) {
            out.push(`      "subsections": [`);
            sec[f].forEach((ch, ci) => out.push(`        ${inline(ch)}${ci === sec[f].length - 1 ? '' : ','}`));
            out.push(`      ]${end}`);
          } else {
            out.push(`      ${j(f)}: ${j(sec[f])}${end}`);
          }
        });
        out.push(`    }${si === value.length - 1 ? '' : ','}`);
      });
      out.push(`  ]${last}`);
    } else if (key === 'paths' && Array.isArray(value)) {
      out.push(`  "paths": [`);
      value.forEach((p, pi) => out.push(`    ${inline(p)}${pi === value.length - 1 ? '' : ','}`));
      out.push(`  ]${last}`);
    } else {
      out.push(`  ${j(key)}: ${j(value)}${last}`);
    }
  });
  out.push('}');
  return `${out.join('\n')}\n`;
}

/** What the build would reject (or a reader would see broken) in a config. */
export function checkConfig(config) {
  const errors = [];
  if (!config || !Array.isArray(config.sections)) return ['sections가 없습니다'];
  if (config.siteUrl && !/^https?:\/\/.+\/$/.test(config.siteUrl)) errors.push('siteUrl은 http(s)로 시작하고 /로 끝나야 합니다');
  const ids = new Set();
  const files = new Set();
  config.sections.forEach((sec, si) => {
    const where = `${si + 1}번째 파트`;
    if (!String(sec.title ?? '').trim()) errors.push(`${where}: 제목이 비어 있음`);
    if (!/^part-\d+$/.test(sec.id ?? '')) errors.push(`${where}: id "${sec.id}"는 part-숫자 꼴이어야 함`);
    for (const f of ['title', 'desc']) if (DASH.test(sec[f] ?? '')) errors.push(`${where} ${f}: 긴 줄표(U+2014, U+2013) 사용 금지`);
    (sec.subsections ?? []).forEach((ch) => {
      const at = `${where} "${ch.title}"`;
      if (!String(ch.title ?? '').trim()) errors.push(`${where}: 제목 없는 장`);
      if (DASH.test(ch.title ?? '')) errors.push(`${at}: 긴 줄표(U+2014, U+2013) 사용 금지`);
      if (!/^ch\d{2}$/.test(ch.id ?? '')) errors.push(`${at}: id "${ch.id}"는 ch두자리숫자 꼴이어야 함`);
      if (!/^[a-z0-9][a-z0-9-]*\.md$/.test(ch.file ?? '')) errors.push(`${at}: 파일 이름 "${ch.file}"은 영문 소문자, 숫자, -로 된 .md여야 함`);
      if (ids.has(ch.id)) errors.push(`${at}: id ${ch.id}가 두 번`);
      if (files.has(ch.file)) errors.push(`${at}: 파일 ${ch.file}이 두 번`);
      ids.add(ch.id);
      files.add(ch.file);
    });
  });
  (config.paths ?? []).forEach((p, pi) => {
    const where = `읽기 경로 ${pi + 1} "${p.title}"`;
    for (const f of ['title', 'desc']) if (DASH.test(p[f] ?? '')) errors.push(`${where} ${f}: 긴 줄표(U+2014, U+2013) 사용 금지`);
    for (const id of p.chapters ?? []) if (!ids.has(id)) errors.push(`${where}: 목차에 없는 장 ${id}`);
  });
  return errors;
}
