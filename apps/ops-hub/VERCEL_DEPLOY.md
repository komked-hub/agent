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

채널 성과, 제정보고 및 지정된 영수증 폴더는 읽기 전용입니다. 별도 영수증 내보내기 대상에만 Google 쓰기 권한을 설정합니다. 기존 서비스 계정(`GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON`) 또는 대상 시트와 폴더에 쓸 수 있는 Google 사용자 OAuth(`GOOGLE_WORKSPACE_OAUTH_JSON`의 `client_id`, `client_secret`, `refresh_token`)를 설정합니다. 개인 Drive 폴더에는 쓰기 권한을 위임받은 사용자 연결을 사용합니다. 자격 증명은 Vercel의 운영 환경 Secret으로 저장합니다.

`GOOGLE_RECEIPTS_SPREADSHEET_ID`와 `GOOGLE_RECEIPTS_FOLDER_ID`는 기존 장부와 사진 폴더를 가리킵니다. 장부는 `시트1`의 기존 A:K 열을 사용합니다. 등록된 원본과 행은 요청 ID로 재시도를 식별합니다. Google 연결 오류가 발생해도 영수증은 비공개 저장소에 접수되고, 검토함에서 공용 장부 기록을 다시 시도할 수 있습니다. 개별 계정의 영수증과 운영 분석은 각각 엑셀 파일로 내려받을 수 있습니다.

이전 버전에서 브라우저에 저장한 업무는 같은 브라우저로 로그인한 뒤 업무 보드의 가져오기 버튼을 눌러 현재 계정에 복사할 수 있습니다. 같은 항목을 다시 가져와도 중복 저장되지 않습니다.

## 캘린더 갱신

Codex가 평일 오전 8시부터 오후 7시까지 한국 시간 매시 정각에 일정 원본을 읽습니다. 바뀐 내용은 Supabase의 `ops_hub.calendar_snapshot`에 일괄 기록합니다. 승인된 로그인 세션에서만 마지막 정상 갱신본을 표시합니다.

팀 캘린더는 날짜를 클릭하거나 키보드로 선택할 때만 상세 일정을 엽니다. 대시보드, 팀원 현황, 분석과 팀 캘린더는 같은 탭에서 월별 조회 결과를 30분 동안 공유합니다. 페이지를 다시 열어도 최초 조회 시각을 기준으로 다음 조회 시간을 계산합니다. 다른 달을 처음 열거나 새로고침 버튼을 누르면 즉시 조회합니다. 탭이 숨겨진 동안 갱신 시각이 지나면 복귀할 때 조회합니다.

정상 응답은 로그인 세션별 키로 암호화해 해당 탭의 `sessionStorage`에 저장합니다. 로그아웃하거나 권한 오류가 발생하면 캐시를 지웁니다. 브라우저 저장소나 암호화를 사용할 수 없는 환경에서는 현재 페이지의 메모리만 사용합니다. 화면의 30분 주기는 저장된 일정을 조회하는 간격이며 원본 시트 동기화는 별도로 실행됩니다.

## 카카오톡 운영

각 작업에 사용할 Google Sheets 탭의 URL을 지정하거나 엑셀·CSV 명단을 선택합니다. 데스크톱 앱을 여는 링크는 해당 컴퓨터의 Codex 작성창에 명령을 입력합니다. 파일을 선택한 경우 같은 파일을 Codex 채팅에 첨부합니다. 사용자가 명령을 보내면 로그인된 카카오톡에서 컴퓨터 사용으로 처리합니다.

## 채널 성과와 후원자 스킬

`OPS_INSTAGRAM_INSIGHTS_URL`에 팀의 Meta 인사이트 주소를 지정합니다. 채널별 **Codex로 확인**은 채널 관리 화면을 읽는 명령을 작성창에 엽니다.

`OPS_DONOR_SKILL`에 연결할 스킬 이름을 등록하면 후원자 연락처마다 Codex에서 스킬을 여는 버튼을 표시합니다. 버튼은 로그인된 운영 공간의 해당 연락처 링크만 전달합니다. 추가한 연락처는 등록자와 관리자만 조회할 수 있습니다.

## 스마트폰 앱(iOS · Android)과 푸시 알림

`public/manifest.webmanifest`, `public/sw.js`, `public/icons/`를 통해 iOS(Safari 16.4+ 홈 화면 추가)와 Android(Chrome/Edge 앱 설치)에서 독립 앱(PWA)으로 설치해 사용할 수 있습니다. 서비스 워커는 인증된 페이지나 API 응답을 캐시하지 않습니다.

1. `supabase/migrations/20261214000100_ops_hub_push_subscriptions.sql` 마이그레이션을 적용하고 `supabase/functions/ops-hub` 함수를 다시 배포합니다.
2. VAPID P-256 키 쌍을 생성합니다(예: Node.js에서 `node -e "const c=require('crypto');const{publicKey,privateKey}=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const pub=publicKey.export({format:'jwk'});const priv=privateKey.export({format:'jwk'});const rawPub=Buffer.concat([Buffer.from([4]),Buffer.from(pub.x,'base64url'),Buffer.from(pub.y,'base64url')]).toString('base64url');console.log('OPS_VAPID_PUBLIC_KEY='+rawPub);console.log('OPS_VAPID_PRIVATE_KEY='+priv.d);"`).
3. Vercel 운영 환경에 `OPS_VAPID_PUBLIC_KEY`, `OPS_VAPID_PRIVATE_KEY`(Sensitive), `OPS_VAPID_SUBJECT`(`mailto:...`)를 등록하고 재배포합니다.
4. 스마트폰에서 앱을 설치한 뒤 상단 종 아이콘(🔔)을 눌러 알림을 켜면 팀 메시지, 담당 업무 배정, 영수증 접수 및 관리자 공지 알림을 받을 수 있습니다. iPhone·iPad는 Safari에서 **공유(□↑) → 홈 화면에 추가**로 설치한 아이콘을 통해 열어야 알림이 활성화됩니다.

## 콤콤하우스

### 운영 조회본

기존 웹앱에서 승인된 관리자와 팀원이 조회합니다. 추가 Google 로그인은 필요 없습니다. 조회본이 있으면 서버가 시트 변경을 차단합니다. 시트 공유 권한은 유지합니다.

1. 허가된 연결에서 집계, 지점과 호실, 입주자 및 퇴주예정자의 이름과 날짜, 이름을 제외한 입주 예정 정보만 추립니다. 시트23에서는 호실, 이름, 입퇴주 날짜만 사용합니다. 여러 줄인 날짜는 마지막 값을 사용합니다.
2. `tests/kkh.test.mjs`의 가상 조회본과 같은 구조에 조회 시각을 기록합니다. UTF-8 JSON을 gzip으로 압축한 뒤 Base64로 변환합니다. 이 값은 복원 가능하므로 저장소, 로그, 클라이언트 빌드, Preview에 넣지 마세요.
3. Vercel Production의 Sensitive 변수 `KKH_VIEW_SNAPSHOT`을 새 값으로 교체한 후 다시 배포합니다. 표시된 기준 시각과 집계를 확인하고 임시 파일을 지웁니다. 원본이 바뀌어도 자동 갱신되지 않습니다. 이전 배포로 되돌리면 당시 값이 표시될 수 있습니다.

### 추후 실시간 연동

별도 승인 후에만 조회본 변수를 제거하고 아래 연결을 설정하세요. 쓰기에는 `KKH_READ_ONLY=0` 설정과 재배포도 필요합니다.

운영 서버에 연결된 Google 계정에 지정된 입주신청서의 편집 권한과 Sheets 쓰기 권한이 필요합니다. Google Sheets API와 Google Drive API를 사용할 수 있는 전용 서비스 계정의 JSON을 Vercel Production의 `GOOGLE_KKH_SERVICE_ACCOUNT_JSON`에 Sensitive로 등록합니다. 이 계정에는 해당 원본만 공유합니다. 전용 설정이 비어 있을 때만 기존 Google OAuth 또는 공용 서비스 계정을 사용합니다. 환경 변수를 적용한 뒤 재배포합니다. 공유 범위를 공개로 바꾸지 마세요.

1. Vercel Production에서 `GOOGLE_KKH_SPREADSHEET_ID`에 원본 파일 ID를 지정하면 우선 사용합니다. 파일 ID와 인증 정보는 저장소에 넣지 마세요.
2. 환경 변수가 없으면 기존 관리자 연결 설정을 확인한 후 Drive에서 지정된 파일을 찾습니다. 자동 검색이 불가능하면 관리자가 콤콤하우스 화면에서 원본 링크를 한 번 등록합니다. 서버가 파일 ID 해시, 탭, 헤더, 배치도를 검증합니다. 연결 설정에는 기존 감사 대상 설정 테이블의 `kkh-source` 행에 파일 ID만 저장합니다.
3. 편집 권한이 없으면 원본 소유자가 서버 연결 계정의 권한을 확인해야 합니다. Google 측에서 편집을 차단하거나 `KKH_READ_ONLY=1`로 재배포하면 쓰기를 중지할 수 있습니다.
4. 저장 결과가 불확실하면 먼저 새로고침해 원본을 확인하세요. 외부에서 시트 행을 일괄 정렬하거나 열을 이동할 때는 수정을 중지하세요. 웹앱 배포 롤백은 원본 시트의 변경값을 복원하지 않습니다. 잘못 변경된 값은 소유자가 Google 변경 기록에서 해당 셀을 확인해 복구합니다.

**시트 대시보드**와 **입주 현황 · 시트23**에는 Google Sheets API를 사용할 수 있는 별도 서비스 계정을 연결할 수 있습니다. 원본 파일을 그 계정에 뷰어로 공유하고 Vercel Production의 `GOOGLE_KKH_OCCUPANCY_SERVICE_ACCOUNT_JSON`에 JSON을 Sensitive로 등록한 뒤 재배포합니다. 이 계정은 두 화면에서 시트를 읽을 때만 사용합니다. 별도 계정이 비어 있으면 기존 콤콤하우스의 Google 연결을 사용합니다.

## KOMKED OS 통합 스키마 배포 및 복구

프로젝트 관리, 확장 업무 보드(5단계 상태·체크리스트·댓글·휴지통 복원), 네이티브 일정, 통합 알림, 팀원 근무 상태·개인 대시보드 설정 및 재정·소통·후원자 확장 메타데이터는 `supabase/migrations/20261214180000_komked_os_core.sql`과 `supabase/functions/ops-hub/index.ts`에 반영되어 있습니다.

1. **사전 백업**: 마이그레이션 적용 전 Supabase Dashboard(**Database → Backups**)에서 수동 백업/복원 시점을 확인합니다.
2. **비파괴 마이그레이션 적용**: `supabase/migrations/20261214180000_komked_os_core.sql`을 적용합니다. 모든 신규 테이블(`projects`, `task_comments`, `calendar_events`, `notifications`, `member_profiles`)과 기존 테이블(`personal_tasks`, `messages`, `receipts`, `donor_contacts`) 추가 컬럼은 `IF NOT EXISTS`와 안전한 기본값 백필(`done=true → status='done'`, `reviewed_at IS NOT NULL → workflow_status='approved'`)만 수행하므로 기존 운영 데이터를 삭제하거나 덮어쓰지 않습니다.
3. **Edge Function 재배포**: `supabase/functions/ops-hub`를 배포합니다(`supabase functions deploy ops-hub`).
4. **Vercel 앱 배포 및 확인**: `apps/ops-hub` 변경 사항을 배포한 뒤 `/api/health`, 로그인, 대시보드, 프로젝트·업무·캘린더·통합 검색(`⌘K`)·알림 센터 동작을 확인합니다.
5. **롤백 절차**: 앱 화면에 문제가 생기면 Vercel **Deployments**에서 이전 정상 배포를 즉시 **Promote to Production** 합니다. DB 마이그레이션은 하위 호환 추가 컬럼·테이블만 생성하므로 이전 버전 웹앱·Edge Function과 충돌하지 않습니다.


## 읽기 전용 운영 자료

Vercel Production의 Sensitive 변수에만 등록합니다. `OPS_READ_SOURCES`에는 dashboard, work, finance, folder, channels, messages 키에 지정된 Google 파일 ID를 담은 JSON을 사용합니다. 원본 공유 권한은 변경하지 않습니다.

- `OPS_CHANNEL_VIEW`에는 전체 A:I에서 담당자 B를 비운 summary, 스티비 A:C의 newsletter, ISO 조회 시각 capturedAt을 넣습니다.
- `OPS_LOG_VIEW`에는 채팅 로그 헤더를 제외한 A:G의 rows와 capturedAt을 넣습니다. 두 조회본은 UTF-8 JSON을 gzip 압축한 Base64입니다. 교체 후 다시 배포합니다. 기존 소통과 같이 승인된 관리자와 팀원이 읽을 수 있습니다. 이전에 사용한 `OPS_LOG_AUDIENCE`는 더 이상 사용하지 않습니다.
- 업무공유는 전체TASK, 업무 대시보드는 전체일정을 기본 원본으로 연결합니다. 장부와 영수증 폴더는 읽기 링크로만 연결합니다.

### 콤콤하우스 30분 갱신

권한 승인 후 개인용 독립 Google Apps Script 프로젝트에 `scripts/house-refresh`의 두 파일을 적용합니다. Google Sheets API 읽기 전용, 외부 요청, 시간 트리거 권한만 사용합니다. 원본 문서에 스크립트를 붙이지 않습니다. 스크립트 속성의 GOOGLE_KKH_SPREADSHEET_ID와 KKH_REFRESH_SECRET을 운영 환경과 일치시킵니다. 비밀값은 임의의 32바이트를 64자리 소문자 16진수로 생성합니다.

운영 환경 배포 후 installHouseRefresh를 한 번 실행합니다. 첫 전송이 성공하면 30분 트리거 하나만 남깁니다. 앱에서 갱신 시각을 확인합니다. 전송은 5분 이내 서명만 허용하며 같은 조회 시각의 재시도는 중복 저장하지 않습니다. 35분이 지나면 지연을 표시합니다. Vercel 지역 캐시에는 암호화한 최신 조회본 한 건을 2시간 동안 유지합니다. 캐시가 없으면 KKH_VIEW_SNAPSHOT과 해당 기준 시각을 표시합니다. 중지할 때는 pauseHouseRefresh를 실행하고 KKH_REFRESH_SECRET을 제거한 뒤 다시 배포합니다.
