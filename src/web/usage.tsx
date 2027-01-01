import { useEffect, useState } from "preact/hooks";
import { clock, t } from "./i18n";
import { api, run, toast } from "./store";
import { Sheet } from "./ui";

// 서버 GET /v1/me/usage 응답 그대로. 여기 없는 숫자는 화면에 쓰지 않는다.
export type Usage = { plan: string; period: string; handoffs: number; limit: number | null; remaining: number | null; free?: { used: number; resets_at: string }; soft_limit_reached: boolean; pro_interest: boolean; pro_interest_at: number | null };
type Register = (note?: string) => Promise<boolean>;

// 로그인한 사람(Google·손님 공통)의 이번 달(UTC) 인계 사용량.
export function useUsage(signedIn: boolean) {
  const [usage, setUsage] = useState<Usage | null>(null);
  const refresh = () => { if (!signedIn) { setUsage(null); return; } void api("GET", "/me/usage").then(setUsage).catch(() => {}); };
  useEffect(() => { refresh(); }, [signedIn]);
  // Pro 출시 알림 신청. 실제 POST /v1/me/pro-interest 한 번만 보내고, 서버가 돌려준 created_at으로 상태를 바꾼다.
  const register: Register = async (note) => {
    const r = await run(() => api("POST", "/me/pro-interest", note && note.trim() ? { note: note.trim() } : {}));
    if (!r) return false;
    setUsage((u) => (u ? { ...u, pro_interest: true, pro_interest_at: r.created_at } : u));
    toast(t("proInterestDone"));
    return true;
  };
  return { usage, refresh, register };
}

export function UsageBadge({ usage, onClick, short }: { usage: Usage; onClick: () => void; short?: boolean }) {
  if (usage.plan === "pro") return <button type="button" class="usage-b" onClick={onClick}>Pro</button>;
  if (usage.free) return <button type="button" class={"usage-b" + (usage.free.used >= 1 ? " over" : "")} onClick={onClick} aria-label={t("freeUse", { p: pc(usage.free.used) })}>{t(short ? "freeShort" : "freeUse", { p: pc(usage.free.used) })}</button>;
  return <button type="button" class={"usage-b" + (usage.soft_limit_reached ? " over" : "")} onClick={onClick} aria-label={t("usageBadge", { h: usage.handoffs, l: usage.limit })}>{t(short ? "usageShort" : "usageBadge", { h: usage.handoffs, l: usage.limit })}</button>;
}

const pc = (x: number) => Math.min(100, Math.round(x * 100));
function Free({ f }: { f: { used: number; resets_at: string } }) { return <><div class="kv"><span>{t("freeUsed")}</span><b>{pc(f.used)}%</b></div><div class="meter" role="meter" aria-valuenow={pc(f.used)} aria-valuemin={0} aria-valuemax={100} aria-label={t("freeUsed")}><i style={{ width: pc(f.used) + "%" }} /></div><p class="sub">{t("freeNote", { t: clock(Date.parse(f.resets_at)) })}</p></>; }

// 월간 사용량 상세와 Pro 출시 알림 신청. 계정 시트와 사용량 시트가 같은 내용을 쓴다.
export function UsageBody({ usage, register }: { usage: Usage; register: Register }) {
  const [note, setNote] = useState(""), [busy, setBusy] = useState(false);
  const pct = Math.min(100, (usage.handoffs / Math.max(1, usage.limit || 1)) * 100);
  if (usage.plan === "pro") return <><div class="kv"><span>{t("usagePlan")}</span><b>{t("plan_pro")}</b></div><div class="kv"><span>{t("usageUsedLabel")}</span><b>{usage.handoffs}</b></div>{usage.free && <Free f={usage.free} />}</>;
  const send = async () => { setBusy(true); await register(note); setBusy(false); };
  return <>{usage.free && <Free f={usage.free} />}<div class="kv"><span>{t("usagePeriod")}</span><b>{usage.period}</b></div>
    <div class="kv"><span>{t("usagePlan")}</span><b>{usage.plan === "free" ? t("plan_free") : usage.plan}</b></div>
    <div class="kv"><span>{t("usageUsedLabel")}</span><b>{usage.handoffs} / {usage.limit}</b></div>
    <div class="meter" role="meter" aria-valuenow={usage.handoffs} aria-valuemin={0} aria-valuemax={usage.limit || undefined} aria-label={t("usageUsedLabel")}><i style={{ width: pct + "%" }} /></div>
    <p class="sub">{t("usageLeft", { n: usage.remaining })}</p>
    {usage.soft_limit_reached && <p class="note ask">{t("softLimitBanner", { l: usage.limit })}</p>}
    <p class="sub">{t("usageBetaNote", { l: usage.limit })}</p>
    <section class="sec"><h3>{t("proTitle")}</h3><p class="sub">{t("proInterestNote")}</p>
      {usage.pro_interest ? <p class="wait ok"><i />{t("proInterestDone")}{usage.pro_interest_at ? ` · ${clock(usage.pro_interest_at)}` : ""}</p>
        : <><input class="in" value={note} maxLength={500} placeholder={t("proNotePh")} aria-label={t("proNoteLabel")} onInput={(e) => setNote(e.currentTarget.value)} /><button type="button" class="btn pri" disabled={busy} onClick={() => void send()}>{t(busy ? "proInterestSending" : "proInterest")}</button></>}
    </section></>;
}

export function UsageSheet({ usage, register, onClose }: { usage: Usage; register: Register; onClose: () => void }) {
  return <Sheet title={t("usageTitle")} onClose={onClose}><UsageBody usage={usage} register={register} /></Sheet>;
}

// 월 한도를 다 썼을 때의 비차단 안내. 방과 첫 화면 위에 띄우고, 이용은 그대로 막지 않는다.
export function SoftLimitNotice({ usage, register }: { usage: Usage; register: Register }) {
  const [busy, setBusy] = useState(false);
  return <div class="soft" role="status"><p>{t("softLimitBanner", { l: usage.limit })}</p>
    {usage.pro_interest ? <span class="soft-ok">{t("proInterestDone")}</span> : <button type="button" class="btn sm" disabled={busy} onClick={async () => { setBusy(true); await register(); setBusy(false); }}>{t(busy ? "proInterestSending" : "proInterest")}</button>}
  </div>;
}
