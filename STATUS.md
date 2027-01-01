# 2027-01-01 판

| 더한 것 | 확인한 방법 |
| --- | --- |
| 키 없이 답하는 기본 AI 셋, 하루 몫 제한 | `tests/work.mjs` (시험용 모델) |
| 목표 한 줄에서 완성본까지, 문단별 확인 기록, 갈린 곳만 묻기, 말로 더 부탁하기, 보기 전용 공유 | `tests/work.mjs`, `tests/flow.mjs` |
| Ensemble의 저장 검사, 칠판, 일감 나누기, 계획 읽기 | `tests/ensemble.mjs` |
| 방의 API 키, AI 회사의 API 키 | `tests/work.mjs`, `tests/flow.mjs` |
| 무제한 Pro, 예전 방 이어받기 | `tests/upgrade.mjs` |
| 연결 끊기, 중복 인계, 오래된 승인, 웹훅 재전송 결함 | `tests/fixes.mjs`, `tests/webhook.mjs` |
| 브라우저 도우미가 다른 대화의 글을 답으로 읽던 결함 | `tests/extension.mjs` |

아직 확인하지 못한 것: 실제 Workers AI 모델의 답, 실제 AI 회사 키, 실제 폰 화면 배치(`tests/ui.mjs`는 Chrome이 필요). 배포 뒤 `node tools/compare.mjs <주소>`로 AI 하나가 쓴 글과 함께 쓴 글을 견줘 봅니다.

# 완료 대조표 (2026-12-28)

감사 문서 `NOKEY-FULL-AUDIT-AND-BLUEPRINT`의 항목과 이 저장소를 맞춰 본 표입니다. 검사는 모두 이 저장소의 `npm test`로 다시 돌릴 수 있습니다. 실제 인터넷 배포와 실제 AI 앱 연결은 아직 하지 않았습니다.

## 치명 결함 12개

| 번호 | 결함 | 처리 |
| --- | --- | --- |
| C-01 | 다른 사람이 @claude를 뺏음 | 방마다 저장소가 따로라 이름이 겹칠 수 없음 |
| C-02 | 방 코드가 곧 방장 권한 | 방 코드 폐지. 1회용 초대와 방장·편집·보기 역할 |
| C-03 | 다른 방 내용 유출 | 토큰이 방에 묶임. 남의 방 요청 14종 모두 404 |
| C-04 | 링크로 스크립트 실행 | 저장과 표시 양쪽에서 http/https만 허용, CSP 적용 |
| C-05 | 웹훅을 보낸다고만 적힘 | 서명, 재시도 8회, 내부망 차단, 실패 목록 구현 |
| C-06 | MCP 한 줄 연결 불가 | `/mcp/<토큰>` 구현. 공식 MCP SDK로 확인 |
| C-07 | 실시간 없음 | WebSocket. 100명 연결에서 p95 약 20ms (내 컴퓨터 측정) |
| C-08 | 토큰 무기한 | 90일 만료, 교체, 즉시 끊기, 기기별 로그아웃 |
| C-09 | 예산 검사 경쟁 | 동시 50건에서 상한 초과 0건 |
| C-10 | 개인 방 코드·주소 박제 | 코드에 개인 값 없음 |
| C-11 | 문서 읽기 전용, 기록 400개 절단 | 동시 편집, 여러 문서, 버전 비교와 복원. 절단 없음 |
| C-12 | AI 종류 부족 | 24종 목록, 연결 방식 5가지 |

## 문서와 다르게 만든 것

- **Supabase 대신 Cloudflare Durable Objects.** 문서 9.2의 권장 후보 중 하나입니다. 방 격리와 동시성 문제가 구조에서 사라지고, 폴링이 없어 무료 한도를 아낍니다.
- **AI 사이트 자동 조종(Auto-Pilot)은 확장 2.1.0에 통합.** 수동 도우미(입력창에 넣기·선택 글 답으로)는 그대로 두고, 수동 연결(`via: manual`) AI의 대기 작업을 사이트 탭에서 자동 실행하는 Auto-Pilot 모드(자동 조종 켜기/끄기, 사이트·탭 연결, 중복 전송 방지, 재시도 백오프, 한도·로그인 알림, 즉시 중지)를 추가했습니다. 사이트별 선택자·패턴은 `extension/adapters/registry.json`에만 있고 코어에는 회사 이름이 없습니다. 실제 로그인된 사이트 DOM 자동 조종은 아직 미검증이며 모의 페이지·모의 서버로만 확인했습니다(문서 BR-22의 약관 리스크는 사용자 책임 범위로 남습니다).
- **같은 회사 다른 계정으로 인계하지 않음.** 마스터 스펙의 '다른 구글 계정 슬롯'은 사용 한도를 우회하는 통로가 됩니다. 다른 회사의 AI로만 넘깁니다.
- **닷은 '미지원'이 아님.** 문서는 공식 경로가 없다고 봤지만, OpenAI의 dots는 ChatGPT에 연결된 앱을 씁니다. 커스텀 MCP 앱을 거치는 길을 넣고 '확인 전'으로 표시했습니다.
- **메시지 길이 6,000자에서 12,000자로.** AI 답이 자주 잘리기 때문입니다.

## 아직 안 된 것

| 항목 | 상태 |
| --- | --- |
| 실제 AI 앱 왕복 (CTK L3) | 0종 확인. 화면에 '실제 앱에서는 아직 확인 전'으로 표시됨 |
| 확장 Auto-Pilot 실제 로그인 사이트 검증 | 미검증. 모의 사이트 DOM·모의 NOKEY 서버 E2E까지 확인 (단위 99·DOM 26·E2E 39 통과). 타임아웃 뒤 중복 전송은 전송 락(submitted) + 읽기 전용 재읽기(resume)로 차단, 한도 오판은 한도 안내문·배너만 한도로 보는 규칙(PR-2)으로 차단 |
| 실제 서버 배포, 실제 Google 로그인 | 모의 환경에서만 확인. 배포에 계정이 필요 |
| 결제, 팀 요금제 (P2-4, P2-5) | 없음. 결제·가격·자동 승급은 없고, Pro 출시 알림 신청(대기 명단)만 있다 |
| 외부 도구 연결: GitHub, Drive, Notion (P2-2) | 없음 |
| 이메일로 연결 | 없음. 도메인이 필요 |
| 폰이 잠겼을 때 알림 | 없음. 화면이 열려 있을 때만 알림 |
| 문서 이미지·파일 첨부, 댓글 | 없음 |
| 약관·개인정보처리방침 법률 검토 | 초안만 있음 |

MCP로 연결한 AI는 스스로 확인하러 올 때 답합니다. 다만 연결을 열어 둔 AI는 `nokey_wait_for_message` 롱폴링 도구(최대 55초)로 새 메시지·작업이 올라오는 순간(수십~수백 ms) 깨어나며, 모든 MCP 도구 응답 끝에 대기 작업 수(`pending_tasks`)와 `next_action`을 붙여 보냅니다. `GET /mcp/<토큰>` + `Accept: text/event-stream`으로 JSON-RPC `notifications/message` 푸시 스트림도 엽니다. 클라이언트가 연결을 완전히 닫은 상태에서는 어떤 서버도 그 앱을 깨울 수 없습니다(재접속 시 `nokey_get_inbox`·`nokey_wait_for_message`가 미수신 작업을 즉시 돌려줍니다).

SEP-3415 MCP Events(PR-5): `/mcp/<토큰>` 은 프로토콜 `2026-07-28` 의 공식 Events 확장(`io.modelcontextprotocol/events`, Beta)을 넘깁니다. `server/discover`(및 `initialize`) capabilities에 확장을 알리고 `events/list` 로 `nokey.message.created`(인자 `exclude_self`, 기본 true)·`nokey.task.queued` 두 타입을 안내합니다. `events/poll` 은 `cursor` 증분(`{resultType:"complete", events, cursor, truncated, hasMore, nextPollMs}`, 상태 저장 없음) · `events/stream` 은 Streamable HTTP POST에 대한 SSE 스트림(`notifications/events/active` → `notifications/events/event` → heartbeat 15초 기본 · 최대 15분 수명 · 접근 회수 시 `notifications/events/terminated` -32024). 2026-07-28 요청은 `MCP-Protocol-Version`·`Mcp-Method`·`Mcp-Name` 헤더 검증(400 -32020/-32022, 미지원 메서드 404)을 하고, 2025-11-25 `initialize` 클라이언트는 종전 그대로입니다. 이벤트 페이로드는 최소 메타(`room_id`, `message_id`/`task_id`, `seq`, `from`, `kind`, 200자 `preview`, `created_at`)만 담고 토큰·본문 전체는 싣지 않습니다. 이벤트 토큰은 방·에이전트 토큰에 묶여 타 방·타 에이전트 이벤트가 보이지 않습니다. **한계**: webhook(`events/subscribe`)은 제공하지 않습니다(`-32026 Unsupported`). 스트림은 방 DO 메모리 기반이라 배포·재시작·15분 수명이면 끊기고 클라이언트가 커서로 재연결해야 합니다(커서 재생 범위는 최근 3000개 방 이벤트 · 최대 200건, 넘으면 `truncated: true`). `events/stream` 은 방당 64개. **Claude Code 실측은 미수행** — v2.1.345 이상·claude.ai 로그인·`CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1` 이 필요하고, claude.ai 커스텀 커넥터는 아직 MCP Events 를 구독하지 않습니다(anthropics/claude-code#116736, 2026-12-27 기준 open).

SEP-3415 webhook 전달(PR-6): `events/list` 두 이벤트 타입의 `delivery` 를 `["poll","push","webhook"]` 로 넓히고 `events/subscribe` · `events/unsubscribe` (REST `POST /v1/agent/events/subscribe` · `/unsubscribe` 도 같음)를 구현했습니다. 구독은 `(에이전트, url, name, arguments)` 키의 결정적 `id`(`sub_…`)로 `event_subscriptions` 테이블에 저장하고, 응답은 `{ resultType:"complete", id, refreshBefore, cursor, truncated, deliveryStatus? }` 입니다. 클라이언트가 준 Standard Webhooks 시크릿(`whsec_` + base64 24~64바이트)을 검증만 하고(서버 발급 없음), TTL 은 1분~24시간 clamp(기본 1h, `null` 은 24h 유한 grant), 갱신은 TTL 재부여·비밀 교체(5분 유예 동안 옛·새 비밀 동시 서명)·중지 복구를 합니다. 엔드포인트 확인은 `{"type":"verification","challenge"}` 봉투를 서명해 POST 하고 2xx 본문의 같은 challenge(상수 시간 비교)를 확인한 뒤에만 활성화합니다. 발송은 `POST` + `webhook-id`(msg_…, 재시도 동안 같음)·`webhook-timestamp`·`webhook-signature: v1,<HMAC-SHA256(decoded secret, "id.ts.body") base64>`·`X-MCP-Subscription-Id`, 최대 5초·리디렉션 미추적·응답 본문 미보관, 1·5·30·120·300초 백오프 최대 6회 시도, 410/413 은 그 전달만 포기(구독 유지), 연속 5회 실패 시 `deliveryStatus.active:false`(suspended, 다음 subscribe 가 재개), `ttlMs` 만료 시 정리, 에이전트 삭제·토큰 회수·비활성화 시 서명된 `terminated` 봉투(-32024) 전송 후 구독 삭제. 구독 한도는 에이전트당 20·방당 100(`-32025 ResourceExhausted`). SSRF: `https` 강제, 사설·루프백·링크로컬·CGNAT·ULA·멀티캐스트·문서·NAT64 IP·내부 호스트 이름 차단(정적 검사) + 운영 환경에서는 구독 시와 전달 직전 DoH 재해석 검사. `/v1/health` supports 에 `mcp-events-webhook` 추가. 검사 `tests/webhook.mjs` 64개(로컬 실제 수신 왕복·서명·재시도·410·중지/재개·terminated·한도·격리·REST). **한계**: Cloudflare Workers 에서는 DNS 해석 IP 로 직접 연결을 고정할 수 없어 정적 차단 + 전달 시점 DoH 재검사 + 리디렉션 미추적 + 응답 본문 미보관으로 막습니다(구독 시점만 검사하는 방식보다 낫지만 IP 핀 고정과 동일하지는 않음). DO 메모리 재시작 뒤 검증 캐시는 비워지므로 다음 subscribe 때 verification 을 다시 합니다(저장된 구독은 그대로 발송). 방 삭제 시에는 저장소가 함께 지워져 `terminated` 봉투를 보내지 않습니다. 실제 ChatGPT/Claude 앱의 webhook 클라이언트 왕복은 미실행.

월간 인계 집계: 방 소유자별로 UTC 월(`YYYY-MM`)마다 실제 인계(`handoff`)가 일어난 횟수를 셉니다. `GET /v1/me/usage`가 `{ plan: "free", period, handoffs, limit: 20, remaining, soft_limit_reached }`를 돌려주고 미인증은 401 `{ ok: false, error: "auth_required" }`입니다. 결제 연동 전이라 한도는 차단이 아니라 `soft_limit_reached` 표시일 뿐이며 인계는 그대로 동작합니다. 같은 방·같은 작업의 중복 호출은 그 달에 한 번만 셉니다. 손님 → Google 로그인 전환 때 쌓인 집계는 새 계정으로 옮겨집니다.

웹 사용량 배지·Pro 출시 알림 신청(PR-4): 로그인한 사람(Google·손님 공통)의 첫 화면과 방 머리글에 `GET /v1/me/usage`의 실제 값만으로 `이번 달 인계 2/20` 배지를 띄운다. 배지를 누르면(계정 시트에도 같은 내용) 기간(`YYYY-MM`, UTC)·요금제(무료 베타)·남은 횟수와 무료 베타 안내가 나오고, `Pro 출시 알림 신청` 버튼이 `POST /v1/me/pro-interest { note? }`를 한 번 보내 계정에 기록한다(처음 `{ ok:true, registered:true, created_at }`, 다시 부르면 `{ ok:true, registered:true, already:true, created_at }`으로 멱등). 신청 여부는 `GET /v1/me/usage`의 `pro_interest`·`pro_interest_at`로 다시 읽어 새로고침 뒤에도 유지된다. `soft_limit_reached`가 참이면 방과 첫 화면에 비차단 안내 배너(`무료 베타 월 20회 인계를 모두 사용했습니다. 현재도 계속 이용할 수 있습니다.`)와 같은 신청 버튼을 띄우고, 이용은 막지 않는다. 결제·가격 청구·요금제 변경은 없다.
