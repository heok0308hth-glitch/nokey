import { render } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { fromMarkdown } from "../shared/blocks";
import { keyOf } from "../shared/work";
import { AddAgent } from "./agents";
import { Carry, Chat } from "./chat";
import { Docs } from "./doc";
import { ago, clock, errText, lang, setLang, t } from "./i18n";
import { Facts, RoomPanel } from "./panels";
import { api, ls, onToast, RoomStore, run, toast, useSub, type Msg, type Task } from "./store";
import { Ask, Paper, SharedPage, WorkPane } from "./work";
import { Confirm, confirmBox, Field, Icon, IconBtn, Seg, Sheet, Station, status } from "./ui";
import { SoftLimitNotice, UsageBadge, UsageBody, UsageSheet, useUsage } from "./usage";

let nav: (p: string) => void = () => {};
const go = (p: string) => { history.pushState(null, "", p); nav(p); };
const applyTheme = () => { const v = ls.get("nk.theme"); if (v) document.documentElement.dataset.theme = v; else delete document.documentElement.dataset.theme; };
applyTheme(); setLang(lang);

function App() {
  const [path, setPath] = useState(location.pathname), [me, setMe] = useState<any>(undefined), [cfg, setCfg] = useState<any>({}), [catalog, setCat] = useState<any[]>([]), [, re] = useState(0), [msg, setMsg] = useState("");
  nav = setPath; useEffect(() => { const f = () => setPath(location.pathname); addEventListener("popstate", f); return () => removeEventListener("popstate", f); }, []);
  useEffect(() => { let i: any; onToast((s) => { setMsg(s); clearTimeout(i); i = setTimeout(() => setMsg(""), 3200); }); const why = new URLSearchParams(location.search).get("login"); if (why) { toast(t("l_" + why)); history.replaceState(null, "", location.pathname); } void api("GET", "/config").then(setCfg).catch(() => {}); void api("GET", "/catalog").then((r) => setCat(r.assistants)).catch(() => {}); }, []);
  const reload = () => api("GET", "/me").then((r) => setMe(r)).catch(() => setMe((m: any) => m ?? { me: null })); useEffect(() => { void reload(); }, [path.startsWith("/r/")]);
  const r = path.match(/^\/r\/(r[a-z0-9]{16})$/)?.[1], i = path.match(/^\/i\/([\w]+)$/)?.[1], sh = path.match(/^\/s\/(nkw_\w+)$/)?.[1];
  const page = r ? <Room key={r} id={r} catalog={catalog} me={me} cfg={cfg} /> : sh ? <SharedPage token={sh} logo={<Logo />} /> : i ? <Invite token={i} me={me} /> : path === "/share" ? <Share me={me} /> : me === undefined ? null : <Home data={me} cfg={cfg} reload={reload} relang={(l) => { setLang(l); re((n) => n + 1); }} />;
  return <>{page}<Confirm /><div class={"toast" + (msg ? " on" : "")} role="status">{msg}</div></>;
}

// ───────── 첫 화면
const Logo = () => <span class="logo"><svg width="30" height="30" viewBox="0 0 32 32" aria-hidden="true"><path class="ln lu" d="M8 4v24" /><path class="ln l0" d="M8 8c0 8 10 4 10 12v8" /><circle class="ring l0" cx="18" cy="21" r="5" /><circle class="dot l1" cx="18" cy="21" r="2.2" /></svg>NOKEY</span>;
function Home({ data, cfg, reload, relang }: { data: any; cfg: any; reload: () => void; relang: (l: "ko" | "en") => void }) {
  const [busy, setBusy] = useState(false), [acct, setAcct] = useState(false), [usg, setUsg] = useState(false), rooms: any[] = data.rooms || [], me = data.me;
  const { usage, register } = useUsage(!!me);
  // 방을 여는 것과 일을 맡기는 것을 한 번에 한다. 일을 시작하지 못해도 방은 열리고, 이유는 그 화면이 말한다.
  const open = async (goal: string, o: any) => { setBusy(true); const r = await run(() => api("POST", "/rooms", { goal, title: goal.slice(0, 40), lang })); if (r && o) await run(() => api("POST", `/rooms/${r.room.id}/works`, { goal, mode: o.mode })); setBusy(false); if (r) go("/r/" + r.room.id); };
  const form = <Ask onSend={open} busy={busy} big onRoom={(g) => void open(g, null)} />;
  return <div class="home"><header><Logo /><div class="h-r">{me ? <>{usage && <UsageBadge usage={usage} onClick={() => setUsg(true)} />}<button type="button" class="btn sm ghost" onClick={() => setAcct(true)}>{me.provider === "guest" ? t("account") : me.name}</button></> : cfg.google && <a class="btn sm" href="/auth/google">{t("google")}</a>}</div></header>
    <main>{usage?.soft_limit_reached && <SoftLimitNotice usage={usage} register={register} />}{rooms.length === 0 ? <div class="hero"><div><h1>{t("slogan")}</h1><p class="lead">{t("lede")}</p>{form}<p class="sub">{!me && t("noLogin")}</p></div><Figure /></div>
      : <div class="mine"><h1>{t("yourRooms")}</h1><ul>{rooms.map((r) => <li><button type="button" onClick={() => go("/r/" + r.id)}><b>{r.title}</b><span>{t("r_" + r.role)}</span><time>{ago(r.at)}</time></button></li>)}</ul><h2>{t("giveNew")}</h2>{form}</div>}</main>
    <footer><Prefs relang={relang} /><nav><a href="/privacy">{t("privacy")}</a><a href="/terms">{t("terms")}</a></nav></footer>
    {acct && <Account data={data} cfg={cfg} usage={usage} register={register} reload={reload} onClose={() => setAcct(false)} />}
    {usg && usage && <UsageSheet usage={usage} register={register} onClose={() => setUsg(false)} />}</div>;
}
function Prefs({ relang }: { relang: (l: "ko" | "en") => void }) { const [th, setTh] = useState(ls.get("nk.theme") || "auto"); return <div class="prefs"><Seg label={t("theme")} value={th} onChange={(v) => { setTh(v); ls.set("nk.theme", v === "auto" ? null : v); applyTheme(); }} options={[["auto", t("auto")], ["light", t("light")], ["dark", t("dark")]]} /><Seg label={t("lang")} value={lang} onChange={relang} options={[["ko", "한국어"], ["en", "English"]]} /></div>; }
// 첫 화면의 그림은 실제 완성본과 같은 부품으로 그린다.
function Figure() {
  const b = (id: string, type: any, text: string) => ({ id, type, text }) as any, blocks = [b("a", "h2", t("fg1")), b("b", "p", t("fg2")), b("c", "p", t("fg3")), b("d", "p", t("fg4"))], n: Record<string, [string, number]> = { a: ["Gemma", 0], b: ["GLM", 1], c: ["GPT-OSS", 2] }, mark = (x: any, by: string[]) => [keyOf(x), { by }];
  return <figure class="fig"><Paper blocks={blocks} who={(h) => ({ name: n[h][0], line: n[h][1] })} w={{ marks: Object.fromEntries([mark(blocks[1], ["b", "c"]), mark(blocks[2], ["b"]), mark(blocks[3], ["b"])]), findings: [{ n: 1, by: ["b"], quote: t("fg3"), problem: t("fgP"), fix: "", said: "fix", answer: t("fgA"), why: t("fgW"), state: "fixed", at: keyOf(blocks[2]) }, { n: 2, by: ["c"], quote: t("fg4"), problem: t("fgQ"), fix: "", said: "keep", answer: t("fgK"), why: "", state: "split", at: keyOf(blocks[3]) }] }} /><figcaption>{t("figCap")}</figcaption></figure>;
}
function Account({ data, cfg, usage, register, reload, onClose }: { data: any; cfg: any; usage: any; register: (note?: string) => Promise<boolean>; reload: () => void; onClose: () => void }) {
  const [name, setName] = useState(data.me.name), guest = data.me.provider === "guest", inapp = /; wv\)|FBAN|FBAV|Instagram|KAKAOTALK|Line\//i.test(navigator.userAgent);
  return <Sheet title={t("account")} onClose={onClose}><Field label={t("yourName")}><input class="in" value={name} maxLength={40} onInput={(e) => setName(e.currentTarget.value)} onBlur={() => name.trim() && name !== data.me.name && run(async () => { await api("PATCH", "/me", { name }); reload(); toast(t("saved")); })} /></Field>
    {guest ? <><p class="lead">{t("keepGuest")}</p>{cfg.google && <><a class="btn pri" href="/auth/google">{t("google")}</a>{inapp && <p class="sub">{t("inapp")}</p>}</>}</> : <p class="sub">{data.me.email}</p>}
    {usage && <section class="sec"><h3>{t("usageTitle")}</h3><UsageBody usage={usage} register={register} /></section>}
    <section class="sec"><h3>{t("devices")}</h3><ul class="ppl">{data.sessions.map((s: any) => <li><span>{(s.ua.match(/(Edg|OPR|SamsungBrowser|Chrome|Firefox|Safari)\//)?.[1] || "Browser") + ", " + (s.ua.match(/Android|iPhone|iPad|Windows|Mac OS|Linux/)?.[0] || "")}</span><span class="r">{s.id === data.me.session ? t("thisDevice") : clock(s.last)}</span></li>)}</ul></section>
    <div class="row wrap">{data.sessions.length > 1 && <button type="button" class="btn" onClick={() => run(async () => { await api("DELETE", "/me/sessions/others"); reload(); })}>{t("endOthers")}</button>}{!guest && <button type="button" class="btn" onClick={() => run(async () => { await api("DELETE", "/session"); location.href = "/"; })}>{t("signOut")}</button>}<button type="button" class="btn bad" onClick={async () => { if (await confirmBox(t("delAccountQ"), t("delAccount"))) void run(async () => { await api("DELETE", "/me"); try { localStorage.clear(); } catch { /* 저장이 막힌 브라우저 */ } location.href = "/"; }); }}>{t("delAccount")}</button></div></Sheet>;
}

function Invite({ token, me }: { token: string; me: any }) {
  const [v, setV] = useState<any>(null), [bad, setBad] = useState(""), [name, setName] = useState(""); useEffect(() => { api("GET", "/invites/" + token).then(setV).catch((e) => setBad(errText(e.code))); }, []); useEffect(() => { if (me?.me && !name) setName(me.me.name); }, [me]);
  return <div class="home"><header><Logo /></header><main class="join">{bad ? <><h1>{bad}</h1><button type="button" class="btn" onClick={() => go("/")}>{t("home")}</button></> : !v ? <p class="lead">{t("loading")}</p> : <><h1>{v.title}</h1><p class="lead">{v.goal}</p><p class="sub">{t("joinInfo", { p: v.people, a: v.agents.length })}{v.agents.length ? ` (${v.agents.join(", ")})` : ""}</p><form onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await api("POST", "/invites/" + token, { name: name.trim() || t("guest") }); history.replaceState(null, "", "/"); go("/r/" + r.room.id); }); }}><Field label={t("yourName")}><input class="in" value={name} maxLength={40} required onInput={(e) => setName(e.currentTarget.value)} /></Field><button class="btn pri big">{t("join")}</button></form></>}</main></div>;
}

// 다른 AI 앱의 '공유' 단추에서 돌아온 답을 어느 요청에 붙일지 고른다.
function Share({ me }: { me: any }) {
  const [text, setText] = useState(""), [list, setList] = useState<any[] | null>(null);
  useEffect(() => { void (async () => { try { const c = await caches.open("nk-share"), r = await c.match("/shared"); if (r) { setText(await r.text()); await c.delete("/shared"); } } catch { /* 공유 저장소 없음 */ } })(); }, []);
  useEffect(() => { if (!me?.rooms) return; void (async () => { const out: any[] = []; for (const r of me.rooms.slice(0, 6)) try { const s = await api("GET", "/rooms/" + r.id); for (const x of s.tasks) { const a = s.agents.find((g: any) => g.id === x.agent_id); if (a?.via === "manual" && ["queued", "delivered"].includes(x.status)) out.push({ room: r, x, a, m: s.messages.find((m: Msg) => m.id === x.message_id) }); } } catch { /* 접근 못 하는 방은 건너뛴다 */ } setList(out); })(); }, [me]);
  return <div class="home"><header><Logo /></header><main class="join"><h1>{t("shareT")}</h1><textarea class="in" rows={5} value={text} aria-label={t("reply")} onInput={(e) => setText(e.currentTarget.value)} />{!list ? <p class="lead">{t("loading")}</p> : !list.length ? <p class="lead">{t("shareNone")}</p> : <ul class="hits">{list.map((o) => <li><button type="button" disabled={!text.trim()} onClick={() => run(async () => { await api("POST", `/rooms/${o.room.id}/tasks/${o.x.id}/answer`, { text }); go("/r/" + o.room.id); })}><b>{o.a.name}</b><span>{o.room.title}: {o.m?.body.slice(0, 80)}</span></button></li>)}</ul>}<button type="button" class="btn" onClick={() => go("/")}>{t("home")}</button></main></div>;
}

// ───────── 방
type Tab = "work" | "chat" | "doc" | "facts" | "room";
function Room({ id, catalog, me, cfg }: { id: string; catalog: any[]; me: any; cfg: any }) {
  const s = useMemo(() => new RoomStore(id), [id]), [carry, setCarry] = useState<Task | null>(null), [tab0, setTab] = useState<Tab | null>(null), [doc, setDoc] = useState<string | null>(null), [add, setAdd] = useState(false), [usg, setUsg] = useState(false); useSub(s);
  const signed = !!me?.me, { usage, refresh, register } = useUsage(signed), handoffs = s.messages.filter((m) => m.kind === "handoff").length;
  useEffect(() => { if (signed) refresh(); }, [handoffs, signed]);
  useEffect(() => {
    void s.load(); const wake = () => { if (document.visibilityState === "visible") s.wake(); }; addEventListener("online", wake); document.addEventListener("visibilitychange", wake);
    s.onReply = async (m) => { if (document.visibilityState === "visible" || ls.get("nk.notify") !== "1" || !("Notification" in window) || Notification.permission !== "granted") return; const o = { body: m.body.slice(0, 140), tag: s.id, data: "/r/" + s.id, icon: "/icon-192.png" }, title = m.name ? `${m.name}, ${s.room.title}` : s.room.title; const sw = await navigator.serviceWorker?.getRegistration(); if (sw) void sw.showNotification(title, o); else new Notification(title, o); };
    return () => { removeEventListener("online", wake); document.removeEventListener("visibilitychange", wake); s.close(); };
  }, [s]);
  useEffect(() => { if (s.room) document.title = s.room.title + " · NOKEY"; return () => { document.title = "NOKEY"; }; }, [s.room?.title]);
  if (s.state === "gone") return <div class="home"><header><Logo /></header><main class="join"><h1>{t("notFound")}</h1><button type="button" class="btn" onClick={() => go("/")}>{t("home")}</button></main></div>;
  if (!s.room) return <div class="home"><header><Logo /></header><main class="join"><p class="lead">{t(s.state === "offline" ? "offline" : "loading")}</p></main></div>;
  const busy = (aid: string) => { const l = [...s.tasks.values()].filter((x) => x.agent_id === aid); return l.some((x) => x.status === "delivered") ? "delivered" : l.some((x) => x.status === "queued") ? "queued" : null; };
  const toDoc = (m: Msg) => run(async () => { const d = s.docs.find((x) => x.id === doc) || s.docs[0], ops = [{ op: "append", type: m.kind === "decision" ? "callout" : "h3", text: m.kind === "decision" ? m.body : m.name }, ...(m.kind === "decision" ? [] : fromMarkdown(m.body).map((b) => ({ op: "append", ...b })))].map((o) => ({ ...o, src: m.id })); if (d) await api("PATCH", s.path("/docs/" + d.id), { ops }); else await api("POST", s.path("/docs"), { title: m.name, markdown: m.body }); toast(t("toDocDone")); });
  const jump = (mid: string, did?: string) => { if (did) { setDoc(did); setTab("doc"); return; } setTab("chat"); setTimeout(() => { const e = document.getElementById(mid); if (!e) return; e.scrollIntoView({ block: "center" }); e.classList.add("hit"); setTimeout(() => e.classList.remove("hit"), 1600); }, 60); };
  const tab: Tab = tab0 || (s.works.length || !s.messages.length ? "work" : "chat"), side: Exclude<Tab, "chat"> = tab === "chat" ? "work" : tab, tabs: [Tab, string][] = [["work", "work"], ["chat", "chat"], ["doc", "doc"], ["facts", "fact"], ["room", "gear"]], inWork = new Set(s.works.flatMap((w) => w.steps.map((x) => x.task))), pend = s.openTasks().filter((x) => !inWork.has(x.id)).filter((x) => s.agent(x.agent_id)?.via === "manual" || ["failed", "limited"].includes(x.status)).length + s.approvals.length;
  return <div class={"app t-" + tab}>
    <header class="top"><IconBtn n="back" label={t("home")} onClick={() => go("/")} /><div class="top-t"><h1>{s.room.title}</h1>{!s.room.goal.startsWith(s.room.title) && <p>{s.room.goal}</p>}</div><div class="top-r">{usage && <UsageBadge usage={usage} onClick={() => setUsg(true)} short />}{s.canEdit() && !s.room.guards.stopped && s.agents.some((a) => busy(a.id)) && !(tab === "work" && s.works.some((w) => w.status === "doing")) && <button type="button" class="btn sm stop-b" onClick={() => run(() => api("PATCH", s.path("/guards"), { stopped: true }))}><Icon n="stop" s={16} />{t("pause")}</button>}</div>
      <div class="riders">{s.agents.map((a) => { const st = status(a, busy(a.id)); return <button type="button" class={"rider s-" + st} onClick={() => { if (a.enabled && s.canEdit()) { setTab("chat"); setTimeout(() => dispatchEvent(new CustomEvent("nk:mention", { detail: a.handle })), 30); } else setTab("room"); }}><Station name={a.name} line={a.line} s={26} ring={st} /><span><b>{a.name}</b><small>{t("s_" + st)}</small></span></button>; })}{s.canEdit() && <button type="button" class="rider plus" aria-label={t("addAi")} onClick={() => setAdd(true)}><span class="st plus"><Icon n="plus" s={16} /></span><span><b>{t("addAi")}</b></span></button>}</div>
      {s.state === "offline" && <p class="off" role="status">{t("offline")}</p>}</header>
    {usage?.soft_limit_reached && <SoftLimitNotice usage={usage} register={register} />}
    <main class="body"><Chat s={s} active={tab === "chat"} catalog={catalog} onAdd={() => setAdd(true)} onDoc={toDoc} /><div class="side"><nav class="tabs3">{tabs.filter(([k]) => k !== "chat").map(([k]) => <button type="button" aria-current={side === k} class={side === k ? "on" : ""} onClick={() => setTab(k)}>{t(k)}</button>)}</nav>{side === "work" ? <WorkPane s={s} onAdd={() => setAdd(true)} onCarry={setCarry} onDoc={(d) => { setDoc(d); setTab("doc"); }} /> : side === "doc" ? <Docs s={s} cur={doc} setCur={setDoc} /> : side === "facts" ? <Facts s={s} /> : <RoomPanel s={s} cfg={cfg} catalog={catalog} onAdd={() => setAdd(true)} onJump={jump} />}</div></main>
    <nav class="tabs" aria-label={t("room")}>{tabs.map(([k, i]) => <button type="button" aria-current={tab === k} class={tab === k ? "on" : ""} onClick={() => setTab(k)}><Icon n={i} s={22} /><span>{t(k)}</span>{k === "chat" && pend > 0 && tab !== "chat" && <i class="badge">{pend}</i>}</button>)}</nav>
    {carry && s.agent(carry.agent_id) && <Carry s={s} task={carry} agent={s.agent(carry.agent_id)!} man={catalog.find((c) => c.id === s.agent(carry.agent_id)!.manifest_id)} onClose={() => setCarry(null)} />}
    {add && <AddAgent s={s} cfg={cfg} catalog={catalog} onClose={() => setAdd(false)} />}
    {usg && usage && <UsageSheet usage={usage} register={register} onClose={() => setUsg(false)} />}
  </div>;
}

render(<App />, document.getElementById("app")!);
if ("serviceWorker" in navigator && isSecureContext) void navigator.serviceWorker.register("/sw.js").catch(() => {});
