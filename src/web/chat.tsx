import { memo } from "preact/compat";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { MAX_BODY } from "../shared/uac";
import { ago, clock, refill, t } from "./i18n";
import { Markdown } from "./md";
import { laneX, rail, X0, Y, type Cell } from "./rail";
import { api, copy, run, toast, type Agent, type Msg, type RoomStore, type Task } from "./store";
import { Icon, IconBtn, Sheet, Station } from "./ui";

const cl = (l: number) => (l < 0 ? "lu" : "l" + (l % 8));
export function Rail({ c, w, first }: { c: Cell; w: number; first?: boolean }) {
  return <svg class="rail" width={w} height="100%" aria-hidden="true">
    <line class="trunk" x1={X0} x2={X0} y1={first ? Y : 0} y2="100%" />
    {c.segs.map((s) => {
      const k = "ln " + cl(s.line) + (s.dash ? " dash" : "");
      if (s.kind === "through") return <line class={k} x1={s.x} x2={s.x} y1="0" y2="100%" />;
      if (s.kind === "in") return <><line class={k} x1={s.x} x2={s.x} y1="0" y2={Y} /><path class={k} d={`M${s.x} ${Y}C${s.x} ${Y + 13} ${X0} ${Y + 9} ${X0} ${Y + 23}`} /></>;
      if (s.kind === "swap-in") return <line class={k} x1={s.x} x2={s.x} y1="0" y2={Y} />;
      if (s.kind === "swap-out") return <line class={k} x1={s.x} x2={s.x} y1={Y} y2="100%" />;
      return <><path class={k} d={`M${s.from ?? X0} ${Y}C${s.from ?? X0} ${Y + 14} ${s.x} ${Y + 8} ${s.x} ${Y + 23}`} /><line class={k} x1={s.x} x2={s.x} y1={Y + 23} y2="100%" /></>;
    })}
    {c.swap !== undefined ? <><circle class={"ring " + cl(c.line)} cx={c.dot} cy={Y} r="7" /><circle class={"dot " + cl(c.swap)} cx={c.dot} cy={Y} r="3.4" /></> : <circle class={"dot " + cl(c.line)} cx={c.dot} cy={Y} r="5" />}
  </svg>;
}

type RowP = { m: Msg; c: Cell; w: number; first: boolean; s: RoomStore; quote: string; onReply: (m: Msg) => void; onDoc: (m: Msg) => void; known: (h: string) => number | null; sig: string };
const Row = memo(function Row({ m, c, w, first, s, quote, onReply, onDoc, known }: RowP) {
  const [menu, setMenu] = useState(false), [open, setOpen] = useState(false), body = useRef<HTMLDivElement>(null), [tall, setTall] = useState(false);
  useLayoutEffect(() => { if (body.current) setTall(body.current.scrollHeight > 420); }, [m.body]);
  const a = m.who === "ai" ? s.byHandle(m.handle) : undefined, name = m.who === "ai" ? a?.name || m.name : m.name;
  const judge = (v: string) => run(() => api("POST", s.path(`/messages/${m.id}/verdict`), { verdict: v })), needs = m.who === "ai" && m.kind === "decision" && !m.verdict && !m.meta?.imported;
  if (m.kind === "handoff") {
    const f = s.byHandle(m.meta?.from)?.name || m.meta?.from, to = s.byHandle(m.meta?.to)?.name || m.meta?.to;
    return <li class="m swap" style={{ paddingLeft: w + "px" }}><Rail c={c} w={w} first={first} /><div class="m-b"><p class="swap-t">{t("transfer", { a: f, b: to })}</p><p class="sub">{m.meta?.by ? t("byPerson", { n: m.meta.by }) : t("why_limit", { a: f })}{m.meta?.retry_at ? `, ${t("resetAt", { t: clock(m.meta.retry_at) })}${m.meta.estimated ? ` (${t("resetGuess")})` : ""}` : ""}</p><button type="button" class="txt" aria-expanded={open} onClick={() => setOpen(!open)}>{t("digest")} <Icon n={open ? "up" : "down"} s={14} /></button>{open && <pre class="digest">{m.body}</pre>}</div></li>;
  }
  const act = (f: () => void) => () => { setMenu(false); f(); };
  return <li class={"m " + m.who} style={{ paddingLeft: w + "px" }} id={m.id}><Rail c={c} w={w} first={first} />
    <div class="m-b"><div class="m-h"><b class={m.who === "ai" ? "c-" + cl(a?.line ?? -1) : ""}>{name}</b>{m.kind !== "message" && <span class={"kind k-" + m.kind}>{t("k_" + m.kind)}</span>}{m.verdict && <span class={"verdict " + m.verdict}>{t(m.verdict)}</span>}<time>{m.local ? "" : clock(m.created)}</time>
      {!m.local && <span class="m-m"><IconBtn n="more" label={t("actions")} onClick={() => setMenu(!menu)} />{menu && <><div class="veil" onClick={() => setMenu(false)} /><div class="menu" role="menu">
        {s.canEdit() && <button role="menuitem" onClick={act(() => onReply(m))}>{t("reply")}</button>}<button role="menuitem" onClick={act(() => void copy(m.body))}>{t("copy")}</button>
        {s.canEdit() && <><button role="menuitem" onClick={act(() => onDoc(m))}>{t("toDoc")}</button><button role="menuitem" onClick={act(() => void run(async () => { await api("POST", s.path("/ledger"), { claim: m.body.replace(/\s+/g, " ").slice(0, 580), source: m.refs.find((r) => r.type === "url")?.value }); toast(t("saved")); }))}>{t("toFact")}</button>
          {m.who === "ai" && m.verdict !== "verified" && <button role="menuitem" onClick={act(() => void judge("verified"))}>{t("verify")}</button>}{m.who === "ai" && m.verdict !== "rejected" && <button role="menuitem" onClick={act(() => void judge("rejected"))}>{t("reject")}</button>}</>}
      </div></>}</span>}</div>
      {quote && <p class="quote">{quote}</p>}
      <div ref={body} class={"m-t" + (tall && !open ? " cut" : "")}><Markdown text={m.body} known={known} /></div>
      {tall && <button type="button" class="txt" onClick={() => setOpen(!open)}>{t(open ? "less" : "more")}</button>}
      {m.refs.some((r) => r.type === "url") && <ul class="refs">{m.refs.filter((r) => r.type === "url").map((r) => <li><Markdown text={r.value} /></li>)}</ul>}
      {(m.meta?.late || m.meta?.carried_by || m.meta?.imported) && <p class="sub">{[m.meta.late && t("late"), m.meta.carried_by && t("carried", { n: s.members.find((x) => x.handle === m.meta.carried_by)?.name || m.meta.carried_by }), m.meta.imported && t("imported")].filter(Boolean).join(", ")}</p>}
      {needs && s.canEdit() && <div class="row judge"><button type="button" class="btn sm" onClick={() => judge("verified")}>{t("verify")}</button><button type="button" class="btn sm ghost" onClick={() => judge("rejected")}>{t("reject")}</button></div>}
      {m.local && <p class={"sub" + (m.local === "failed" ? " bad" : "")}>{t(m.local === "sending" ? "sending" : m.local === "waiting" ? "unsent" : "failedSend")}{m.local === "failed" && <> <button type="button" class="txt" onClick={() => s.resend(m)}>{t("retry")}</button> <button type="button" class="txt" onClick={() => s.dropLocal(m)}>{t("del")}</button></>}</p>}
    </div></li>;
}, (p, n) => p.m === n.m && p.sig === n.sig && p.w === n.w && p.quote === n.quote && p.first === n.first);

export function Chat({ s, active, onAdd, catalog, onDoc }: { s: RoomStore; active: boolean; onAdd: () => void; catalog: any[]; onDoc: (m: Msg) => void }) {
  const box = useRef<HTMLDivElement>(null), stick = useRef(true), [unseen, setUnseen] = useState(false), [reply, setReply] = useState<Msg | null>(null), [carry, setCarry] = useState<Task | null>(null), [busy, setBusy] = useState(false), [, tick] = useState(0);
  useEffect(() => { const i = setInterval(() => tick((n) => n + 1), 30000); return () => clearInterval(i); }, []);
  const tasks = [...s.tasks.values()], r = useMemo(() => rail(s.messages, tasks, (id) => s.agent(id)), [s.messages.length, s.messages.at(-1), JSON.stringify(tasks.map((x) => x.id + x.status + x.reply_id)), s.agents.length]);
  const live = s.openTasks(), w = laneX(Math.max(0, r.lanes - 1)) + 17, last = s.messages.at(-1);
  const known = (h: string): number | null => { if (h === "all") return -1; const a = s.byHandle(h); return a ? a.line : s.members.some((m) => m.handle === h) ? -1 : null; };
  useLayoutEffect(() => { const b = box.current; if (!b) return; if (stick.current || last?.local) { b.scrollTop = b.scrollHeight; setUnseen(false); } else setUnseen(true); }, [last?.id, live.length]);
  useLayoutEffect(() => { if (active && box.current && stick.current) box.current.scrollTop = box.current.scrollHeight; }, [active, s.streams.size]);
  const byId = new Map(s.messages.map((m) => [m.id, m]));
  return <section class="chat" aria-label={t("chat")}>
    <div class="scroll" ref={box} onScroll={(e) => { const b = e.currentTarget; stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 90; if (stick.current) setUnseen(false); }}>
      <ol class="line" aria-live="polite" aria-relevant="additions">
        {s.more && <li class="older"><button type="button" class="btn sm" disabled={busy} onClick={async () => { setBusy(true); const b = box.current!, h = b.scrollHeight; await run(() => s.older()); requestAnimationFrame(() => (b.scrollTop = b.scrollHeight - h)); setBusy(false); }}>{t("older")}</button></li>}
        {s.messages.map((m, i) => { const q = m.reply_to && m.kind !== "handoff" && byId.get(m.reply_to), far = q && s.messages[i - 1] !== q; return <Row key={m.idem || m.id} m={m} c={r.cells[i]} w={w} first={i === 0 && !s.more} s={s} known={known} sig={JSON.stringify(r.cells[i]) + (s.byHandle(m.handle)?.name || "") + s.agents.length + s.me.role} quote={q && far ? `${q.name}: ${q.body.replace(/\s+/g, " ").slice(0, 90)}` : ""} onReply={setReply} onDoc={onDoc} />; })}
      </ol>
      {!s.messages.length && <div class="empty"><p>{s.agents.length ? t("empty2", { h: s.agents[0].handle }) : t("empty")}</p>{!s.agents.length && s.canEdit() && <button type="button" class="btn pri" onClick={onAdd}><Icon n="plus" s={18} />{t("addAi")}</button>}</div>}
      {live.length > 0 && <ul class="live" aria-label={t("s_working")}>{live.map((x) => <Live key={x.id} s={s} x={x} w={w} k={r.live} onCarry={setCarry} catalog={catalog} />)}</ul>}
      <Notices s={s} />
    </div>
    {unseen && <button type="button" class="jump" onClick={() => { stick.current = true; box.current!.scrollTo({ top: box.current!.scrollHeight, behavior: "smooth" }); }}>{t("newMsg")} <Icon n="down" s={16} /></button>}
    <Composer s={s} reply={reply} clear={() => setReply(null)} />
    {carry && s.agent(carry.agent_id) && <Carry s={s} task={carry} agent={s.agent(carry.agent_id)!} man={catalog.find((c) => c.id === s.agent(carry.agent_id)!.manifest_id)} onClose={() => setCarry(null)} />}
  </section>;
}

function Live({ s, x, w, k, onCarry, catalog }: { s: RoomStore; x: Task; w: number; k: Map<string, number>; onCarry: (t: Task) => void; catalog: any[] }) {
  const a = s.agent(x.agent_id)!, lanes = [...k.entries()], me = k.get(x.id), hand = a.via === "manual", [move, setMove] = useState(false), text = s.streams.get(x.id), bad = ["failed", "limited"].includes(x.status);
  const label = bad ? t("t_" + x.status) : x.status === "blocked" ? t("t_blocked") : hand ? t(x.status === "queued" ? "t_manual" : "t_manual2") : t("t_" + x.status), order = s.openTasks().map((t) => t.id), mine = order.indexOf(x.id);
  const post = (p: string, b?: any) => run(() => api("POST", s.path(`/tasks/${x.id}/${p}`), b || {}));
  return <li class={"m lv" + (bad ? " bad" : "")} style={{ paddingLeft: w + "px" }}>
    <svg class="rail" width={w} height="100%" aria-hidden="true">{lanes.filter(([id]) => order.indexOf(id) > mine).map(([id, n]) => { const t2 = s.tasks.get(id)!; return <line class={`ln ${cl(s.agent(t2.agent_id)?.line ?? -1)}${t2.status === "delivered" ? "" : " dash"}`} x1={laneX(Math.min(n, 4))} x2={laneX(Math.min(n, 4))} y1="0" y2="100%" />; })}{me !== undefined && <><line class={`ln ${cl(a.line)}${x.status === "delivered" ? "" : " dash"}`} x1={laneX(Math.min(me, 4))} x2={laneX(Math.min(me, 4))} y1="0" y2={Y} />{bad ? <line class="halt" x1={laneX(Math.min(me, 4)) - 6} x2={laneX(Math.min(me, 4)) + 6} y1={Y} y2={Y} /> : <circle class={"open " + cl(a.line)} cx={laneX(Math.min(me, 4))} cy={Y} r="5" />}</>}</svg>
    <div class="m-b"><div class="m-h"><b class={"c-" + cl(a.line)}>{a.name}</b><span class="lv-s">{label}</span><time>{ago(x.updated)}</time></div>
      {text && <div class="m-t stream"><Markdown text={text} /></div>}{x.error && bad && <p class="sub">{x.error}</p>}
      {s.canEdit() && <div class="row">
        {!bad && hand && <button type="button" class="btn sm pri" onClick={() => onCarry(x)}>{t(x.status === "queued" ? "carry" : "bring")}</button>}
        {!bad && a.via === "mcp" && x.status === "queued" && <button type="button" class="btn sm" onClick={() => onCarry(x)}>{t("wake")}</button>}
        {bad && <button type="button" class="btn sm" onClick={() => post("retry")}>{t("again")}</button>}
        {s.agents.filter((g) => g.id !== a.id && g.enabled).length > 0 && <span class="rel"><button type="button" class="btn sm ghost" aria-expanded={move} onClick={() => setMove(!move)}>{t("moveTo")}</button>{move && <><div class="veil" onClick={() => setMove(false)} /><div class="menu left up" role="menu">{s.agents.filter((g) => g.id !== a.id && g.enabled).map((g) => <button role="menuitem" onClick={() => { setMove(false); void post("handoff", { to: g.id }); }}><Station name={g.name} line={g.line} s={20} />{g.name}</button>)}</div></>}</span>}
        <button type="button" class="btn sm ghost" onClick={() => post("cancel")}>{t("cancel")}</button></div>}
    </div></li>;
}

function Notices({ s }: { s: RoomStore }) {
  const n = s.notice, g = s.room.guards, edit = s.canEdit();
  return <div class="notes">
    {s.approvals.map((a) => <div class="note ask" key={a.id}><p>{a.kind === "handoff" ? t("a_handoff", { a: a.by, b: a.data.to_handle, r: a.data.reason }) : t("a_doc", { a: a.by, t: a.data.title })}</p>{a.kind === "doc_edit" && <><pre class="digest">{(a.data.ops || []).map((o: any) => (o.op === "delete" ? "− " + o.id : o.op === "update" ? "± " : "+ ") + (o.text || o.url || "")).join("\n").slice(0, 1500)}</pre>{a.data.note && <p class="sub">{a.data.note}</p>}</>}{edit && <div class="row"><button type="button" class="btn sm pri" onClick={() => run(() => api("POST", s.path("/approvals/" + a.id), { approve: true }))}>{t(a.kind === "handoff" ? "moveIt" : "approve")}</button><button type="button" class="btn sm ghost" onClick={() => run(() => api("POST", s.path("/approvals/" + a.id), { approve: false }))}>{t(a.kind === "handoff" ? "keepIt" : "decline")}</button></div>}</div>)}
    {n && !g.stopped && <div class="note"><p>{t("n_" + n.reason, { h: n.handle, t: refill() })}</p><div class="row">{n.reason === "max_turns" && edit && <button type="button" class="btn sm" onClick={() => run(async () => { await api("POST", s.path("/continue"), {}); s.notice = null; s.bump(); })}>{t("n_goOn")}</button>}<button type="button" class="btn sm ghost" onClick={() => { s.notice = null; s.bump(); }}>{t("close")}</button></div></div>}
    {g.stopped && <div class="note stop"><p>{t("paused")}</p>{s.owner() && <button type="button" class="btn sm" onClick={() => run(() => api("PATCH", s.path("/guards"), { stopped: false }))}>{t("resume")}</button>}</div>}
  </div>;
}

function Composer({ s, reply, clear }: { s: RoomStore; reply: Msg | null; clear: () => void }) {
  const key = "nk.draft." + s.id, [v, setV] = useState(() => { try { return sessionStorage.getItem(key) || ""; } catch { return ""; } }), ta = useRef<HTMLTextAreaElement>(null), [pop, setPop] = useState<{ q: string; from: number } | null>(null), [pick, setPick] = useState(0);
  useEffect(() => { const e = ta.current!; e.style.height = "auto"; e.style.height = Math.min(e.scrollHeight, 168) + "px"; try { sessionStorage.setItem(key, v); } catch { /* 저장이 막힌 브라우저 */ } }, [v]);
  useEffect(() => { if (reply) ta.current?.focus(); }, [reply]);
  useEffect(() => { const f = (e: any) => { setV((x) => (x ? x.replace(/\s*$/, " ") : "") + `@${e.detail} `); ta.current?.focus(); }; addEventListener("nk:mention", f); return () => removeEventListener("nk:mention", f); }, []);
  const on = s.agents.filter((a) => a.enabled), opts = pop ? [...on.map((a) => ({ h: a.handle, n: a.name, l: a.line, r: a.role })), ...(on.length > 1 ? [{ h: "all", n: t("all"), l: -1, r: "" }] : [])].filter((o) => o.h.startsWith(pop.q) || o.n.toLowerCase().startsWith(pop.q)).slice(0, 8) : [];
  const look = (e: HTMLTextAreaElement) => { const m = e.value.slice(0, e.selectionStart).match(/(?:^|[\s(])@([a-z0-9_\-가-힣]*)$/i); setPop(m ? { q: m[1].toLowerCase(), from: e.selectionStart - m[1].length - 1 } : null); setPick(0); };
  const put = (h: string) => { const e = ta.current!, end = e.selectionStart, nv = v.slice(0, pop!.from) + `@${h} ` + v.slice(end), at = pop!.from + h.length + 2; setV(nv); setPop(null); requestAnimationFrame(() => { e.focus(); e.setSelectionRange(at, at); }); };
  const send = () => { const b = v.trim(); if (!b) return; if (b.length > MAX_BODY) return toast(t("e_body_too_long")); s.send(b, reply?.id || null); setV(""); clear(); setPop(null); };
  const edit = s.canEdit(), stopped = s.room.guards.stopped, touch = matchMedia("(pointer:coarse)").matches; if (!edit) return null;
  return <footer class="composer">
    {opts.length > 0 && <div class="pop" role="listbox">{opts.map((o, i) => <button type="button" role="option" aria-selected={i === pick} class={i === pick ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); put(o.h); }}><Station name={o.n} line={o.l} s={24} /><b>{o.n}</b><span>@{o.h}</span></button>)}</div>}
    {reply && <div class="replying"><span>{t("replyTo", { n: reply.name })}: {reply.body.replace(/\s+/g, " ").slice(0, 70)}</span><IconBtn n="close" label={t("cancel")} onClick={clear} /></div>}
    <div class="c-row"><textarea ref={ta} rows={1} value={v} aria-label={t("msgPhNo")} placeholder={on.length ? t("msgPh") : t("msgPhNo")} disabled={stopped} onInput={(e) => { setV(e.currentTarget.value); look(e.currentTarget); }} onClick={(e) => look(e.currentTarget)} onBlur={() => setTimeout(() => setPop(null), 120)}
      onKeyDown={(e) => { if (e.isComposing) return; if (opts.length) { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((pick + (e.key === "ArrowDown" ? 1 : opts.length - 1)) % opts.length); return; } if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); put(opts[pick].h); return; } if (e.key === "Escape") { setPop(null); return; } } if (e.key === "Enter" && !e.shiftKey && !touch) { e.preventDefault(); send(); } }} />
      <button type="button" class="go" aria-label={t("send")} disabled={!v.trim() || stopped} onClick={send}><Icon n="send" /></button></div>
  </footer>;
}

// 연결 수단이 없는 AI에게도 일을 맡기는 통로. 보내는 것도 가져오는 것도 사람이 누른다.
export function Carry({ s, task, agent, man, onClose }: { s: RoomStore; task: Task; agent: Agent; man: any; onClose: () => void }) {
  const [p, setP] = useState<{ prompt: string; wake: string } | null>(null), [ans, setAns] = useState(""), [see, setSee] = useState(false), [busy, setBusy] = useState(false), hand = agent.via === "manual", n = agent.name;
  useEffect(() => { void run(async () => { setP(await api("GET", s.path(`/tasks/${task.id}/carry`))); }); }, []);
  const text = p ? (hand ? p.prompt : p.wake) : "", link = man?.open ? (man.open as string) : "", fits = link.includes("{q}") && encodeURIComponent(text).length < 6000, href = link.replace("{q}", fits ? encodeURIComponent(text) : "").replace(/\?q=$/, "");
  const sent = () => { if (hand && task.status === "queued") void api("POST", s.path(`/tasks/${task.id}/carry`), {}).catch(() => {}); };
  const post = async () => { setBusy(true); const r = await run(() => api("POST", s.path(`/tasks/${task.id}/answer`), { text: ans })); setBusy(false); if (r) onClose(); };
  if (!p) return <Sheet title={t(hand ? "carryT" : "wakeT", { n })} onClose={onClose}><p class="lead">{t("loading")}</p></Sheet>;
  return <Sheet title={t(hand ? "carryT" : "wakeT", { n })} onClose={onClose}>
    <p class="lead">{t(hand ? "carry1" : "wake1", { n })}</p>{!hand && <blockquote class="wake">{p.wake}</blockquote>}
    <div class="row wrap">{href && <a class="btn pri" href={href} target="_blank" rel="noopener noreferrer" onClick={() => { sent(); void copy(text, true); toast(t("openNote", { n })); }}>{t("openIn", { n })}</a>}{"share" in navigator && <button type="button" class={"btn" + (href ? "" : " pri")} onClick={() => void navigator.share({ text }).then(sent).catch(() => {})}><Icon n="share" s={18} />{t("share")}</button>}<button type="button" class="btn" onClick={() => { sent(); void copy(text); }}>{t("copyTask")}</button></div>
    {hand && <><button type="button" class="txt" aria-expanded={see} onClick={() => setSee(!see)}>{t("seeTask")} <Icon n={see ? "up" : "down"} s={14} /></button>{see && <pre class="digest tall">{p.prompt}</pre>}
      <hr /><Field2 label={t("pasteHere", { n })} note={t("carry2")}><textarea class="in" rows={6} value={ans} onInput={(e) => setAns(e.currentTarget.value)} /></Field2>
      <div class="row end">{"clipboard" in navigator && <button type="button" class="btn" onClick={async () => { try { setAns(await navigator.clipboard.readText()); } catch { toast(t("err")); } }}>{t("paste")}</button>}<button type="button" class="btn pri" disabled={!ans.trim() || busy} onClick={post}>{t("postReply")}</button></div></>}
  </Sheet>;
}
const Field2 = ({ label, note, children }: any) => <label class="field"><span>{label}</span>{children}<small>{note}</small></label>;
