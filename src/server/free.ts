// 키도 가입도 없이 방에 기본으로 앉는 AI. 서로 다른 회사의 공개 모델을 Workers AI로 부른다.
// 하루 무료량(계정 전체 10,000 Neurons, 00:00 UTC 초기화)을 모든 방이 나눠 쓴다. 넘기면 유료 계정에서는 요금이 되므로
// 부르기 전에 넉넉히 잡아 두고(reserve), 끝나면 실제 쓴 만큼으로 고친다(settle). 상한은 무료량보다 낮게 둔다.
import list from "./free.json";
import { estimateTokens } from "../shared/uac";
import type { Env } from "./util";

export type FreeModel = { id: string; name: string; provider: string; model: string; in: number; out: number; extra: Record<string, unknown> };
export const FREE = list as FreeModel[];
export const freeOn = (env: Env) => (env.DEV_LOCAL === "1" ? !!env.FREE_BASE : !!env.AI);
export const freeModel = (id: string) => FREE.find((m) => m.id === id);
// in/out은 1,000토큰당 Neurons
export const cost = (m: FreeModel, i: number, o: number) => Math.ceil((m.in * i + m.out * o) / 1000);

export const caps = (env: Env) => ({ all: Number(env.FREE_DAILY) || 8000, user: Number(env.FREE_USER_DAILY) || 1500, guest: Number(env.FREE_GUEST_DAILY) || 800 });
export const dayOf = (t = Date.now()) => new Date(t).toISOString().slice(0, 10);
export const nextDay = (t = Date.now()) => { const d = new Date(t); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1); };

export type FreeReply = { ok: true; text: string; tokens: number; neurons: number; cut: boolean } | { ok: false; code: string; again?: boolean };
const CALL_MS = 110_000;
async function once(env: Env, m: FreeModel, body: any): Promise<any> {
  if (env.DEV_LOCAL === "1") { const r = await fetch(env.FREE_BASE!, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ model: m.model, ...body }) }); const j: any = await r.json(); if (!r.ok) throw new Error(j.error || "HTTP " + r.status); return j; }
  return await Promise.race([env.AI!.run(m.model, body), new Promise((_, no) => setTimeout(() => no(new Error("timeout")), CALL_MS))]);
}
export async function callFree(env: Env, m: FreeModel, prompt: string, max: number): Promise<FreeReply> {
  const body = { messages: [{ role: "user", content: prompt }], max_completion_tokens: max, max_tokens: max, temperature: 0.4 }; let j: any;
  for (const extra of [m.extra, {}]) {
    try { j = await once(env, m, { ...body, ...extra }); break; }
    catch (e: any) {
      const t = String(e?.message || e);
      if (/3036|daily free allocation/i.test(t)) return { ok: false, code: "free_empty" };
      if (/3040|capacity/i.test(t)) return { ok: false, code: "provider_down", again: true };
      if (/timeout|3007|3008/i.test(t)) return { ok: false, code: "timeout" };
      if (/5007|5028|5035|3042|deprecated/i.test(t)) return { ok: false, code: "model_not_found" };
      if (extra === m.extra) continue; // 모델마다 받는 선택 항목이 달라서, 거절되면 기본 모양으로 한 번 더 부른다
      return { ok: false, code: "provider_down", again: true };
    }
  }
  const c = j?.choices?.[0], said = String(c?.message?.content ?? j?.response ?? "").replace(/<think>[\s\S]*?<\/think>/g, "").trim();
  const i = Number(j?.usage?.prompt_tokens) || estimateTokens(prompt), o = Number(j?.usage?.completion_tokens) || estimateTokens(said);
  const neurons = cost(m, i, o); if (!said) return { ok: false, code: "empty_reply", again: true };
  return { ok: true, text: said, tokens: i + o, neurons, cut: c?.finish_reason === "length" };
}
