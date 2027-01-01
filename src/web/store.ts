import { useEffect, useReducer } from "preact/hooks";
import * as Y from "yjs";
import type { Work } from "../shared/work";
import { errText, lang, t } from "./i18n";

export type Agent = { id: string; handle: string; name: string; role: string; freedom: string; via: string; manifest_id: string; provider: string; docs: string; status: string; enabled: boolean; pos: number; line: number; retry_at: number | null; last_seen: number | null; last_error: string | null; webhook: string | null; online: boolean | null; model?: string | null };
export type Msg = { seq: number; id: string; who: "human" | "ai" | "system"; handle: string; name: string; kind: string; body: string; refs: { type: string; value: string }[]; reply_to: string | null; task_id: string | null; verdict: string; meta: any; idem: string | null; created: number; local?: "sending" | "waiting" | "failed" };
export type Task = { id: string; message_id: string; agent_id: string; status: string; reply_id: string | null; from_task: string | null; error: string | null; created: number; updated: number };
export type Doc = { id: string; title: string; status: string; version: number; updated_by: string; updated: number };
export type Fact = { id: string; claim: string; source: string; note: string; status: string; by: string; checked_by: string | null; updated: number };
export type Member = { uid: string; handle: string; name: string; role: string };
export type Approval = { id: string; kind: string; by: string; data: any; status: string; created: number };

export class ApiError extends Error { constructor(public code: string, public status: number) { super(code); } }
export async function api<T = any>(method: string, path: string, body?: any, headers: Record<string, string> = {}): Promise<T> {
  const r = await fetch("/v1" + path, { method, credentials: "same-origin", signal: AbortSignal.timeout(20000), headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j: any = await r.json().catch(() => ({})); if (!r.ok) throw new ApiError(j?.error?.code || "internal", r.status); return j;
}

const ls = { get(k: string) { try { return localStorage.getItem(k); } catch { return null; } }, set(k: string, v: string | null) { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* 저장이 막힌 브라우저 */ } } };
export { ls };

export class RoomStore {
  room: any = null; me: Member = null as any; members: Member[] = []; agents: Agent[] = []; docs: Doc[] = []; messages: Msg[] = []; tasks = new Map<string, Task>(); approvals: Approval[] = []; ledger: Fact[] = []; works: Work[] = [];
  online: string[] = []; more = false; seq = 0; state: "loading" | "live" | "offline" | "gone" = "loading"; notice: any = null; streams = new Map<string, string>(); at = new Map<string, { name: string; doc: string; block: string }>();
  private ws: WebSocket | null = null; private subs = new Set<() => void>(); private tries = 0; private timer: any; private beat: any; private closed = false; private lastPong = 0; docLive = new Map<string, DocLive>();
  onReply: ((m: Msg) => void) | null = null;
  constructor(public id: string) {}
  sub(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; }
  private queued = false;
  bump() { if (this.queued) return; this.queued = true; queueMicrotask(() => { this.queued = false; this.subs.forEach((f) => f()); }); }
  path(p = "") { return `/rooms/${this.id}${p}`; }

  async load() {
    try {
      const s = await api("GET", this.path());
      const keep = this.messages.filter((m) => m.local);
      Object.assign(this, { room: s.room, me: s.me, members: s.members, agents: s.agents, docs: s.docs, messages: s.messages, approvals: s.approvals, ledger: s.ledger, works: s.works || [], online: s.online, more: s.more, seq: s.seq });
      this.tasks = new Map(s.tasks.map((x: Task) => [x.id, x]));
      const saved: Msg[] = keep.length ? keep : JSON.parse(ls.get("nk.out." + this.id) || "[]");
      this.messages.push(...saved.filter((m) => !this.messages.some((x) => x.idem === m.idem)));
      this.bump(); this.connect();
    } catch (e: any) { if (e.status === 404 || e.status === 401) this.state = "gone"; else { this.state = "offline"; this.retry(true); } this.bump(); }
  }
  private retry(reload = false) { if (this.closed) return; clearTimeout(this.timer); const wait = Math.min(30000, 600 * 2 ** this.tries++) * (0.7 + Math.random() * 0.6); this.timer = setTimeout(() => (reload || !this.room ? this.load() : this.connect()), wait); }
  connect() {
    if (this.closed) return; clearTimeout(this.timer); this.ws?.close();
    const ws = (this.ws = new WebSocket(`${location.origin.replace(/^http/, "ws")}/v1${this.path("/ws")}?since=${this.seq}`));
    ws.onmessage = (e) => { this.lastPong = Date.now(); if (e.data !== "pong") this.take(JSON.parse(e.data)); };
    ws.onopen = () => { this.lastPong = Date.now(); clearInterval(this.beat); this.beat = setInterval(() => { if (Date.now() - this.lastPong > 65000) ws.close(); else if (ws.readyState === 1) ws.send("ping"); }, 25000); };
    ws.onclose = (e) => { if (this.ws !== ws) return; clearInterval(this.beat); if (e.code === 4003 || e.code === 4004) { this.state = "gone"; this.bump(); return; } this.state = "offline"; this.docLive.forEach((d) => d.offline()); this.bump(); this.retry(); };
  }
  close() { this.closed = true; clearTimeout(this.timer); clearTimeout(this.again); clearInterval(this.beat); this.ws?.close(); this.docLive.forEach((d) => d.destroy()); }
  wake() { if (this.state === "offline") { this.tries = 0; this.room ? this.connect() : this.load(); } else void this.flush(); }
  raw(o: any) { if (this.ws?.readyState === 1) { this.ws.send(JSON.stringify(o)); return true; } return false; }

  private take(o: any) {
    if (o.t === "hello") {
      this.tries = 0; if (o.reset) { this.seq = o.seq; void this.load(); return; }
      for (const e of o.events) this.apply(e, true); this.seq = Math.max(this.seq, o.seq); this.state = "live"; this.docLive.forEach((d) => d.open()); void this.flush();
    } else if (o.t === "ev") { if (o.seq <= this.seq) return; this.seq = o.seq; this.apply(o, false); }
    else if (o.t === "reset") void this.load();
    else if (o.t === "online") this.online = o.uids;
    else if (o.t === "stream") this.streams.set(o.task_id, o.text);
    else if (o.t === "at") { if (o.doc) this.at.set(o.uid, o); else this.at.delete(o.uid); }
    else if (o.t?.startsWith("doc.")) { this.docLive.get(o.id)?.take(o); return; }
    this.bump();
  }
  private up<T extends { id: string }>(l: T[], x: T) { const i = l.findIndex((y) => y.id === x.id); if (i < 0) l.push(x); else l[i] = x; }
  private apply(e: any, replay: boolean) {
    const x = e.data;
    switch (e.type) {
      case "message": { const i = this.messages.findIndex((m) => m.id === x.id || (x.idem && m.local && m.idem === x.idem)); if (i < 0) { const at = this.messages.findIndex((m) => m.local || m.seq > x.seq); at < 0 ? this.messages.push(x) : this.messages.splice(at, 0, x); if (!replay && x.who !== "human") this.onReply?.(x); } else this.messages[i] = x; if (x.task_id) this.streams.delete(x.task_id); this.saveOut(); break; }
      case "task": this.tasks.set(x.id, x); if (!["queued", "delivered"].includes(x.status)) this.streams.delete(x.id); break;
      case "agent": this.up(this.agents, x); this.agents.sort((a, b) => a.pos - b.pos); break;
      case "agent.gone": this.agents = this.agents.filter((a) => a.id !== x.id); break;
      case "member": { const i = this.members.findIndex((m) => m.uid === x.uid); i < 0 ? this.members.push(x) : (this.members[i] = x); if (x.uid === this.me.uid) this.me = { ...this.me, ...x }; break; }
      case "member.gone": this.members = this.members.filter((m) => m.uid !== x.uid); this.at.delete(x.uid); break;
      case "room": this.room = x; if (this.notice && ["max_turns", "token_cap"].includes(this.notice.reason)) this.notice = null; break;
      case "doc": this.up(this.docs, x); break; case "doc.gone": this.docs = this.docs.filter((d) => d.id !== x.id); break;
      case "ledger": this.up(this.ledger, x); this.ledger.sort((a, b) => b.updated - a.updated); break; case "ledger.gone": this.ledger = this.ledger.filter((l) => l.id !== x.id); break;
      case "approval": if (x.status === "pending") this.up(this.approvals, x); else this.approvals = this.approvals.filter((a) => a.id !== x.id); break;
      case "work": this.up(this.works, x); break;
      case "notice": this.notice = x; if (!replay) this.onReply?.({ who: "system", body: t("n_" + x.reason, { h: x.handle }) } as any); break;
    }
  }

  // 누른 사람의 화면이 먼저 바뀌게 한다. 더 새 소식이 이미 와 있으면 그쪽을 남긴다.
  takeWork(w: Work) { const old = this.works.find((x) => x.id === w.id); if (!old || old.updated <= w.updated) { this.up(this.works, w); this.bump(); } }

  // ───────── 보내기: 끊겨 있으면 이 기기에 두었다가 이어서 보낸다
  private saveOut() { const p = this.messages.filter((m) => m.local); ls.set("nk.out." + this.id, p.length ? JSON.stringify(p.slice(-50)) : null); }
  send(body: string, reply_to: string | null) {
    const idem = crypto.randomUUID(); this.messages.push({ seq: 9e15, id: "local-" + idem, who: "human", handle: this.me.handle, name: this.me.name, kind: "message", body, refs: [], reply_to, task_id: null, verdict: "", meta: null, idem, created: Date.now(), local: this.state === "live" ? "sending" : "waiting" });
    this.saveOut(); this.bump(); void this.flush();
  }
  private flushing = false; private again: any;
  async flush() {
    if (this.flushing || this.closed) return; this.flushing = true;
    try {
      for (const m of this.messages.filter((x) => x.local === "sending" || x.local === "waiting")) {
        try { const r = await api("POST", this.path("/messages"), { body: m.body, reply_to: m.reply_to || undefined }, { "Idempotency-Key": m.idem! }); const i = this.messages.findIndex((x) => x.id === m.id); if (i >= 0) this.messages.splice(i, 1); if (!this.messages.some((x) => x.id === r.message.id)) { const at = this.messages.findIndex((x) => x.local || x.seq > r.message.seq); at < 0 ? this.messages.push(r.message) : this.messages.splice(at, 0, r.message); } }
        catch (e: any) { if (e instanceof ApiError) { m.local = "failed"; toast(errText(e.code)); } else { m.local = "waiting"; this.saveOut(); this.bump(); clearTimeout(this.again); this.again = setTimeout(() => void this.flush(), 5000); break; } }
        this.saveOut(); this.bump();
      }
    } finally { this.flushing = false; }
  }
  resend(m: Msg) { m.local = "sending"; this.bump(); void this.flush(); }
  dropLocal(m: Msg) { this.messages = this.messages.filter((x) => x !== m); this.saveOut(); this.bump(); }
  async older() { const first = this.messages.find((m) => !m.local); const r = await api("GET", this.path("/messages?before=" + (first?.seq ?? 0))); this.messages = [...r.messages, ...this.messages]; for (const x of r.tasks) if (!this.tasks.has(x.id)) this.tasks.set(x.id, x); this.more = r.more; this.bump(); }
  agent(id: string) { return this.agents.find((a) => a.id === id); }
  byHandle(h: string) { return this.agents.find((a) => a.handle === h); }
  openTasks() { return [...this.tasks.values()].filter((x) => ["queued", "delivered", "blocked", "failed", "limited"].includes(x.status) && this.agent(x.agent_id)).sort((a, b) => a.created - b.created); }
  canEdit() { return this.me?.role !== "viewer"; } owner() { return this.me?.role === "owner"; }
  doc(id: string) { let d = this.docLive.get(id); if (!d) { d = new DocLive(this, id); this.docLive.set(id, d); } return d; }
}

const enc = (u: Uint8Array) => { let s = ""; for (let i = 0; i < u.length; i += 8192) s += String.fromCharCode(...u.subarray(i, i + 8192)); return btoa(s); };
const dec = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export class DocLive {
  y = new Y.Doc(); ready = false; status: "saved" | "saving" | "offline" = "saving"; error = ""; undo: Y.UndoManager; private subs = new Set<() => void>(); private pend: Uint8Array[] = []; private timer: any;
  constructor(private s: RoomStore, public id: string) {
    const kept = ls.get("nk.doc." + id); if (kept) try { Y.applyUpdate(this.y, dec(kept), "remote"); this.ready = this.y.getMap("blocks").size > 0; } catch { ls.set("nk.doc." + id, null); }
    this.undo = new Y.UndoManager(this.y.getMap("blocks"), { captureTimeout: 600, trackedOrigins: new Set([null, "local"]) });
    this.y.on("update", (u: Uint8Array, origin: any) => { if (origin !== "remote") { this.pend.push(u); this.status = "saving"; clearTimeout(this.timer); this.timer = setTimeout(() => this.push(), 120); } this.bump(); });
    this.open();
  }
  sub(f: () => void) { this.subs.add(f); return () => { this.subs.delete(f); }; } bump() { this.subs.forEach((f) => f()); }
  open() { this.s.raw({ t: "doc.open", id: this.id, sv: enc(Y.encodeStateVector(this.y)) }); }
  private push() {
    if (!this.pend.length) return; const u = Y.mergeUpdates(this.pend);
    if (this.s.raw({ t: "doc.u", id: this.id, u: enc(u) })) { this.pend = []; this.status = "saved"; } else this.offline(); this.bump();
  }
  offline() { if (this.pend.length || this.status === "offline") { this.status = "offline"; ls.set("nk.doc." + this.id, enc(Y.encodeStateAsUpdate(this.y))); } this.bump(); }
  take(o: any) {
    if (o.t === "doc.state") { Y.applyUpdate(this.y, dec(o.u), "remote"); const mine = Y.encodeStateAsUpdate(this.y, dec(o.sv)); if (this.pend.length || this.status === "offline" || ls.get("nk.doc." + this.id)) { if (mine.length > 2) this.s.raw({ t: "doc.u", id: this.id, u: enc(mine) }); } this.pend = []; this.ready = true; this.status = "saved"; ls.set("nk.doc." + this.id, null); }
    else if (o.t === "doc.u") Y.applyUpdate(this.y, dec(o.u), "remote"); else if (o.t === "doc.no") { this.error = o.reason; toast(o.reason === "too_large" ? t("docTooBig") : t("err")); } this.bump();
  }
  destroy() { clearTimeout(this.timer); this.push(); this.y.destroy(); }
}

export function useSub(x: { sub: (f: () => void) => () => void } | null) { const [, f] = useReducer((n: number) => n + 1, 0); useEffect(() => x?.sub(() => f(0)), [x]); }

let toastFn: (s: string) => void = () => {}; export const onToast = (f: (s: string) => void) => { toastFn = f; }; export const toast = (s: string) => toastFn(s);
export async function run<T>(f: () => Promise<T>): Promise<T | undefined> { try { return await f(); } catch (e: any) { toast(errText(e?.code)); return undefined; } }
export async function copy(s: string, quiet = false): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); if (!quiet) toast(t("copied")); return true; } catch {
    const a = document.createElement("textarea"); a.value = s; a.style.position = "fixed"; a.style.opacity = "0"; document.body.append(a); a.select(); const ok = document.execCommand("copy"); a.remove(); if (ok && !quiet) toast(t("copied")); return ok;
  }
}
export { lang };
