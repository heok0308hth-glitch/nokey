// 사용자가 넣은 API 키로 AI를 직접 부르는 통로. 회사별 차이는 catalog.json의 route.api에만 있고, 여기에는 말하는 형식 두 가지만 있다.
// 키는 AES-GCM으로 잠가 방 저장소에 두고, 부르기 직전에만 푼다. 응답·기록·내보내기 어디에도 싣지 않는다.
import catalog from "./catalog.json";
import { safeOutbound } from "../shared/safe";
import { b64, json, type Env } from "./util";

export type Api = { base: string; format: "chat" | "messages"; auth?: string; headers?: Record<string, string>; models?: string[] };
export type Reply = { ok: true; text: string; tokens: number } | { ok: false; code: string; retryAfter?: number; again?: boolean };
const CALL_MS = 110_000, OUT_MAX = 400_000, MAX_OUT_TOKENS = 4096;

// 카탈로그에 있는 AI는 주소를 카탈로그에서만 정한다. 그래야 키가 다른 곳으로 가지 않는다. 직접 적는 주소는 '직접 입력' 항목에서만 받는다.
export function apiFor(manifestId: string, baseUrl: unknown, env: Env): { api?: Api; error?: string } {
  const r = (catalog as any[]).find((c) => c.id === manifestId)?.routes.find((x: any) => x.via === "api"), local = env.DEV_LOCAL === "1";
  if (!r) return { error: "invalid_via" };
  const api = { ...r.api } as Api;
  if (!api.base || (local && env.MODEL_BASE)) {
    const u = safeOutbound(api.base ? env.MODEL_BASE : baseUrl, local); if (!u.url) return { error: u.error };
    const p = new URL(u.url); if (p.search || p.hash) return { error: "invalid_url" };
    api.base = u.url.replace(/\/+$/, "").replace(/\/(chat\/completions|models)$/, "");
  }
  return { api };
}
export const cleanKey = (v: unknown) => { const s = String(v ?? "").trim(); return /^[\x21-\x7e]{8,400}$/.test(s) ? s : ""; };
export const cleanModel = (v: unknown) => { const s = String(v ?? "").trim(); return /^[\w.\-:/@]{1,120}$/.test(s) ? s : ""; };

// ───────── 잠금. KEY_SECRET이 있으면 그것을, 없으면 이미 있는 서버 비밀값에서 용도를 나눠 만든 열쇠를 쓴다.
const secrets = (env: Env) => [env.KEY_SECRET, env.GOOGLE_CLIENT_SECRET].filter((x): x is string => !!x && x.length >= 16);
export const canStoreKeys = (env: Env) => secrets(env).length > 0;
async function lockKey(secret: string, room: string) {
  const enc = new TextEncoder(), k = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(room), info: enc.encode("nokey/model-key/v1") }, k, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
// 방 번호와 AI 번호를 함께 묶어, 저장된 값을 다른 자리로 옮기면 풀리지 않게 한다.
export async function seal(env: Env, room: string, agent: string, key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12)), enc = new TextEncoder();
  const c = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(agent) }, await lockKey(secrets(env)[0], room), enc.encode(key));
  return b64.enc(iv) + "." + b64.enc(new Uint8Array(c));
}
export async function unseal(env: Env, room: string, agent: string, v: string): Promise<string | null> {
  const [iv, c] = String(v || "").split(".");
  for (const s of secrets(env)) try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: b64.dec(iv), additionalData: new TextEncoder().encode(agent) }, await lockKey(s, room), b64.dec(c))); } catch { /* 다른 비밀값으로 잠근 것 */ }
  return null;
}

// ───────── 호출
const headers = (api: Api, key: string) => ({ "Content-Type": "application/json", "User-Agent": "NOKEY/2", ...(api.auth === "x-api-key" ? { "x-api-key": key } : { Authorization: "Bearer " + key }), ...(api.headers || {}) });
async function read(r: Response): Promise<string> {
  const rd = r.body?.getReader(), dec = new TextDecoder(); let n = 0, s = ""; if (!rd) return "";
  for (;;) { const { done, value } = await rd.read(); if (done) return s + dec.decode(); n += value.length; if (n > OUT_MAX) { await rd.cancel(); return s; } s += dec.decode(value, { stream: true }); }
}
// 회사가 보낸 오류 문장에는 키 조각이 섞일 수 있어 원문을 쓰지 않고 종류만 남긴다.
function failure(status: number, text: string, r?: Response): Reply {
  const retryAfter = Number(r?.headers.get("Retry-After")) || undefined, t = text.slice(0, 2000);
  if (status === 401 || status === 403) return { ok: false, code: "key_rejected" };
  if (status === 402 || /insufficient.?(quota|credit|balance)|credit balance|billing/i.test(t)) return { ok: false, code: "no_credit" };
  if (status === 429) return { ok: false, code: "limit", retryAfter };
  if (status === 404) return { ok: false, code: "model_not_found" };
  if (status === 408 || status >= 500) return { ok: false, code: "provider_down", again: true };
  if (status >= 300 && status < 400) return { ok: false, code: "bad_address" };
  return { ok: false, code: /model/i.test(t) && /not.{0,12}(exist|found|support)|invalid|unknown/i.test(t) ? "model_not_found" : "provider_refused" };
}
export async function callModel(api: Api, key: string, model: string, prompt: string): Promise<Reply> {
  const msgs = api.format === "messages", body = { model, messages: [{ role: "user", content: prompt }], ...(msgs ? { max_tokens: MAX_OUT_TOKENS } : {}) };
  let r: Response, text = "";
  try { r = await fetch(api.base + (msgs ? "/messages" : "/chat/completions"), { method: "POST", redirect: "manual", signal: AbortSignal.timeout(CALL_MS), headers: headers(api, key), body: JSON.stringify(body) }); text = await read(r); }
  catch (e: any) { return e?.name === "TimeoutError" ? { ok: false, code: "timeout" } : { ok: false, code: "unreachable", again: true }; }
  if (!r.ok) return failure(r.status, text, r);
  const j = json(text, null), c = msgs ? j?.content : j?.choices?.[0]?.message?.content;
  const said = (typeof c === "string" ? c : Array.isArray(c) ? c.filter((x: any) => x?.type === "text").map((x: any) => x.text).join("") : "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const u = j?.usage || {}, tokens = Number(u.total_tokens) || (Number(u.input_tokens) || 0) + (Number(u.output_tokens) || 0);
  return said ? { ok: true, text: said, tokens } : { ok: false, code: "empty_reply" };
}
const NOT_CHAT = /embed|whisper|tts|audio|speech|voice|realtime|image|dall|moderation|transcri|rerank|ocr|video|veo|imagen|sora|babbage|davinci|guard|aqa|live/i;
// 키를 확인하면서 고를 수 있는 모델을 받아 온다. 글을 만들지 않으므로 요금이 들지 않는다.
export async function listModels(api: Api, key: string): Promise<{ models: string[]; checked: boolean } | { code: string }> {
  if (api.models?.length) return { models: api.models, checked: false };
  let r: Response, text = "";
  try { r = await fetch(api.base + "/models", { redirect: "manual", signal: AbortSignal.timeout(15000), headers: headers(api, key) }); text = await read(r); }
  catch { return { code: "unreachable" }; }
  if (!r.ok) { const f = failure(r.status, text, r) as any; return r.status === 404 || r.status === 405 ? { models: [], checked: false } : { code: f.code }; }
  const j = json(text, null), list: any[] = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
  const ids = list.map((m) => ({ id: cleanModel(String(m?.id || m?.name || "").replace(/^models\//, "")), at: Number(m?.created) || Date.parse(m?.created_at) / 1000 || 0 })).filter((m) => m.id && !NOT_CHAT.test(m.id));
  ids.sort((a, b) => b.at - a.at); return { models: [...new Set(ids.map((m) => m.id))].slice(0, 300), checked: true };
}
