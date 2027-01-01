export type Row = Record<string, any>;
export type Env = {
  ROOM: any; USER: any; GATE: any; ASSETS: Fetcher; AI?: { run(model: string, body: any): Promise<any> };
  GOOGLE_CLIENT_ID?: string; GOOGLE_CLIENT_SECRET?: string; CONTACT_EMAIL?: string; OPERATOR_NAME?: string;
  DEV_LOCAL?: string; KEY_SECRET?: string; PRO_ACCOUNTS?: string; MODEL_BASE?: string; FREE_BASE?: string; FREE_DAILY?: string; FREE_USER_DAILY?: string; FREE_GUEST_DAILY?: string; GOOGLE_AUTH_URL?: string; GOOGLE_TOKEN_URL?: string;
};
export type Res = { status: number; body: any; headers?: Record<string, string> };
export const ok = (body: any, status = 200): Res => ({ status, body });
export const err = (status: number, code: string, message: string, details?: any): Res => ({ status, body: { error: { code, message, ...(details ? { details } : {}) } } });

const hex = (a: Uint8Array) => Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
export const rand = (n: number) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const id = (p: string) => p + rand(8);
export async function sha(s: string): Promise<string> { return hex(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))); }
export async function hmac(secret: string, s: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(s))));
}
export const str = (v: any, max: number) => String(v ?? "").replace(/\u0000/g, "").trim().slice(0, max);
export const int = (v: any, lo: number, hi: number, d: number) => { const n = Math.trunc(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
export const json = (s: any, d: any) => { try { return JSON.parse(s); } catch { return d; } };

export const b64 = {
  enc(u: Uint8Array) { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); },
  dec(s: string) { return Uint8Array.from(atob(s), (c) => c.charCodeAt(0)); },
};
// 방 주소가 토큰 안에 들어 있어 전역 조회표가 필요 없다: nka_<방>_<비밀값>. nka는 AI 하나, nkr는 방의 API 키(여러 AI가 이름을 대고 쓴다), nki는 초대, nkw는 보기 전용 공유 글.
export const TOKEN_RE = /^(nka|nki|nkr|nkw)_(r[a-z0-9]{16})_([a-f0-9]{48})$/;
export const ROOM_RE = /^r[a-z0-9]{16}$/;
// 월간 집계 구간: UTC 기준 YYYY-MM (예: 2026-12)
export const periodOf = (t: number = Date.now()): string => new Date(t).toISOString().slice(0, 7);
