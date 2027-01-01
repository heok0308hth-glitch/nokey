import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "./i18n";
import type { Agent } from "./store";

const P: Record<string, string> = {
  back: "M15 5l-7 7 7 7", close: "M6 6l12 12M18 6L6 18", plus: "M12 5v14M5 12h14", send: "M12 19V5M6 11l6-6 6 6", more: "M5 12h.01M12 12h.01M19 12h.01", up: "M6 15l6-6 6 6", down: "M6 9l6 6 6-6", stop: "M8 6v12M16 6v12", play: "M8 5l11 7-11 7z",
  work: "M4 6h9M4 12h6M4 18h9M15 13l2.5 2.5L22 10.5", chat: "M4 5h16v11H9l-5 4z", doc: "M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6", fact: "M5 12l4 4 10-10", gear: "M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M8 14v6", search: "M11 4a7 7 0 100 14 7 7 0 000-14zM16 16l4 4", undo: "M9 7L5 11l4 4M5 11h9a5 5 0 010 10h-3", redo: "M15 7l4 4-4 4M19 11h-9a5 5 0 000 10h3", trash: "M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13", clock: "M12 4a8 8 0 100 16 8 8 0 000-16zM12 8v4l3 2", share: "M12 15V4M8 8l4-4 4 4M5 13v7h14v-7", check: "M5 12l4 4 10-10", list: "M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01",
};
export const Icon = ({ n, s = 20 }: { n: string; s?: number }) => <svg class="ic" width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d={P[n]} /></svg>;
export const IconBtn = ({ n, label, onClick, cls = "", disabled }: { n: string; label: string; onClick: (e: any) => void; cls?: string; disabled?: boolean }) => <button type="button" class={"ib " + cls} aria-label={label} title={label} onClick={onClick} disabled={disabled}><Icon n={n} /></button>;

// 역 번호판처럼 생긴 참여자 표지. 색은 회사가 아니라 이 방에서 받은 노선 번호로 정해진다.
// 영문 이름은 두 글자. 첫 글자만 쓰면 Gemma, GLM, GPT가 모두 G가 된다
export function Station({ name, line, s = 28, ring }: { name: string; line: number; s?: number; ring?: string }) { const n = name.trim(), ch = /^[a-z]{2}/i.test(n) ? n[0].toUpperCase() + n[1] : [...n][0]?.toUpperCase() || "?"; return <span class={`st ${line < 0 ? "lu" : "l" + (line % 8)} ${ring || ""}`} style={{ width: s + "px", height: s + "px", fontSize: s * (ch.length > 1 ? 0.37 : 0.44) + "px" }} aria-hidden="true">{ch}</span>; }

export function status(a: Agent, busy: string | null): string { return !a.enabled ? "off" : a.status === "limited" ? "limited" : a.status === "error" ? "error" : a.status === "invited" ? "invited" : a.via === "runner" && a.online === false ? "offline" : busy === "delivered" && a.via !== "manual" ? "working" : busy === "queued" ? "queued" : "ready"; }

export function Sheet({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ComponentChildren; wide?: boolean }) {
  const box = useRef<HTMLDivElement>(null), close = useRef(onClose); close.current = onClose;
  useEffect(() => {
    const last = document.activeElement as HTMLElement, el = box.current!; el.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.stopPropagation(); close.current(); }
      if (e.key !== "Tab") return; const f = [...el.querySelectorAll<HTMLElement>("button,a[href],input,textarea,select")].filter((x) => !x.hasAttribute("disabled") && x.offsetParent); if (!f.length) return;
      if (e.shiftKey && (document.activeElement === f[0] || document.activeElement === el)) { e.preventDefault(); f.at(-1)!.focus(); } else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    };
    el.addEventListener("keydown", key); return () => { el.removeEventListener("keydown", key); last?.focus?.(); };
  }, []);
  return <div class="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}><div class={"sheet" + (wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} ref={box}><header><h2>{title}</h2><IconBtn n="close" label={t("close")} onClick={onClose} /></header><div class="sheet-b">{children}</div></div></div>;
}
let askFn: (o: any) => void = () => {};
export const confirmBox = (text: string, yes: string, danger = true) => new Promise<boolean>((ok) => askFn({ text, yes, danger, ok }));
export function Confirm() { const [o, set] = useState<any>(null); askFn = set; if (!o) return null; const end = (v: boolean) => { set(null); o.ok(v); }; return <Sheet title={o.yes} onClose={() => end(false)}><p class="lead">{o.text}</p><div class="row end"><button type="button" class="btn" onClick={() => end(false)}>{t("cancel")}</button><button type="button" class={"btn " + (o.danger ? "danger" : "pri")} onClick={() => end(true)}>{o.yes}</button></div></Sheet>; }

export const Field = ({ label, children, note }: { label: string; children: ComponentChildren; note?: string }) => <label class="field"><span>{label}</span>{children}{note && <small>{note}</small>}</label>;
export function Seg<T extends string>({ value, options, onChange, label }: { value: T; options: [T, string][]; onChange: (v: T) => void; label: string }) { return <div class="seg" role="radiogroup" aria-label={label}>{options.map(([v, l]) => <button type="button" role="radio" aria-checked={v === value} class={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}</div>; }
export function Copyable({ label, value, onCopy, note }: { label: string; value: string; onCopy: (v: string) => void; note?: string }) { return <div class="cp"><span>{label}</span><div><code tabIndex={0}>{value}</code><button type="button" class="btn sm" onClick={() => onCopy(value)}>{t("copy")}</button></div>{note && <small>{note}</small>}</div>; }
