# KOMKED 팀 운영 공간 Vercel 배포

KOMKED 팀의 `komked-team-ops-hub` 프로젝트에서 배포합니다. 운영 도메인은 `https://komked-team-ops-hub.vercel.app`입니다. 기존 Sites 배포는 별도 주소에서 계속 사용할 수 있습니다.

## GitHub 자동 배포 연결

애플리케이션은 `apps/ops-hub`에 있습니다. 기술 제안과 요구사항 문서는 저장소 루트에서 관리합니다.

1. KOMKED GitHub 저장소에 앱 소스를 올리고, Vercel GitHub 앱에 해당 저장소의 접근을 허용합니다.
2. 기존 Vercel 프로젝트의 **Settings → Build and Deployment**에서 **Root Directory**를 `apps/ops-hub`로 설정합니다. 빌드 명령과 출력 폴더는 앱의 `vercel.json`에서 지정합니다.
3. **Settings → Git**에서 저장소를 연결하고 운영 브랜치를 `main`으로 지정합니다. `main`의 변경은 운영 배포를 시작하고, 다른 브랜치에서는 프리뷰 배포를 확인할 수 있습니다.
4. 첫 Git 배포에서 빌드 로그와 커밋 SHA를 확인합니다. 운영 연동 설정을 완료한 뒤 실제 팀 계정으로 핵심 기능을 확인합니다.

## 계정과 데이터

Supabase 프로젝트의 `ops_hub` 스키마가 앱 계정 권한, 세션, 개인 업무, 팀 메시지, 영수증 기록, 페이지 설정, 채널 수치와 일정 갱신본을 저장합니다. 비밀번호는 Supabase Auth에서 관리하고, 영수증 파일은 비공개 `ops-hub-receipts` 버킷에 저장합니다. 팀 데이터는 가입 후 관리자가 승인한 계정만 열람할 수 있습니다.

1. `supabase/migrations/`의 운영 공간 마이그레이션을 적용하고 `supabase/functions/ops-hub` 함수를 배포합니다.
2. 서버 간 인증용 임의의 32바이트 키를 64자리 16진수로 생성합니다. Supabase의 `ops_hub.configuration` 테이블의 `gateway_hash` 행에는 해당 문자열의 SHA-256 값을 넣습니다.
3. Vercel 운영 환경에 `OPS_SUPABASE_URL`과 원본 `OPS_SUPABASE_GATEWAY_KEY`를 등록합니다. 게이트웨이 키는 Sensitive로 등록합니다.
4. 게이트웨이의 `bootstrap` 액션을 통해 최초 관리자와 비공개 버킷을 만듭니다. 생성 후 이 액션은 추가 관리자 생성을 거부합니다.
5. Vercel 배포에서 앱 로그인 및 접근 제어를 확인한 뒤 Vercel의 Standard Protection을 적용합니다. 운영 도메인은 앱 로그인으로 보호되고 생성형 배포 주소와 프리뷰는 Vercel 로그인으로 보호됩니다.

채널 원본과 선택적 영수증 Google Drive·Sheets 연동은 별도 Google 서비스 계정 설정을 사용합니다. 해당 서비스 계정이 연결되지 않아도 Supabase에 영수증을 저장할 수 있습니다.

이전 버전에서 브라우저에 저장한 업무는 같은 브라우저로 로그인한 뒤 업무 보드의 가져오기 버튼을 눌러 현재 계정에 복사할 수 있습니다. 같은 항목을 다시 가져와도 중복 저장되지 않습니다.

## 캘린더 갱신

Codex가 평일 오전 8시부터 오후 7시까지 한국 시간 매시 정각에 일정 원본을 읽습니다. 바뀐 내용은 Supabase의 `ops_hub.calendar_snapshot`에 일괄 기록합니다. 승인된 로그인 세션에서만 마지막 정상 갱신본을 표시합니다.

## 카카오톡 운영

각 작업에 사용할 Google Sheets 탭의 URL을 지정합니다. 데스크톱 앱을 여는 링크는 해당 컴퓨터의 Codex 작성창에 명령을 입력합니다. 사용자가 작성창에서 명령을 보내면 로그인된 카카오톡에서 컴퓨터 사용으로 처리합니다. 명령을 복사해 같은 컴퓨터의 Codex에 붙여넣을 수도 있습니다.
