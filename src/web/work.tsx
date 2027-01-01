// 맡긴 일 화면: 목표 한 줄 → 누가 무엇을 하는지 → 문단마다 누가 확인했는지 보이는 완성본.
// 방 안에서도, 로그인 없이 보는 공유 글에서도 같은 부품(Paper)을 쓴다.
import { useEffect, useMemo, useState } from "preact/hooks";
import { toMarkdown, type Block } from "../shared/blocks";
import { receipt, sealOf, type Finding, type Seal, type Step, type Work } from "../shared/work";
import { clock, lang, span, t, why } from "./i18n";
import { BlockView } from "./md";
import { api, copy, run, toast, type RoomStore, type Task } from "./store";
import { confirmBox, Icon, IconBtn, Seg, Station } from "./ui";

export type Who = (h: string) => { name: string; line: number };
const AI_KINDS = ["review", "recheck", "spot"];

// ───────── 맡기기
export function Ask({ onSend, onRoom, busy, big, s }: { onSend: (goal: string, o: any) => void; onRoom?: (goal: string) => void; busy: boolean; big?: boolean; s?: RoomStore }) {
  const [v, setV] = useState(""), [mode, setMode] = useState<"full" | "quick">("full"), [wr, setWr] = useState(""), [rv, setRv] = useState(""), on = (s?.agents || []).filter((a) => a.enabled), w = on.find((a) => a.id === wr);
  const send = () => { const g = v.trim(); if (g.length < 4 || busy) return; onSend(g, { mode, ...(wr ? { writer: wr } : {}), ...(rv ? { reviewers: [rv] } : {}) }); };
  return <form class="new" onSubmit={(e) => { e.preventDefault(); send(); }}>
    <textarea class="in" rows={big ? 3 : 2} value={v} maxLength={1000} aria-label={t("goalPh")} placeholder={t("goalEx")} onInput={(e) => setV(e.currentTarget.value)} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); } }} />
    <div class="row wrap"><button class="btn pri big" disabled={busy || v.trim().length < 4}>{t(busy ? "starting" : "give")}</button>{onRoom && <button type="button" class="btn big ghost" disabled={busy} onClick={() => onRoom(v.trim())}>{t("start")}</button>}</div>
    {!v && <ul class="eg">{["eg1", "eg2", "eg3"].map((k) => <li><button type="button" onClick={(e) => { setV(t(k)); (e.currentTarget.closest("form")!.querySelector("textarea") as HTMLElement).focus(); }}>{t(k)}</button></li>)}</ul>}
    {s && <details><summary>{t("howDo")}</summary><Seg label={t("howDo")} value={mode} onChange={setMode} options={[["full", t("mFull")], ["quick", t("mQuick")]]} />
      <div class="pair"><label class="field"><span>{t("writerIs")}</span><select value={wr} onChange={(e) => { setWr(e.currentTarget.value); setRv(""); }}><option value="">{t("pickAuto")}</option>{on.map((a) => <option value={a.id}>{a.name}</option>)}</select></label>
        <label class="field"><span>{t("checkerIs")}</span><select value={rv} onChange={(e) => setRv(e.currentTarget.value)}><option value="">{t("pickAuto")}</option>{on.filter((a) => !w || (a.id !== w.id && (a.provider !== w.provider || a.provider === "custom"))).map((a) => <option value={a.id}>{a.name}</option>)}</select></label></div><p class="sub">{t("pairNote")}</p></details>}
  </form>;
}

// ───────── 지금 누가 무엇을 하나
function Steps({ w, who, task, onCarry, s }: { w: Work; who: Who; task: (id: string) => Task | undefined; onCarry: (x: Task) => void; s: RoomStore }) {
  const [, tick] = useState(0); useEffect(() => { if (w.status !== "doing") return; const i = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(i); }, [w.status]);
  const note = (x: Step) => { if (x.status === "failed") return w.status === "stuck" && x.error === w.reason ? "" : x.error === "stopped" ? t("st_stopped") : t("st_failed", { r: why(x.error) }); if (x.status === "doing") return x.tries || x.parts ? t(x.parts ? "st_more" : "st_again") : ""; if (!AI_KINDS.includes(x.kind)) return ""; const n = w.findings.filter((f) => !f.ask && f.by.includes(x.who)).length; return x.kind === "review" ? (n ? t("st_found", { n }) : t("st_clean")) : ""; };
  return <ol class="wk">{w.steps.map((x) => { const a = who(x.who), sec = Math.max(0, Math.round(((x.end || Date.now()) - x.at) / 1000)), tk = task(x.task), via = tk && s.agent(tk.agent_id)?.via, hand = x.status === "doing" && tk && (via === "manual" || (via === "mcp" && tk.status === "queued")); return <li class={"ws " + x.status + " l" + (a.line % 8)} key={x.id}><Station name={a.name} line={a.line} s={30} ring={x.status === "doing" ? "s-go" : ""} /><div><p><b class={"c-l" + (a.line % 8)}>{a.name}</b> {t("do_" + x.kind, { t: x.title || "", n: x.only?.length || 0 })}</p>{note(x) && <p class="sub">{note(x)}</p>}{hand && <button type="button" class="btn sm pri" onClick={() => onCarry(tk)}>{t(via === "manual" ? "relay" : "wakeT", { n: a.name })}</button>}</div><time>{sec >= 60 ? span(sec * 1000) : t("sec", { n: sec })}</time></li>; })}</ol>;
}

// 남은 길이 보여야 기다릴 수 있다. 나누기 → 쓰기 → 확인 → 고치기 가운데 지금 어디인지.
const PHASE: Record<string, number> = { plan: 0, part: 1, draft: 1, review: 2, spot: 2, revise: 3, recheck: 3 };
function Phases({ w }: { w: Work }) { const k = PHASE[w.steps.at(-1)?.kind || "plan"], all = [0, 1, 2, 3].filter((i) => i || w.steps.some((x) => x.kind === "plan")); return <div><ol class="ph">{all.map((i) => <li class={i < k ? "done" : i === k ? "now" : ""} aria-current={i === k ? "step" : undefined}>{t("ph" + i)}</li>)}</ol><p class="sub">{t("keepsGoing")}</p></div>; }
// 점이 무엇을 뜻하는지 글 앞에서 한 번 알려 준다.
function Legend({ blocks, w, who }: { blocks: Block[]; w: Pick<Work, "marks" | "findings">; who: Who }) { const l = [...new Set(blocks.flatMap((b) => sealOf(b, w).by))]; return !l.length ? null : <p class="lg">{l.map((h) => <span><i class={"l" + (who(h).line < 0 ? "u" : who(h).line % 8)} />{who(h).name}</span>)}<small>{t("dotNote")}</small></p>; }

// ───────── 완성본. 문단 옆의 표지는 그 문단을 확인한 AI다. 누르면 무엇을 짚고 어떻게 풀렸는지 나온다.
export function Paper({ blocks, w, who, act }: { blocks: Block[]; w: Pick<Work, "marks" | "findings">; who: Who; act?: { ask: (q: string) => void; busy: boolean } }) {
  const [open, setOpen] = useState<string | null>(null); let n = 0;
  return <div class="paper">{blocks.map((b) => { n = b.type === "number" ? n + 1 : 0; const z = sealOf(b, w), o = open === b.id; if (z.state === "skip") return <div class="pz"><BlockView b={b} n={n} /></div>;
    return <div class={"pz p-" + z.state + (o ? " o" : "")} key={b.id}><div class="pz-t"><BlockView b={b} n={n} /></div><button type="button" class="pz-m" aria-expanded={o} aria-label={label(z, who)} title={label(z, who)} onClick={() => setOpen(o ? null : b.id)}>{z.by.length ? z.by.slice(0, 3).map((h) => <i class={"l" + (who(h).line < 0 ? "u" : who(h).line % 8)} />) : <i class="no" />}</button>
      {o && <div class="pz-d"><p>{label(z, who)}</p>{z.findings.filter((f) => !f.ask).map((f) => <Trail f={f} who={who} />)}{act && <button type="button" class="txt" disabled={act.busy} onClick={() => act.ask((b.text || "").slice(0, 200))}>{t("askThis")}</button>}</div>}</div>; })}</div>;
}
const names = (l: string[], who: Who) => l.map((h) => who(h).name).join(", ");
const label = (z: Seal, who: Who) => (z.state === "split" ? t("z_split") : z.state === "none" ? t("z_none") : t("z_checked", { n: names(z.by, who) }));
function Trail({ f, who }: { f: Finding; who: Who }) {
  return <ul class="trail"><li><b>{names(f.by, who)}</b> {f.problem}</li>{f.said && <li><b>{t(f.ruled_by ? "ruledBy" : f.said === "fix" ? "didFix" : "didKeep")}</b> {f.answer}</li>}{f.why && <li><b>{t(f.state === "split" ? "stillNo" : "settled")}</b> {f.why}</li>}</ul>;
}

export function tally(blocks: Block[], w: Pick<Work, "marks" | "findings">) { const z = blocks.map((b) => sealOf(b, w).state).filter((x) => x !== "skip"), c = (k: string) => z.filter((x) => x === k).length; return { all: z.length, ok: c("checked") + c("human"), split: c("split"), none: c("none") }; }

// ───────── 방 안의 '일' 탭
export function WorkPane({ s, onAdd, onCarry, onDoc }: { s: RoomStore; onAdd: () => void; onCarry: (x: Task) => void; onDoc: (id: string) => void }) {
  const [cur, setCur] = useState<string | null>(null), [fresh, setFresh] = useState(false), [busy, setBusy] = useState(false), [blocks, setBlocks] = useState<Block[] | null>(null), [steps, setSteps] = useState(false), [all, setAll] = useState(false), [say, setSay] = useState(""), [quote, setQuote] = useState(""), [link, setLink] = useState("");
  const w = s.works.find((x) => x.id === cur) || s.works.at(-1), edit = s.canEdit(), doc = w?.doc_id ? s.docs.find((d) => d.id === w.doc_id) : undefined;
  useEffect(() => { setBlocks(null); setSteps(false); setAll(false); setLink(""); setQuote(""); if (w) void api("GET", s.path(`/works/${w.id}/share`)).then((r) => setLink(r.shared ? "on" : "")).catch(() => {}); }, [w?.id]);
  useEffect(() => { if (!w?.doc_id) return; let live = true; const i = setTimeout(() => void api("GET", s.path("/docs/" + w.doc_id)).then((r) => live && setBlocks(r.blocks)).catch(() => live && setBlocks([])), 150); return () => { live = false; clearTimeout(i); }; }, [w?.doc_id, w?.updated, doc?.updated]);
  const who = useMemo<Who>(() => (h) => { const a = s.byHandle(h); return a ? { name: a.name, line: a.line } : { name: s.members.find((m) => m.handle === h)?.name || h, line: -1 }; }, [s.agents.length, s.members.length, s.agents.map((a) => a.name).join()]);
  const start = async (goal: string, o: any) => { setBusy(true); const r = await run(() => api("POST", s.path("/works"), { goal, ...o })); setBusy(false); if (r) { s.takeWork(r.work); setCur(r.work.id); setFresh(false); } };
  const post = (p: string, b: any = {}) => run(async () => { const r = await api("POST", s.path(`/works/${w!.id}/${p}`), b); s.takeWork(r.work); return r; });
  const ready = s.agents.some((a) => a.enabled && a.status === "ready");
  if (!w || fresh) return <section class="panel work" aria-label={t("work")}>{w && <button type="button" class="txt back" onClick={() => setFresh(false)}><Icon n="back" s={16} />{t("back")}</button>}<h2>{t("giveT")}</h2>{!edit ? <p class="lead">{t("noWork")}</p> : <>{!ready && <div class="note ask"><p>{t("noAiReady")}</p><div class="row"><button type="button" class="btn sm" onClick={onAdd}>{t("addAi")}</button></div></div>}<Ask onSend={start} busy={busy} s={s} /></>}</section>;
  const going = w.status === "doing", other = s.works.find((x) => x.status === "doing"), n = blocks && tally(blocks, w), disputes = w.findings.filter((f) => !f.ask && ["split", "claimed"].includes(f.state)), nm = (h: string) => who(h).name;
  const copyAll = async (rec: boolean) => void copy(toMarkdown(blocks!) + (rec ? "\n\n" + receipt(w, blocks!, lang === "ko", nm) : ""));
  const share = () => run(async () => { const r = await api("POST", s.path(`/works/${w.id}/share`), {}); setLink(r.url); if ("share" in navigator && matchMedia("(pointer:coarse)").matches) { try { await navigator.share({ title: w.title, url: r.url }); return; } catch { /* 공유 창을 닫았다 */ } } void copy(r.url); });
  const askIt = async () => { const text = say.trim(); if (text.length < 2) return; setBusy(true); const r = await post("ask", { text, quote: quote || undefined }); setBusy(false); if (r) { setSay(""); setQuote(""); } };
  // 방을 연 그 일 하나뿐이면 제목이 위에 이미 있다. 같은 말을 되풀이하지 않는다.
  const lone = s.works.length === 1 && w.goal.startsWith(s.room.title), neu = edit && !other && <button type="button" class="btn sm" onClick={() => setFresh(true)}><Icon n="plus" s={16} />{t("giveNew")}</button>;
  return <section class="work-w" aria-label={t("work")}><div class="panel work">
    {!lone && <div class="wk-top">{s.works.length > 1 ? <select value={w.id} aria-label={t("work")} onChange={(e) => setCur(e.currentTarget.value)}>{[...s.works].reverse().map((x) => <option value={x.id}>{x.title}</option>)}</select> : <p class="wk-goal">{w.goal}</p>}{neu}</div>}
    {going && <Phases w={w} />}
    {w.status === "stuck" && <div class="note stop"><p>{t("stuck", { r: why(w.reason) })}</p>{edit && <div class="row">{/^free_/.test(w.reason || "") ? <><button type="button" class="btn sm pri" onClick={onAdd}>{t("addMine")}</button><button type="button" class="btn sm" onClick={() => post("resume")}>{t("goOn")}</button></> : <><button type="button" class="btn sm pri" onClick={() => post("resume")}>{t("goOn")}</button><button type="button" class="btn sm" onClick={onAdd}>{t("addAi")}</button></>}{lone && neu}</div>}</div>}
    {w.status === "stopped" && <div class="note"><p>{t("stoppedW")}</p>{edit && <div class="row"><button type="button" class="btn sm" onClick={() => post("resume")}>{t("goOn")}</button></div>}</div>}
    {w.status === "done" && w.reason === "ask_failed" && <div class="note ask"><p>{t("askFailed")}</p></div>}
    {(going || w.status === "stuck" || steps) && <Steps w={w} who={who} task={(id) => s.tasks.get(id)} onCarry={onCarry} s={s} />}
    {going && edit && <button type="button" class="btn sm self" onClick={() => post("stop")}><Icon n="stop" s={16} />{t("stopW")}</button>}
    {!going && n && n.all > 0 && <div class="sum" role="status"><p><b>{t("sumOk", { a: n.ok, b: n.all })}</b>{n.split > 0 && <span class="warn">{t("sumSplit", { n: n.split })}</span>}{n.none > 0 && <span>{t("sumNone", { n: n.none })}</span>}</p><Legend blocks={blocks!} w={w} who={who} /><div class="row wrap">{n.none > 0 && edit && !other && <button type="button" class="btn sm" onClick={() => post("check")}>{t("checkAgain")}</button>}<button type="button" class="txt" aria-expanded={steps} onClick={() => setSteps(!steps)}>{t(steps ? "hideSteps" : "seeSteps")}</button>{lone && <><span class="gap" />{neu}</>}</div></div>}
    {!going && disputes.length > 0 && <section class="dis"><h3>{t("decideT", { n: disputes.length })}</h3>{(all ? disputes : disputes.slice(0, 1)).map((f) => <article key={f.n}>{f.quote && <blockquote>{f.quote}</blockquote>}<p><b>{t("saysNo", { n: names(f.by, who) })}</b>{f.problem}</p>{f.answer && <p><b>{t("saysYes", { n: nm(w.writer) })}</b>{f.answer}</p>}{f.fix && <p class="sub">{t("wouldBe", { t: f.fix })}</p>}{edit && !other && <div class="row wrap"><button type="button" class="btn sm pri" onClick={() => post(`rule/${f.n}`, { action: "fix" })}>{t("ruleFix")}</button><button type="button" class="btn sm" onClick={() => post(`rule/${f.n}`, { action: "keep" })}>{t("ruleKeep")}</button></div>}</article>)}{!all && disputes.length > 1 && <button type="button" class="btn sm self" onClick={() => setAll(true)}>{t("moreAsk", { n: disputes.length - 1 })}</button>}</section>}
    {w.doc_id && (!blocks ? <p class="lead">{t("loading")}</p> : !blocks.length ? <p class="lead">{t("docGone")}</p> : <><Paper blocks={blocks} w={w} who={who} act={edit ? { busy: going || !!other, ask: (q) => { setQuote(q); document.getElementById("ask-more")?.focus(); } } : undefined} />
      {!going && <div class="row wrap acts"><button type="button" class="btn" onClick={() => copyAll(false)}>{t("copy")}</button><button type="button" class="btn" onClick={() => copyAll(true)}>{t("copyRec")}</button>{edit && <button type="button" class="btn" onClick={share}><Icon n="share" s={18} />{t("shareLink")}</button>}{edit && <button type="button" class="btn" onClick={() => onDoc(w.doc_id!)}>{t("editSelf")}</button>}</div>}
      {link && !going && <div class="cp">{link !== "on" && <div><code>{link}</code><button type="button" class="btn sm" onClick={() => void copy(link)}>{t("copy")}</button></div>}<small>{t("sharedNote")} {edit && <button type="button" class="txt" onClick={async () => { if (await confirmBox(t("unshareQ"), t("unshare"))) void run(async () => { await api("DELETE", s.path(`/works/${w.id}/share`)); setLink(""); toast(t("saved")); }); }}>{t("unshare")}</button>}</small></div>}</>)}
  </div>
  {edit && !going && !other && w.status === "done" && <footer class="composer">{quote && <div class="replying"><span>{t("askAbout")}: {quote}</span><IconBtn n="close" label={t("cancel")} onClick={() => setQuote("")} /></div>}<form class="c-row" onSubmit={(e) => { e.preventDefault(); void askIt(); }}><textarea id="ask-more" rows={1} value={say} maxLength={1000} aria-label={t("askMore")} placeholder={t("askMore")} onInput={(e) => { setSay(e.currentTarget.value); e.currentTarget.style.height = "auto"; e.currentTarget.style.height = Math.min(e.currentTarget.scrollHeight, 168) + "px"; }} onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !matchMedia("(pointer:coarse)").matches) { e.preventDefault(); void askIt(); } }} /><button class="go" aria-label={t("send")} disabled={busy || say.trim().length < 2}><Icon n="send" /></button></form></footer>}
  </section>;
}

// ───────── 링크로 보는 글
export function SharedPage({ token, logo }: { token: string; logo: any }) {
  const [v, setV] = useState<any>(null), [bad, setBad] = useState(false); useEffect(() => { api("GET", "/shared/" + token).then((r) => { setV(r.share); document.title = r.share.title + " · NOKEY"; }).catch(() => setBad(true)); return () => { document.title = "NOKEY"; }; }, []);
  if (bad || !v) return <div class="home"><header>{logo}</header><main class="join">{bad ? <><h1>{t("shareGone")}</h1><a class="btn" href="/">{t("tryNokey")}</a></> : <p class="lead">{t("loading")}</p>}</main></div>;
  const order = Object.keys(v.names), who: Who = (h) => (h === "person" ? { name: t("person"), line: -1 } : { name: v.names[h]?.name || h, line: Math.max(0, order.indexOf(h)) }), n = tally(v.blocks, v.work);
  return <div class="home shr"><header>{logo}<a class="btn sm" href="/">{t("tryNokey")}</a></header><main><div class="sum"><p><b>{t("sumOk", { a: n.ok, b: n.all })}</b>{n.split > 0 && <span class="warn">{t("sumSplit", { n: n.split })}</span>}{n.none > 0 && <span>{t("sumNone", { n: n.none })}</span>}</p><p class="sub">{t("sharedBy", { w: who(v.work.writer).name, r: names(v.work.reviewers, who), t: clock(v.at) })}</p><Legend blocks={v.blocks} w={v.work} who={who} /></div><Paper blocks={v.blocks} w={v.work} who={who} /><p class="sub">{t("aiNotice")}</p></main></div>;
}
