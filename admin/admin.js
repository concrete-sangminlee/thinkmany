/**
 * The admin page: edit chapters and the table of contents through the GitHub
 * API (a fine-grained token, Contents read and write on this repository only).
 *
 * - The token is kept in this tab (sessionStorage) and only on this page: the
 *   site opens in a new tab, which does not get a copy.
 * - A chapter or a table of contents the build would reject is not saved
 *   (js/lib/lint.js, js/lib/config-format.js), and warnings are shown.
 * - Reads bypass the HTTP cache: GitHub's API answers may be cached for a
 *   minute, and a stale read gives a stale sha.
 * - Leaving with unsaved changes asks first.
 */
import { lintChapter } from '../js/lib/lint.js';
import { analyzeChapter } from '../js/lib/markdown.js';
import { formatConfig, checkConfig } from '../js/lib/config-format.js';

const REPO_OWNER = 'concrete-sangminlee';
const REPO_NAME = 'thinkmany';
const CONTENT_DIR = 'content';
const COLORS = ['purple', 'blue', 'cyan', 'green', 'orange', 'pink'];
const COLOR_HEX = { purple: '#a78bfa', blue: '#6366f1', cyan: '#22d3ee', green: '#34d399', orange: '#fb923c', pink: '#f472b6' };
const TOKEN_KEY = 'tm_admin_token';

let token = '';
let config = null;
let configSha = null;
let configDirty = false;
let currentFile = null;
let currentSha = null;
let originalContent = '';
let editor = null;
let opening = 0; // the latest openFile call; an older one that finishes late is ignored

const $ = (id) => document.getElementById(id);

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

async function apiError(res) {
  let detail = '';
  try {
    detail = (await res.json()).message || '';
  } catch {}
  if (res.status === 401) return new Error('토큰이 만료되었거나 유효하지 않습니다. 다시 로그인하세요.');
  if (res.status === 409) return Object.assign(new Error('다른 곳에서 먼저 수정되었습니다.'), { conflict: true });
  return new Error(`GitHub API ${res.status}${detail ? ': ' + detail : ''}`);
}

/* ---------- GitHub API ---------- */

function ghAPI(path, options = {}) {
  return fetch(`https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/${path}`, {
    cache: 'no-store',
    ...options,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github.v3+json', 'Content-Type': 'application/json', ...options.headers },
  });
}

const utf8ToBase64 = (str) => btoa(Array.from(new TextEncoder().encode(str), (b) => String.fromCharCode(b)).join(''));
const base64ToUtf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, '')), (c) => c.charCodeAt(0)));

async function loadGHFile(filePath) {
  if (!filePath.startsWith('content/')) return { content: '', sha: null };
  const res = await ghAPI(`contents/${filePath}?ref=main`);
  if (res.status === 404) return { content: '', sha: null };
  if (!res.ok) throw await apiError(res);
  const data = await res.json();
  return { content: base64ToUtf8(data.content), sha: data.sha };
}

async function saveGHFile(filePath, content, sha, message) {
  if (!filePath.startsWith('content/')) return null;
  const body = { message, content: utf8ToBase64(content), branch: 'main' };
  if (sha) body.sha = sha;
  const res = await ghAPI(`contents/${filePath}`, { method: 'PUT', body: JSON.stringify(body) });
  if (!res.ok) throw await apiError(res);
  return (await res.json()).content.sha;
}

/* ---------- Login ---------- */

function loginError(message) {
  const el = $('login-error');
  el.textContent = message;
  $('token-input').setAttribute('aria-invalid', 'true');
}

$('login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const t = $('token-input').value.trim();
  if (!t) return;
  try {
    const res = await fetch('https://api.github.com/user', { headers: { Authorization: `Bearer ${t}` }, cache: 'no-store' });
    if (!res.ok) throw new Error('유효하지 않은 토큰입니다.');
    const user = await res.json();
    if (user.login !== REPO_OWNER) throw new Error('저장소 소유자만 들어올 수 있습니다.');
    token = t;
    sessionStorage.setItem(TOKEN_KEY, t);
    await initApp();
  } catch (err) {
    loginError(err.message);
  }
});

// The token lives in this tab only (sessionStorage), never in localStorage,
// which every page on this github.io origin can read. Drop one left by an older version.
try {
  localStorage.removeItem('sw_admin_token');
} catch {}
const savedToken = sessionStorage.getItem(TOKEN_KEY);
if (savedToken) {
  token = savedToken;
  initApp();
}

async function initApp() {
  try {
    const { content, sha } = await loadGHFile(CONTENT_DIR + '/config.json');
    config = JSON.parse(content);
    configSha = sha;
  } catch (e) {
    sessionStorage.removeItem(TOKEN_KEY);
    token = '';
    loginError(e.message);
    return;
  }
  $('login-screen').hidden = true;
  $('app').hidden = false;
  renderFileList();
  renderTOCManager();
}

/* ---------- Mode tabs ---------- */

document.querySelectorAll('.mode-tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.mode-tab').forEach((t) => {
      t.classList.toggle('active', t === tab);
      t.setAttribute('aria-pressed', String(t === tab));
    });
    const mode = tab.dataset.mode;
    $('editor-mode').style.display = mode === 'editor' ? 'flex' : 'none';
    $('toc-manager').style.display = mode === 'toc' ? 'block' : 'none';
  });
});

/* ---------- File list ---------- */

function renderFileList() {
  const list = $('file-list');
  list.replaceChildren();
  for (const sec of config.sections) {
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    const label = document.createElement('div');
    label.className = 'file-group-label';
    label.id = `group-${sec.id}`;
    label.textContent = `${sec.number}. ${sec.title}`;
    group.setAttribute('aria-labelledby', label.id);
    group.append(label);
    for (const sub of sec.subsections) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'file-item';
      item.textContent = sub.title;
      item.dataset.file = sub.file;
      if (sub.file === currentFile) {
        item.classList.add('active');
        item.setAttribute('aria-current', 'true');
      }
      item.addEventListener('click', () => openFile(sub.file, item));
      group.append(item);
    }
    list.append(group);
  }
}

const isModified = () => Boolean(editor && editor.value() !== originalContent);

async function openFile(filePath, el) {
  if (isModified() && !confirm('저장하지 않은 변경사항이 있습니다. 버리고 다른 파일을 열까요?')) return;
  const mine = ++opening;
  $('no-file').style.display = 'none';
  $('editor-header').style.display = 'flex';
  setStatus('불러오는 중...', '');
  try {
    const { content, sha } = await loadGHFile(CONTENT_DIR + '/' + filePath);
    if (mine !== opening) return; // another file was asked for meanwhile
    // Only now is this the open file: a failed load leaves the previous one as it was.
    currentFile = filePath;
    currentSha = sha;
    originalContent = content;
    document.querySelectorAll('.file-item').forEach((i) => {
      i.classList.toggle('active', i === el);
      i.toggleAttribute('aria-current', i === el);
    });
    $('editor-filename').textContent = filePath;
    if (editor) {
      editor.toTextArea();
      editor = null;
    }
    const ta = $('editor-textarea');
    ta.style.display = 'block';
    ta.value = content;
    editor = new EasyMDE({
      element: ta,
      autofocus: true,
      spellChecker: false,
      status: false,
      placeholder: '마크다운으로 내용을 작성하세요...',
      // The chapter title is the page's h1, so sections start at ## (the build rejects a # in the body).
      toolbar: ['bold', 'italic', 'heading-2', 'heading-3', '|', 'unordered-list', 'ordered-list', '|', 'code', 'quote', 'link', 'image', '|', 'preview', 'side-by-side', '|', 'guide'],
      previewRender: (md, preview) => sitePreview(md, preview),
      sideBySideFullscreen: false,
    });
    editor.codemirror.on('change', () => {
      const mod = isModified();
      // While a save is on its way the button stays off: a second save would
      // carry the old sha and come back as a false conflict.
      $('save-btn').disabled = saving || !mod;
      if (!saving) setStatus(mod ? '수정됨' : '', mod ? 'modified' : '');
    });
    setStatus('', '');
    $('save-btn').disabled = true;
  } catch (e) {
    if (mine === opening) setStatus('불러오지 못함: ' + e.message, 'error');
  }
}

/* ---------- Preview: the site's own pipeline, in a frame with the site's styles ---------- */

let previewFrame = null;
let previewReady = false;
let previewMd = '';
function postPreview() {
  if (!previewFrame || !previewReady) return;
  const titles = config.sections.flatMap((s) => s.subsections.map((c) => [c.id, c.title]));
  const id = config.sections.flatMap((s) => s.subsections).find((c) => c.file === currentFile)?.id ?? '';
  previewFrame.contentWindow.postMessage({ md: previewMd, id, titles }, location.origin);
}
addEventListener('message', (e) => {
  if (e.origin === location.origin && e.data?.type === 'preview-ready' && previewFrame && e.source === previewFrame.contentWindow) {
    previewReady = true;
    postPreview();
  }
});
/** EasyMDE's previewRender: keeps one frame in the preview pane and returns null (leave the pane as it is). */
function sitePreview(md, preview) {
  previewMd = md;
  if (!previewFrame || !preview.contains(previewFrame)) {
    preview.replaceChildren();
    previewFrame = document.createElement('iframe');
    previewFrame.className = 'site-preview';
    previewFrame.title = '사이트 미리 보기';
    previewReady = false;
    previewFrame.src = 'preview.html';
    preview.append(previewFrame);
  }
  clearTimeout(sitePreview.timer);
  sitePreview.timer = setTimeout(postPreview, 150);
  return null;
}

/* ---------- Save a chapter ---------- */

$('save-btn').addEventListener('click', doSave);
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') {
    e.preventDefault();
    if (!$('save-btn').disabled) doSave();
  }
});

const chapterIds = () => new Set(config.sections.flatMap((s) => s.subsections.map((c) => c.id)));
const listOf = (items) => items.slice(0, 6).map((e) => (e.line ? `${e.line}번째 줄: ` : '') + e.message).join('\n') + (items.length > 6 ? `\n외 ${items.length - 6}개` : '');

/**
 * The commit message. "docs: chNN 보강 - 주제" is what the site counts as a
 * 보강 (the chapter's date, the home page's recent list, the feed); a plain
 * correction is recorded as an edit and does not show up there.
 */
function commitMessage(filePath) {
  const ch = config.sections.flatMap((s) => s.subsections).find((c) => `${CONTENT_DIR}/${c.file}` === filePath);
  const summary = $('save-summary').value.trim().replace(/\s+/g, ' ');
  if ($('save-boost').checked && ch) return `docs: ${ch.id} 보강 - ${summary || ch.title}`;
  return `edit: ${filePath}${summary ? ` (${summary})` : ''}`;
}

let saving = false;

async function doSave() {
  if (!currentFile || !editor || saving) return;
  saving = true;
  $('save-btn').disabled = true;
  const content = editor.value();
  try {
    const { errors, warnings } = lintChapter(content, analyzeChapter(content).outline, { chapterIds: chapterIds() });
    if (errors.length) {
      setStatus(`저장 안 함: 고칠 곳 ${errors.length}개`, 'error');
      alert(`이대로 저장하면 사이트 빌드가 실패합니다. 먼저 고쳐 주세요.\n\n${listOf(errors)}`);
      return;
    }
    if (warnings.length && !confirm(`확인해 볼 곳이 ${warnings.length}개 있습니다. 그대로 저장할까요?\n\n${listOf(warnings)}`)) {
      return;
    }
    setStatus('저장 중...', 'saving');
    try {
      const path = CONTENT_DIR + '/' + currentFile;
      currentSha = await saveGHFile(path, content, currentSha, commitMessage(path));
      originalContent = content;
      $('save-summary').value = '';
      $('save-boost').checked = false;
      setStatus('저장 완료 · 배포는 GitHub Actions에서 확인', 'saved');
      showToast('저장되었습니다. 1-2분 뒤 사이트에 반영되며, 진행은 저장소의 Actions 탭에서 볼 수 있습니다.', 'success');
      setTimeout(() => !saving && !isModified() && setStatus('', ''), 5000);
    } catch (e) {
      setStatus('저장 실패', 'error');
      if (e.conflict) {
        // Keep the writing: copy it, so loading the newer version loses nothing.
        let copied = false;
        try {
          await navigator.clipboard.writeText(content);
          copied = true;
        } catch {}
        showToast(`다른 곳에서 먼저 수정되었습니다. ${copied ? '지금 쓴 내용을 클립보드에 복사해 두었습니다. ' : ''}파일을 다시 열어 최신본에 옮겨 주세요.`, 'error', 9000);
      } else {
        showToast('저장 실패: ' + e.message, 'error');
      }
    }
  } finally {
    saving = false;
    // Typed during the save: there is something new to save.
    const mod = isModified();
    $('save-btn').disabled = !mod;
    if (mod && editor.value() !== content) setStatus('수정됨', 'modified');
  }
}

/* ---------- Table of contents ---------- */

function renderTOCManager() {
  const container = $('toc-sections');
  container.replaceChildren();
  config.sections.forEach((sec, si) => {
    const card = document.createElement('div');
    card.className = 'toc-section-card';
    const name = esc(sec.title || `${si + 1}번째 파트`);
    card.innerHTML = `
      <div class="toc-section-header">
        <span class="color-dot" style="background:${COLOR_HEX[sec.color] || '#a78bfa'}"></span>
        <input type="text" value="${esc(sec.title)}" data-field="title" data-si="${si}" placeholder="파트 제목" aria-label="파트 ${si + 1} 제목">
        <select data-field="color" data-si="${si}" aria-label="${name} 색">${COLORS.map((c) => `<option value="${c}"${c === sec.color ? ' selected' : ''}>${c}</option>`).join('')}</select>
        <button type="button" class="icon-btn" data-act="move-section" data-si="${si}" data-dir="-1" aria-label="${name} 위로">↑</button>
        <button type="button" class="icon-btn" data-act="move-section" data-si="${si}" data-dir="1" aria-label="${name} 아래로">↓</button>
        <button type="button" class="icon-btn delete" data-act="delete-section" data-si="${si}" aria-label="${name} 파트 삭제">✕</button>
      </div>
      <div class="toc-section-desc">
        <textarea data-field="desc" data-si="${si}" placeholder="파트 설명 (홈 화면에 표시)" aria-label="${name} 설명">${esc(sec.desc)}</textarea>
      </div>
      <div class="toc-sub-list">
        ${sec.subsections
          .map((sub, ssi) => {
            const sub_ = esc(sub.title || sub.id);
            return `
          <div class="toc-sub-item">
            <span class="toc-sub-id">${esc(sub.id)}</span>
            <input type="text" value="${esc(sub.title)}" data-field="sub-title" data-si="${si}" data-ssi="${ssi}" placeholder="장 제목" aria-label="${esc(sub.id)} 제목">
            <div class="toc-sub-actions">
              <button type="button" class="icon-btn" data-act="move-sub" data-si="${si}" data-ssi="${ssi}" data-dir="-1" aria-label="${sub_} 위로">↑</button>
              <button type="button" class="icon-btn" data-act="move-sub" data-si="${si}" data-ssi="${ssi}" data-dir="1" aria-label="${sub_} 아래로">↓</button>
              <button type="button" class="icon-btn delete" data-act="delete-sub" data-si="${si}" data-ssi="${ssi}" aria-label="${sub_} 목차에서 빼기">✕</button>
            </div>
          </div>`;
          })
          .join('')}
      </div>
      <div class="toc-add-sub">
        <button type="button" data-act="add-sub" data-si="${si}">+ 장 추가</button>
      </div>`;
    container.append(card);
  });
}

const tocEl = $('toc-sections');
tocEl.addEventListener('input', (e) => {
  const el = e.target;
  const si = Number(el.dataset.si);
  if (Number.isNaN(si)) return;
  configDirty = true;
  if (el.dataset.field === 'title') config.sections[si].title = el.value;
  else if (el.dataset.field === 'desc') config.sections[si].desc = el.value;
  else if (el.dataset.field === 'sub-title') config.sections[si].subsections[Number(el.dataset.ssi)].title = el.value;
});
tocEl.addEventListener('change', (e) => {
  if (e.target.dataset.field !== 'color') return;
  config.sections[Number(e.target.dataset.si)].color = e.target.value;
  configDirty = true;
  renderTOCManager();
});
tocEl.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const si = Number(b.dataset.si);
  const ssi = Number(b.dataset.ssi);
  const dir = Number(b.dataset.dir);
  const act = { 'move-section': moveSection, 'delete-section': deleteSection, 'move-sub': moveSub, 'delete-sub': deleteSub, 'add-sub': addSub }[b.dataset.act];
  if (act && act(si, ssi, dir) !== false) {
    configDirty = true;
    renderTOCManager();
    // Keep the keyboard where it was: on the same kind of button, at the moved item.
    const again = b.dataset.act.startsWith('move') ? tocEl.querySelector(`[data-act="${b.dataset.act}"][data-si="${b.dataset.act === 'move-section' ? si + dir : si}"]${b.dataset.act === 'move-sub' ? `[data-ssi="${ssi + dir}"]` : ''}[data-dir="${dir}"]`) : null;
    again?.focus();
  }
});

function renumberSections() {
  config.sections.forEach((sec, i) => {
    sec.number = String(i + 1).padStart(2, '0');
  });
}

function addSub(si) {
  const used = config.sections.flatMap((s) => s.subsections.map((c) => c.id));
  const max = Math.max(0, ...used.map((id) => parseInt((/^ch(\d+)$/.exec(id) || [])[1] || '0', 10)));
  const id = 'ch' + String(max + 1).padStart(2, '0');
  config.sections[si].subsections.push({ id, file: `${id}-new.md`, title: '새 장' });
}

function deleteSub(si, ssi) {
  if (!confirm(`"${config.sections[si].subsections[ssi].title}" 항목을 목차에서 뺄까요? (파일은 남습니다)`)) return false;
  const [removed] = config.sections[si].subsections.splice(ssi, 1);
  for (const p of config.paths || []) p.chapters = p.chapters.filter((id) => id !== removed.id);
}

function moveSub(si, ssi, dir) {
  const arr = config.sections[si].subsections;
  const target = ssi + dir;
  if (target < 0 || target >= arr.length) return false;
  [arr[ssi], arr[target]] = [arr[target], arr[ssi]];
}

function deleteSection(si) {
  if (!confirm(`"${config.sections[si].title}" 파트를 목차에서 뺄까요? (파일은 남습니다)`)) return false;
  const [removed] = config.sections.splice(si, 1);
  const gone = new Set(removed.subsections.map((c) => c.id));
  for (const p of config.paths || []) p.chapters = p.chapters.filter((id) => !gone.has(id));
  renumberSections();
}

function moveSection(si, _ssi, dir) {
  const target = si + dir;
  if (target < 0 || target >= config.sections.length) return false;
  [config.sections[si], config.sections[target]] = [config.sections[target], config.sections[si]];
  renumberSections();
}

$('add-section-btn').addEventListener('click', () => {
  const num = config.sections.length + 1;
  // A new id, never one in use: parts are renumbered when one is deleted, ids are not.
  const maxId = Math.max(0, ...config.sections.map((s) => parseInt((/^part-(\d+)$/.exec(s.id) || [])[1] || '0', 10)));
  config.sections.push({ id: `part-${maxId + 1}`, number: String(num).padStart(2, '0'), title: '새 파트', color: COLORS[(num - 1) % COLORS.length], desc: '', subsections: [] });
  configDirty = true;
  renderTOCManager();
});

$('save-toc-btn').addEventListener('click', async () => {
  const btn = $('save-toc-btn');
  renumberSections();
  const problems = checkConfig(config);
  if (problems.length) {
    alert(`이대로 저장하면 사이트 빌드가 실패합니다. 먼저 고쳐 주세요.\n\n${problems.slice(0, 8).join('\n')}${problems.length > 8 ? `\n외 ${problems.length - 8}개` : ''}`);
    return;
  }
  btn.disabled = true;
  btn.textContent = '저장 중...';
  try {
    // New chapters get a file (one directory listing, not one call per file).
    const listing = await ghAPI(`contents/${CONTENT_DIR}?ref=main`);
    if (!listing.ok) throw await apiError(listing);
    const existing = new Set((await listing.json()).map((f) => f.name));
    for (const sec of config.sections) {
      for (const sub of sec.subsections) {
        if (!existing.has(sub.file)) await saveGHFile(`${CONTENT_DIR}/${sub.file}`, `# ${sub.title}\n`, null, `edit: ${sub.id} 새 장 파일`);
      }
    }
    configSha = await saveGHFile(`${CONTENT_DIR}/config.json`, formatConfig(config), configSha, 'edit: 목차 (content/config.json)');
    configDirty = false;
    renderFileList();
    showToast('목차가 저장되었습니다. 배포까지 1-2분 걸립니다.', 'success');
  } catch (e) {
    showToast('목차 저장 실패: ' + e.message, 'error');
  }
  btn.disabled = false;
  btn.textContent = '목차 저장';
});

/* ---------- Leaving ---------- */

$('logout-btn').addEventListener('click', () => {
  if ((isModified() || configDirty) && !confirm('저장하지 않은 변경사항이 있습니다. 로그아웃할까요?')) return;
  sessionStorage.removeItem(TOKEN_KEY);
  token = '';
  editor = null;
  configDirty = false;
  location.reload();
});

addEventListener('beforeunload', (e) => {
  if (isModified() || configDirty) {
    e.preventDefault();
    e.returnValue = '';
  }
});

/* ---------- Helpers ---------- */

function setStatus(text, cls) {
  const el = $('editor-status');
  el.textContent = text;
  el.className = 'editor-status' + (cls ? ' ' + cls : '');
}

function showToast(msg, type, ms = 4000) {
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  t.setAttribute('role', type === 'error' ? 'alert' : 'status');
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}
