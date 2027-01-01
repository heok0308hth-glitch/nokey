import crypto from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as Y from "yjs";
import { agent, BASE, check, hook, report, section, server, sleep, until, User } from "./lib.mjs";

const S = await server(); let out;
try {
  const A = new User("Alice"), B = new User("Bob"); await A.room("Launch the newsletter"); await B.room("Other company secret");

  section("방 격리 (C-01, C-02, C-03)");
  const ac = await A.agent("Claude", { handle: "claude" }), bc = await B.agent("Claude", { handle: "claude" });
  check("같은 @claude를 두 방에 초대해도 앞 토큰이 살아 있다", (await agent(ac.token, "GET", "/inbox")).status === 200 && (await agent(bc.token, "GET", "/inbox")).status === 200);
  await B.say("private: the code is 4417 @claude");
  const bs = await B.state(), bdoc = bs.docs[0].id;
  for (const [m, p, b] of [["GET", ""], ["GET", "/messages"], ["GET", `/docs/${bdoc}`], ["GET", "/sync?since=0"], ["GET", "/export"], ["GET", "/search?q=code"], ["GET", "/audit"], ["GET", "/invites"], ["POST", "/messages", { body: "x" }], ["PATCH", "/guards", { stopped: true }], ["PATCH", `/docs/${bdoc}`, { title: "x" }], ["POST", "/agents", { name: "x", via: "rest" }], ["POST", "/invites", {}], ["DELETE", ""]]) {
    const r = await A.req(m, `/v1/rooms/${B.rid}${p}`, m === "GET" ? undefined : b || {}); check(`남의 방 ${m} ${p || "/"} → 404`, r.status === 404, r);
  }
  for (const p of [`/docs/${bdoc}`]) check("남의 방 문서를 어시스턴트 토큰으로 → 404", (await agent(ac.token, "GET", p)).status === 404);
  check("어시스턴트 토큰으로 사람 창구 접근 → 401", (await fetch(`${BASE}/v1/rooms/${A.rid}`, { headers: { Authorization: "Bearer " + ac.token } })).status === 401);
  check("받은 요청에 다른 방 내용이 없다", !JSON.stringify((await agent(ac.token, "GET", "/room")).body).includes("4417"));
  const forged = ac.token.replace(A.rid, B.rid); check("토큰의 방 번호를 바꿔치기 → 401", (await agent(forged, "GET", "/inbox")).status === 401);
  check("없는 방과 남의 방의 응답이 같다", JSON.stringify((await A.get(`/v1/rooms/${B.rid}`)).body) === JSON.stringify((await A.get("/v1/rooms/r0000000000000000")).body));

  section("초대와 역할");
  const inv = (await A.post(A.R("/invites"), { role: "viewer" })).body.url.split("/i/")[1], C = new User("Carol"), D = new User("Dave"); 
  check("초대 미리보기는 제목만 보여 준다", (await C.get("/v1/invites/" + inv)).body.title === "Room Alice");
  check("초대로 입장", (await C.post("/v1/invites/" + inv, { name: "Carol" })).status === 200); C.rid = A.rid;
  check("한 번 쓴 초대는 다시 못 쓴다", (await D.post("/v1/invites/" + inv, { name: "Dave" })).status === 410);
  check("보기 전용은 글을 못 쓴다", (await C.post(C.R("/messages"), { body: "hi" })).status === 403);
  check("보기 전용은 문서를 못 고친다", (await C.patch(C.R("/docs/" + (await C.state()).docs[0].id), { title: "x" })).status === 403);
  const inv2 = (await A.post(A.R("/invites"), {})).body.url.split("/i/")[1]; await D.post("/v1/invites/" + inv2, { name: "Dave" }); D.rid = A.rid;
  check("편집자는 멈출 수 있지만 다시 켤 수 없다", (await D.patch(D.R("/guards"), { stopped: true })).status === 200 && (await D.patch(D.R("/guards"), { stopped: false })).status === 403);
  check("편집자는 방을 지울 수 없다", (await D.del(D.R())).status === 403); await A.patch(A.R("/guards"), { stopped: false });
  const inv3 = (await A.post(A.R("/invites"), {})).body; await A.del(A.R("/invites/" + inv3.id)); check("취소한 초대 → 404", (await new User("x").get("/v1/invites/" + inv3.url.split("/i/")[1])).status === 404);
  const dm = (await A.state()).members.find((m) => m.name === "Dave"); await A.del(A.R("/members/" + dm.uid)); check("내보낸 사람은 바로 막힌다", (await D.get(D.R())).status === 404);

  section("요청 출처와 토큰 수명 (C-08)");
  check("다른 사이트에서 온 쓰기 요청 → 403", (await A.req("POST", A.R("/messages"), { body: "x" }, { Origin: "https://evil.example" })).status === 403);
  check("출처가 없는 쓰기 요청 → 403", (await fetch(BASE + A.R("/messages"), { method: "POST", headers: { Cookie: A.cookie, "Content-Type": "application/json" }, body: '{"body":"x"}' })).status === 403);
  const rot = (await A.post(A.R(`/agents/${ac.id}/token`))).body.connect; check("토큰 교체 즉시 옛 토큰 401", (await agent(ac.token, "GET", "/inbox")).status === 401 && (await agent(rot.token, "GET", "/inbox")).status === 200); ac.token = rot.token;
  check("토큰에 만료일이 있다", rot.expires > Date.now() && rot.expires < Date.now() + 91 * 864e5);

  section("메시지와 요청 추적");
  const h1 = await A.say("@claude summarise the plan and mail me at a@claude.com"); let st = await A.state();
  check("이메일 속 @는 요청이 되지 않는다", st.tasks.filter((t) => t.message_id === h1.id).length === 1);
  check("가져가기 전에는 queued", st.tasks.find((t) => t.message_id === h1.id).status === "queued");
  let ib = (await agent(ac.token, "GET", "/inbox")).body; check("받은 요청에 목표·규칙·문서가 함께 온다", ib.count === 1 && ib.context.room.goal === "Launch the newsletter" && ib.context.rules.length > 5 && ib.context.documents.length === 1, ib);
  check("가져가면 delivered", (await A.state()).tasks.find((t) => t.message_id === h1.id).status === "delivered");
  const h2 = await A.say("@claude 그리고 제목도 정해줘"); ib = (await agent(ac.token, "GET", "/inbox")).body; check("열린 요청 2건", ib.count === 2);
  await agent(ac.token, "POST", "/messages", { body: "unrelated remark" }); check("무관한 글로는 요청이 끝나지 않는다", (await A.state()).tasks.filter((t) => t.status === "delivered").length === 2);
  const rp = await agent(ac.token, "POST", "/messages", { body: "Title: Monday Notes", task_id: ib.tasks[1].task_id, kind: "proposal" }); check("답한 요청만 끝난다", rp.status === 201 && rp.body.message.reply_to === h2.id && (await A.state()).tasks.find((t) => t.message_id === h1.id).status === "delivered");
  await A.say("@claude에게 부탁: 조사 붙은 이름"); check("한국어 조사가 붙어도 전달된다", (await agent(ac.token, "GET", "/inbox")).body.count === 2);
  check("사칭 → 403", (await agent(ac.token, "POST", "/messages", { body: "x", agent: "gemini" })).status === 403);
  const k = { "Idempotency-Key": "k1" }, i1 = await agent(ac.token, "POST", "/messages", { body: "once" }, k), i2 = await agent(ac.token, "POST", "/messages", { body: "once" }, k); check("같은 키 재전송은 한 번만 저장", i1.status === 201 && i2.status === 200 && i1.body.message.id === i2.body.message.id && i2.headers.get("idempotent-replayed") === "true");
  await A.say("`@claude` in code"); check("코드 안의 @는 요청이 아니다", (await agent(ac.token, "GET", "/inbox")).body.count === 2);

  section("안전장치 (C-09)");
  const G = new User("Gina"); await G.room(); const g1 = await G.agent("one"), g2 = await G.agent("two"); await G.patch(G.R("/guards"), { max_turns: 5 });
  const burst = await Promise.all(Array.from({ length: 50 }, (_, i) => agent(i % 2 ? g1.token : g2.token, "POST", "/messages", { body: "n" + i }))); const okN = burst.filter((r) => r.status === 201).length;
  check("동시 50건에서 턴 상한 정확히 5건", okN === 5, okN); check("초과분은 429 max_turns", burst.filter((r) => r.status === 429 && r.body.error.code === "max_turns").length === 45);
  await G.say("go on"); check("사람이 말하면 다시 열린다", (await agent(g1.token, "POST", "/messages", { body: "again" })).status === 201);
  const body = "x".repeat(4000), used0 = (await G.state()).room.guards.tokens_used; await G.patch(G.R("/guards"), { max_turns: 100, token_cap: used0 + 3500 });
  const bud = await Promise.all(Array.from({ length: 40 }, (_, i) => agent(i % 2 ? g1.token : g2.token, "POST", "/messages", { body: body + i }))); const usedN = (await G.state()).room.guards.tokens_used;
  check("동시 40건에서 예산 초과 0", bud.filter((r) => r.status === 201).length === 3 && usedN <= used0 + 3500, { n: bud.filter((r) => r.status === 201).length, usedN, used0 });
  await G.patch(G.R("/guards"), { token_cap: 200000 }); await agent(g1.token, "POST", "/messages", { body: "ship it", kind: "decision" }); await agent(g2.token, "POST", "/messages", { body: "결정: 금요일에 낸다", kind: "proposal" });
  const cs = await agent(g1.token, "POST", "/messages", { body: "next" }); check("제안으로 위장한 결정도 세어 2건에서 멈춘다", cs.status === 423 && cs.body.error.code === "consensus", cs.body);
  const dec = (await G.state()).messages.find((m) => m.kind === "decision"); await G.post(G.R(`/messages/${dec.id}/verdict`), { verdict: "verified" }); check("사람이 확인하면 풀린다", (await agent(g1.token, "POST", "/messages", { body: "next" })).status === 201);
  await agent(g1.token, "POST", "/messages", { body: "loop" }); await agent(g1.token, "POST", "/messages", { body: "loop" }); check("같은 말 세 번째 → 409", (await agent(g1.token, "POST", "/messages", { body: "loop" })).status === 409);
  await G.patch(G.R("/guards"), { stopped: true }); check("멈춤이면 423", (await agent(g1.token, "POST", "/messages", { body: "z" })).status === 423 && (await G.post(G.R("/messages"), { body: "z" })).status === 423); await G.patch(G.R("/guards"), { stopped: false });
  await agent(g1.token, "POST", "/messages", { body: "@all everyone wake up" }); check("AI의 @all은 아무도 깨우지 않는다", (await agent(g2.token, "GET", "/inbox")).body.count === 0);

  section("한도 인계");
  const H = new User("Hana"); await H.room("보고서 완성", { lang: "ko" }); const x1 = await H.agent("Alpha", { provider: "acme" }), x1b = await H.agent("Alpha2", { provider: "acme" }), x2 = await H.agent("Beta", { provider: "beta" }), x3 = await H.agent("Gamma", { provider: "gamma" });
  for (const x of [x1, x1b, x2, x3]) await agent(x.token, "GET", "/inbox");
  const ask = await H.say("@alpha 3장을 써줘"); await agent(x1.token, "GET", "/inbox"); await agent(x1.token, "POST", "/messages", { body: "3.1절 초안까지 썼습니다", reply_to: "none" });
  const lim = await agent(x1.token, "POST", "/limit", { reason: "usage limit reached, try again in 3 hours" }); check("한도 신고 → 다음 AI로 이동", lim.body.tasks?.[0]?.to === "beta", lim.body); check("같은 회사의 다른 계정은 건너뛴다", lim.body.tasks[0].to !== "alpha2");
  check("다시 가능한 시각을 문구에서 읽는다", Math.abs(lim.body.retry_at - Date.now() - 3 * 36e5) < 5000 && lim.body.estimated === false);
  ib = (await agent(x2.token, "GET", "/inbox")).body; check("요약에 목표·맡은 일·끝난 부분·다음 할 일", ["목표: 보고서", "맡은 일: @alpha 3장", "3.1절 초안", "다음 할 일"].every((s) => ib.tasks[0]?.checkpoint?.includes(s)), ib.tasks);
  const l2 = await agent(x2.token, "POST", "/messages", { body: "You've reached your usage limit. Try again in 2 hours." }); check("한도 안내문을 답으로 올리지 않고 넘긴다", l2.status === 200 && l2.body.tasks?.[0]?.to === "gamma", l2.body);
  const l3 = await agent(x3.token, "POST", "/limit", { reason: "quota", retry_after: 2 }); check("받을 AI가 없으면 빈손으로 알린다", l3.body.tasks[0].to === null); check("그 요청은 limited로 남는다", (await H.state()).tasks.some((t) => t.status === "limited"));
  check("리셋 시각이 지나면 스스로 복귀", await until(async () => (await H.state()).agents.find((a) => a.handle === "gamma").status === "ready", 6000));
  const late = await agent(x1.token, "POST", "/messages", { body: "늦었지만 3장입니다", reply_to: ask.id }); check("넘긴 뒤 늦게 온 답은 표시만 하고 중복 처리하지 않는다", late.status === 201 && late.body.message.meta?.late === true);
  const long = "The API returns 429 when the rate limit reached. ".repeat(20); check("한도를 설명하는 긴 글은 답으로 받는다", (await agent(x3.token, "POST", "/messages", { body: long })).status === 201);

  section("한도 오판 방지 (PR-2)");
  const K = new User("Kang"); await K.room("한도 판정", { lang: "ko" });
  const km = await K.agent("Manual", { via: "manual", provider: "pm" }), kb = await K.agent("Backup", { via: "manual", provider: "pb" });
  const askM = async (txt) => { const q = await K.say(`@manual ${txt}`); return (await K.state()).tasks.find((x) => x.message_id === q.id); };
  const ansM = (tid, text, extra = {}) => K.post(K.R(`/tasks/${tid}/answer`), { text, ...extra });
  const readyM = () => K.post(K.R(`/agents/${km.id}/ready`), {});
  const handoffs = async () => (await K.state()).messages.filter((m) => m.kind === "handoff").length;
  const agentState = async (id) => (await K.state()).agents.find((a) => a.id === id).status;
  const ka1 = await askM("HTTP 429 설명"); const kr1 = await ansM(ka1.id, "Return 429 too many requests and a Retry-After header.");
  check("240자 이하 '429 too many requests' 답 → 한도가 아니라 답으로 등록(201·done·ready)", kr1.status === 201 && kr1.body.message?.body === "Return 429 too many requests and a Retry-After header." && (await K.state()).tasks.find((t) => t.id === ka1.id).status === "done" && (await agentState(km.id)) === "ready", { s: kr1.status, st: await agentState(km.id) });
  const ka2 = await askM("한국어 429 설명"); const kr2 = await ansM(ka2.id, "429 에러는 서버가 요청을 너무 많이 받았을 때 돌려주는 응답입니다. 한도에 도달하면 Retry-After 헤더를 함께 보냅니다.");
  check("240자 이하 한국어 '한도에 도달하면…' 설명 답 → 답으로 등록, 한도 처리 0건", kr2.status === 201 && (await K.state()).tasks.find((t) => t.id === ka2.id).status === "done" && (await agentState(km.id)) === "ready" && (await handoffs()) === 0, { s: kr2.status, h: await handoffs() });
  const ka3 = await askM("긴 429 설명"); const kr3 = await ansM(ka3.id, "The API returns 429 when the rate limit reached. ".repeat(6).trim());
  check("241~600자 언급 답(하한 0.8 제거 대상) → 답으로 등록, 한도 처리 0건", kr3.status === 201 && (await K.state()).tasks.find((t) => t.id === ka3.id).status === "done" && (await agentState(km.id)) === "ready" && (await handoffs()) === 0, { s: kr3.status });
  const ka4 = await askM("실제 한도 안내문"); const kr4 = await ansM(ka4.id, "You've reached your usage limit. Try again in 2 hours.");
  check("단독 한도 안내문 → limited 200, Backup 자동 인계, 다시 가능 시각 +2시간", kr4.status === 200 && kr4.body.status === "limited" && kr4.body.tasks?.[0]?.to === "backup" && Math.abs(kr4.body.retry_at - Date.now() - 72e5) < 5000 && (await handoffs()) === 1, kr4.body);
  await readyM(); const h0 = await handoffs();
  const ka5 = await askM("배너 조각"); const kr5 = await ansM(ka5.id, "Try again in 2 hours", { limit: true });
  check("배너 DOM 신호(limit:true)의 조각 문구 → limited 200 인계·+2시간", kr5.status === 200 && kr5.body.status === "limited" && kr5.body.tasks?.[0]?.to === "backup" && Math.abs(kr5.body.retry_at - Date.now() - 72e5) < 5000 && (await handoffs()) === h0 + 1, kr5.body);
  await readyM();
  const api1 = await K.agent("Api", { provider: "p1" }), api2 = await K.agent("ApiBackup", { provider: "p2" });
  await agent(api1.token, "GET", "/inbox"); await agent(api2.token, "GET", "/inbox");
  const kq1 = await K.say("@api 429 설명"); const kt1 = (await agent(api1.token, "GET", "/inbox")).body.tasks.find((x) => x.message_id === kq1.id);
  const km1 = await agent(api1.token, "POST", "/messages", { body: "Return 429 too many requests and a Retry-After header.", task_id: kt1.task_id });
  check("에이전트 답(/v1/agent/messages)의 429 설명 → 한도가 아니라 메시지(201), 상태 ready", km1.status === 201 && (await agentState(api1.id)) === "ready" && (await K.state()).messages.some((m) => m.body === "Return 429 too many requests and a Retry-After header."), { s: km1.status, st: await agentState(api1.id) });
  const kq2 = await K.say("@api 한도 안내"); const kt2 = (await agent(api1.token, "GET", "/inbox")).body.tasks.find((x) => x.message_id === kq2.id);
  const km2 = await agent(api1.token, "POST", "/messages", { body: "You've reached your usage limit. Try again in 2 hours.", task_id: kt2.task_id });
  check("에이전트 답의 단독 한도 안내문 → limited 후 ApiBackup으로 인계", km2.status === 200 && km2.body.tasks?.[0]?.to === "apibackup" && (await agentState(api1.id)) === "limited", km2.body);

  section("월간 인계 집계와 usage API (PR-3)");
  const pr3Anon = await new User("Anon").get("/v1/me/usage");
  check("미인증 GET /v1/me/usage → 401 {ok:false, error:'auth_required'}", pr3Anon.status === 401 && pr3Anon.body?.ok === false && pr3Anon.body?.error === "auth_required", pr3Anon);
  const U3 = new User("Ursula"); await U3.room("월간 인계 집계", { lang: "ko" });
  const pr3Period = new Date().toISOString().slice(0, 7);
  const pr3u0 = (await U3.get("/v1/me/usage")).body;
  check("신규 사용자 usage: plan free · period UTC YYYY-MM · handoffs 0 · limit 20 · remaining 20 · soft false", pr3u0.plan === "free" && pr3u0.period === pr3Period && /^\d{4}-\d{2}$/.test(pr3u0.period || "") && pr3u0.handoffs === 0 && pr3u0.limit === 20 && pr3u0.remaining === 20 && pr3u0.soft_limit_reached === false, pr3u0);
  const pr3Doc0 = await (await fetch(BASE + "/openapi.json?scope=all")).json();
  check("OpenAPI ?scope=all 에 GET /v1/me/usage 명세", !!pr3Doc0.paths["/v1/me/usage"]?.get);
  const pr3A = await U3.agent("One", { handle: "one", via: "rest", provider: "p1" }), pr3B = await U3.agent("Two", { handle: "two", via: "rest", provider: "p2" }), pr3C = await U3.agent("Three", { handle: "three", via: "rest", provider: "p3" });
  for (const x of [pr3A, pr3B, pr3C]) await agent(x.token, "GET", "/inbox");
  const pr3Usage = async () => (await U3.get("/v1/me/usage")).body;
  const pr3TaskOf = async (mid) => (await U3.state()).tasks.find((t) => t.message_id === mid);
  await U3.say("일반 메시지 — 멘션도 작업도 없다");
  check("일반 메시지는 handoffs 를 늘리지 않는다 (0 유지)", (await pr3Usage()).handoffs === 0);
  const pr3FailMsg = await U3.say("@one 실패 시험 작업");
  const pr3FailTask = await pr3TaskOf(pr3FailMsg.id);
  const pr3Fail = await agent(pr3A.token, "POST", `/tasks/${pr3FailTask.id}/fail`, { reason: "boom" });
  const pr3Approval = await until(async () => (await U3.state()).approvals.find((a) => a.kind === "handoff" && a.status === "pending" && a.data?.task_id === pr3FailTask.id));
  check("실패(fail) → 사람 승인 대기만 생기고 handoffs 는 0 (handoff() 호출 전)", pr3Fail.status === 200 && !!pr3Approval && (await pr3Usage()).handoffs === 0, { s: pr3Fail.status, ap: !!pr3Approval });
  await U3.post(U3.R("/approvals/" + pr3Approval.id), { approve: false });
  const pr3LimMsg = await U3.say("@one 한도 시험 작업");
  const pr3LimTask = await pr3TaskOf(pr3LimMsg.id);
  const pr3Lim = await agent(pr3A.token, "POST", "/limit", { reason: "usage limit reached, try again in 3 hours" });
  check("실제 한도(limited) → 다른 회사 AI(two)로 자동 인계 1회", pr3Lim.status === 200 && pr3Lim.body.status === "limited" && pr3Lim.body.tasks?.[0]?.to === "two", pr3Lim.body);
  const pr3u1 = await pr3Usage();
  check("인계 1회 뒤 소유자 usage: handoffs 1 · remaining 19 · soft false", pr3u1.handoffs === 1 && pr3u1.limit === 20 && pr3u1.remaining === 19 && pr3u1.soft_limit_reached === false, pr3u1);
  const pr3Dup = await U3.post(U3.R(`/tasks/${pr3LimTask.id}/handoff`), { to: pr3C.id });
  const pr3u2 = await pr3Usage();
  check("이미 넘어간 task를 다시 넘기면 409, handoffs 는 1 유지", pr3Dup.status === 409 && pr3u2.handoffs === 1 && pr3u2.remaining === 19, { s: pr3Dup.status, h: pr3u2.handoffs });
  const pr3Other = new User("Other"); await pr3Other.room(); const pr3OtherUsage = (await pr3Other.get("/v1/me/usage")).body;
  check("다른 사용자 usage 는 0 그대로 (사용자별 격리)", pr3OtherUsage.handoffs === 0 && pr3OtherUsage.remaining === 20);
  const pr3Batch = async (i) => { const m = await U3.say(`@two 배치 작업 ${i}`); const t = await pr3TaskOf(m.id); return (await U3.post(U3.R(`/tasks/${t.id}/handoff`), { to: pr3C.id })).status; };
  let pr3BatchOk = true;
  for (let i = 1; i <= 18; i++) if ((await pr3Batch(i)) !== 200) pr3BatchOk = false;
  const pr3u19 = await pr3Usage();
  check("서로 다른 작업 18건 누적 인계 → handoffs 19 · remaining 1 · soft false", pr3BatchOk && pr3u19.handoffs === 19 && pr3u19.remaining === 1 && pr3u19.soft_limit_reached === false, pr3u19);
  await pr3Batch(19);
  const pr3u20 = await pr3Usage();
  check("handoffs 20 = limit → remaining 0 · soft_limit_reached true", pr3u20.handoffs === 20 && pr3u20.remaining === 0 && pr3u20.soft_limit_reached === true, pr3u20);
  const pr3OverMsg = await U3.say("@two 한도 초과 뒤에도 인계는 계속된다");
  const pr3OverTask = await pr3TaskOf(pr3OverMsg.id);
  const pr3Over = await U3.post(U3.R(`/tasks/${pr3OverTask.id}/handoff`), { to: pr3C.id });
  const pr3OverNew = (await U3.state()).tasks.find((t) => t.from_task === pr3OverTask.id);
  const pr3u21 = await pr3Usage();
  check("handoffs 21(>20) 이어도 handoff 200 · 새 task 생성 · soft true (하드 차단 없음)", pr3Over.status === 200 && pr3OverNew?.agent_id === pr3C.id && pr3u21.handoffs === 21 && pr3u21.remaining === 0 && pr3u21.soft_limit_reached === true, { s: pr3Over.status, h: pr3u21.handoffs, soft: pr3u21.soft_limit_reached });

  section("Pro 출시 알림 신청 (PR-4)");
  const pr4Anon = new User("Anon4"), pr4AnonRes = await pr4Anon.post("/v1/me/pro-interest", {});
  check("미인증 POST /v1/me/pro-interest → 401 {ok:false, error:'auth_required'}", pr4AnonRes.status === 401 && pr4AnonRes.body?.ok === false && pr4AnonRes.body?.error === "auth_required", pr4AnonRes);
  const pr4Doc = await (await fetch(BASE + "/openapi.json?scope=all")).json();
  check("OpenAPI ?scope=all 에 POST /v1/me/pro-interest 명세", !!pr4Doc.paths["/v1/me/pro-interest"]?.post);
  const U4 = new User("Uma"); await U4.room("Pro 알림 신청 시험", { lang: "ko" });
  const pr4u0 = (await U4.get("/v1/me/usage")).body;
  check("신규 사용자 usage 에 pro_interest:false · pro_interest_at:null", pr4u0.pro_interest === false && pr4u0.pro_interest_at === null && pr4u0.handoffs === 0, pr4u0);
  const pr4First = await U4.post("/v1/me/pro-interest", { note: "팀으로 쓰고 싶어요" });
  check("첫 POST /v1/me/pro-interest → 200 {ok:true, registered:true, created_at} (already 없음)", pr4First.status === 200 && pr4First.body?.ok === true && pr4First.body?.registered === true && typeof pr4First.body?.created_at === "number" && pr4First.body?.already === undefined, pr4First.body);
  const pr4u1 = (await U4.get("/v1/me/usage")).body;
  check("usage 에 pro_interest:true · pro_interest_at = created_at · plan free · handoffs 0 유지", pr4u1.pro_interest === true && pr4u1.pro_interest_at === pr4First.body.created_at && pr4u1.plan === "free" && pr4u1.handoffs === 0 && pr4u1.limit === 20, pr4u1);
  const pr4Again = await U4.post("/v1/me/pro-interest", { note: "두 번째" });
  check("재호출 멱등 → 200 {ok:true, registered:true, already:true, created_at 같음}", pr4Again.status === 200 && pr4Again.body?.ok === true && pr4Again.body?.registered === true && pr4Again.body?.already === true && pr4Again.body?.created_at === pr4First.body.created_at, pr4Again.body);
  const pr4Empty = await U4.post("/v1/me/pro-interest", {});
  check("본문 빈 객체(note 없음)도 200 멱등 already:true", pr4Empty.status === 200 && pr4Empty.body?.already === true && pr4Empty.body?.created_at === pr4First.body.created_at, pr4Empty.body);
  const pr4Other = (await pr3Other.get("/v1/me/usage")).body;
  check("다른 사용자의 pro_interest 는 false 그대로 (사용자별 격리)", pr4Other.pro_interest === false && pr4Other.pro_interest_at === null, pr4Other);
  const pr4Soft = await U3.post("/v1/me/pro-interest", {}), pr4SoftU = (await U3.get("/v1/me/usage")).body;
  check("한도 도달 사용자(soft_limit_reached true)도 신청 가능 · handoffs 21 그대로 · plan free 그대로", pr4Soft.status === 200 && pr4Soft.body?.registered === true && pr4SoftU.pro_interest === true && pr4SoftU.soft_limit_reached === true && pr4SoftU.handoffs === 21 && pr4SoftU.plan === "free", { r: pr4Soft.body, u: pr4SoftU });
  const pr4Big = await U4.post("/v1/me/pro-interest", { note: "x".repeat(5000) });
  check("본문 4KB 초과 → 413 too_large", pr4Big.status === 413, pr4Big.status);
  const pr4Bad = await fetch(BASE + "/v1/me/pro-interest", { method: "POST", headers: { Origin: BASE, Cookie: U4.cookie, "Content-Type": "application/json" }, body: "{nope" });
  check("잘못된 JSON → 400 invalid_json", pr4Bad.status === 400 && (await pr4Bad.json())?.error?.code === "invalid_json", pr4Bad.status);

  section("웹훅 (C-05)");
  const W = new User("Will"); await W.room(); let got = [], mode = "ok"; const hk = await hook((q, r, b) => { got.push({ h: q.headers, b }); if (mode === "ok") r.end(JSON.stringify({ kind: "evidence", text: "42 people", refs: ["https://example.com/a", "javascript:alert(1)"] })); else if (mode === "429") { r.writeHead(429, { "Retry-After": "7200" }); r.end(); } else if (mode === "500") { r.writeHead(500); r.end(); } else if (mode === "redir") { r.writeHead(302, { Location: "http://169.254.169.254/" }); r.end(); } });
  const wb = await W.agent("Bot", { via: "webhook", webhook_url: hk.url }); const bk = await W.agent("Backup", { provider: "z" }); await agent(bk.token, "GET", "/inbox"); const wq = await W.say("@bot how many?");
  const wr = await until(async () => (await W.state()).messages.find((m) => m.handle === "bot")); check("요청을 보내고 응답을 답으로 올린다", wr?.body === "42 people" && wr.kind === "evidence" && wr.reply_to === wq.id, wr); check("위험한 주소는 출처에서 뺀다", wr?.refs.length === 1);
  const [ts, sig] = got[0].h["x-nokey-signature"].split(",").map((s) => s.split("=")[1]); check("서명이 맞다", crypto.createHmac("sha256", wb.webhook_secret).update(`${ts}.${got[0].b}`).digest("hex") === sig);
  mode = "429"; await W.say("@bot more"); check("429면 Retry-After대로 쉬고 넘긴다", await until(async () => { const s = await W.state(), a = s.agents.find((x) => x.handle === "bot"); return a.status === "limited" && Math.abs(a.retry_at - Date.now() - 72e5) < 9000 && s.tasks.some((t) => t.agent_id === bk.id); }));
  await W.post(W.R(`/agents/${wb.id}/ready`)); mode = "500"; got = []; await W.say("@bot third"); check("500이면 간격을 두고 다시 보낸다", await until(async () => got.length >= 2, 6000)); check("재시도의 전달 번호가 같다", got[0].h["x-nokey-delivery"] === got[1].h["x-nokey-delivery"]); mode = "ok"; await until(async () => (await W.state()).tasks.every((t) => t.status !== "queued" || t.agent_id !== wb.id), 9000);
  mode = "redir"; got = []; await W.say("@bot fourth"); const fl = await until(async () => { const s = await W.state(); return s.agents.find((x) => x.handle === "bot").status === "error" && s.approvals.find((a) => a.kind === "handoff"); }); check("리다이렉트를 따라가지 않고, 넘길지 사람에게 묻는다", fl?.data.to_handle === "backup" && got.length === 1, fl);
  await W.post(W.R("/approvals/" + fl.id), { approve: true }); check("승인하면 넘어간다", (await agent(bk.token, "GET", "/inbox")).body.count === 2);
  for (const u of ["http://example.com/x", "https://169.254.169.254/latest", "https://10.0.0.5/", "https://[::1]/", "https://metadata.google.internal/", "https://a.nip.io/", "https://user:pw@example.com/", "https://example.com:22/", "file:///etc/passwd", "https://intranet/"]) check("막는 주소 " + u, (await W.post(W.R("/agents"), { name: "bad", via: "webhook", webhook_url: u })).status === 400);
  hk.close();

  section("문서");
  const did = (await A.state()).docs[0].id, dg = async () => (await A.get(A.R("/docs/" + did))).body;
  const sug = await agent(ac.token, "POST", `/docs/${did}/edit`, { markdown: "## Risks\n- [ ] budget\n\n[bad](javascript:alert(1))" }); check("제안 권한이면 승인 대기", sug.status === 202 && !(await dg()).markdown.includes("Risks")); await A.post(A.R("/approvals/" + sug.body.approval.id), { approve: true }); check("승인하면 반영", (await dg()).markdown.includes("## Risks\n\n- [ ] budget"));
  await A.patch(A.R("/agents/" + ac.id), { docs: "read" }); check("읽기 권한이면 403", (await agent(ac.token, "POST", `/docs/${did}/edit`, { markdown: "x" })).status === 403); await A.patch(A.R("/agents/" + ac.id), { docs: "write" });
  await agent(ac.token, "POST", `/docs/${did}/edit`, { ops: [{ op: "append", type: "link", text: "click", url: "javascript:alert(document.cookie)" }] }); check("위험한 링크 주소는 비워서 저장 (C-04)", (await dg()).blocks.filter((b) => b.type === "link").every((b) => b.url === ""));
  check("1MB 넘는 편집 거부", (await agent(ac.token, "POST", `/docs/${did}/edit`, { markdown: "a".repeat(290000) })).status === 400);
  const revs = (await A.get(A.R(`/docs/${did}/revisions`))).body.revisions; check("버전마다 누가 고쳤는지 남는다", revs.length >= 3 && revs.some((r) => r.by === "claude")); await A.post(A.R(`/docs/${did}/restore`), { revision: revs.at(-1).id }); check("처음 버전으로 되돌리기", !(await dg()).markdown.includes("Risks"));
  const w1 = await A.ws(), y1 = new Y.Doc(); w1.send(JSON.stringify({ t: "doc.open", id: did })); await until(() => w1.log.find((m) => m.t === "doc.state")); Y.applyUpdate(y1, Buffer.from(w1.log.find((m) => m.t === "doc.state").u, "base64"));
  const evil = new Y.Map(); let up; y1.on("update", (u) => (up = u)); y1.transact(() => { evil.set("type", "link"); evil.set("pos", "zz"); evil.set("text", new Y.Text("x")); evil.set("url", "javascript:alert(1)"); y1.getMap("blocks").set("b_evil", evil); }); w1.send(JSON.stringify({ t: "doc.u", id: did, u: Buffer.from(up).toString("base64") })); await sleep(300); check("실시간 통로로 넣은 위험한 주소도 읽을 때 비운다", (await dg()).blocks.find((b) => b.id === "b_evil")?.url === "");
  w1.send(JSON.stringify({ t: "doc.u", id: did, u: "AAAA////" })); await sleep(200); check("깨진 편집을 보내도 방이 살아 있다", (await dg()).blocks.length > 0);

  section("실시간");
  const t0 = Date.now(); await A.say("ping live"); await until(() => w1.log.find((m) => m.type === "message" && m.data.body === "ping live"), 2000); check("새 글이 200ms 안에 도착", Date.now() - t0 < 200, Date.now() - t0); const last = w1.log.filter((m) => m.t === "ev").at(-1).seq; w1.close(); await A.say("missed one"); await A.say("missed two"); const w2 = await A.ws(last); await until(() => w2.log.find((m) => m.t === "hello")); check("끊긴 사이의 글을 이어 받는다", w2.log[0].events.filter((e) => e.type === "message").length === 2 && !w2.log[0].reset); w2.close();
  let denied = false; try { const v = new User("v"); await v.room(); v.rid = A.rid; await v.ws(); } catch { denied = true; } check("남의 방 실시간 연결 거부", denied);

  section("MCP (C-06) — 공식 SDK 클라이언트");
  const mk = async (u, h) => { const c = new Client({ name: "t", version: "1" }); await c.connect(new StreamableHTTPClientTransport(new URL(u), h ? { requestInit: { headers: h } } : {})); return c; };
  const mc = await mk(rot.mcp_url.replace(ac.token, ac.token)); const tl = (await mc.listTools()).tools; check("주소 한 줄로 연결, 도구 8개", tl.length === 8, tl.length); await A.say("@claude via mcp please"); const mi = (await mc.callTool({ name: "nokey_get_inbox", arguments: {} })).structuredContent, mt = mi.tasks.find((t) => t.body.includes("via mcp"));
  const mp = await mc.callTool({ name: "nokey_post_message", arguments: { body: "done over MCP", task_id: mt.task_id } }); check("MCP로 읽고 답한다", !mp.isError && (await A.state()).messages.some((m) => m.body === "done over MCP" && m.reply_to === mt.message_id)); check("도구 오류는 isError로", (await mc.callTool({ name: "nokey_read_doc", arguments: { doc_id: "nope" } })).isError === true);
  const mh = await mk(BASE + "/mcp", { Authorization: "Bearer " + ac.token }); check("헤더 방식도 된다", (await mh.callTool({ name: "duet_get_inbox", arguments: {} })).isError !== true); let bad = false; try { await mk(BASE + "/mcp/nka_" + A.rid + "_" + "0".repeat(48)); const c = await mk(BASE + "/mcp/nka_" + A.rid + "_" + "0".repeat(48)); await c.callTool({ name: "nokey_get_inbox", arguments: {} }); } catch { bad = true; } check("틀린 토큰은 막힌다", bad); await mc.close(); await mh.close();

  section("실시간 대기 도구 (PR-2.5) — nokey_wait_for_message · pending 힌트 · GET SSE");
  const RN = new User("Rina"); await RN.room("실시간 대기 시험"); const pusher = await RN.agent("Pusher", { handle: "pusher", provider: "p1" }), rq = await RN.agent("Quiet", { handle: "quiet", provider: "p2" });
  await agent(pusher.token, "GET", "/inbox"); await agent(rq.token, "GET", "/inbox");
  const rc = await mk(`${BASE}/mcp/${pusher.token}`), rtl = (await rc.listTools()).tools, wt = rtl.find((t) => t.name === "nokey_wait_for_message");
  check("MCP 도구 8개 (nokey_wait_for_message 포함)", rtl.length === 8 && !!wt, rtl.map((t) => t.name));
  check("대기 도구: timeout_seconds 0~55 + 다시 호출 안내 문구", wt.inputSchema.properties.timeout_seconds.maximum === 55 && wt.inputSchema.properties.timeout_seconds.minimum === 0 && /call this tool again/i.test(wt.description), wt.description.slice(-120));
  const idleToolT = Date.now(), idleTool = await rc.callTool({ name: "nokey_wait_for_message", arguments: { timeout_seconds: 1 } });
  check("MCP 도구 timeout_seconds=1 빈 방 → idle · queued 0 · pending_tasks 0 · _meta", idleTool.structuredContent.status === "idle" && idleTool.structuredContent.queued === 0 && idleTool.structuredContent.pending_tasks === 0 && idleTool._meta?.nokey?.pending_tasks === 0 && Date.now() - idleToolT >= 900 && Date.now() - idleToolT < 3000, { ms: Date.now() - idleToolT, b: idleTool.structuredContent.status });
  // ① 이미 queued 작업이 있으면 0ms 즉시 반환 (메시지 + 문서 요약 + task_id)
  await RN.say("@pusher 대기 시험: 바로 답해줘");
  const iT = Date.now(), wi = await rc.callTool({ name: "nokey_wait_for_message", arguments: { timeout_seconds: 20 } }), idt = Date.now() - iT, wib = wi.structuredContent;
  check("queued 작업 있으면 즉시 반환 (<500ms, status=message, queued=1)", !wi.isError && wib.status === "message" && idt < 500 && wib.queued === 1 && wib.tasks.length === 1 && !!wib.tasks[0].task_id, { idt, status: wib.status, queued: wib.queued });
  check("즉시 반환에 메시지·문서 요약·task_id·pending_tasks·next_action", wib.tasks[0].body.includes("바로 답해줘") && wib.messages.some((m) => m.body.includes("바로 답해줘")) && wib.documents.length >= 1 && wib.pending_tasks === 1 && typeof wib.next_action === "string" && wib.waited_ms < 500, { n: wib.messages.length, d: wib.documents.length, w: wib.waited_ms });
  const postAns = await rc.callTool({ name: "nokey_post_message", arguments: { body: "답 왔습니다", task_id: wib.tasks[0].task_id } });
  check("답한 뒤 nokey_post_message 응답: pending_tasks 0 · next_action(대기 도구 안내) · _meta", postAns.structuredContent.pending_tasks === 0 && /nokey_wait_for_message/.test(postAns.structuredContent.next_action) && postAns._meta?.nokey?.pending_tasks === 0, { p: postAns.structuredContent.pending_tasks, m: postAns._meta });
  // ② 빈 방에서 대기 → 1초 뒤 새 메시지 → 즉시 깨움
  const was = await agent(rq.token, "GET", "/wait?timeout_seconds=15"); check("기다리기 전에 올라온 안 읽은 글은 즉시 돌려준다", was.body.status === "message" && was.body.waited_ms < 300 && was.body.messages.length > 0, was.body.waited_ms);
  const wp = agent(rq.token, "GET", "/wait?timeout_seconds=15"); await sleep(1000); const tp = Date.now(); await RN.say("모두에게: 일정 확정"); const wres = await wp; const wakeMs = Date.now() - tp;
  check("대기 중 새 메시지 → 500ms 안에 깨어남 (status=message, woken=true)", wres.status === 200 && wres.body.status === "message" && wres.body.woken === true && wakeMs < 500 && wres.body.messages.some((m) => m.body.includes("일정 확정")), { wakeMs, waited_ms: wres.body.waited_ms });
  check("깨어난 응답 waited_ms ≈ 1000", wres.body.waited_ms >= 900 && wres.body.waited_ms < 2500, wres.body.waited_ms);
  // ③ @멘션은 작업(task_id)과 함께 즉시 도착
  const wp2 = agent(rq.token, "GET", "/wait?timeout_seconds=15"); await sleep(400); const tm = Date.now(); await RN.say("@quiet 작업 확인해줘"); const wres2 = await wp2; const mentionMs = Date.now() - tm;
  check("@quiet 멘션 → task_id와 함께 500ms 안에", wres2.body.status === "message" && mentionMs < 500 && wres2.body.tasks.length === 1 && wres2.body.tasks[0].body.includes("작업 확인해줘") && wres2.body.pending_tasks === 1, { mentionMs, tasks: wres2.body.tasks.length });
  await agent(rq.token, "POST", "/messages", { body: "확인함", task_id: wres2.body.tasks[0].task_id });
  // ④ 타임아웃 → {status:"idle", queued:0}
  const ti = Date.now(); const wi2 = await agent(rq.token, "GET", "/wait?timeout_seconds=1"); const idleMs = Date.now() - ti;
  check("빈 방 타임아웃 → {status:'idle', queued:0}", wi2.status === 200 && wi2.body.status === "idle" && wi2.body.queued === 0 && idleMs >= 900 && idleMs < 3000, { idleMs, s: wi2.body.status, q: wi2.body.queued });
  const w0 = await agent(rq.token, "GET", "/wait?timeout_seconds=0"); check("timeout_seconds 0 → 즉시 idle", w0.body.status === "idle" && w0.body.queued === 0 && w0.body.waited_ms < 300, w0.body.waited_ms);
  // ⑤ 자기 메시지로는 깨지 않는다
  const ws1 = agent(rq.token, "GET", "/wait?timeout_seconds=1"); await sleep(250); await agent(rq.token, "POST", "/messages", { body: "혼잣말" }); const wsr = await ws1;
  check("자기가 보낸 메시지로는 깨지 않는다 (idle)", wsr.body.status === "idle" && wsr.body.queued === 0 && wsr.body.waited_ms >= 900, wsr.body.waited_ms);
  // ⑥ 모든 MCP 도구 응답 끝에 pending_tasks / next_action 힌트 + _meta
  await RN.say("@pusher 힌트 시험");
  const rh = await rc.callTool({ name: "nokey_read_room", arguments: { limit: 5 } });
  check("nokey_read_room 응답에 pending_tasks 1 · next_action · _meta", rh.structuredContent.pending_tasks === 1 && /task_id/.test(rh.structuredContent.next_action) && rh._meta?.nokey?.pending_tasks === 1, { p: rh.structuredContent.pending_tasks });
  const rh2 = await rc.callTool({ name: "nokey_upsert_ledger", arguments: { claim: "힌트 시험 사실" } });
  check("nokey_upsert_ledger 응답에도 힌트", rh2.structuredContent.pending_tasks === 1 && typeof rh2.structuredContent.next_action === "string" && rh2._meta?.nokey?.pending_tasks === 1, rh2.structuredContent.pending_tasks);
  const ri = await rc.callTool({ name: "nokey_get_inbox", arguments: {} });
  check("nokey_get_inbox 응답에도 힌트 (답 전 pending 1)", ri.structuredContent.pending_tasks === 1 && ri._meta?.nokey?.pending_tasks === 1, ri.structuredContent.pending_tasks);
  await agent(pusher.token, "POST", "/messages", { body: "힌트 답", task_id: ri.structuredContent.tasks[0].task_id });
  const rh3 = await rc.callTool({ name: "nokey_edit_doc", arguments: { doc_id: (await RN.state()).docs[0].id, markdown: "메모" } });
  check("nokey_edit_doc 응답에도 힌트 (pending 0 · 대기 도구 안내)", rh3.structuredContent.pending_tasks === 0 && /nokey_wait_for_message/.test(rh3.structuredContent.next_action) && rh3._meta?.nokey?.pending_tasks === 0, rh3.structuredContent.pending_tasks);
  const PEND = await agent(rq.token, "GET", "/pending"); check("GET /v1/agent/pending → pending_tasks · queued_tasks · next_action", PEND.status === 200 && PEND.body.pending_tasks === 0 && PEND.body.queued_tasks === 0 && typeof PEND.body.next_action === "string");
  // ⑦ GET /mcp/<token> + Accept: text/event-stream → JSON-RPC notifications/message 푸시
  const ac2 = new AbortController(); const sse = await fetch(`${BASE}/mcp/${rq.token}`, { headers: { Accept: "text/event-stream" }, signal: ac2.signal });
  check("GET /mcp/<token> + Accept: text/event-stream → 200 text/event-stream", sse.status === 200 && (sse.headers.get("content-type") || "").includes("text/event-stream"), sse.status + " " + sse.headers.get("content-type"));
  const rd = sse.body.getReader(), dec2 = new TextDecoder(); let sbuf = "";
  const rdUntil = async (needle, ms) => { const t0 = Date.now(); while (!sbuf.includes(needle) && Date.now() - t0 < ms) { let timer; const r = await Promise.race([rd.read(), new Promise((res) => { timer = setTimeout(() => res({ timeout: true }), Math.max(1, ms - (Date.now() - t0))); })]); clearTimeout(timer); if (r.timeout || r.done) break; sbuf += dec2.decode(r.value, { stream: true }); } return sbuf.includes(needle); };
  check("SSE 첫 이벤트 hello (JSON-RPC 2.0 notifications/message)", await rdUntil('"type":"hello"', 2500) && sbuf.includes('"method":"notifications/message"') && sbuf.includes('"jsonrpc":"2.0"'));
  const ts1 = Date.now(); await RN.say("SSE 새 글 도착"); const sseMsgOk = await rdUntil("SSE 새 글 도착", 2000);
  check("SSE로 새 메시지 500ms 안에 푸시", sseMsgOk && Date.now() - ts1 < 500, Date.now() - ts1);
  const ts2 = Date.now(); await RN.say("@quiet SSE 작업 도착"); const sseTaskOk = await rdUntil('"type":"task"', 2000);
  check("SSE로 새 작업(task) 500ms 안에 푸시", sseTaskOk && Date.now() - ts2 < 500, Date.now() - ts2);
  ac2.abort(); try { await rd.cancel(); } catch { /* 이미 끊김 */ }
  check("Accept 가 SSE가 아닌 GET /mcp → 405", (await fetch(`${BASE}/mcp/${rq.token}`, { method: "GET", headers: { Accept: "application/json" } })).status === 405);
  check("틀린 토큰으로 SSE GET → 401", (await fetch(`${BASE}/mcp/nka_${RN.rid}_${"0".repeat(48)}`, { headers: { Accept: "text/event-stream" } })).status === 401);
  await rc.close();

  section("한도·남용");
  const fast = await Promise.all(Array.from({ length: 130 }, () => agent(bc.token, "POST", "/ledger", { claim: "" }))); check("분당 90회 초과 → 429와 Retry-After", fast.some((r) => r.status === 429 && r.headers.get("retry-after")));
  let gate = 0; for (let i = 0; i < 34; i++) { const r = await fetch(BASE + "/v1/session", { method: "POST", headers: { Origin: BASE, "Content-Type": "application/json", "x-test-ip": "9.9.9.9" }, body: "{}" }); if (r.status === 429) gate++; } check("한 IP에서 손님 계정 무한 생성 차단", gate === 4, gate);

  section("내보내기·가져오기·삭제");
  const exp = (await A.get(A.R("/export"))).body; check("내보낸 파일에 토큰·비밀값이 없다", !/nka_|nki_|whsec_/.test(JSON.stringify(exp)) && exp.messages.length > 5); const I = new User("Ivy"); await I.room(); const im = await I.post(I.R("/import"), exp); check("다시 가져오기", im.body.messages === exp.messages.length && im.body.docs === exp.docs.length, im.body);
  const old = { duet: "duet-bundle/v1", docs: [{ title: "Round 1", blocks: [{ type: "h2", text: "목표" }, { type: "checklist", items: [{ text: "a", done: true }] }, { type: "callout", kind: "리스크", text: "돈" }, { type: "table", rows: [["a", "b"], ["1", "2"]] }, { type: "link", url: "javascript:1", memo: "m" }] }], messages: [{ agent: "claude", kind: "attack", body: "반론: 근거 없음", created_at: "2026-12-27T06:40:12Z" }], ledger: [{ name: "후보", demand_signal: "검색량" }] };
  const io = await I.post(I.R("/import"), old), is = await I.state(), od = (await I.get(I.R("/docs/" + is.docs.at(-1).id))).body; check("옛 DUET 파일 가져오기", io.body.docs === 1 && od.markdown.includes("- [x] a") && od.markdown.includes("| 1 | 2 |") && is.messages.some((m) => m.body.startsWith("반론")), od.markdown);
  check("방 삭제", (await I.del(I.R())).status === 200 && (await I.get(I.R())).status === 404 && (await I.get("/v1/me")).body.rooms.length === 0); await A.del("/v1/me"); check("계정 삭제 뒤 로그인 풀림", (await A.get("/v1/me")).body.me === null);

  section("API 문서와 실제 서버 대조");
  const doc = (await (await fetch(BASE + "/openapi.json?scope=all")).json()), P = new User("Pat"); await P.room(); const pa = await P.agent("Pa"), ps = await P.state(), pm = await P.say("@pa hi"), pt = (await P.state()).tasks[0], fact = (await P.post(P.R("/ledger"), { claim: "c" })).body.row, iv = (await P.post(P.R("/invites"), {})).body, rv = (await P.get(P.R(`/docs/${ps.docs[0].id}/revisions`))).body.revisions[0];
  const sub = { room: P.rid, message: pm.id, agent: pa.id, task: pt.id, doc: ps.docs[0].id, row: fact.id, invite: iv.id, member: ps.me.uid, revision: rv.id, approval: "q_none", token: iv.url.split("/i/")[1], session: "none" }; let n = 0, miss = [];
  const ops = Object.entries(doc.paths).flatMap(([p, o]) => Object.keys(o).map((m) => [m.toUpperCase(), p])).sort((a, b) => (a[0] === "DELETE") - (b[0] === "DELETE") || /member/.test(a[1]) - /member/.test(b[1]) || b[1].length - a[1].length);
  for (const [m, p] of ops) { const u = p.replace(/\{(\w+)\}/g, (_, k) => sub[k]); const r = p.startsWith("/v1/agent/") ? await agent(pa.token, m, u.slice(9), m === "GET" ? undefined : {}) : await P.req(m, u, m === "GET" ? undefined : {}); n++; if (r.status === 404 && r.body?.error?.code === "not_found" && !/approval|session|\{(work|key|share)\}/.test(p) && !(m === "DELETE" && /me$|room\}$/.test(p))) miss.push(`${m} ${p}`); if (r.status >= 500 && r.status !== 503) miss.push(`${m} ${p} ${r.status}`); }
  check(`문서의 ${n}개 동작이 모두 실재한다`, miss.length === 0, miss);
  check("서버 오류 로그 0", !/"level":"error"|Uncaught/.test(S.log()), S.log().match(/.*("level":"error"|Uncaught).*/)?.[0]);
  out = report("서버");
} finally { S.stop(); }
process.exit(out && !out.fail ? 0 : 1);
