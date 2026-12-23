# 고치고 기여하기

이 저장소는 책 원고(`content/`)와 그것을 웹북·전자책으로 만드는 정적 사이트 코드다. 설치할 패키지가 없고, Node만 있으면 빌드와 테스트가 돈다.

- [로컬에서 보기](#로컬에서-보기)
- [글을 고칠 때](#글을-고칠-때)
- [원고 검사 규칙](#원고-검사-규칙)
- [본문에서 쓸 수 있는 블록](#본문에서-쓸-수-있는-블록)
- [테스트와 배포](#테스트와-배포)
- [구조](#구조)
- [글꼴과 이미지 다시 만들기](#글꼴과-이미지-다시-만들기)
- [지키는 것](#지키는-것)

## 로컬에서 보기

Node 22.2 이상이 필요하다(전자책 ZIP이 쓰는 `zlib.crc32`).

```bash
npm run dev
```

그다음 http://localhost:8000/thinkmany/ 를 연다. 파일을 고치면 자동으로 다시 빌드된다(빌드하는 몇 초 동안은 "다시 빌드하는 중" 페이지가 뜬다). 이 컴퓨터에서만 열린다. 같은 네트워크의 휴대폰으로 보려면:

```bash
npm run dev -- --host 0.0.0.0
```

| 명령 | 하는 일 |
|---|---|
| `npm run dev` | 미리보기 서버, 고치면 다시 빌드 |
| `npm run check` | 원고와 목차 검사만 (빌드 출력 없음) |
| `npm test` | 단위·빌드 테스트 (`node --test`) |
| `npm run build` | `_site/`에 사이트 전체와 전자책을 만든다 |
| `npm run e2e` | 빌드한 사이트를 Chromium에서 점검 (Playwright, axe-core, EasyMDE 필요) |
| `npm run readme` | README의 숫자, 읽기 경로, 차례를 원고에서 다시 쓴다 |
| `npm run images` | 공유 카드, 표지, 아이콘을 다시 그린다 (Playwright 필요) |
| `npm run fonts` | 본문 글꼴을 다시 추린다 (fonttools, brotli 필요) |

## 글을 고칠 때

1. `content/chNN-*.md`를 고친다. 또는 사이트의 `/admin`에서 편집한다.
   - 관리자 페이지는 저장하기 전에 아래 규칙을 검사해, 빌드가 거절할 글과 목차는 저장하지 않고 확인할 곳(경고)은 보여 준다.
   - "보강으로 기록"을 골라 저장할 때만 보강(장의 날짜, 홈의 최근 보강, 피드)으로 센다. 그 밖의 저장은 수정으로 남는다.
   - 로그인에는 이 저장소만, Contents 읽기·쓰기 권한만 준 세분화된 토큰을 쓴다. 토큰은 그 탭에만 보관된다.
2. 장을 더하거나 순서를 바꾸려면 `content/config.json`을 고친다(파트와 장 이름, 순서는 관리자 페이지에서도 바꿀 수 있다).
3. `npm run check`로 검사하고 `npm test`로 테스트를 돌린다.
4. 분량이나 제목이 바뀌어 README의 숫자나 차례가 어긋나면 빌드가 알려 준다. `npm run readme`로 갱신한다.

글은 그대로 두고 서식만 일괄로 바꾼 커밋이라면 커밋 해시를 `.git-blame-ignore-revs`에 더한다. 그 커밋은 "보강" 날짜와 피드에 잡히지 않는다.

## 원고 검사 규칙

빌드(`npm run check`)와 관리자 페이지가 같은 규칙(`js/lib/lint.js`)을 쓴다.

**오류: 빌드가 멈춘다**

- 목차와 파일이 어긋남: 없는 파일, 같은 파일을 두 장이 씀, 장 id 중복이나 형식 오류, 장 id가 사이트 폴더 이름(`js`, `css`, `admin` 등)과 겹침
- 긴 줄표(em dash U+2014, en dash U+2013). 쉼표, 콜론, 괄호를 쓴다.
- 본문의 `#` 제목(장 제목이 h1이므로 본문은 `##`부터), 제목 단계 건너뛰기(`##` 다음 `####`)
- 본문 HTML의 `<h1>`~`<h6>`, 그리고 탭·카드 안의 `#` 제목. 문서의 절이 아니라 이름표이므로 `<div class="card-title">`, `<p class="do-dont-title">`, `<p class="tab-title">`을 쓴다.
- 앞 문단에 붙어 한 문단이 되어 버린 번호 목록(`2.`부터 시작하는 줄 앞에 빈 줄이 없을 때)
- 글자로 쓴 체크리스트(`[ ]`와 `<br>`). `<div class="check-list">`를 쓴다.
- 쓸 수 없는 HTML: `<script>`, `<iframe>`, `<style>`, `<form>`, SVG 애니메이션 같은 태그, `onclick` 같은 이벤트 속성, `javascript:`·`data:` 주소(문자 참조로 감춘 것 포함)
- 탭 버튼과 탭 내용이 짝이 맞지 않음
- 코드 블록 안의 코드 블록(예: README 예시 속 `` ```bash ``). 바깥 블록이 일찍 닫혀 나머지가 본문으로 새므로, 바깥 블록을 백틱 4개(`` ```` ``)로 여닫는다. 닫히지 않은 코드 블록도 오류다.
- 그려지지 않는 수식(KaTeX 오류)
- 글자 그대로 보이는 마크다운: HTML 블록 안의 `**굵게**`와 `` `코드` ``(`<strong>`, `<code>`를 쓴다), 짝이 맞지 않는 `**`

**경고: 빌드는 되지만 확인한다**

- `<div>` 여닫음 개수가 다름
- 알 수 없는 구성 요소 class, 없는 장을 가리키는 `chNN`
- 같은 제목이 한 장에 두 번(두 번째 링크에 `-2`가 붙는다), 중복 HTML id
- 처음 열린 탭이 하나가 아님
- 본문 글꼴에 없는 글자(아래 [글꼴](#글꼴과-이미지-다시-만들기) 참고), README가 원고보다 뒤처짐

## 본문에서 쓸 수 있는 블록

`highlight-box`(`tip` · `info` · `warning` · `important` · `highlight-important`), `card-grid`/`card`, `pipeline`, `timeline`, `tab-container`, `do-dont`, `check-list`, 그리고 표·코드·수식(`$…$`, `$$…$$`).

다른 장은 `ch05`처럼 id만 쓰면 링크가 되고 화면에는 "5장"으로 보인다. 지금 쓰는 장 자신을 가리키면 링크 없이 "N장"으로만 보인다.

물결표 하나는 그대로 글자다(`100~200만 원, 3~5년`). 취소선은 두 개로 쓴다(`~~지운 글~~`).

## 테스트와 배포

- `tests/*.test.mjs`: 마크다운 파이프라인, 검사 규칙, 저장소, 검색, 밑줄, 전자책, 빌드 결과, 저장소 위생(책과 사이트를 이루는 종류의 파일만, 1 MB 이하)
- `tests/e2e/smoke.mjs`: 빌드한 사이트를 Chromium에서 연다. 하이드레이션, 이동, 검색, 밑줄, 오프라인, Content-Security-Policy, axe-core(WCAG 2.2 A/AA), 관리자 페이지(가짜 GitHub API로 저장, 충돌, 목차, 미리 보기)를 점검한다. 로컬에서는 Playwright와 axe-core를 받은 뒤 `npm run e2e`(EasyMDE는 없으면 CDN에서 받는다).

`.github/workflows/deploy.yml`이 PR과 `main` 푸시마다 원고 검사, 테스트, 빌드, 브라우저 테스트를 돌린다. 원고 검사의 오류와 경고는 PR의 해당 파일·줄에 표시된다. `main`에서는 이어서 GitHub Pages에 배포한다(1~2분).

저장소의 Pages 설정(Settings → Pages → Source)이 "Deploy from a branch"이면 GitHub가 빌드 전 파일을 먼저 올려, 배포가 끝날 때까지 모든 페이지가 없는 상태가 된다. `.github/workflows/keep-online.yml`이 푸시마다 그 업로드를 취소한다(앞선 배포를 기다리지 않도록 `deploy.yml`과 따로 둔다). 취소가 늦으면 처음 온 독자에게는 루트의 `404.html`("새 내용을 올리는 중입니다")이, 전에 온 독자에게는 저장된 글이 보인다. Source를 "GitHub Actions"로 바꾸면 이 장치는 필요 없다.

## 구조

```
content/chNN-*.md       본문 (60개 장)
content/config.json     파트·장 구성, 읽기 경로, siteUrl
404.html                배포 중에 잠깐 보이는 안내 (사이트의 404는 templates/404.html)
templates/              페이지 틀(page.html), 404, 공유 카드·표지 원본, 전자책 스타일(epub.css)
sw.js                   Service Worker (오프라인 읽기, 버전 붙은 파일 캐시)
manifest.webmanifest    앱으로 설치할 때의 정보

js/app.js               라우터, 하이드레이션, 진행률, 단축키, 알림
js/views.js             홈·장·목차 화면 템플릿 (빌드와 브라우저가 함께 쓴다)
js/book.js              목차·색인 데이터 불러오기, 버전 붙은 주소
js/enhance.js           본문 후처리 (탭, 표, 코드 복사, 수식, 체크리스트)
js/render.js            앱 안에서 장을 열 때만 불러오는 마크다운 렌더러
js/search.js            검색 대화상자 (+ search-worker.js 본문 색인)
js/marks.js             밑줄과 메모
js/listen.js            듣기 (브라우저 음성)
js/sync.js              읽기 기록 옮기기 (내 서재를 열 때 불러온다)
js/offline.js           책 전체 오프라인 저장 (내 서재를 열 때 불러온다)
js/lib/markdown.js      마크다운 파이프라인 (헤딩 id, 수식, 장 링크, 영어 표시, 분량)
js/lib/lint.js          원고 검사 규칙 (빌드와 관리자 페이지가 함께 쓴다)
js/lib/store.js         읽기 기록 (localStorage, 여러 탭이 함께 써도 섞이지 않는다)
js/lib/marks-core.js    밑줄 자리 찾기, 합치기, 마크다운 내보내기
js/lib/search-core.js   검색 점수 계산, 초성 검색
js/lib/speech-text.js   읽을 글 다듬기, 문장 나누기
js/lib/config-format.js 목차(config.json)를 저장소 모양 그대로 쓰고 저장 전에 검사
js/vendor/              marked, DOMPurify, KaTeX (버전 고정, npm 배포본 그대로)

admin/                  GitHub API로 본문과 목차를 고치는 관리자 페이지
scripts/build.mjs       검사 + _site/ 생성 (장 페이지, 검색 데이터, 피드, 사이트맵, 전자책)
scripts/lib/            원고 읽기(book-data), 전자책(epub, xhtml, zip), 글꼴 글자 목록
scripts/serve.mjs       미리보기 서버
scripts/readme.mjs      README의 생성 블록 갱신
scripts/render-images.mjs  공유 카드, 표지, 아이콘
scripts/subset-font.py  본문 글꼴 추리기
assets/                 글꼴, 공유 카드, 표지, 아이콘, 앱 스크린숏
tests/                  단위·빌드 테스트, e2e/ 브라우저 테스트
```

## 글꼴과 이미지 다시 만들기

본문 글꼴(`assets/fonts/thinkmany-sans.woff2`)에는 책에 쓰인 글자만 들어 있다. 새 글에 처음 나오는 글자(드문 음절, 새 기호)가 있으면 빌드가 "본문 글꼴에 없는 글자"라고 알려 주고, 그 글자는 CDN의 Pretendard로 채워 화면은 그대로 유지된다. 글꼴을 다시 만들려면:

```bash
pip install fonttools brotli
```

```bash
npm run fonts
```

그리고 `assets/fonts/`를 커밋한다.

공유 카드(`assets/og-image.jpg`, 장별 `assets/og/chNN.jpg`), 전자책 표지(`assets/cover.jpg`), 아이콘은 `npm run images`로 다시 그린다. 장 제목을 바꾸거나 장을 더했을 때 돌린다. 카드가 없는 장은 기본 카드를 쓴다.

## 지키는 것

- **긴 줄표를 쓰지 않는다.** 원고, 코드, 주석, 커밋 메시지 어디에도. 검사와 테스트가 막는다.
- **원고와 상관없는 파일을 커밋하지 않는다.** 내려받은 패키지, 압축 파일, 빌드 결과(`_site/`)는 저장소 위생 테스트가 막는다.
- **외부 서버에 의존하지 않는다.** 글꼴, 수식, 라이브러리는 저장소에서 제공한다. 독자의 기록은 브라우저에만 저장한다.
- **접근성을 지킨다.** 키보드로 모든 기능을 쓸 수 있어야 하고, axe-core 위반이 없어야 한다.
