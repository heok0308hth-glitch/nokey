// SEP-3415 MCP Events (io.modelcontextprotocol/events) 검사.
// 레거시 initialize(2025-11-25) 위에서도, 2026-07-28 현대 프로토콜(요청별 _meta + server/discover) 위에서도
// events/list · events/poll · events/stream(SSE push) · 격리 · 오류 코드를 확인한다.
import { agent, BASE, check, report, section, server, sleep, User } from "./lib.mjs";

const EV = "io.modelcontextprotocol/events", H = "2026-07-28", SUBS = "io.modelcontextprotocol/subscriptionId";
const S = await server(); let out;
let seq = 0;
const modern = (method, params = {}) => ({ jsonrpc: "2.0", id: ++seq, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": H, "io.modelcontextprotocol/clientInfo": { name: "nokey-events-test", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EV]: {} } } } } });
const modernHeaders = (r, extra = {}) => ({ "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": H, "Mcp-Method": r.method, ...(typeof r.params?.name === "string" ? { "Mcp-Name": r.params.name } : {}), ...extra });
const legacy = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params });
async function post(token, body, headers) {
  const r = await fetch(`${BASE}/mcp/${token}`, { method: "POST", headers: headers ?? { "Content-Type": "application/json", Accept: "application/json, text/event-stream" }, body: JSON.stringify(body) });
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch { /* not json */ }
  return { status: r.status, headers: r.headers, body: j, text };
}
const mcp = (token, r, extra) => post(token, r, modernHeaders(r, extra));
async function openStream(token, r, extra) {
  const ac = new AbortController(), frames = [];
  const res = await fetch(`${BASE}/mcp/${token}`, { method: "POST", headers: modernHeaders(r, extra), body: JSON.stringify(r), signal: ac.signal });
  if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
    (async () => {
      const rd = res.body.getReader(), dec = new TextDecoder(); let buf = "";
      try { for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf("\n\n")) >= 0) { const chunk = buf.slice(0, i); buf = buf.slice(i + 2); const data = chunk.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n"); if (data) { try { frames.push(JSON.parse(data)); } catch { /* ignore */ } } } } } catch { /* aborted */ }
    })();
  }
  const text = (res.headers.get("content-type") || "").includes("text/event-stream") ? "" : await res.text(); let body = null; try { body = JSON.parse(text); } catch { /* */ }
  return { status: res.status, headers: res.headers, frames, text, body, id: r.id, abort: () => ac.abort() };
}
async function waitFrame(s, pred, ms = 4000, from = 0) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { for (let i = from; i < s.frames.length; i++) if (pred(s.frames[i])) return { f: s.frames[i], ms: Date.now() - t0 }; await sleep(5); }
  return null;
}
try {
  const A = new User("Alice"), B = new User("Bob"); await A.room("SEP-3415 events room", { lang: "ko" }); await B.room("Other secret room");
  const a = await A.agent("Claude", { handle: "claude", via: "mcp", provider: "claude" }), b = await A.agent("Gemini", { handle: "gemini", via: "mcp", provider: "gemini" });
  const d = await B.agent("Claude", { handle: "claude", via: "mcp", provider: "claude" });
  const bad = `nka_${A.rid}_${"0".repeat(48)}`;

  section("initialize · 능력 선언 (레거시 경로 100% 보존)");
  const init = await post(a.token, legacy(1, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "sdk", version: "1" } }));
  check("레거시 initialize → protocolVersion 2025-11-25 · capabilities.extensions[events] {listChanged:false}",
    init.status === 200 && init.body?.result?.protocolVersion === "2025-11-25" && init.body?.result?.capabilities?.extensions?.[EV]?.listChanged === false && init.body?.result?.capabilities?.tools?.listChanged === false, init.body?.result?.capabilities);
  const lt = await post(a.token, legacy(2, "tools/list"));
  check("레거시 tools/list → 도구 8개 그대로 · resultType 없음 · 서버명 nokey", lt.status === 200 && lt.body?.result?.tools?.length === 8 && lt.body.result.resultType === undefined && lt.body.result.tools.some((t) => t.name === "nokey_wait_for_message"), lt.body?.result?.tools?.length);
  const le = await post(a.token, legacy(3, "events/list"));
  check("레거시 연결에서도 events/list → 이벤트 2종 · resultType complete", le.status === 200 && le.body?.result?.resultType === "complete" && le.body?.result?.events?.length === 2, le.body?.result?.events?.map((e) => e.name));
  const lu = await post(a.token, legacy(4, "nope/nope"));
  check("레거시 알 수 없는 메서드 → HTTP 200 + JSON-RPC -32601 (기존 동작)", lu.status === 200 && lu.body?.error?.code === -32601, { s: lu.status, b: lu.body });

  section("2026-07-28 현대 프로토콜 — server/discover · tools");
  const disc = await mcp(a.token, modern("server/discover"));
  const dr = disc.body?.result;
  check("server/discover → 200 · resultType complete · supportedVersions 에 2026-07-28·2025-11-25", disc.status === 200 && dr?.resultType === "complete" && dr?.supportedVersions?.includes(H) && dr.supportedVersions.includes("2025-11-25"), dr?.supportedVersions);
  check("server/discover capabilities.extensions[io.modelcontextprotocol/events] = {listChanged:false}", dr?.capabilities?.extensions?.[EV]?.listChanged === false && dr?.capabilities?.tools?.listChanged === false, dr?.capabilities);
  check("server/discover _meta serverInfo(nokey 2.0.0) · ttlMs · cacheScope private", dr?._meta?.["io.modelcontextprotocol/serverInfo"]?.name === "nokey" && dr._meta["io.modelcontextprotocol/serverInfo"].version === "2.0.0" && typeof dr.ttlMs === "number" && dr.cacheScope === "private", dr?._meta);
  const ml = await mcp(a.token, modern("tools/list"));
  check("현대 tools/list → resultType complete · ttlMs · cacheScope · 도구 8개 · _meta.serverInfo", ml.status === 200 && ml.body?.result?.resultType === "complete" && typeof ml.body.result.ttlMs === "number" && ml.body.result.cacheScope === "private" && ml.body.result.tools.length === 8 && ml.body.result._meta?.["io.modelcontextprotocol/serverInfo"]?.name === "nokey", { s: ml.status, k: Object.keys(ml.body?.result || {}) });
  const tc = await mcp(a.token, modern("tools/call", { name: "nokey_get_inbox", arguments: {} }));
  check("현대 tools/call → resultType complete · structuredContent · _meta.nokey 힌트 유지", tc.status === 200 && tc.body?.result?.resultType === "complete" && typeof tc.body.result.structuredContent?.pending_tasks === "number" && typeof tc.body.result._meta?.nokey?.next_action === "string" && tc.body.result._meta?.["io.modelcontextprotocol/serverInfo"]?.name === "nokey", tc.body?.result?._meta);

  section("Streamable HTTP 헤더-본문 검증 (-32020 / -32022 / 404)");
  const noVer = await post(a.token, modern("tools/list"), { "Content-Type": "application/json", Accept: "application/json", "Mcp-Method": "tools/list" });
  check("MCP-Protocol-Version 헤더 없음 → 400 · -32020 HeaderMismatch", noVer.status === 400 && noVer.body?.error?.code === -32020, { s: noVer.status, e: noVer.body?.error });
  const badMethod = await post(a.token, modern("tools/list"), modernHeaders({ method: "tools/call" }));
  check("Mcp-Method 헤더 불일치 → 400 · -32020", badMethod.status === 400 && badMethod.body?.error?.code === -32020, badMethod.body?.error);
  const rName = modern("events/poll", { name: "nokey.message.created", cursor: null });
  const noName = await post(a.token, rName, { "Content-Type": "application/json", Accept: "application/json", "MCP-Protocol-Version": H, "Mcp-Method": "events/poll" });
  check("events/poll 에 Mcp-Name 없음 → 400 · -32020", noName.status === 400 && noName.body?.error?.code === -32020, { s: noName.status, e: noName.body?.error });
  const badName = await post(a.token, rName, { ...modernHeaders(rName), "Mcp-Name": "nokey.task.queued" });
  check("Mcp-Name 이 본문 name 과 다름 → 400 · -32020", badName.status === 400 && badName.body?.error?.code === -32020, badName.body?.error);
  const rOld = modern("server/discover"); rOld.params._meta["io.modelcontextprotocol/protocolVersion"] = "1900-01-01";
  const oldVer = await post(a.token, rOld, modernHeaders(rOld));
  check("미지원 프로토콜 버전 → 400 · -32022 · data.supported 목록", oldVer.status === 400 && oldVer.body?.error?.code === -32022 && Array.isArray(oldVer.body.error.data?.supported) && oldVer.body.error.data.supported.includes(H), oldVer.body?.error);
  const ping = await mcp(a.token, modern("ping"));
  check("현대 요청 ping(2026 제거됨) → 404 · -32601", ping.status === 404 && ping.body?.error?.code === -32601, { s: ping.status, e: ping.body?.error });
  const rMiss = modern("tools/list"); delete rMiss.params._meta["io.modelcontextprotocol/protocolVersion"];
  const missMeta = await post(a.token, rMiss, { "Content-Type": "application/json", Accept: "application/json", "MCP-Protocol-Version": H, "Mcp-Method": "tools/list" });
  check("헤더는 2026-07-28 인데 본문 _meta.protocolVersion 없음 → 400 · -32020", missMeta.status === 400 && missMeta.body?.error?.code === -32020, { s: missMeta.status, e: missMeta.body?.error });

  section("events/list — 이벤트 타입 2종");
  const el = await mcp(a.token, modern("events/list"));
  const evs = el.body?.result?.events || [], em = evs.find((e) => e.name === "nokey.message.created"), et = evs.find((e) => e.name === "nokey.task.queued");
  check("events/list → resultType complete · nokey.message.created · nokey.task.queued", el.status === 200 && el.body?.result?.resultType === "complete" && evs.length === 2 && !!em && !!et, evs.map((e) => e.name));
  check("두 타입 모두 delivery [poll, push, webhook] · inputSchema · payloadSchema", ["poll", "push", "webhook"].every((m) => em.delivery.includes(m) && et.delivery.includes(m)) && em.delivery.length === 3 && et.delivery.length === 3 && em.inputSchema?.properties?.exclude_self?.type === "boolean" && em.inputSchema.properties.exclude_self.default === true && et.inputSchema?.type === "object" && em.payloadSchema?.required?.includes("preview") && et.payloadSchema?.required?.includes("task_id"), { md: em?.delivery, td: et?.delivery });
  check("payloadSchema 에 비밀 필드 없음(preview 는 maxLength 200)", em.payloadSchema.properties.preview.maxLength === 200 && Object.keys(em.payloadSchema.properties).sort().join(",") === "created_at,from,kind,message_id,preview,room_id,seq" && Object.keys(et.payloadSchema.properties).sort().join(",") === "created_at,from,kind,message_id,preview,room_id,seq,task_id", Object.keys(em.payloadSchema.properties));
  const sub = await mcp(a.token, modern("events/subscribe", { name: "nokey.message.created", delivery: { url: "https://x.example/h", secret: "whsec_x" } }));
  check("events/subscribe(잘못된 시크릿) → -32602 InvalidParams {feature:delivery.secret}", sub.body?.error?.code === -32602 && sub.body.error.data?.feature === "delivery.secret", sub.body?.error);
  const unsub = await mcp(a.token, modern("events/unsubscribe", { name: "nokey.message.created", delivery: { url: "https://x.example/h" } }));
  check("events/unsubscribe(구독 없음) → -32023 NotFound {kind:subscription}", unsub.body?.error?.code === -32023 && unsub.body.error.data?.kind === "subscription", unsub.body?.error);
  const eBad = await mcp(bad, modern("events/list"));
  check("틀린 토큰 events/list → 401 · -32001", eBad.status === 401 && eBad.body?.error?.code === -32001, { s: eBad.status, e: eBad.body?.error });

  section("events/poll — 커서 증분 · 필터 · 격리");
  const poll = (token, name, args, cursor, extra = {}) => mcp(token, modern("events/poll", { name, ...(args !== undefined ? { arguments: args } : {}), cursor, ...extra }));
  const p0 = await poll(a.token, "nokey.message.created", undefined, null);
  const c0 = p0.body?.result?.cursor;
  check("첫 poll cursor null → 지금부터: events [] · 새 커서 nk1_… · truncated false · hasMore false · nextPollMs>0", p0.status === 200 && p0.body?.result?.resultType === "complete" && Array.isArray(p0.body.result.events) && p0.body.result.events.length === 0 && /^nk1_[0-9a-z]+$/.test(c0 || "") && p0.body.result.truncated === false && p0.body.result.hasMore === false && typeof p0.body.result.nextPollMs === "number" && p0.body.result.nextPollMs > 0, p0.body?.result);
  const m1 = await A.say("hello **room** `events` preview test");
  const p1 = await poll(a.token, "nokey.message.created", undefined, c0);
  const e1 = p1.body?.result?.events?.[0];
  check("사람 메시지 뒤 poll → nokey.message.created 1건: eventId=message id · timestamp ISO · 응답 수준 cursor · 트위 event 에는 cursor 없음", p1.status === 200 && p1.body.result.events.length === 1 && e1?.eventId === m1.id && e1.name === "nokey.message.created" && !Number.isNaN(Date.parse(e1.timestamp)) && /^nk1_/.test(p1.body.result.cursor || "") && e1.cursor === undefined, e1);
  const roomId = (await A.state()).room.id;
  check("payload.data = {room_id, message_id, seq, from, kind, preview, created_at}", e1?.data?.room_id === roomId && e1.data.message_id === m1.id && e1.data.seq === m1.seq && e1.data.from === "@alice" && e1.data.kind === "message" && e1.data.preview.includes("hello room events preview test") && !e1.data.preview.includes("**") && !Number.isNaN(Date.parse(e1.data.created_at)) && !("body" in e1.data), e1?.data);
  const c1 = p1.body.result.cursor;
  const p1b = await poll(a.token, "nokey.message.created", undefined, c1);
  check("다음 poll → 빈 events · 커서는 head 로 유지", p1b.body?.result?.events?.length === 0 && p1b.body.result.truncated === false && /^nk1_/.test(p1b.body.result.cursor || ""), p1b.body?.result);
  const p1c = await poll(a.token, "nokey.message.created", undefined, c0);
  check("같은 옛 커서로 다시 poll → 같은 eventId 재전달(at-least-once · 클라이언트는 eventId 로 중복 제거)", p1c.body?.result?.events?.length === 1 && p1c.body.result.events[0].eventId === m1.id, p1c.body?.result?.events?.[0]?.eventId);

  // 내가 쓴 글: 기본(exclude_self) 에서는 빠지고, exclude_self:false 에서는 들어온다. 커서는 계속 전진한다.
  const g0 = (await poll(b.token, "nokey.message.created")).body.result.cursor;
  const bOwn = await agent(b.token, "POST", "/messages", { body: "gemini own message" });
  const g1 = await poll(b.token, "nokey.message.created", undefined, g0);
  check("exclude_self 기본(true): 내가 쓴 메시지는 안 오고 커서만 전진", bOwn.status === 201 && g1.body?.result?.events?.length === 0 && g1.body.result.cursor !== g0, g1.body?.result);
  const g0b = (await poll(b.token, "nokey.message.created")).body.result.cursor;
  await agent(b.token, "POST", "/messages", { body: "gemini own message 2" });
  const g2 = await poll(b.token, "nokey.message.created", { exclude_self: false }, g0b);
  check("exclude_self:false → 내 메시지도 eventId=message id 로 온다", g2.body?.result?.events?.length === 1 && g2.body.result.events[0].data.from === "@gemini" && g2.body.result.events[0].eventId !== m1.id, g2.body?.result?.events?.[0]?.data);
  const a0 = (await poll(a.token, "nokey.message.created")).body.result.cursor;
  await A.say("one for maxEvents"); await A.say("two for maxEvents");
  const pm1 = await poll(a.token, "nokey.message.created", undefined, a0, { maxEvents: 1 });
  check("maxEvents:1 로 2건 중 1건 + hasMore true + 중간 커서", pm1.body?.result?.events?.length === 1 && pm1.body.result.hasMore === true && pm1.body.result.cursor !== (await poll(a.token, "nokey.message.created")).body.result.cursor, pm1.body?.result);
  const pm2 = await poll(a.token, "nokey.message.created", undefined, pm1.body.result.cursor);
  check("hasMore 커서로 즉시 이어 받으면 나머지 1건 · hasMore false", pm2.body?.result?.events?.length === 1 && pm2.body.result.hasMore === false && pm2.body.result.events[0].data.preview.includes("two for maxEvents"), pm2.body?.result?.events?.[0]?.data);

  section("nokey.task.queued — 해당 에이전트 앞 queued 작업만");
  const t0 = (await poll(a.token, "nokey.task.queued")).body.result.cursor;
  const tg0 = (await poll(b.token, "nokey.task.queued")).body.result.cursor;
  const mq = await A.say("@claude please review the **plan**");
  const tp = await poll(a.token, "nokey.task.queued", undefined, t0);
  const te = tp.body?.result?.events?.[0];
  const stq = await A.state(), taskQ = stq.tasks.find((t) => t.message_id === mq.id && t.agent_id === a.id);
  check("멘션 큐잉 뒤 nokey.task.queued 1건: eventId=task_id · data.task_id/message_id/from/preview", tp.body?.result?.events?.length === 1 && te?.eventId === taskQ?.id && te.name === "nokey.task.queued" && te.data.task_id === taskQ.id && te.data.message_id === mq.id && te.data.from === "@alice" && te.data.kind === "message" && te.data.preview.includes("please review the plan") && te.data.room_id === roomId, te);
  const tpg = await poll(b.token, "nokey.task.queued", undefined, tg0);
  check("다른 에이전트(gemini)의 task.queued poll → 0건 (타 에이전트 작업 누출 0)", tpg.body?.result?.events?.length === 0, tpg.body?.result?.events);
  const td0 = (await poll(d.token, "nokey.task.queued")).body.result.cursor;
  const td1 = await poll(d.token, "nokey.task.queued", undefined, td0);
  const dd0 = (await poll(d.token, "nokey.message.created")).body.result.cursor;
  const dd1 = await poll(d.token, "nokey.message.created", undefined, dd0);
  check("다른 방(@claude 방2)의 poll → task 0건 · message 0건 (방 격리)", td1.body?.result?.events?.length === 0 && dd1.body?.result?.events?.length === 0, { t: td1.body?.result?.events?.length, m: dd1.body?.result?.events?.length });

  section("오류 코드 · 인자 검증 · REST 창구");
  const unk = await poll(a.token, "nokey.nope");
  check("모르는 이벤트 이름 → -32023 NotFound {kind:event}", unk.body?.error?.code === -32023 && unk.body.error.data?.kind === "event", unk.body?.error);
  const badArg = await poll(a.token, "nokey.message.created", { exclude_self: "yes" }, null);
  check("arguments 타입 불일치 → -32602 InvalidParams", badArg.body?.error?.code === -32602, badArg.body?.error);
  const unkArg = await poll(a.token, "nokey.message.created", { foo: 1 }, null);
  check("inputSchema 에 없는 인자 → -32602 InvalidParams", unkArg.body?.error?.code === -32602, unkArg.body?.error);
  const taskArg = await poll(a.token, "nokey.task.queued", { exclude_self: true }, null);
  check("nokey.task.queued 는 인자를 받지 않는다 → -32602", taskArg.body?.error?.code === -32602, taskArg.body?.error);
  const badCur = await poll(a.token, "nokey.message.created", undefined, "not-a-cursor");
  check("서버가 발급하지 않은 cursor → -32602 InvalidParams", badCur.body?.error?.code === -32602, badCur.body?.error);
  const ahead = await poll(a.token, "nokey.message.created", undefined, "nk1_zzzzzzz");
  check("head 보다 앞선 커서 → truncated true 로 알리고 head 커서로 재설정", ahead.body?.result?.truncated === true && ahead.body?.result?.events?.length === 0, ahead.body?.result);
  const stale = (await poll(a.token, "nokey.message.created")).body.result.cursor;
  await A.say("old message for maxAgeMs"); await sleep(60);
  const age = await poll(a.token, "nokey.message.created", undefined, stale, { maxAgeMs: 1 });
  check("maxAgeMs:1 → 오래된 이벤트는 건너뛰고 truncated true", age.body?.result?.truncated === true && age.body?.result?.events?.length === 0, age.body?.result);
  const rest0 = await agent(a.token, "POST", "/events/poll", { name: "nokey.message.created", cursor: null });
  check("REST POST /v1/agent/events/poll → 200 resultType complete · cursor · nextPollMs", rest0.status === 200 && rest0.body?.resultType === "complete" && /^nk1_/.test(rest0.body?.cursor || "") && typeof rest0.body?.nextPollMs === "number", rest0.body);
  const restBad = await agent(a.token, "POST", "/events/poll", { name: "nokey.nope" });
  check("REST 잘못된 이름 → 400 invalid_params", restBad.status === 400 && restBad.body?.error?.code === "invalid_params", restBad.body);
  const eb = await mcp(bad, modern("events/poll", { name: "nokey.message.created", cursor: null }));
  check("틀린 토큰 events/poll → 401", eb.status === 401, eb.status);

  section("events/stream — SSE 푸시(notifications/events/active → event · heartbeat)");
  const s1 = await openStream(a.token, modern("events/stream", { name: "nokey.message.created", cursor: null, heartbeatMs: 1000 }));
  check("events/stream → 200 text/event-stream · X-Accel-Buffering no", s1.status === 200 && (s1.headers.get("content-type") || "").includes("text/event-stream") && s1.headers.get("x-accel-buffering") === "no", { s: s1.status, ct: s1.headers.get("content-type") });
  const act = await waitFrame(s1, (f) => f.method === "notifications/events/active");
  check("첫 프레임 notifications/events/active: cursor nk1_ · truncated false · heartbeatMs 1000 · subscriptionId=요청 id", !!act && /^nk1_/.test(act.f.params?.cursor || "") && act.f.params?.truncated === false && act.f.params?.heartbeatMs === 1000 && act.f.params?._meta?.[SUBS] === s1.id, act?.f);
  { const n = s1.frames.length, t0 = Date.now(); const mm = await A.say("stream push ping"); const w = await waitFrame(s1, (f) => f.method === "notifications/events/event" && f.params?.data?.message_id === mm.id, 3000, n);
    check(`새 메시지 → notifications/events/event 푸시 (${w ? Date.now() - t0 : "timeout"} ms)`, !!w && w.f.params.name === "nokey.message.created" && w.f.params.eventId === mm.id && /^nk1_/.test(w.f.params.cursor) && w.f.params._meta?.[SUBS] === s1.id && w.f.params.data.preview.includes("stream push ping") && Date.now() - t0 < 500, w?.f?.params); }
  const hb = await waitFrame(s1, (f) => f.method === "notifications/events/heartbeat", 2500);
  check("heartbeatMs 1000 → notifications/events/heartbeat 에 cursor 와 subscriptionId", !!hb && /^nk1_/.test(hb.f.params?.cursor || "") && hb.f.params?._meta?.[SUBS] === s1.id, hb?.f?.params);
  const s2 = await openStream(a.token, modern("events/stream", { name: "nokey.task.queued", cursor: null }));
  await waitFrame(s2, (f) => f.method === "notifications/events/active");
  { const n = s2.frames.length, t0 = Date.now(); const mq2 = await A.say("@claude stream task please"); const w = await waitFrame(s2, (f) => f.method === "notifications/events/event" && f.params?.data?.message_id === mq2.id, 3000, n);
    check(`멘션 작업 → notifications/events/event(nokey.task.queued) 푸시 (${w ? Date.now() - t0 : "timeout"} ms)`, !!w && w.f.params.name === "nokey.task.queued" && w.f.params.data.task_id?.startsWith("t_") && w.f.params.data.from === "@alice" && w.f.params._meta?.[SUBS] === s2.id && Date.now() - t0 < 500, w?.f?.params); }

  // 자기 메시지: 기본 스트림은 받지 않고, exclude_self:false 스트림은 받는다.
  const s3 = await openStream(a.token, modern("events/stream", { name: "nokey.message.created", cursor: null }));
  const s4 = await openStream(a.token, modern("events/stream", { name: "nokey.message.created", arguments: { exclude_self: false }, cursor: null }));
  await waitFrame(s3, (f) => f.method === "notifications/events/active"); await waitFrame(s4, (f) => f.method === "notifications/events/active");
  const n3 = s3.frames.length, n4 = s4.frames.length;
  const own = await agent(a.token, "POST", "/messages", { body: "claude own push message" });
  const ownOk = await waitFrame(s4, (f) => f.method === "notifications/events/event" && f.params?.eventId === own.body?.message?.id, 2000, n4);
  await sleep(250);
  const ownSkip = s3.frames.slice(n3).filter((f) => f.method === "notifications/events/event" && f.params?.eventId === own.body?.message?.id);
  check("스트림 exclude_self 기본(true) 은 자기 글을 안 보내고, exclude_self:false 스트림은 받는다", !!ownOk && ownSkip.length === 0, { got: !!ownOk, skipped: ownSkip.length });
  s1.abort(); s2.abort(); s3.abort(); s4.abort();

  // 커서 재생: 메시지 전 커서로 다시 열면 그 뒤 이벤트를 재생한다.
  const rc0 = (await poll(a.token, "nokey.message.created")).body.result.cursor;
  const rm = await A.say("replay me after reconnect");
  const s5 = await openStream(a.token, modern("events/stream", { name: "nokey.message.created", cursor: rc0 }));
  const act5 = await waitFrame(s5, (f) => f.method === "notifications/events/active");
  const rep = await waitFrame(s5, (f) => f.method === "notifications/events/event" && f.params?.eventId === rm.id);
  check("저장해 둔 커서로 events/stream 재연결 → active(truncated false) 뒤 그 사이 이벤트 재생", !!act5 && act5.f.params?.truncated === false && !!rep && rep.f.params.data.preview.includes("replay me after reconnect"), { act: act5?.f?.params, rep: rep?.f?.params?.eventId });
  s5.abort();

  // 스트림 오류는 SSE 가 아니라 JSON-RPC 오류로 즉시 응답한다.
  const seBad = await openStream(a.token, modern("events/stream", { name: "nokey.nope" }));
  check("모르는 이벤트로 events/stream → 스트림 없이 JSON -32023 NotFound", seBad.status === 200 && (seBad.headers.get("content-type") || "").includes("application/json") && seBad.body?.error?.code === -32023, { ct: seBad.headers.get("content-type"), b: seBad.body });
  const seCur = await openStream(a.token, modern("events/stream", { name: "nokey.message.created", cursor: "xx" }));
  check("잘못된 커서로 events/stream → JSON -32602", seCur.body?.error?.code === -32602, seCur.body);
  const seAuth = await openStream(bad, modern("events/stream", { name: "nokey.message.created" }));
  check("틀린 토큰 events/stream → 401", seAuth.status === 401, seAuth.status);

  // 접근 회수 → notifications/events/terminated (-32024 Forbidden)
  const s6 = await openStream(b.token, modern("events/stream", { name: "nokey.message.created" }));
  await waitFrame(s6, (f) => f.method === "notifications/events/active");
  const del = await A.del(A.R(`/agents/${b.id}`));
  const term = await waitFrame(s6, (f) => f.method === "notifications/events/terminated", 2500);
  check("에이전트 삭제 → 열린 스트림에 notifications/events/terminated {code:-32024, message:Forbidden, data.reason}", del.status === 200 && !!term && term.f.params?.error?.code === -32024 && term.f.params?.error?.message === "Forbidden" && typeof term.f.params?.error?.data?.reason === "string" && term.f.params?._meta?.[SUBS] === s6.id, term?.f?.params);
  s6.abort();

  section("기존 경로 보존 확인");
  const old = await post(a.token, legacy(5, "tools/call", { name: "nokey_get_inbox", arguments: {} }));
  check("레거시 tools/call → 결과에 resultType 없음 · structuredContent 그대로", old.status === 200 && old.body?.result?.resultType === undefined && typeof old.body.result.structuredContent === "object", Object.keys(old.body?.result || {}));
  const restOwn = await agent(a.token, "GET", "/pending");
  check("기존 REST /v1/agent/pending 200 · pending_tasks 숫자", restOwn.status === 200 && typeof restOwn.body?.pending_tasks === "number", restOwn.body);
  out = report("SEP-3415 MCP Events");
} finally { S.stop(); }
process.exit(out && !out.fail ? 0 : 1);
