# 동아리 정산

휴대폰에서 학기별 명단, 행사와 정산 체크용 항목의 참여자, 납부액, 입금 현황과 공지를 관리하는 웹앱입니다. 모든 사용자가 같은 공용 자료를 열어 보고 변경할 수 있습니다. 행사와 정산 체크용의 금액 계산, 학기별 명단, 공지 템플릿, 입금 확인 팝업을 지원합니다.

## 공용 저장 방식

- 앱은 Cloudflare Worker API와 D1 데이터베이스에 자료를 저장합니다. 한 사람이 저장한 변경은 다른 사용자의 열린 화면에도 최대 15초 안에 반영됩니다.
- 카카오 로그인이나 계정 가입은 없습니다. 각 브라우저에서 공용 접속 코드를 처음 한 번 입력하면 그 브라우저에 보관되고, 이후에는 자동으로 연결됩니다.
- 공용 코드를 가진 사용자는 누구나 자료를 읽고 수정할 수 있습니다. 코드는 정산 참여자에게만 비공개로 전달하세요. 개인별 권한 구분은 없습니다.
- 설정에서 JSON 백업 파일을 내려받고 복원할 수 있습니다. 수동 백업 파일은 암호화되지 않으므로 GitHub에 올리지 말고 개인 저장 공간에 보관하세요.
- D1 Free는 데이터베이스당 500 MB를 제공하며, 기본 복구 기간(Time Travel)은 7일입니다. 계정의 무료 사용량을 넘으면 쿼리가 일시 중지될 수 있습니다. [D1 한도 안내](https://developers.cloudflare.com/d1/platform/limits/)

## Cloudflare 공유 저장소 최초 설정

이 설정은 사이트 운영자 한 번만 하면 됩니다. 별도 GitHub 백업 저장소나 GitHub 접근 토큰은 필요하지 않습니다.

1. 컴퓨터에 Node.js가 설치되어 있는지 확인한 뒤 터미널에서 다음을 실행합니다.

   ```powershell
   npx wrangler login
   npx wrangler d1 create member-check-shared
   ```

2. Cloudflare가 출력한 `database_id`를 `shared-worker/wrangler.toml`의 `REPLACE_WITH_D1_DATABASE_ID` 자리에 붙여 넣습니다.
3. D1 테이블을 만들고 Worker를 첫 배포합니다.

   ```powershell
   cd shared-worker
   npx wrangler d1 execute member-check-shared --remote --file=schema.sql
   npx wrangler deploy
   ```

4. 공용 접속 코드를 Worker 비밀로 저장하고 Worker를 배포합니다. 코드는 긴 무작위 문자열로 정하고, 대화나 저장소에 적지 말고 사용자에게 별도로 전달하세요.

   ```powershell
   npx wrangler secret put APP_ACCESS_CODE
   npx wrangler deploy
   ```

5. 배포 결과의 `workers.dev` 주소를 복사합니다. GitHub 저장소 **Settings → Secrets and variables → Actions → Variables**에서 `SHARED_API_URL` 변수를 만들고 Worker 주소를 값으로 넣습니다.
6. GitHub Actions에서 **Deploy GitHub Pages → Run workflow**를 실행해 사이트를 다시 배포합니다.
7. 사이트를 열어 공용 코드를 입력합니다. 이전 자료가 이 브라우저에 저장되어 있으면 공용 저장소에 옮길지 확인 창이 뜹니다. 그 외에는 **설정 → 데이터 백업 → 백업 복원**에서 JSON 파일을 선택해 공용 자료로 가져올 수 있습니다.
8. 다른 사용자는 사이트에 접속해 같은 공용 코드를 한 번 입력하면 됩니다. 이후 자료를 별도로 등록하거나 복원할 필요가 없습니다.

`shared-worker/wrangler.toml`의 `ALLOWED_ORIGIN`은 현재 `https://oeon-c.github.io`로 설정되어 있습니다. Pages의 도메인이 바뀌면 이 값도 함께 바꾸세요.

## 로컬 실행

프로젝트 폴더에서 `python -m http.server 8000`을 실행하고 `http://localhost:8000/`을 엽니다. GitHub Pages의 `SHARED_API_URL` 변수 설정 전에는 공용 API가 연결되지 않습니다.

## GitHub Pages 배포

GitHub 저장소의 **Settings → Pages → Build and deployment → Source**에서 **GitHub Actions**를 선택합니다. `.github/workflows/pages.yml`은 `main` 브랜치 푸시 또는 수동 실행 때 `SHARED_API_URL` 변수를 읽어 정적 파일을 배포합니다.
