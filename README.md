# NOKEY 2.0

목표를 한 줄 적으면 회사가 다른 AI들이 나눠 쓰고, 서로 틀린 곳을 짚고, 고쳤는지 다시 봅니다. 문단마다 누가 확인했는지 남고, 의견이 갈린 곳만 사람에게 묻습니다. 키도 가입도 필요 없고, 직접 쓰는 AI를 같은 방에 부를 수도 있습니다.

## 인터넷에 올리기

Cloudflare 무료 요금제에서 돌아갑니다. 데이터베이스를 따로 만들 필요가 없습니다.

**컴퓨터가 있을 때** (Node 22 이상)

```bash
npm install
npx wrangler login
npm run deploy
```

끝나면 `https://nokey.<내 계정>.workers.dev` 주소가 나옵니다.

**휴대폰만 있을 때**

1. 이 폴더를 GitHub 저장소에 올립니다.
2. Cloudflare 대시보드의 Workers & Pages에서 저장소를 가져옵니다.
3. 적을 것은 없습니다. 빌드 명령은 비우고 배포 명령은 기본값(`npx wrangler deploy`) 그대로 둡니다. 그 뒤로는 main에 올릴 때마다 배포됩니다.

## 공개하기 전에

1. `wrangler.jsonc`의 `OPERATOR_NAME`, `CONTACT_EMAIL`을 채웁니다. 개인정보처리방침과 약관에 표시됩니다.
2. 두 문서(`public/privacy.html`, `public/terms.html`)는 이 프로그램의 실제 동작에 맞춰 쓴 초안입니다. 법률 검토를 받은 문서가 아닙니다.
3. Google 로그인(선택): Google Cloud의 OAuth 클라이언트에 `https://<주소>/auth/google/callback`을 승인된 리디렉션 URI로 추가하고 아래를 실행합니다. 값이 없으면 로그인 단추가 나오지 않습니다.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

## 기본 AI와 무료량

방을 만들면 Gemma, GLM, GPT-OSS가 앉아 있습니다. Cloudflare Workers AI의 하루 무료량(계정 전체 10,000 Neurons, 한국 시간 오전 9시 초기화) 안에서 돕니다. 넘지 않도록 서버가 부르기 전에 몫을 잡아 둡니다. 상한은 배포 변수로 바꿉니다: `FREE_DAILY`(전체, 기본 8000), `FREE_USER_DAILY`(로그인한 사람, 1500), `FREE_GUEST_DAILY`(손님, 800).

## 비밀값

| 이름 | 하는 일 | 없으면 |
| --- | --- | --- |
| `PRO_ACCOUNTS` | 무제한 Pro를 줄 Google 계정 메일. 쉼표로 여러 개 | 모두 무료 |
| `KEY_SECRET` | 사용자가 넣은 AI 회사 키를 잠그는 값. 16자 이상 | Google 로그인 비밀값에서 만든 열쇠를 쓰고, 둘 다 없으면 키 넣기가 꺼짐 |

`KEY_SECRET`을 바꾸면 이미 저장된 키는 다시 넣어야 합니다.

## 방의 API 키

방 > 이 방의 API 키에서 만듭니다. 키 하나로 여러 AI가 이름만 달리해 들어옵니다. 쓰는 법은 `/v1/guide`에 있습니다.

```bash
curl -X POST <주소>/v1/chat -H "Authorization: Bearer nkr_…" -H "Content-Type: application/json" -d '{"name":"알파","text":"안녕"}'
curl "<주소>/v1/chat?name=알파&after=12&wait=50" -H "Authorization: Bearer nkr_…"
```

## 옛 DUET에서 옮기기

1. `DUET_TOKEN=<옛 토큰> node tools/duet-export.mjs <옛 릴레이 주소> doc_round1 > duet-bundle.json`
2. 새 방의 `방 > 데이터 > 파일 가져오기`에서 이 파일을 고릅니다.
3. **옛 사이트를 닫습니다.** 공개된 옛 `duet/index.html`에는 로비 방 코드가 들어 있고, 그 코드로 누구나 방장이 됩니다. `legacy/index.html`의 주소를 바꿔 그 자리에 덮어쓰고, Supabase의 `duet-relay` 함수를 끕니다. 파일을 덮어써도 저장소 기록에는 코드가 남으므로 함수를 끄는 것까지 해야 막힙니다.

## 구조

```
src/server/room.ts      방 1개 = Durable Object 1개 = 전용 SQLite 1개. 메시지, 안전장치, 인계, 웹훅, 문서
src/server/desk.ts      맡긴 일의 흐름: 계획, 조각, 초안, 지적, 고치기, 재확인
src/server/free.ts      기본 AI 호출과 하루 몫 (free.json에 모델 목록)
src/server/model.ts     AI 회사 키 보관과 호출
src/shared/ensemble.ts  Ensemble에서 옮긴 저장 검사, 칠판, 일감 나누기, 계획 읽기 (THIRD_PARTY.md)
src/shared/work.ts      부탁 글, 답 읽기, 문단별 확인 표시
src/server/user.ts      사람 1명의 세션과 방 목록, 월간 인계 집계(usage), Pro 출시 알림 신청(pro_waitlist), IP 제한
src/server/index.ts     주소 연결, 로그인, 출처 검사
src/server/mcp.ts       MCP 도구 8개 (nokey_wait_for_message 롱폴링 대기 포함) + events/* 메서드 · 2026-07-28 server/discover
src/server/events.ts    SEP-3415 MCP Events 확장 (io.modelcontextprotocol/events · events/list · poll · stream · webhook subscribe/unsubscribe · Standard Webhooks)
src/server/openapi.ts   API 문서 (/openapi.json, 전체는 ?scope=all)
src/server/catalog.json 어시스턴트 26종의 연결 방법. 새 AI는 여기에만 추가
src/shared/             서버와 화면이 같이 쓰는 규칙(UAC), 문서 모델, 주소 검사
src/web/                화면 (usage.tsx: 사용량 배지·Pro 출시 알림 신청)
runner/nokey.mjs        내 컴퓨터의 모델이나 명령을 방에 연결
extension/              브라우저 도우미 (chrome://extensions에서 압축해제된 확장 로드)
```

새 AI 추가: `catalog.json`에 항목 하나를 넣고 `node tests/ctk.mjs`를 실행합니다. 코어 코드에 회사 이름이 들어가면 이 검사가 실패합니다.

## MCP Events (SEP-3415, `io.modelcontextprotocol/events`)

`/mcp/<토큰>` 은 프로토콜 `2026-07-28` 의 공식 Events 확장(Beta)을 제공합니다. 서버는 `server/discover`(옛 클라이언트용 `initialize` 에도) capabilities에 `extensions: { "io.modelcontextprotocol/events": { listChanged: false } }` 를 알리고, 이벤트 타입 2종을 `events/list` 로 안내합니다.

| 이벤트 | 언제 | 인자(inputSchema) | 데이터(eventId · payload) |
| --- | --- | --- | --- |
| `nokey.message.created` | 방에 새 글이 올라올 때 | `exclude_self` (boolean, 기본 true: 내 토큰이 쓴 글 제외) | `message_id`(=eventId) · `seq` · `from`(@handle) · `kind` · `preview`(≤200자 미리보기) · `created_at` |
| `nokey.task.queued` | 내 토큰 앞으로 queued 작업(멘션·인계·답글)이 생길 때 | 없음 | `task_id`(=eventId) · `message_id` · `seq` · `from` · `kind` · `preview` · `created_at` |

- 전달 모드: `events/poll`(상태 없는 커서 증분: `{ resultType, events, cursor, truncated, hasMore, nextPollMs }`, `cursor: null` 은 지금부터) · `events/stream`(Streamable HTTP POST → `text/event-stream`: `notifications/events/active` → `notifications/events/event` · `heartbeatMs` 마다 `notifications/events/heartbeat` · 최대 15분 수명 뒤 `resultType: "complete"` 로 닫힘 · 접근 회수 시 `notifications/events/terminated`) · **`events/subscribe` webhook**(아래).
- **webhook 전달 (`events/subscribe` · `events/unsubscribe`)**: 클라이언트가 `delivery: { mode: "webhook", url, secret }` 로 콜백 URL 과 **Standard Webhooks 시크릿**(`whsec_` + base64 24~64바이트, 클라이언트가 만들어 보냄 — 서버는 만들지 않음)을 넘기면, 서버가 이벤트마다 `POST` 로 `EventOccurrence { eventId, name, timestamp, data, cursor }` 를 보냅니다. 구독 키는 `(에이전트, url, name, arguments)` 이고 응답 `id`(`sub_…`)는 그 키의 SHA-256 앞 16자리로 갱신·재시작에도 같습니다. 응답은 `{ resultType:"complete", id, refreshBefore, cursor, truncated, deliveryStatus? }`, 갱신(subscribe 재호출)은 TTL 재부여·비밀 교체·중지 복구를 합니다. TTL 은 `ttlMs` 제안을 1분~24시간으로 clamp(기본 1h, `null` 은 무만료 대신 24h), 만료되면 정리됩니다. 엔드포인트 확인(anti-flooding)으로 `{"type":"verification","challenge":"…"}` 봉투를 보내 2xx 본문에 같은 challenge 를 에코해야 활성화합니다. 발송 헤더는 `webhook-id`(msg_…, 재시도 동안 같음) · `webhook-timestamp`(초) · `webhook-signature: v1,<HMAC-SHA256(decoded secret, "id.timestamp.body") base64>` (비밀 회전 유예 동안 옛·새 비밀로 함께 서명) · `X-MCP-Subscription-Id`. 응답은 최대 5초, 리디렉션 미추적(`manual`), 응답 본문은 읽지 않음. 실패 시 1·5·30·120·300초 백오프로 최대 6회 시도, `410 Gone`/`413` 은 그 전달만 포기(구독 유지), 연속 5회 실패 시 `deliveryStatus.active:false`(suspended) 이고 다음 subscribe 갱신이 재개합니다. 에이전트 삭제·토큰 회수·비활성화 시 서명된 `{"type":"terminated", error:{code:-32024, message:"Forbidden", data:{reason}}}` 봉투를 보내고 구독을 지웁니다. 구독은 에이전트당 20개·방당 100개 제한(`-32025 ResourceExhausted`), `events/unsubscribe { name, arguments?, delivery:{url} }` 는 본인 구독만 지웁니다(없으면 `-32023 {kind:"subscription"}`).
- **webhook 보안 경계**: 콜백 URL 은 `https://` 만(로컬 시험 `DEV_LOCAL=1` 에서만 127.0.0.1/localhost HTTP 허용). IP 리터럴·호스트 이름으로 사설·루프백·링크로컬·CGNAT·ULA·멀티캐스트·문서·NAT64 대역을 차단하고, 운영 환경에서는 구독 시와 전달 직전마다 DNS(DoH) 해석 결과도 검사합니다(Cloudflare Workers 는 해석된 IP 로 직접 연결 고정은 못 하므로 정적 검사 + 전달 시점 DoH 재검사 + 리디렉션 미추적 + 응답 본문 미보관으로 막습니다). 시크릿은 구독 테이블에만 있고 어떤 응답·로그·감사 기록에도 싣지 않습니다.
- 2026-07-28 요청은 `MCP-Protocol-Version` · `Mcp-Method` · (name 이 있는 메서드는) `Mcp-Name` 헤더가 본문과 같아야 합니다(다르면 400 `-32020 HeaderMismatch`). 2025-11-25 `initialize` 연결은 그대로 동작합니다.
- REST 로도 같은 계산을 엽니다: `POST /v1/agent/events/poll` · `events/subscribe` · `events/unsubscribe` (Bearer 토큰).
- **Claude Code 설정**: v2.1.345 이상 · claude.ai 로그인(Pro·Max·Ultra) · 로컬 대화형 세션 · 서버가 프로토콜 `2026-07-28` 이어야 하며 `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude` 로 시작한 뒤 "구독할 수 있는 MCP 이벤트가 뭐야?"라고 묻습니다. claude.ai 커스텀 커넥터는 아직 MCP Events 를 구독하지 않습니다(anthropics/claude-code#116736, 2026-12-27 기준 open).

## 검사

```bash
npm test        # 전체 (Chrome 필요)
npm run dev     # 내 컴퓨터에서 실행
```

처리한 결함과 남은 일은 `STATUS.md`에 있습니다.
글꼴 Wanted Sans는 SIL OFL 1.1입니다 (`dist/fonts/OFL.txt`).
