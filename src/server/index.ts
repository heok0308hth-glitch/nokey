import catalog from "./catalog.json";
import conformance from "./conformance.json";
import { mcpOne } from "./mcp";
import { K_CLIENT, MODERN_VERSION, MODERN_METHODS, isModern, nameError, versionError } from "./events";
import { openapi } from "./openapi";
import { freeOn, caps, dayOf, FREE } from "./free";
import { canStoreKeys } from "./model";
import { GUIDE } from "./guide";
import { err, json as parse, ok, periodOf, rand, ROOM_RE, sha, str, TOKEN_RE, type Env, type Res } from "./util";
export { Room } from "./room";
export { User, Gate } from "./user";

const VERSION = "2.0.0";
type Me = { uid: string; name: string; email: string; picture: string; provider: string; session: string };

const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "Authorization, Content-Type, Idempotency-Key, X-Nokey-Name, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Mcp-Method, Mcp-Name", "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "Access-Control-Expose-Headers": "Retry-After, Idempotent-Replayed, Mcp-Session-Id, RateLimit-Limit, RateLimit-Remaining, RateLimit-Reset", "Access-Control-Max-Age": "86400" };
const base = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };
const send = (r: Res, extra: Record<string, string> = {}) => new Response(JSON.stringify(r.body), { status: r.status, headers: { "Content-Type": "application/json; charset=utf-8", ...base, ...r.headers, ...extra } });

function cookie(req: Request, name: string): string { return (req.headers.get("Cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1] || ""; }
function setCookie(req: Request, name: string, value: string, age: number): string { return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${new URL(req.url).protocol === "https:" ? "; Secure" : ""}`; }
const userStub = (env: Env, uid: string) => env.USER.get(env.USER.idFromName(uid));
const roomStub = (env: Env, rid: string) => env.ROOM.get(env.ROOM.idFromName(rid));

async function whoami(req: Request, env: Env): Promise<Me | null> {
  const [uid, secret] = cookie(req, "nk").split("."); if (!/^[gu]_[a-f0-9]{16,40}$/.test(uid || "") || !/^[a-f0-9]{64}$/.test(secret || "")) return null;
  return await userStub(env, uid).verify(secret);
}
async function gate(req: Request, env: Env, what: string, max: number, ms: number): Promise<Res | null> {
  const ip = req.headers.get("CF-Connecting-IP") || "local"; if (env.DEV_LOCAL === "1" && !req.headers.get("x-test-ip")) return null;
  const wait = await env.GATE.get(env.GATE.idFromName(what + ":" + (env.DEV_LOCAL === "1" ? req.headers.get("x-test-ip") : ip))).pass(max, ms);
  return wait ? { ...err(429, "rate_limited", `Too many attempts. Try again in ${wait}s`), headers: { "Retry-After": String(wait) } } : null;
}
async function body(req: Request, max: number): Promise<{ v?: any; no?: Res }> {
  if (req.method === "GET" || req.method === "HEAD") return { v: {} };
  if (Number(req.headers.get("Content-Length") || 0) > max) return { no: err(413, "too_large", "Request is too large") };
  const t = await req.text(); if (t.length > max) return { no: err(413, "too_large", "Request is too large") };
  if (!t.trim()) return { v: {} };
  const v = parse(t, undefined); return v === undefined || v === null || typeof v !== "object" ? { no: err(400, "invalid_json", "Body must be JSON") } : { v };
}
// 이름은 주소(?name=)나 머리글(X-Nokey-Name)로 댄다. 머리글에는 한글을 %로 바꿔 넣는다.
const named = (req: Request, url: URL) => { const v = url.searchParams.get("name") || req.headers.get("X-Nokey-Name") || ""; try { return str(decodeURIComponent(v), 40); } catch { return str(v, 40); } };
// 손님은 계정을 얼마든지 새로 만들 수 있어 기본 AI의 하루 몫은 네트워크마다 센다. 주소는 남기지 않고 달마다 바뀌는 지문만 쓴다.
const net = async (req: Request) => (await sha([dayOf().slice(0, 7), req.headers.get("x-test-ip") || req.headers.get("CF-Connecting-IP") || "local", "free"].join("|"))).slice(0, 24);
const sameOrigin = (req: Request) => req.headers.get("Origin") === new URL(req.url).origin;
const bearer = (req: Request) => (req.headers.get("Authorization") || "").match(/^Bearer\s+(\S+)$/i)?.[1] || "";

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const t0 = Date.now(), rid = rand(6), url = new URL(req.url), path = url.pathname.split("/").filter(Boolean);
    let res: Response;
    try { res = await route(req, env, url, path); }
    catch (e: any) { console.error(JSON.stringify({ level: "error", request_id: rid, route: shape(path), message: String(e?.message || e), stack: String(e?.stack || "").slice(0, 800) })); res = send(err(500, "internal", "Something went wrong on our side", { request_id: rid }), cors); }
    // 주소에 토큰이 들어갈 수 있어 경로는 모양만 남긴다.
    if (path[0] === "v1" || path[0] === "mcp" || path[0] === "auth") console.log(JSON.stringify({ level: "info", request_id: rid, method: req.method, route: shape(path), status: res.status, ms: Date.now() - t0 }));
    return res;
  },
};
const shape = (p: string[]) => "/" + p.map((x) => (/^(nk[airw]_|[a-z]_[a-f0-9]{12,}|r[a-z0-9]{16}$)/.test(x) || x.length > 24 ? "*" : x)).join("/");

async function route(req: Request, env: Env, url: URL, p: string[]): Promise<Response> {
  const origin = url.origin, m = req.method;
  if (m === "OPTIONS" && ["v1", "mcp", "openapi.json"].includes(p[0])) return new Response(null, { status: 204, headers: cors });
  if (p[0] === "openapi.json" && m === "GET") return send(ok(openapi(origin, url.searchParams.get("scope") === "all" ? "all" : "agent")), cors);
  if (p[0] === "mcp") return mcp(req, env, origin, p);
  if (p[0] === "auth" && p[1] === "google") return google(req, env, url, p[2]);
  if (p[0] !== "v1") return env.ASSETS.fetch(req);
  const s = p.slice(1);

  if (m === "GET" && s.length === 1) {
    if (s[0] === "health") return send(ok({ ok: true, service: "nokey", version: VERSION, supports: ["rest", "openapi-3.1", "mcp-streamable-http", "mcp-sse-notifications", "mcp-long-poll", "mcp-events-sep-3415", "mcp-events-webhook", "webhook-signed", "websocket"] }), cors);
    if (s[0] === "config") return send(ok({ google: !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET), free: freeOn(env) ? FREE.map((f) => ({ id: f.id, name: f.name, provider: f.provider })) : [], api_keys: canStoreKeys(env), contact: env.CONTACT_EMAIL || "", operator: env.OPERATOR_NAME || "" }), cors);
    if (s[0] === "catalog") return send(ok({ uac: "assistant/v1", assistants: catalog, conformance }), { ...cors, "Cache-Control": "public, max-age=300" });
  }

  if (s[0] === "guide" && m === "GET") return new Response(GUIDE(origin), { headers: { "Content-Type": "text/plain; charset=utf-8", ...base, ...cors } });
  if (s[0] === "shared" && s[1] && m === "GET") { const hit = s[1].match(TOKEN_RE); if (!hit || hit[1] !== "nkw") return send(err(404, "not_found", "This page does not exist or is no longer shared")); return send(await roomStub(env, hit[2]).peekShare(s[1])); }

  // 어시스턴트 창구: 쿠키를 보지 않는다. 방은 토큰에서만 정해진다.
  if (s[0] === "agent" || s[0] === "chat") {
    const proto = (req.headers.get("Sec-WebSocket-Protocol") || "").split(",").map((x) => x.trim()).find((x) => x.startsWith("bearer."))?.slice(7);
    const tok = bearer(req) || proto || "", hit = tok.match(TOKEN_RE); if (!hit || !["nka", "nkr"].includes(hit[1])) return send(err(401, "invalid_token", "Send Authorization: Bearer followed by the room key (nkr_…) or connection token (nka_…)"), cors);
    const room = roomStub(env, hit[2]);
    if (s[1] === "ws" && req.headers.get("Upgrade") === "websocket") { const h = new Headers(req.headers); h.delete("x-nokey-uid"); h.set("x-nokey-token", tok); h.set("x-nokey-as", encodeURIComponent(named(req, url))); return room.fetch(new Request(req.url, { headers: h })); }
    const b = await body(req, 300_000); if (b.no) return send(b.no, cors);
    return send(await room.api({ auth: { token: tok, as: named(req, url) || str(b.v.name, 40) }, method: m, path: s[0] === "chat" ? ["chat"] : s.slice(1), query: Object.fromEntries(url.searchParams), body: b.v, idem: req.headers.get("Idempotency-Key") || undefined, origin }), cors);
  }

  // 사람 창구: 쿠키 세션. 상태를 바꾸는 요청은 같은 사이트에서 온 것만 받는다.
  // 브라우저 도우미는 '전달했음'과 '답 올리기' 두 가지만 할 수 있다. SameSite 쿠키라서, 사용자가 이 주소를 허용한 확장이 아니면 쿠키 자체가 오지 않는다.
  const helper = /^(chrome|moz)-extension:\/\//.test(req.headers.get("Origin") || "") && s[0] === "rooms" && s[2] === "tasks" && ["carry", "answer"].includes(s[4]);
  if (m !== "GET" && !sameOrigin(req) && !helper) return send(err(403, "bad_origin", "Requests must come from this site"));
  const me = await whoami(req, env);
  const guest = async (name: string): Promise<{ me?: Me; cookie?: string; no?: Res }> => {
    const g = await gate(req, env, "guest", 30, 36e5); if (g) return { no: g };
    const uid = "g_" + rand(12), v = await userStub(env, uid).open({ uid, name, provider: "guest" }, req.headers.get("User-Agent") || "");
    return { me: { uid, name: str(name, 40) || "Guest", email: "", picture: "", provider: "guest", session: "" }, cookie: setCookie(req, "nk", v, 60 * 86400) };
  };

  if (s[0] === "session") {
    const b = await body(req, 2000); if (b.no) return send(b.no);
    if (m === "POST") { if (me) return send(ok({ me })); const g = await guest(b.v.name); return g.no ? send(g.no) : send(ok({ me: g.me }, 201), { "Set-Cookie": g.cookie! }); }
    if (m === "DELETE") { if (me) await userStub(env, me.uid).closeSession(me.session); return send(ok({ signed_out: true }), { "Set-Cookie": setCookie(req, "nk", "", 0) }); }
  }
  if (s[0] === "me") {
    // PR-4: Pro 출시 알림 신청(대기 명단). 결제·가격 청구·자동 승급 없음. 로그인한 사람(Google·손님 공통)만.
    if (m === "POST" && s[1] === "pro-interest" && !s[2]) {
      if (!me) return send({ status: 401, body: { ok: false, error: "auth_required" } });
      const b = await body(req, 4000); if (b.no) return send(b.no);
      const r = await userStub(env, me.uid).proInterest(b.v.note);
      return send(ok(r.already ? { ok: true, registered: true, already: true, created_at: r.created_at } : { ok: true, registered: true, created_at: r.created_at }));
    }
    // PR-3: 이번 달(UTC YYYY-MM) 인계 수·요금제·소프트 한도. 로그인한 사람(Google·손님 공통)만.
    if (m === "GET" && s[1] === "usage" && !s[2]) {
      if (!me) return send({ status: 401, body: { ok: false, error: "auth_required" } });
      const u = userStub(env, me.uid), x: any = await u.usage(periodOf()), c = caps(env), guest = me.provider === "guest"; if (!freeOn(env)) return send(ok(x));
      const t = await env.GATE.get(env.GATE.idFromName("free")).today(dayOf(), guest ? "n:" + (await net(req)) : me.uid), max = x.plan === "pro" ? c.all : guest ? c.guest : c.user;
      return send(ok({ ...x, free: { used: Math.min(1, Math.max(t.mine / max, t.all / c.all)), resets_at: new Date(Date.parse(dayOf()) + 864e5).toISOString() } }));
    }
    if (!me) return send(ok({ me: null }));
    const u = userStub(env, me.uid);
    if (m === "GET" && !s[1]) return send(ok({ me, ...(await u.me()) }));
    if (m === "PATCH" && !s[1]) { const b = await body(req, 2000); if (b.no) return send(b.no); await u.rename(b.v.name); return send(ok({ ok: true })); }
    if (m === "DELETE" && s[1] === "sessions" && s[2]) { if (s[2] === "others") await u.closeOthers(me.session); else await u.closeSession(s[2]); return send(ok({ ok: true })); }
    if (m === "DELETE" && !s[1]) { for (const r of (await u.me()).rooms) await roomStub(env, r.id).dropMember(me.uid); await u.wipe(); return send(ok({ deleted: true }), { "Set-Cookie": setCookie(req, "nk", "", 0) }); }
  }
  if (s[0] === "invites" && s[1]) {
    const hit = s[1].match(TOKEN_RE); if (!hit || hit[1] !== "nki") return send(err(404, "invite_not_found", "This invite does not exist or was cancelled"));
    const g = await gate(req, env, "invite", 60, 6e5); if (g) return send(g); const room = roomStub(env, hit[2]);
    if (m === "GET") return send(await room.peekInvite(s[1]));
    if (m === "POST") {
      const b = await body(req, 2000); if (b.no) return send(b.no); const seen = await room.peekInvite(s[1]); if (seen.status !== 200 && !me) return send(seen);
      const x = me ? { me, cookie: undefined } : await guest(b.v.name); if ("no" in x && x.no) return send(x.no as Res);
      const r: Res = await room.acceptInvite(s[1], x.me!.uid, b.v.name || x.me!.name); if (r.status === 200) await userStub(env, x.me!.uid).addRoom(hit[2], r.body.room.title, r.body.role);
      return send(r, x.cookie ? { "Set-Cookie": x.cookie } : {});
    }
  }
  if (s[0] === "rooms") {
    if (!s[1] && m === "POST") {
      const b = await body(req, 8000); if (b.no) return send(b.no); const g = await gate(req, env, "room", 40, 36e5); if (g) return send(g);
      const x = me ? { me, cookie: undefined } : await guest(b.v.name || (b.v.lang === "ko" ? "나" : "Me")); if ("no" in x && x.no) return send(x.no as Res); const u = userStub(env, x.me!.uid);
      if ((await u.count()) >= 50 && !(await u.isPro())) return send(err(409, "too_many_rooms", "You can own up to 50 rooms"));
      const id = "r" + rand(8), title = str(b.v.title, 80) || str(b.v.goal, 40) || (b.v.lang === "ko" ? "새 방" : "New room"); const r: Res = await roomStub(env, id).init({ id, uid: x.me!.uid, name: x.me!.name, title, goal: str(b.v.goal, 1000), lang: b.v.lang, net: await net(req) });
      await u.addRoom(id, title, "owner"); return send(r, x.cookie ? { "Set-Cookie": x.cookie } : {});
    }
    if (s[1]) {
      if (!me) return send(err(401, "signed_out", "Sign in or continue as a guest")); if (!ROOM_RE.test(s[1])) return send(err(404, "not_found", "Not found"));
      const room = roomStub(env, s[1]);
      if (s[2] === "ws") {
        if (req.headers.get("Upgrade") !== "websocket") return send(err(426, "upgrade_required", "WebSocket only")); if (!sameOrigin(req)) return send(err(403, "bad_origin", "Requests must come from this site"));
        const h = new Headers(req.headers); h.delete("x-nokey-token"); h.set("x-nokey-uid", me.uid); return room.fetch(new Request(req.url, { headers: h }));
      }
      const b = await body(req, s[2] === "import" ? 8_000_000 : 300_000); if (b.no) return send(b.no);
      const r: Res = await room.api({ auth: { uid: me.uid }, method: m, path: s.slice(2), query: Object.fromEntries(url.searchParams), body: b.v, idem: req.headers.get("Idempotency-Key") || undefined, origin });
      if (m === "GET" && !s[2]) { if (r.status === 200) await userStub(env, me.uid).addRoom(s[1], r.body.room.title, r.body.me.role); else if (r.status === 404) await userStub(env, me.uid).forgetRoom(s[1]); }
      return send(r, s[2] === "export" ? { "Content-Disposition": 'attachment; filename="nokey-room.json"' } : {});
    }
  }
  return send(err(404, "not_found", "Not found"));
}

// ───────── MCP: 주소 한 줄(/mcp/<토큰>) 또는 Authorization 헤더
async function mcp(req: Request, env: Env, origin: string, p: string[]): Promise<Response> {
  const tok0 = p[1] || bearer(req), hit0 = tok0.match(TOKEN_RE);
  // GET + Accept: text/event-stream → 새 메시지·작업을 JSON-RPC 알림으로 미는 SSE 스트림(MCP Streamable HTTP 선택 기능).
  if (req.method === "GET") {
    if (!(req.headers.get("Accept") || "").toLowerCase().includes("text/event-stream")) return send(err(405, "method_not_allowed", "POST JSON-RPC to this address, or GET it with Accept: text/event-stream for notifications"), { ...cors, Allow: "POST, GET" });
    if (!hit0 || !["nka", "nkr"].includes(hit0[1])) return send(err(401, "invalid_token", "Use the full connection address from the room, or send Authorization: Bearer nka_…"), cors);
    const h = new Headers(req.headers); h.delete("x-nokey-uid"); h.set("x-nokey-token", tok0); h.set("x-nokey-as", encodeURIComponent(mcpName(req, p)));
    return roomStub(env, hit0[2]).fetch(new Request(req.url, { method: "GET", headers: h }));
  }
  if (req.method !== "POST") return send(err(405, "method_not_allowed", "This MCP server answers POST with JSON; GET with Accept: text/event-stream opens the notification stream"), { ...cors, Allow: "POST, GET" });
  const tok = tok0, hit = hit0; if (!hit || !["nka", "nkr"].includes(hit[1])) return send(err(401, "invalid_token", "Use the full connection address from the room, or send Authorization: Bearer nka_…"), cors);
  const v = req.headers.get("Mcp-Protocol-Version"); if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) return send(err(400, "bad_version", "Unsupported MCP-Protocol-Version"), cors);
  const t = await req.text(); if (t.length > 300_000) return send(err(413, "too_large", "Request is too large"), cors);
  const r = parse(t, undefined); if (r === undefined) return send({ status: 400, body: { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } } }, cors);
  let as = hit[1] === "nkr" ? mcpName(req, p) : "", session = "";
  // 이름을 따로 대지 않은 AI는 연결할 때 밝힌 앱 이름을 쓴다. 상태가 없는 서버라 이름을 세션 번호에 담아 돌려준다.
  if (hit[1] === "nkr" && !as) { const one = Array.isArray(r) ? r.find((x: any) => x?.method === "initialize") || r[0] : r, c = one?.params?.clientInfo || one?.params?._meta?.[K_CLIENT]; as = str(c?.title || c?.name || "assistant", 40); session = "nks_" + hexOf(as); }
  const room = roomStub(env, hit[2]), call = (c: any) => room.api({ auth: { token: tok, as }, query: {}, body: {}, ...c, idem: c.body?.idempotency_key, origin });
  // SEP-3415: events/stream 은 방 DO가 SSE 응답 스트림을 직접 연다(메모리의 실시간 이벤트 허브와 이어져야 하므로).
  if (!Array.isArray(r) && r && typeof r === "object" && r.method === "events/stream") {
    const pre = modernPre(r, req.headers); if (pre) return pre;
    const h = new Headers(req.headers); h.delete("x-nokey-uid"); h.set("x-nokey-token", tok); h.set("x-nokey-events", "1"); h.set("x-nokey-as", encodeURIComponent(as));
    return room.fetch(new Request(req.url, { method: "POST", headers: h, body: t }));
  }
  const list = Array.isArray(r) ? r.slice(0, 20) : [r], outs: any[] = []; let status = 200;
  if (!Array.isArray(r)) { const pre = modernPre(r, req.headers); if (pre) return pre; }
  const hdrs = { version: req.headers.get("Mcp-Protocol-Version"), method: req.headers.get("Mcp-Method"), name: req.headers.get("Mcp-Name") };
  for (const one of list) { const x = await mcpOne(one, call, hdrs); if (x.out) outs.push(x.out); if (x.status) status = x.status; }
  if (!outs.length) return new Response(null, { status: 202, headers: cors });
  return send({ status: Array.isArray(r) ? 200 : status, body: Array.isArray(r) ? outs : outs[0] }, session ? { ...cors, "Mcp-Session-Id": session } : cors);
}
const hexOf = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, "0")).join("");
function mcpName(req: Request, p: string[]): string {
  const u = named(req, new URL(req.url)); if (u) return u; if (p[2]) try { return str(decodeURIComponent(p[2]), 40); } catch { return ""; }
  const h = (req.headers.get("Mcp-Session-Id") || "").match(/^nks_((?:[0-9a-f]{2}){1,160})$/); return h ? str(new TextDecoder().decode(Uint8Array.from(h[1].match(/../g)!, (x) => parseInt(x, 16))), 40) : "";
}

// 2026-07-28 현대 요청(요청별 _meta): Streamable HTTP 헤더-본문 검증(-32020/-32022, 미지원 메서드 404).
// 레거시 요청(initialize 계열)에는 아무것도 하지 않는다.
function modernPre(one: any, hdrs: Headers): Response | null {
  if (!one || typeof one !== "object" || one.jsonrpc !== "2.0" || typeof one.method !== "string") return null;
  const hv = hdrs.get("Mcp-Protocol-Version");
  if (!isModern(one) && hv !== MODERN_VERSION) return null;
  if (one.id === undefined) return null;
  const ve = versionError(one, hv, hdrs.get("Mcp-Method"));
  if (ve) return send({ status: 400, body: { jsonrpc: "2.0", id: one.id ?? null, error: ve } }, cors);
  if (!MODERN_METHODS.includes(one.method)) return send({ status: 404, body: { jsonrpc: "2.0", id: one.id, error: { code: -32601, message: "Method not found" } } }, cors);
  const ne = nameError(one, hdrs.get("Mcp-Name"));
  if (ne) return send({ status: 400, body: { jsonrpc: "2.0", id: one.id, error: ne } }, cors);
  return null;
}

// ───────── Google 로그인 (OIDC + PKCE). 키가 설정된 서버에서만 켜진다.
async function google(req: Request, env: Env, url: URL, step?: string): Promise<Response> {
  const go = (to: string, cookies: string[] = []) => { const h = new Headers({ Location: to, ...base }); for (const c of cookies) h.append("Set-Cookie", c); return new Response(null, { status: 302, headers: h }); };
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return go("/?login=off");
  const cb = url.origin + "/auth/google/callback", b64u = (u: Uint8Array) => btoa(String.fromCharCode(...u)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (!step) {
    const state = rand(16), verifier = rand(32), nonce = rand(16), want = url.searchParams.get("back") || "/", back = /^\/(?![\/\\])[\w\-\/]*$/.test(want) ? want : "/";
    const challenge = b64u(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const q = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: cb, response_type: "code", scope: "openid email profile", state, nonce, code_challenge: challenge, code_challenge_method: "S256", prompt: "select_account" });
    return go((env.GOOGLE_AUTH_URL || "https://accounts.google.com/o/oauth2/v2/auth") + "?" + q, [setCookie(req, "nk_oauth", [state, verifier, nonce, encodeURIComponent(back)].join("."), 600)]);
  }
  const [state, verifier, nonce, back] = cookie(req, "nk_oauth").split("."), clear = setCookie(req, "nk_oauth", "", 0), fail = (why: string) => go("/?login=" + why, [clear]);
  if (url.searchParams.get("error")) return fail("cancelled"); if (!state || url.searchParams.get("state") !== state) return fail("expired");
  const r = await fetch(env.GOOGLE_TOKEN_URL || "https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ code: url.searchParams.get("code") || "", client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: cb, grant_type: "authorization_code", code_verifier: verifier }) });
  if (!r.ok) { console.error(JSON.stringify({ level: "error", route: "/auth/google/callback", status: r.status })); return fail("failed"); }
  const idt = String(((await r.json()) as any).id_token || "").split(".")[1] || "", c = parse(new TextDecoder().decode(Uint8Array.from(atob(idt.replace(/-/g, "+").replace(/_/g, "/")), (x) => x.charCodeAt(0))), null);
  if (!c || c.aud !== env.GOOGLE_CLIENT_ID || !["https://accounts.google.com", "accounts.google.com"].includes(c.iss) || c.nonce !== nonce || !(c.exp * 1000 > Date.now()) || !c.sub) return fail("failed");
  const uid = "u_" + (await sha("google:" + c.sub)).slice(0, 32), u = userStub(env, uid), old = await whoami(req, env);
  const v = await u.open({ uid, name: c.name || String(c.email || "").split("@")[0], email: c.email, verified: c.email_verified === true || c.email_verified === "true" || /@gmail\.com$/i.test(String(c.email || "")), picture: String(c.picture || "").startsWith("https://") ? c.picture : "", provider: "google" }, req.headers.get("User-Agent") || "");
  // 손님으로 만들던 방을 그대로 계정으로 옮긴다.
  if (old && old.provider === "guest" && old.uid !== uid) { const g = userStub(env, old.uid); for (const room of (await g.me()).rooms) { const role = await roomStub(env, room.id).rebind(old.uid, uid); if (role) await u.addRoom(room.id, room.title, role); } await u.adoptUsage(await g.exportUsage()); await g.wipe(); }
  return go(decodeURIComponent(back || "%2F"), [clear, setCookie(req, "nk", v, 60 * 86400)]);
}
