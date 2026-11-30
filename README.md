# 동아리 정산

휴대폰에서 학기별 명단, 행사와 정산 체크용 항목의 참여자, 납부액, 입금 현황과 공지를 관리하는 웹앱입니다. 행사는 총 납부액을 입력해 인당 금액을 계산하고, 정산 체크용은 인당 금액을 입력해 총액을 계산합니다. 학기 선택, 명단 편집, 공지 템플릿 편집, 입금 확인 팝업을 지원합니다.

## 저장 방식

- 로그인 없이 사용하며 정보는 현재 기기의 현재 브라우저에 저장됩니다.
- 다른 기기·브라우저와 자동 동기화되지 않습니다. 브라우저 데이터나 사이트 저장 공간을 지우면 이 브라우저에 저장된 정보도 삭제될 수 있습니다.
- **설정 → 데이터 백업**에서 JSON 파일을 내려받아 보관하고, 같은 메뉴에서 해당 파일을 선택해 복원할 수 있습니다. 복원하면 현재 브라우저 데이터가 백업 내용으로 교체됩니다.
- 수동 JSON 백업 파일은 암호화되지 않으므로 GitHub에 올리지 말고 개인 저장 공간에 보관하세요.
- 이전 Supabase 프로젝트와 그 안의 데이터는 이 앱에서 더 이상 사용하지 않습니다. 해당 프로젝트가 일시 중지된 상태라면 기존 데이터는 Supabase에서 프로젝트를 다시 활성화해야 확인할 수 있으며, 앱의 브라우저 저장 데이터로 자동 이전되지 않습니다.

## 암호화된 Git 자동 백업

자동 백업은 별도의 비공개 GitHub 저장소와 Cloudflare Worker를 사용합니다. 앱은 데이터를 브라우저에서 AES-GCM으로 암호화한 뒤 Worker에 보내며, Worker는 암호문만 백업 저장소에 기록합니다. GitHub 쓰기 토큰은 Worker의 비밀 설정에만 저장합니다. Workers Free는 현재 하루 100,000 요청까지 지원하며, 이 앱은 저장 때마다 작은 백업 요청을 보냅니다.

1. GitHub에서 `member_check_backups`라는 **새 비공개 저장소**를 만듭니다. Pages 사이트가 있는 `member_check` 저장소를 비공개로 바꾸지 마세요.
2. GitHub에서 Fine-grained personal access token을 만들고, Resource owner를 `oeon-c`, Repository access를 새 백업 저장소 하나로 제한한 뒤 **Contents: Read and write**만 허용합니다.
3. `backup-worker/wrangler.toml`의 `GITHUB_OWNER`, `GITHUB_REPO`가 방금 만든 비공개 저장소와 일치하는지 확인합니다.
4. Cloudflare 계정에서 Workers를 준비하고 터미널에서 아래 명령을 실행해 Worker를 처음 배포합니다.

   ```powershell
   cd backup-worker
   npx wrangler login
   npx wrangler deploy
   ```

5. Cloudflare가 표시한 Worker 주소를 복사합니다. 앱의 **설정 → Git 자동 백업**에서 **접속 키**와 **암호화 복구 키**를 각각 생성하고, 두 키를 안전한 곳에 따로 보관합니다. 접속 키를 복사합니다.
6. 아래 명령을 실행합니다. 각 입력창에서 `GITHUB_TOKEN`에는 2번에서 만든 GitHub 토큰을, `BACKUP_TOKEN`에는 접속 키를 붙여 넣습니다. 이 명령은 민감한 값을 Cloudflare Worker 비밀로 저장합니다. 암호화 복구 키는 Cloudflare에 입력하지 않습니다.

   ```powershell
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put BACKUP_TOKEN
   ```

7. 앱에 Worker 주소와 두 키를 저장한 다음 **지금 백업**을 눌러 첫 백업을 만듭니다. 이후 앱에서 내용을 저장할 때마다 암호화 백업이 자동으로 갱신됩니다.

새 브라우저에서 복원하려면 같은 Worker 주소와 두 키를 입력하고 **Git 백업 복원**을 누릅니다. 암호화 복구 키를 잃으면 백업을 풀 수 없으므로 앱과 별도의 비공개 장소에 보관하세요. 이 설정은 Git 저장소에 기록되지 않습니다.

## 로컬 실행

프로젝트 폴더에서 `python -m http.server 8000`을 실행하고 `http://localhost:8000/`을 엽니다. 정적 파일이라 별도 로그인 서버나 Supabase 설정이 필요하지 않습니다.

## GitHub Pages 배포

GitHub 저장소의 **Settings → Pages → Build and deployment → Source**에서 **GitHub Actions**를 선택합니다. `.github/workflows/pages.yml`은 `main` 브랜치 푸시 또는 수동 실행 시 정적 파일을 배포합니다. Supabase 변수나 OAuth 설정은 필요하지 않습니다.
