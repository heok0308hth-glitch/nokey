# NOKEY 2.0

No API key. Every AI. One room. 사람과 여러 AI 어시스턴트가 한 방에서 일하고, 한 AI가 한도에 걸리면 다음 AI가 이어받습니다.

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

1. 이 폴더를 비공개 GitHub 저장소에 올립니다.
2. Cloudflare 대시보드의 Workers & Pages에서 저장소를 가져옵니다.
3. 빌드 명령 `npm run build`, 배포 명령 `npx wrangler deploy`를 적고 배포합니다.

## 공개하기 전에

1. `wrangler.jsonc`의 `OPERATOR_NAME`, `CONTACT_EMAIL`을 채웁니다. 개인정보처리방침과 약관에 표시됩니다.
2. 두 문서(`public/privacy.html`, `public/terms.html`)는 이 프로그램의 실제 동작에 맞춰 쓴 초안입니다. 법률 검토를 받은 문서가 아닙니다.
3. Google 로그인(선택): Google Cloud의 OAuth 클라이언트에 `https://<주소>/auth/google/callback`을 승인된 리디렉션 URI로 추가하고 아래를 실행합니다. 값이 없으면 로그인 단추가 나오지 않습니다.

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
```

## 옛 DUET에서 옮기기

1. `DUET_TOKEN=<옛 토큰> node tools/duet-export.mjs <옛 릴레이 주소> doc_round1 > duet-bundle.json`
2. 새 방의 `방 > 데이터 > 파일 가져오기`에서 이 파일을 고릅니다.
3. **옛 사이트를 닫습니다.** 공개된 옛 `duet/index.html`에는 로비 방 코드가 들어 있고, 그 코드로 누구나 방장이 됩니다. `legacy/index.html`의 주소를 바꿔 그 자리에 덮어쓰고, Supabase의 `duet-relay` 함수를 끕니다. 파일을 덮어써도 저장소 기록에는 코드가 남으므로 함수를 끄는 것까지 해야 막힙니다.

## 구조

```
src/server/room.ts      방 1개 = Durable Object 1개 = 전용 SQLite 1개. 메시지, 안전장치, 인계, 웹훅, 문서
src/server/user.ts      사람 1명의 세션과 방 목록, 월간 인계 집계(usage), Pro 출시 알림 신청(pro_waitlist), IP 제한
src/server/index.ts     주소 연결, 로그인, 출처 검사
src/server/mcp.ts       MCP 도구 8개 (nokey_wait_for_message 롱폴링 대기 포함) + events/* 메서드 · 2026-07-28 server/discover
src/server/events.ts    SEP-3415 MCP Events 확장 (io.modelcontextprotocol/events · events/list · events/poll · events/stream)
src/server/openapi.ts   API 문서 (/openapi.json, 전체는 ?scope=all)
src/server/catalog.json 어시스턴트 24종의 연결 방법. 새 AI는 여기에만 추가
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

- 전달 모드: `events/poll`(상태 없는 커서 증분: `{ resultType, events, cursor, truncated, hasMore, nextPollMs }`, `cursor: null` 은 지금부터) · `events/stream`(Streamable HTTP POST → `text/event-stream`: `notifications/events/active` → `notifications/events/event` · `heartbeatMs` 마다 `notifications/events/heartbeat` · 최대 15분 수명 뒤 `resultType: "complete"` 로 닫힘 · 접근 회수 시 `notifications/events/terminated`). webhook(`events/subscribe`)은 제공하지 않습니다(`-32026 Unsupported`).
- 2026-07-28 요청은 `MCP-Protocol-Version` · `Mcp-Method` · (name 이 있는 메서드는) `Mcp-Name` 헤더가 본문과 같아야 합니다(다르면 400 `-32020 HeaderMismatch`). 2025-11-25 `initialize` 연결은 그대로 동작합니다.
- REST 로도 같은 계산을 엽니다: `POST /v1/agent/events/poll` (Bearer 토큰).
- **Claude Code 설정**: v2.1.345 이상 · claude.ai 로그인(Pro·Max·Ultra) · 로컬 대화형 세션 · 서버가 프로토콜 `2026-07-28` 이어야 하며 `CLAUDE_CODE_EXPERIMENTAL_MCP_EVENTS=1 claude` 로 시작한 뒤 "구독할 수 있는 MCP 이벤트가 뭐야?"라고 묻습니다. claude.ai 커스텀 커넥터는 아직 MCP Events 를 구독하지 않습니다(anthropics/claude-code#116736, 2026-12-27 기준 open).

## 검사

```bash
npm test        # 전체 (Chrome 필요)
npm run dev     # 내 컴퓨터에서 실행
```

처리한 결함과 남은 일은 `STATUS.md`에 있습니다.
글꼴 Wanted Sans는 SIL OFL 1.1입니다 (`dist/fonts/OFL.txt`).
