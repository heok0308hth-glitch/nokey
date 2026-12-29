// SEP-3415 MCP Events webhook 전달 모드 검사 (events/subscribe · events/unsubscribe · Standard Webhooks).
// DEV_LOCAL=1 로 띄운 로컬 wrangler 위에서 127.0.0.1 HTTP 수신 서버로 실제 발송 왕복을 확인한다.
// (로컬 시험에서는 127.0.0.1/localhost HTTP 만 허용 — 운영 배포에서는 HTTPS 강제·IP 리터럴 내부망 차단·DoH 검사를 라이브 스크립트로 따로 확인한다.)
import crypto from "node:crypto";
import { agent, BASE, check, hook, report, section, server, sleep, User, until } from "./lib.mjs";

const EV = "io.modelcontextprotocol/events", H = "2026-07-28";
const S = await server(); let out;
let seq = 0;
const modern = (method, params = {}) => ({ jsonrpc: "2.0", id: ++seq, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": H, "io.modelcontextprotocol/clientInfo": { name: "nokey-webhook-test", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EV]: {} } } } } });
const modernHeaders = (r, extra = {}) => ({ "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": H, "Mcp-Method": r.method, ...(typeof r.params?.name === "string" ? { "Mcp-Name": r.params.name } : {}), ...extra });
async function post(token, body, headers) {
  const r = await fetch(`${BASE}/mcp/${token}`, { method: "POST", headers: headers ?? { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, body: j, text };
}
const mcp = (token, r, extra) => post(token, r, modernHeaders(r, extra));
const subscribe = (token, params) => mcp(token, modern("events/subscribe", params));
const unsubscribe = (token, params) => mcp(token, modern("events/unsubscribe", params));

const newSecret = () => "whsec_" + crypto.randomBytes(32).toString("base64");
const secretBytes = (s) => Buffer.from(s.slice(6), "base64");
function signOk(secret, h, rawBody) {
  const msg = `${h["webhook-id"]}.${h["webhook-timestamp"]}.${rawBody}`;
  const want = crypto.createHmac("sha256", secretBytes(secret)).update(msg).digest("base64");
  return String(h["webhook-signature"] || "").split(" ").map((x) => x.split(",")[1]).includes(want);
}

// 수신 서버: verification 은 항상 echo(또는 verifyMode 로 실패), 이벤트 전달은 mode 로 응답.
const verifications = [], deliveries = [];
let mode = "ok", verifyMode = "echo";
const hk = await hook((q, r, b) => {
  let j = null; try { j = JSON.parse(b); } catch { /* */ }
  const rec = { at: Date.now(), h: q.headers, b, j };
  if (j && j.type === "verification") {
    verifications.push(rec);
    if (verifyMode === "echo") { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ challenge: j.challenge })); }
    else if (verifyMode === "wrong") { r.writeHead(200, { "Content-Type": "application/json" }); r.end(JSON.stringify({ challenge: "not-the-challenge" })); }
    else if (verifyMode === "500") { r.writeHead(500); r.end(); }
    else { r.writeHead(200); r.end("{}"); }
    return;
  }
  deliveries.push(rec);
  if (mode === "ok") { r.writeHead(200); r.end("ok"); }
  else if (mode === "500") { r.writeHead(500); r.end(); }
  else if (mode === "410") { r.writeHead(410); r.end(); }
  else if (mode === "404") { r.writeHead(404); r.end(); }
  else { r.writeHead(200); r.end("ok"); }
});
const subUrl = (tag) => hk.url + "?k=" + encodeURIComponent(tag);
const dlv = (sid) => deliveries.filter((d) => d.h["x-mcp-subscription-id"] === sid);

try {
  const A = new User("Alice"), C = new User("Carol");
  await A.room("SEP-3415 webhook room", { lang: "ko" }); await C.room("Other webhook room");
  const a = await A.agent("Claude", { handle: "claude", via: "mcp", provider: "claude" });
  const b = await A.agent("Gemini", { handle: "gemini", via: "mcp", provider: "gemini" });
  const c = await C.agent("Claude", { handle: "claude", via: "mcp", provider: "claude" });
  const roomId = (await A.state()).room.id;

  section("events/list · health · OpenAPI");
  const hz = await (await fetch(BASE + "/v1/health")).json();
  check("GET /v1/health supports 에 mcp-events-webhook 추가", Array.isArray(hz.supports) && hz.supports.includes("mcp-events-webhook") && hz.supports.includes("mcp-events-sep-3415"), hz.supports);
  const el = await mcp(a.token, modern("events/list"));
  const evs = el.body?.result?.events || [];
  check("events/list 두 이벤트 타입 모두 delivery 에 webhook 포함 (poll·push·webhook)", evs.length === 2 && evs.every((e) => Array.isArray(e.delivery) && e.delivery.includes("webhook") && e.delivery.includes("poll") && e.delivery.includes("push")), evs.map((e) => e.delivery));
  const doc = await (await fetch(BASE + "/openapi.json?scope=all")).json();
  check("OpenAPI 에 subscribeEvents · unsubscribeEvents · pollEvents", doc?.paths?.["/v1/agent/events/subscribe"]?.post?.operationId === "subscribeEvents" && doc?.paths?.["/v1/agent/events/unsubscribe"]?.post?.operationId === "unsubscribeEvents" && doc?.paths?.["/v1/agent/events/poll"]?.post?.operationId === "pollEvents");

  section("events/subscribe — HTTPS 강제 · SSRF 차단 · 시크릿/인자 검증");
  const goodSecret = newSecret();
  const baseParams = (over = {}) => ({ name: "nokey.message.created", delivery: { mode: "webhook", url: hk.url, secret: goodSecret }, ...over });
  const blockedUrls = [
    "http://example.com/x", "ftp://example.com/hook", "file:///etc/passwd", "https://user:pw@example.com/hook", "https://example.com:22/hook",
    "https://10.0.0.5/hook", "https://10.255.255.1/hook", "https://172.16.0.1/hook", "https://172.31.255.254/hook", "https://192.168.0.1/hook", "https://192.168.255.254/hook",
    "https://169.254.169.254/latest/meta-data/", "https://0.0.0.0/hook", "https://100.64.0.1/hook", "https://192.0.2.1/", "https://198.18.0.1/", "https://198.51.100.7/", "https://203.0.113.9/",
    "https://224.0.0.1/", "https://255.255.255.255/", "https://[::1]/hook", "https://[fc00::1]/hook", "https://[fd12:3456::1]/hook", "https://[fe80::1]/hook", "https://[ff02::1]/hook", "https://[::ffff:127.0.0.1]/hook",
    "https://metadata.google.internal/", "https://a.nip.io/hook", "https://box.local/hook", "https://intranet/hook", "https://service.internal/hook",
  ];
  let blockedOk = 0; const blockedBad = [];
  for (const u of blockedUrls) {
    const r = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: u, secret: goodSecret } });
    if (r.body?.error?.code === -32602 && r.body.error.data?.feature === "delivery.url") blockedOk++; else blockedBad.push({ u, e: r.body?.error });
  }
  check(`SSRF·HTTPS 차단 주소 ${blockedUrls.length}종 모두 -32602 InvalidParams (127.0.0.1·localhost 는 DEV_LOCAL=1 시험 모드에서만 수신 서버용으로 허용 — 운영 배포 차단은 라이브 실측에서 확인)`, blockedOk === blockedUrls.length, blockedBad.slice(0, 3));
  check("검증 실패 목록에 시크릿·이벤트가 남지 않고 구독이 만들어지지 않음 (unsubscribe → -32023)", (await unsubscribe(a.token, { name: "nokey.message.created", delivery: { url: hk.url } })).body?.error?.code === -32023);

  const badSecrets = ["", "whsec_", "whsec_abc", "whsec_" + Buffer.alloc(16).toString("base64"), "whsec_" + Buffer.alloc(65).toString("base64"), "nope_" + crypto.randomBytes(32).toString("base64"), "whsec_" + "ab-_".repeat(11), "whsec_" + "!".repeat(40)];
  let badS = 0; const badSb = [];
  for (const s of badSecrets) { const r = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("badsecret"), secret: s } }); if (r.body?.error?.code === -32602 && r.body.error.data?.feature === "delivery.secret") badS++; else badSb.push({ s: s.slice(0, 20), e: r.body?.error }); }
  check(`잘못된 delivery.secret ${badSecrets.length}종 모두 -32602 {feature:delivery.secret}`, badS === badSecrets.length, badSb.slice(0, 3));
  const noSec = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: hk.url } });
  check("delivery.secret 없음 → -32602 (서버가 시크릿을 만들어 주지 않는다)", noSec.body?.error?.code === -32602 && noSec.body.error.data?.feature === "delivery.secret", noSec.body?.error);
  const noDel = await subscribe(a.token, { name: "nokey.message.created" });
  check("delivery 없음 → -32602 InvalidParams", noDel.body?.error?.code === -32602, noDel.body?.error);
  const pushMode = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "push", url: hk.url, secret: goodSecret } });
  check("delivery.mode=push → -32026 Unsupported {feature:deliveryMode, value:push}", pushMode.body?.error?.code === -32026 && pushMode.body.error.data?.feature === "deliveryMode" && pushMode.body.error.data?.value === "push", pushMode.body?.error);
  const unkEv = await subscribe(a.token, { name: "nokey.nope", delivery: { mode: "webhook", url: hk.url, secret: goodSecret } });
  check("모르는 이벤트 이름 → -32023 NotFound {kind:event}", unkEv.body?.error?.code === -32023 && unkEv.body.error.data?.kind === "event", unkEv.body?.error);
  const badCur = await subscribe(a.token, baseParams({ cursor: "not-a-cursor" }));
  check("발급하지 않은 cursor → -32602", badCur.body?.error?.code === -32602, badCur.body?.error);
  const badAge = await subscribe(a.token, baseParams({ maxAgeMs: -1 }));
  check("maxAgeMs 음수 → -32602", badAge.body?.error?.code === -32602, badAge.body?.error);
  const badTtl = await subscribe(a.token, baseParams({ ttlMs: "soon" }));
  check("ttlMs 문자열 → -32602", badTtl.body?.error?.code === -32602, badTtl.body?.error);
  const badTok = await subscribe(`nka_${A.rid}_${"0".repeat(48)}`, baseParams());
  check("틀린 토큰 events/subscribe → 401 · -32001", badTok.status === 401 && badTok.body?.error?.code === -32001, { s: badTok.status, e: badTok.body?.error });
  const noNameHdr = await post(a.token, modern("events/subscribe", baseParams()), { "Content-Type": "application/json", Accept: "application/json", "MCP-Protocol-Version": H, "Mcp-Method": "events/subscribe" });
  check("events/subscribe 에 Mcp-Name 없음 → 400 · -32020 HeaderMismatch", noNameHdr.status === 400 && noNameHdr.body?.error?.code === -32020, { s: noNameHdr.status, e: noNameHdr.body?.error });

  section("엔드포인트 확인 핸드셰이크 (verification challenge)");
  verifyMode = "wrong"; const vWrong = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("v-wrong"), secret: goodSecret } });
  check("challenge 를 다른 값으로 에코 → -32027 CallbackEndpointError {reason:challenge_failed}", vWrong.body?.error?.code === -32027 && vWrong.body.error.data?.reason === "challenge_failed", vWrong.body?.error);
  verifyMode = "500"; const v500 = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("v-500"), secret: goodSecret } });
  check("verification 에 500 응답 → -32027 {reason:http_5xx}", v500.body?.error?.code === -32027 && v500.body.error.data?.reason === "http_5xx", v500.body?.error);
  verifyMode = "echo";
  const dead = await hook(() => {}); const deadUrl = dead.url; dead.close(); await sleep(50);
  const vDead = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: deadUrl, secret: goodSecret } });
  check("닫힌 포트(연결 거부) → -32027 {reason:connection_refused}", vDead.body?.error?.code === -32027 && vDead.body.error.data?.reason === "connection_refused", vDead.body?.error);
  check("verification 실패한 구독은 만들어지지 않음", (await unsubscribe(a.token, { name: "nokey.message.created", delivery: { url: subUrl("v-wrong") } })).body?.error?.code === -32023);

  section("events/subscribe — 발급 · 검증 서명 · 갱신 · TTL");
  const secret1 = newSecret(), beforeV = verifications.length;
  const r1p = baseParams({ delivery: { mode: "webhook", url: hk.url, secret: secret1 }, ttlMs: 3600000 });
  const t0 = Date.now(), r1 = await subscribe(a.token, r1p), res1 = r1.body?.result;
  check("첫 subscribe → resultType complete · id sub_[0-9a-f]{16} · refreshBefore≈+1h · cursor nk1_ · truncated false",
    r1.status === 200 && res1?.resultType === "complete" && /^sub_[0-9a-f]{16}$/.test(res1.id || "") && Math.abs(Date.parse(res1.refreshBefore) - (t0 + 3600000)) < 6000 && /^nk1_[0-9a-z]+$/.test(res1.cursor || "") && res1.truncated === false, res1);
  const vs = verifications.slice(beforeV);
  check("verification 봉투 1회: 본문 {type:verification, challenge} · 표준 헤더 · X-MCP-Subscription-Id=구독 id · 서명 일치",
    vs.length === 1 && vs[0].j.type === "verification" && /^[0-9a-f]{48}$/.test(vs[0].j.challenge || "") && /^msg_verification_[A-Za-z0-9_-]+$/.test(vs[0].h["webhook-id"] || "") && /^\d{9,11}$/.test(vs[0].h["webhook-timestamp"] || "") && vs[0].h["x-mcp-subscription-id"] === res1.id && vs[0].h["content-type"] === "application/json" && signOk(secret1, vs[0].h, vs[0].b), vs[0]?.h);
  check("응답 JSON 에 시크릿 문자열이 없다", !r1.text.includes(secret1) && !r1.text.includes(secret1.slice(6)));
  const vBefore2 = verifications.length, r1b = await subscribe(a.token, { ...r1p, arguments: { exclude_self: true } });
  check("같은 키로 갱신(arguments 생략 ↔ {exclude_self:true} 정규화) → 같은 id · 추가 verification 없음 · deliveryStatus {active:true,lastDeliveryAt:null,lastError:null}",
    r1b.body?.result?.id === res1.id && verifications.length === vBefore2 && r1b.body.result.deliveryStatus?.active === true && r1b.body.result.deliveryStatus.lastDeliveryAt === null && r1b.body.result.deliveryStatus.lastError === null, r1b.body?.result);
  const rOther = await subscribe(a.token, { ...r1p, arguments: { exclude_self: false } });
  check("arguments 가 다르면 다른 구독 id", rOther.body?.result?.id && rOther.body.result.id !== res1.id && /^sub_/.test(rOther.body.result.id), rOther.body?.result?.id);
  const tTtl = Date.now(), rMin = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("ttl-min"), secret: goodSecret }, ttlMs: 1 });
  check("ttlMs:1 → 최소 1분으로 올려 잡아 refreshBefore≈+60s", Math.abs(Date.parse(rMin.body?.result?.refreshBefore) - (tTtl + 60000)) < 6000, rMin.body?.result?.refreshBefore);
  const tNull = Date.now(), rNull = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("ttl-null"), secret: goodSecret }, ttlMs: null });
  check("ttlMs:null → 무만료 대신 유한 최대치(24h) refreshBefore", rNull.body?.result?.refreshBefore && Math.abs(Date.parse(rNull.body.result.refreshBefore) - (tNull + 86400000)) < 6000, rNull.body?.result?.refreshBefore);
  const tDef = Date.now(), rDef = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("ttl-def"), secret: goodSecret } });
  check("ttlMs 생략 → 기본 1h refreshBefore", Math.abs(Date.parse(rDef.body?.result?.refreshBefore) - (tDef + 3600000)) < 6000, rDef.body?.result?.refreshBefore);

  section("실제 발송 — Standard Webhooks 서명 · 헤더 · 본문");
  mode = "ok";
  const m1 = await A.say("webhook hello **world**");
  const d1 = await until(async () => dlv(res1.id).find((d) => d.j?.eventId === m1.id), 5000);
  check("사람 메시지 → 활성 webhook 구독으로 POST 전달 (<1000ms)", !!d1 && d1.at - m1.created < 1000, d1 ? d1.at - m1.created : "timeout");
  if (d1) {
    const h = d1.h;
    check("헤더: webhook-id msg_… · webhook-timestamp(초) · webhook-signature v1,<b64> · X-MCP-Subscription-Id · Content-Type application/json",
      /^msg_[A-Za-z0-9_-]+$/.test(h["webhook-id"] || "") && /^\d{9,11}$/.test(h["webhook-timestamp"] || "") && /^v1,[A-Za-z0-9+/=]+$/.test(h["webhook-signature"] || "") && h["x-mcp-subscription-id"] === res1.id && /^application\/json/.test(h["content-type"] || "") && h["webhook-id"] !== m1.id && !h["webhook-id"].includes(m1.id), { id: h["webhook-id"], ts: h["webhook-timestamp"], sig: String(h["webhook-signature"]).slice(0, 16) });
    check("Standard Webhooks HMAC-SHA256 검증: HMAC(decoded secret, `${id}.${ts}.${rawBody}`) base64 == 서명", signOk(secret1, h, d1.b));
    check("webhook-timestamp 가 지금과 5분 이내", Math.abs(Number(h["webhook-timestamp"]) - Math.floor(Date.now() / 1000)) < 300);
    const j = d1.j || {};
    check("본문 EventOccurrence {eventId=message id, name=nokey.message.created, timestamp ISO, data, cursor nk1_}",
      j.eventId === m1.id && j.name === "nokey.message.created" && !Number.isNaN(Date.parse(j.timestamp)) && /^nk1_[0-9a-z]+$/.test(j.cursor || "") && j.data?.message_id === m1.id && j.data?.seq === m1.seq && j.data?.from === "@alice" && j.data?.kind === "message" && j.data?.room_id === roomId && j.data.preview.includes("webhook hello world") && !j.data.preview.includes("**") && !("body" in j.data), j);
    check("본문·헤더에 시크릿·토큰 없음", !d1.b.includes(secret1) && !d1.b.includes(secret1.slice(6)) && !d1.b.includes("nka_") && JSON.stringify(h).indexOf("nka_") < 0);
  }

  section("필터 — exclude_self · task.queued · 방/에이전트 격리");
  // exclude_self 기본(true) 구독 r1 은 자기(AI) 글을 받지 않는다. exclude_self:false 구독만 받는다.
  const subSelf = await subscribe(a.token, { name: "nokey.message.created", arguments: { exclude_self: false }, delivery: { mode: "webhook", url: subUrl("self-false"), secret: goodSecret } });
  const selfSubId = subSelf.body?.result?.id;
  const n1 = dlv(res1.id).length;
  const own = await agent(a.token, "POST", "/messages", { body: "claude own webhook message" });
  const dOwn = await until(async () => dlv(selfSubId).find((d) => d.j?.eventId === own.body?.message?.id), 4000);
  await sleep(300);
  check("exclude_self:false 구독은 자기 에이전트 메시지를 받고, 기본(true) 구독은 받지 않는다", !!dOwn && dlv(res1.id).length === n1 && dOwn.j?.data?.from === "@claude", { got: !!dOwn, extra: dlv(res1.id).length - n1 });
  // task.queued: 해당 에이전트 앞으로 큐잉된 작업만.
  const subTaskA = await subscribe(a.token, { name: "nokey.task.queued", delivery: { mode: "webhook", url: subUrl("task-a"), secret: goodSecret } });
  const subTaskB = await subscribe(b.token, { name: "nokey.task.queued", delivery: { mode: "webhook", url: subUrl("task-b"), secret: goodSecret } });
  const taskSubA = subTaskA.body?.result?.id, taskSubB = subTaskB.body?.result?.id;
  const mq = await A.say("@claude please handle webhook task");
  const st = await A.state(), tq = st.tasks.find((t) => t.message_id === mq.id && t.agent_id === a.id);
  const dTask = await until(async () => dlv(taskSubA).find((d) => d.j?.eventId === tq?.id), 5000);
  await sleep(300);
  check("멘션 작업 → nokey.task.queued 구독에 eventId=task_id · data.task_id/message_id/from", !!dTask && tq && dTask.j.name === "nokey.task.queued" && dTask.j.data?.task_id === tq.id && dTask.j.data?.message_id === mq.id && dTask.j.data?.from === "@alice" && signOk(goodSecret, dTask.h, dTask.b), dTask?.j);
  check("다른 에이전트(gemini)의 task.queued 구독에는 이 작업이 오지 않는다", dlv(taskSubB).length === 0, dlv(taskSubB).map((x) => x.j?.eventId));
  // 다른 방(Carol)의 에이전트는 이 방 이벤트를 받지 않는다.
  const subOtherRoom = await subscribe(c.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("other-room"), secret: goodSecret } });
  const nOther0 = dlv(subOtherRoom.body?.result?.id).length;
  await A.say("another room isolation message"); await sleep(400);
  check("다른 방 에이전트의 구독 → 이 방 메시지 0건", subOtherRoom.body?.result?.id && dlv(subOtherRoom.body.result.id).length === nOther0, dlv(subOtherRoom.body?.result?.id).length);

  section("재시도 · 410 Gone · 서명 재생성");
  mode = "500";
  const mRetry = await A.say("webhook retry please");
  const attempt1 = await until(async () => dlv(res1.id).find((d) => d.j?.eventId === mRetry.id), 4000);
  mode = "ok";
  const attempt2 = await until(async () => dlv(res1.id).filter((d) => d.j?.eventId === mRetry.id && d.at > (attempt1?.at || 0))[0], 8000);
  check("500 응답 → 같은 webhook-id 로 재시도(1차 실패 뒤 2차 도착)", !!attempt1 && !!attempt2 && attempt1.h["webhook-id"] === attempt2.h["webhook-id"] && attempt1.at !== attempt2.at, { a: attempt1?.h?.["webhook-id"], b: attempt2?.h?.["webhook-id"] });
  check("재시도에서도 서명 검증 · timestamp·서명 재생성", !!attempt1 && !!attempt2 && signOk(secret1, attempt1.h, attempt1.b) && signOk(secret1, attempt2.h, attempt2.b) && Number(attempt2.h["webhook-timestamp"]) >= Number(attempt1.h["webhook-timestamp"]));
  const afterOk = await subscribe(a.token, r1p);
  check("2차 200 → 다음 refresh deliveryStatus {active:true, lastError:null, lastDeliveryAt ISO}", !!attempt2 && afterOk.body?.result?.deliveryStatus?.active === true && afterOk.body.result.deliveryStatus.lastError === null && !Number.isNaN(Date.parse(afterOk.body.result.deliveryStatus.lastDeliveryAt || "")), afterOk.body?.result?.deliveryStatus);
  // 410 Gone: 그 전달만 포기(재시도 안 함), 구독은 계속 활성.
  mode = "410";
  const m410 = await A.say("webhook 410 gone message");
  const d410 = await until(async () => dlv(res1.id).find((d) => d.j?.eventId === m410.id), 4000);
  await sleep(1600);
  check("410 응답 → 재시도하지 않음(1.6초 뒤에도 1회)", !!d410 && dlv(res1.id).filter((d) => d.j?.eventId === m410.id).length === 1, dlv(res1.id).filter((d) => d.j?.eventId === m410.id).length);
  mode = "ok";
  const after410 = await subscribe(a.token, r1p);
  const mAfter = await A.say("webhook after 410 still active");
  const dAfter = await until(async () => dlv(res1.id).find((d) => d.j?.eventId === mAfter.id), 4000);
  check("410 뒤에도 구독은 활성: refresh deliveryStatus.active true · 다음 메시지 정상 전달", after410.body?.result?.deliveryStatus?.active === true && !!dAfter, { st: after410.body?.result?.deliveryStatus, got: !!dAfter });

  section("연속 실패 → active:false 중지, refresh 로 재개");
  mode = "404";
  const subS = await subscribe(b.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("suspend"), secret: goodSecret } });
  const subSId = subS.body?.result?.id;
  for (let i = 0; i < 5; i++) await A.say("suspension flood " + i);
  const five = await until(async () => dlv(subSId).length >= 5, 6000);
  await sleep(200);
  const suspRefresh = await subscribe(b.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("suspend"), secret: goodSecret } });
  check("연속 5회 실패 → 다음 refresh 의 deliveryStatus.active=false · failedSince · lastError=http_4xx",
    !!five && suspRefresh.body?.result?.deliveryStatus?.active === false && !!suspRefresh.body.result.deliveryStatus.failedSince && suspRefresh.body.result.deliveryStatus.lastError === "http_4xx", suspRefresh.body?.result?.deliveryStatus);
  mode = "ok";
  const mResume = await A.say("suspension resumed message");
  const dResume = await until(async () => dlv(subSId).find((d) => d.j?.eventId === mResume.id), 5000);
  const afterResume = await subscribe(b.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("suspend"), secret: goodSecret } });
  check("refresh 가 구독을 재개 → 새 메시지 전달 · 다음 refresh deliveryStatus.active=true", !!dResume && afterResume.body?.result?.deliveryStatus?.active === true, { got: !!dResume, st: afterResume.body?.result?.deliveryStatus });

  section("events/unsubscribe — 본인 구독만 · 격리");
  const cross = await unsubscribe(b.token, { name: "nokey.message.created", delivery: { url: hk.url } }); // a 의 r1 과 같은 name/url 이지만 principal 이 다르다
  check("타 에이전트 토큰의 같은 키 unsubscribe → -32023 NotFound {kind:subscription} (본인 것만)", cross.body?.error?.code === -32023 && cross.body.error.data?.kind === "subscription", cross.body?.error);
  const unkUnsub = await unsubscribe(a.token, { name: "nokey.nope", delivery: { url: hk.url } });
  check("모르는 이벤트로 unsubscribe → -32023 NotFound {kind:event}", unkUnsub.body?.error?.code === -32023 && unkUnsub.body.error.data?.kind === "event", unkUnsub.body?.error);
  const un = await unsubscribe(a.token, r1p);
  check("본인 구독 unsubscribe → resultType complete · 빈 결과", un.status === 200 && un.body?.result?.resultType === "complete" && !un.body?.error, un.body?.result ?? un.body);
  const nAfterUn = dlv(res1.id).length;
  await A.say("after unsubscribe message"); await sleep(500);
  check("unsubscribe 뒤 새 메시지가 전달되지 않는다", dlv(res1.id).length === nAfterUn, dlv(res1.id).length - nAfterUn);
  check("같은 키 다시 unsubscribe → -32023 {kind:subscription}", (await unsubscribe(a.token, r1p)).body?.error?.code === -32023);

  section("에이전트 삭제 · 토큰 회수 · 비활성화 → terminated 봉투 + 구독 삭제");
  await A.del(A.R(`/agents/${b.id}`));
  const termB = await until(async () => deliveries.find((d) => d.j?.type === "terminated" && d.h["x-mcp-subscription-id"] === subSId), 5000);
  check("에이전트 삭제 → 서명된 {type:terminated, error:{code:-32024, message:Forbidden, data.reason:'Agent removed'}} 봉투",
    !!termB && termB.j.error?.code === -32024 && termB.j.error?.message === "Forbidden" && termB.j.error?.data?.reason === "Agent removed" && /^msg_terminated_[A-Za-z0-9_-]+$/.test(termB.h["webhook-id"] || "") && termB.h["x-mcp-subscription-id"] === subSId && signOk(goodSecret, termB.h, termB.b), termB?.j);
  check("삭제된 에이전트의 구독은 사라짐 (task.queued 구독에 terminated 도착)", await until(async () => deliveries.find((d) => d.j?.type === "terminated" && d.h["x-mcp-subscription-id"] === taskSubB), 4000));

  const e = await A.agent("Revokable", { handle: "revokable", via: "mcp", provider: "custom" });
  const subRev = await subscribe(e.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("revoke"), secret: goodSecret } });
  const e2 = await A.del(A.R(`/agents/${e.id}/token`));
  const termRev = await until(async () => deliveries.find((d) => d.j?.type === "terminated" && d.h["x-mcp-subscription-id"] === subRev.body?.result?.id), 5000);
  check("토큰 회수(DELETE …/token) → terminated {data.reason:'Access revoked'} + 서명 일치", e2.status === 200 && !!termRev && termRev.j.error?.data?.reason === "Access revoked" && signOk(goodSecret, termRev.h, termRev.b), termRev?.j);

  const f = await A.agent("Disableable", { handle: "disableable", via: "mcp", provider: "custom" });
  const subDis = await subscribe(f.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("disable"), secret: goodSecret } });
  const dis = await A.patch(A.R(`/agents/${f.id}`), { enabled: false });
  const termDis = await until(async () => deliveries.find((d) => d.j?.type === "terminated" && d.h["x-mcp-subscription-id"] === subDis.body?.result?.id), 5000);
  check("에이전트 비활성화(enabled:false) → terminated {data.reason:'Agent disabled'}", dis.status === 200 && !!termDis && termDis.j.error?.data?.reason === "Agent disabled", termDis?.j);

  section("커서 재연결 재생 · maxAgeMs · truncated");
  const c0 = (await agent(a.token, "POST", "/events/poll", { name: "nokey.message.created", cursor: null })).body?.cursor;
  const mReplay = await A.say("webhook replay this message");
  const repSub = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("replay"), secret: goodSecret }, cursor: c0 });
  const dRep = await until(async () => dlv(repSub.body?.result?.id).find((d) => d.j?.eventId === mReplay.id), 5000);
  check("저장해 둔 cursor 로 새 구독 → 그 사이 이벤트 재생 전달 · truncated false", repSub.body?.result?.truncated === false && !!dRep && signOk(goodSecret, dRep.h, dRep.b), { st: repSub.body?.result, got: !!dRep });
  await sleep(200);
  const ageSub = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("age"), secret: goodSecret }, cursor: c0, maxAgeMs: 1 });
  await sleep(400);
  check("cursor + maxAgeMs:1 → truncated true 이고 오래된 이벤트는 재생하지 않는다", ageSub.body?.result?.truncated === true && dlv(ageSub.body?.result?.id).length === 0, { t: ageSub.body?.result?.truncated, n: dlv(ageSub.body?.result?.id).length });
  const aheadSub = await subscribe(a.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("ahead"), secret: goodSecret }, cursor: "nk1_zzzzzzz" });
  check("head 앞선 cursor → truncated true 로 알리고 새 커서", aheadSub.body?.result?.truncated === true && /^nk1_/.test(aheadSub.body?.result?.cursor || ""), aheadSub.body?.result);

  section("구독 수 제한 — 에이전트 20 · 방 100 → -32025 ResourceExhausted");
  const D = new User("Dan"); await D.room("limit room");
  const dAgents = [];
  for (let i = 0; i < 5; i++) dAgents.push(await D.agent("Lim" + i, { handle: "lim" + i, via: "mcp", provider: "custom" }));
  let made = 0;
  for (let ai = 0; ai < 5; ai++) for (let j = 0; j < 20; j++) {
    const rr = await subscribe(dAgents[ai].token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl(`lim-${ai}-${j}`), secret: goodSecret } });
    if (rr.body?.result?.id) made++;
  }
  check("방 하나에 구독 100개까지 생성(5 에이전트 × 20)", made === 100, made);
  const overAgent = await subscribe(dAgents[0].token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("lim-over-agent"), secret: goodSecret } });
  check("에이전트당 20개 초과 → -32025 ResourceExhausted {limit:subscriptions, max:20}", overAgent.body?.error?.code === -32025 && overAgent.body.error.data?.limit === "subscriptions" && overAgent.body.error.data?.max === 20, overAgent.body?.error);
  const g6 = await D.agent("Lim5", { handle: "lim5", via: "mcp", provider: "custom" });
  const overRoom = await subscribe(g6.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("lim-over-room"), secret: goodSecret } });
  check("방당 100개 초과 → -32025 ResourceExhausted {limit:subscriptions, max:100}", overRoom.body?.error?.code === -32025 && overRoom.body.error.data?.max === 100, overRoom.body?.error);

  section("REST 창구 · 방 삭제 정리 · 비밀값 비노출");
  const restS = await agent(a.token, "POST", "/events/subscribe", { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("rest"), secret: goodSecret } });
  check("REST POST /v1/agent/events/subscribe → 200 resultType complete · id · refreshBefore", restS.status === 200 && restS.body?.resultType === "complete" && /^sub_/.test(restS.body?.id || "") && !!restS.body?.refreshBefore, restS.body);
  const restE = await agent(a.token, "POST", "/events/subscribe", { name: "nokey.message.created", delivery: { mode: "webhook", url: "https://10.1.2.3/", secret: goodSecret } });
  check("REST 잘못된 주소 → 400 invalid_params · rpc_code -32602", restE.status === 400 && restE.body?.error?.code === "invalid_params" && restE.body.error.rpc_code === -32602, restE.body);
  const restU = await agent(a.token, "POST", "/events/unsubscribe", { name: "nokey.message.created", delivery: { url: subUrl("rest") } });
  check("REST POST /v1/agent/events/unsubscribe → 200 {}", restU.status === 200 && restU.body && Object.keys(restU.body).length === 0, restU.body);
  const stJson = JSON.stringify(await A.state());
  check("방 상태 조회(snapshot) JSON 에 구독 시크릿이 없다", !stJson.includes(goodSecret) && !stJson.includes(secret1) && !stJson.includes(goodSecret.slice(6)));

  const E = new User("Eve"); await E.room("room to delete"); const ga = await E.agent("Claude", { handle: "claude", via: "mcp", provider: "claude" });
  const sDel = await subscribe(ga.token, { name: "nokey.message.created", delivery: { mode: "webhook", url: subUrl("roomdel"), secret: goodSecret } });
  const delRoom = await E.del(E.R());
  check("구독이 있는 방도 DELETE 200 → 방·구독 함께 삭제", sDel.body?.result?.id && delRoom.status === 200 && delRoom.body?.deleted === true, delRoom.body);

  out = report("SEP-3415 webhook delivery");
} finally { hk.close(); S.stop(); }
process.exit(out && !out.fail ? 0 : 1);
