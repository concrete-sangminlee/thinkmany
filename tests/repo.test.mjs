import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

// What the repository holds: the book, the site's code and its tests. A file
// of any other kind (a downloaded package, an archive, a build) is a mistake
// that a careless "git add -A" would otherwise publish to everyone.
const KINDS = new Set(['md', 'js', 'mjs', 'css', 'json', 'html', 'woff2', 'png', 'jpg', 'svg', 'py', 'yml', 'webmanifest', 'txt', 'gitignore', 'nojekyll', 'editorconfig', 'git-blame-ignore-revs']);
const NO_EXTENSION = new Set(['js/vendor/katex/LICENSE', 'LICENSE']);
const MAX_BYTES = 1024 * 1024;

let files = [];
try {
  files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);
} catch {}

test('the repository tracks only the kinds of file the site is made of', { skip: !files.length && 'not a git checkout' }, () => {
  const odd = files.filter((f) => {
    const name = f.split('/').pop();
    const ext = name.startsWith('.') ? name.slice(1) : name.includes('.') ? name.split('.').pop().toLowerCase() : '';
    return ext ? !KINDS.has(ext) : !NO_EXTENSION.has(f);
  });
  assert.deepEqual(odd, [], 'add the kind to KINDS in tests/repo.test.mjs only if the site really needs it');
});

test('no tracked file is over 1 MB', { skip: !files.length && 'not a git checkout' }, () => {
  const big = files.filter((f) => fs.existsSync(f) && fs.statSync(f).size > MAX_BYTES);
  assert.deepEqual(big, []);
});
