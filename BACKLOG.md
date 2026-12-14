# Backlog

## 캔버스 설정이 사용자 프로젝트에 파일을 만든다

- 뷰어가 사용자 프로젝트에 .vscode/settings.json을 만든다 — 캔버스 크기,
  0.4.0 이전부터. 프로젝트별 기억 여부는 사람이 정한다.
  툴바의 캔버스 크기·Fit to panel 변경은 `ConfigurationTarget.Workspace`로
  저장된다(`src/preview/panel.ts`). 0.4.0에서 테마 저장은 같은 문제로 반려된 뒤
  `ConfigurationTarget.Global`로 바뀌었다(7ea57a2). 캔버스를 Global로 옮기면
  프로젝트마다 다른 해상도를 기억하지 못하고, Workspace로 두면 "뷰어는 파일을
  쓰지 않는다"와 어긋난다.

## 0.3.0 이후 Template / Instance 후속

- 템플릿 내부 경고(`sourceDocument`가 있는 경고)의 클릭 이동은 0.3.1에서 뺐다.
  그 경고의 `at` 오프셋이 엔트리 문서와 템플릿 문서 중 어느 소스를 가리키는지,
  `at.sheet`가 어느 문서의 시트 목록을 세는지 코어에서 확인하지 않았다. 코어에
  확인한 뒤 `(url, from)` 쌍으로 대상 파일을 정하고 케이스를 먼저 쓴다.
  선행 조건: 코어가 경고 위치(`at`)에 시트 URL을 담아 줄 것(코어 0.6.0 과제).
  지금은 코어 0.5.1의 `at.sheet`가 펼친 문서 기준 번호이고 엔트리 시트가 먼저
  오기 때문에, 템플릿 시트 번호가 웹뷰의 엔트리 모델 시트 목록을 넘어 버튼이
  생기지 않는다. 공개 계약이 아닌 내부 순서에 기대는 상태이며 b60d25b의
  케이스가 이를 고정한다.
- 템플릿 파일을 rename하면 기존 해석 경로만 감시하므로 새 이름을 추론하거나
  감시하지 않는다. 엔트리의 `src`를 고치면 새 그래프를 만들고 감시를 시작한다.
- Instance에서 원본 Template 파일로 이동하는 기능은 별도 트랙으로 둔다.
- 외부 14문서 표본 중 템플릿을 쓰는 문서는 1개뿐이다. 외부 표본을 확대한다.

## 2026-11-01 — 배포 자동화가 필요해지면

0.1.0은 마켓플레이스 웹 업로드로 냈다. PAT을 쓰지 않았으므로
2026-12-01 글로벌 PAT 폐지의 영향을 받지 않는다.

CI에서 자동 배포가 필요해지면 그때 인증을 고른다.
  - 조직 범위 PAT: 가장 싸지만 vsce가 "All accessible organizations"를
    요구한다는 문서와 어긋나므로 실제로 되는지 시험이 필요하다
  - Entra ID + 관리 ID + GitHub Actions 페더레이티드 자격 증명:
    publisher가 개인 소유라 --azure-credential이 publish 단계에서
    실패한 사례가 있다 (microsoft/vscode-vsce#1023)
    페더레이티드 자격 증명은 환경 기준으로 잡는다

Open VSX는 이 폐지와 무관하며 자체 토큰을 쓴다.

## Open VSX 0.2.0 반영 확인

ovsx publish가 성공했으나 버전이 inactive로 표시됐다.
Open VSX에 게시 성공 후 버전이 활성화되지 않는 백엔드 이슈가
보고된 바 있다 (eclipse-openvsx/openvsx#1718).
며칠 뒤 API로 재확인하고, 여전히 안 보이면 이슈를 연다.
재게시는 "already published but inactive"로 막히므로 시도하지 마라.

## 개발 의존성 업그레이드 (0.1.0 배포 후)

npm audit --omit=dev 는 0건이다. 배포물에는 영향이 없다.
전부 vitest/vite/esbuild 개발 도구 체인이고, vitest Critical은
UI 서버가 열려 있을 때의 문제인데 이 레포는 vitest run만 쓴다.

해소하려면 vitest 2 → 4 메이저 업그레이드가 필요하다.
90건의 테스트가 걸려 있으므로 배포 직후 별도 작업으로 한다.
배포 직전에 테스트 러너를 바꾸면, 깨졌을 때 원인이 배포 준비인지
러너인지 구분할 수 없다.

착수 시: happy-dom 통합 테스트 3건과 타입 테스트가 먼저 깨질 자리다.

## 웹뷰 CSP가 Yoga의 wasm data: 요청을 막는다 (0.4.0에서도 동일)

- 웹뷰 콘솔에 `Connecting to 'data:application/octet-stream;base64,…' violates the
  following Content Security Policy directive: "default-src 'none'"`와
  `Fetch API cannot load data:…`가 한 번 찍힌다. `connect-src`를 따로 두지 않아
  `default-src`로 막힌 것이다(`src/preview/csp.ts`).
- 0.5.0 빌드(코어 0.8.0)와 `v0.4.0` 태그(코어 0.7.1)를 같은 웹뷰 하니스에 올려
  비교했다. 둘 다 같은 요청이 같은 방식으로 막혔다. 이번 릴리스에서 생긴
  문제가 아니다(2026-11-19).
- 렌더는 정상이다. 요청의 출처는 `yoga-layout` 3.2.1의
  `yoga-wasm-base64-esm.js`(wasm을 data: URL로 내장한 로더)로 보이며, 막힌 뒤에도
  레이아웃이 계산되므로 로더에 폴백이 있는 것으로 보인다. 폴백 경로는 읽어
  확인하지 않았다.
- 확인하지 않은 것: 실제 VS Code 웹뷰 콘솔에서도 같은 오류가 나는지(하니스는
  일반 브라우저에 같은 HTML과 CSP를 올린 것이다).
- 고치지 않은 이유: `connect-src data:`를 열면 CSP가 넓어진다. 오류 없이 도는
  폴백에 기대는 상태를 어떻게 할지는 사람이 정한다. `wasm-unsafe-eval`은 건드리지
  마라(`csp.ts` 머리말).

## uxml-preview 0.9.0 follow-up

- Static SVG: done in 0.6.0 (`prepareSvg` in the asset round trip; user decision 2026-12-13).

- SVG read size (Astra re-audit, 2026-12-14, not a release blocker): `assetValue` reads the
  whole file, then applies the 1 MiB limit. Decoding and parsing are bounded; the read is not.
  Check the size with `stat` before reading, or read at most 1 MiB + 1 bytes.
  Done after 0.6.0: the panel passes the size from the `stat` it already makes, and `assetValue`
  refuses an SVG over 1 MiB before the read (`test/svg-read-size.test.ts`).
