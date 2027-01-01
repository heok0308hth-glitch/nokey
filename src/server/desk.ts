// 맡긴 일을 굴리는 쪽. 단계 하나는 방의 작업(task) 하나로 배달되므로, 기본 AI뿐 아니라 커넥터로 들어온 AI나 복사해서 물어보는 AI도 같은 자리에 앉는다.
// 규칙: 쓴 AI와 다른 회사의 AI만 확인한다. 고치기는 한 바퀴만 돈다. 갈린 것은 사람에게 남긴다.
import { fromMarkdown, toMarkdown, type Block, type Op } from "../shared/blocks";
import { diff, draftPrompt, keyOf, morePrompt, plain, readDraft, readFindings, pickJson, readRecheck, readRevise, recheckPrompt, reviewPrompt, revisePrompt, sealOf, spotPrompt, titleOf, type Finding, type Step, type StepKind, type Work } from "../shared/work";
import { Board, composePrompt, Dispatch, Gate, parsePlan, partPrompt, planPrompt, playbook, type Plan } from "../shared/ensemble";
import { err, id, json, ok, str, type Res, type Row } from "./util";

export type Host = {
  q: (s: string, ...a: any[]) => Row[]; one: (s: string, ...a: any[]) => Row | undefined; get: (k: string) => any;
  emit: (t: string, d: any) => void; audit: (a: string, b: string, c?: string) => void;
  say: (uid: string, body: string, meta: any) => Row; task: (mid: string, a: Row, step: string) => Row; setTask: (t: string, s: string, x?: any) => void;
  newDoc: (title: string, by: string, b: Partial<Block>[]) => Row; editDoc: (d: string, ops: Op[], by: string) => Res; blocks: (d: string) => Block[] | null;
  auto: (a: Row) => boolean; material: () => string;
};
const MAX_TRIES = 2, MAX_PARTS = 3;
export const OUT_MAX: Record<StepKind, number> = { plan: 800, part: 900, draft: 2400, review: 900, revise: 3000, recheck: 700, spot: 700 };
const OPEN_PROVIDERS = ["custom", "local", ""];

export class Desk {
  constructor(private h: Host) {}
  load(wid: string): Work | null { const r = this.h.one("select data from works where id=?", wid); return r ? json(r.data, null) : null; }
  list(): Work[] { return this.h.q("select data from works order by created desc limit 30").map((r) => this.pub(json(r.data, null)!)).reverse(); }
  pub(w: Work) { const { first, plan: _pl, ...x } = w; return { ...x, steps: w.steps.map(({ base: _b, part: _p, out: _o, ...s }) => s), has_first: !!first }; }
  private save(w: Work) { w.updated = Date.now(); this.h.q("insert into works(id,data,created) values(?,?,?) on conflict(id) do update set data=excluded.data", w.id, JSON.stringify(w), w.created); this.h.emit("work", this.pub(w)); }
  stepOf(taskId: string): { w: Work; s: Step } | null { const r = this.h.one("select * from work_steps where task_id=?", taskId); const w = r && this.load(r.work_id), s = w?.steps.find((x) => x.id === r!.step_id); return w && s && s.task === taskId ? { w, s } : null; }
  owns(taskId: string) { return !!this.h.one("select 1 from work_steps where task_id=?", taskId); }

  // ───────── 자리 정하기
  private agents() { return this.h.q("select * from agents where enabled=1 order by pos"); }
  private other(a: Row, b: Row) { return a.id !== b.id && (a.provider !== b.provider || OPEN_PROVIDERS.includes(a.provider || "")); }
  // 실제로 써 본 결과. 성공률이 낮은 AI는 뒤로 미룬다. 오래된 기록은 옅어진다.
  private mark(a: Row, good: boolean) { const s = json(this.h.one("select v from meta where k=?", "rate:" + a.id)?.v, { ok: 0, bad: 0 }); good ? s.ok++ : s.bad++; if (s.ok + s.bad > 20) { s.ok *= 0.8; s.bad *= 0.8; } this.h.q("insert into meta values(?,?) on conflict(k) do update set v=excluded.v", "rate:" + a.id, JSON.stringify(s)); }
  private rate(a: Row): number { const s = json(this.h.one("select v from meta where k=?", "rate:" + a.id)?.v, { ok: 0, bad: 0 }); return (s.ok + 2) / (s.ok + s.bad + 2.5); }
  private order = (a: Row, b: Row) => (a.via === "free" ? 1 : 0) - (b.via === "free" ? 1 : 0) || Math.round((this.rate(b) - this.rate(a)) * 5) || a.pos - b.pos;
  // 직접 연결한 AI가 기본 AI보다 대개 세므로 먼저 앉힌다. 지금 바로 답할 수 있는 AI만 저절로 고른다.
  team(): { writer?: Row; reviewers: Row[] } {
    const ready = this.agents().filter((a) => this.h.auto(a)).sort(this.order), writer = ready[0]; if (!writer) return { reviewers: [] };
    const reviewers: Row[] = []; for (const a of ready) if (reviewers.length < 2 && this.other(a, writer) && reviewers.every((r) => this.other(a, r))) reviewers.push(a); return { writer, reviewers };
  }
  async start(uid: string, handle: string, b: any): Promise<Res> {
    const goal = str(b.goal, 3000); if (goal.length < 4) return err(400, "empty_goal", "Say what you need in a sentence");
    if (this.list().some((w) => w.status === "doing")) return err(409, "work_busy", "Finish or stop the current work first");
    const find = (x: any) => this.agents().find((a) => a.id === x), auto = this.team(), writer = b.writer ? find(b.writer) : auto.writer; if (!writer) return err(409, "no_team", "No assistant can answer right now");
    const picked: Row[] = Array.isArray(b.reviewers) ? b.reviewers.map(find).filter(Boolean).slice(0, 2) : this.agents().filter((a) => this.h.auto(a) && this.other(a, writer)).sort(this.order).filter((a, i, l) => l.findIndex((x) => !this.other(a, x) || x.id === a.id) === i).slice(0, 2);
    if (!picked.length) return err(409, "no_reviewer", "Checking needs an assistant from another company"); if (picked.some((r) => !this.other(r, writer))) return err(400, "same_company", "The checker has to be from a different company than the writer");
    const wid = id("w_"), now = Date.now(), m = this.h.say(uid, goal, { work: wid });
    const w: Work = { id: wid, message_id: m.id, goal, title: str(goal, 60), status: "doing", writer: writer.handle, reviewers: picked.map((r) => r.handle), steps: [], findings: [], marks: {}, created: now, updated: now };
    this.h.audit(handle, "work.start", wid); this.save(w);
    // 셋 이상이면 진행자가 계획을 세우고 나머지가 조각을 맡는다. 둘뿐이거나 짧게 부탁했으면 바로 쓴다. 진행자는 글을 쓰지 않으므로 나중에 확인도 맡는다.
    const center = b.mode === "quick" || !this.h.auto(writer) ? undefined : picked.find((r) => this.h.auto(r)); if (center && this.hands(writer, picked).length >= 3) { w.center = center.handle; this.add(w, "plan", center); } else this.add(w, "draft", writer);
    return ok({ work: this.pub(this.load(wid)!) }, 201);
  }
  private hands(writer: Row, rs: Row[]) { const out = [writer, ...rs].filter((a) => this.h.auto(a)); return out.filter((a, i) => out.findIndex((x) => x.id === a.id) === i); }
  private team3(w: Work) { return [w.writer, ...w.reviewers].map((h) => this.h.one("select * from agents where handle=? and enabled=1", h)).filter((a): a is Row => !!a && this.h.auto(a)); }
  // 계획대로 조각을 나눈다. 서로 기다리지 않는 조각은 함께 시작한다.
  private deal(w: Work, plan: Plan) {
    const team = this.team3(w).map((a) => ({ key: a.id as string, name: a.name as string, a })), who = Dispatch.assign(plan.parts, team, team.find((m) => m.a.handle === w.center), (m) => 7 * this.rate(m.a) + 1, (p) => p.who);
    plan.parts.forEach((p, i) => { p.who = who[i]?.a.handle || w.writer; }); w.plan = plan; w.board = []; this.save(w); this.launch(w);
  }
  private launch(w: Work) {
    const of = (id: string) => w.steps.filter((s) => s.kind === "part" && s.pid === id), settled = (id: string) => of(id).length > 0 && of(id).every((s) => s.status !== "doing"); let all = true;
    for (const p of w.plan!.parts) { if (of(p.id).length) { if (!settled(p.id)) all = false; continue; } all = false; if (!p.after.every(settled)) continue; const a = this.h.one("select * from agents where handle=? and enabled=1", p.who) || this.team().writer; if (!a) return this.stuck(w, "no_team"); this.add(w, "part", a, { pid: p.id, title: p.title }); w = this.load(w.id)!; }
    if (!all) return; const a = this.h.one("select * from agents where handle=? and enabled=1", w.writer) || this.team().writer; if (!a) return this.stuck(w, "no_team"); this.add(w, "draft", a);
  }
  private mat(w: Work, ids: string[], max: number): string { const got = ids.map((i) => w.steps.find((s) => s.kind === "part" && s.pid === i && s.out)).filter((s): s is Step => !!s); return got.map((s) => `[${s.pid}] ${s.title}\n${s.out!.slice(0, Math.floor(max / got.length))}`).join("\n\n"); }
  private add(w: Work, kind: StepKind, a: Row, o: Partial<Step> = {}) {
    const s: Step = { id: id("s_"), kind, agent: a.id, who: a.handle, provider: a.provider || "", status: "doing", task: "", tries: 0, at: Date.now(), ...o }; w.steps.push(s); this.send(w, s, a);
  }
  // 작업 번호를 먼저 적어 두어야, 배달되는 순간 만들어지는 부탁 글이 이 단계의 것이 된다.
  private send(w: Work, s: Step, a: Row) { s.agent = a.id; s.who = a.handle; s.provider = a.provider || ""; s.status = "doing"; s.at = Date.now(); delete s.end; this.save(w); this.h.task(w.message_id, a, `${w.id}:${s.id}`); }
  bind(key: string, taskId: string) { const [wid, sid] = key.split(":"), w = this.load(wid), s = w?.steps.find((x) => x.id === sid); if (!w || !s) return; s.task = taskId; this.h.q("insert or replace into work_steps values(?,?,?)", taskId, wid, sid); this.save(w); }

  // ───────── 단계마다 건네는 글
  private text(w: Work): string { const b = w.doc_id && this.h.blocks(w.doc_id); return b ? toMarkdown(b).trim() : ""; }
  prompt(w: Work, s: Step): string {
    const ko = this.h.get("lang") === "ko", t = s.base ?? this.text(w), again = s.note ? `${ko ? "지난 답은 쓸 수 없었다" : "Your last answer could not be used"} (${s.note}). ${ko ? "아래 형식을 그대로 지켜 끝까지 답하라." : "Follow the format below exactly and finish the whole answer."}\n\n` : "";
    if (s.part) return morePrompt(w.goal, s.part, ko);
    const lang = ko ? "Korean" : "the language of the goal", name = (h: string) => this.h.one("select name from agents where handle=?", h)?.name || h;
    if (s.kind === "plan") return again + planPrompt(w.goal, [...new Set([w.writer, ...w.reviewers].filter((h) => h !== s.who))].map(name), lang, MAX_PARTS);
    if (s.kind === "part") { const p = w.plan!.parts.find((x) => x.id === s.pid)!; return again + partPrompt(w.goal, p, this.mat(w, p.after, 4000), Board.digest(w.board || []), lang); }
    if (s.kind === "draft") { const got = w.plan ? this.mat(w, w.plan.parts.map((p) => p.id), 7000) : ""; return again + draftPrompt(w.goal, ko, [this.h.material(), got && composePrompt(w.goal, w.plan!, got, Board.digest(w.board || [], 1200))].filter(Boolean).join("\n\n")); }
    if (s.kind === "review") return again + reviewPrompt(w.goal, t, ko);
    if (s.kind === "revise") return again + revisePrompt(w.goal, t, w.findings.filter((f) => s.only?.includes(f.n)), ko, w.findings.some((f) => s.only?.includes(f.n) && f.ruled_by));
    if (s.kind === "recheck") return again + recheckPrompt(w.goal, t, w.findings.filter((f) => s.only?.includes(f.n)), ko);
    return again + spotPrompt(w.goal, t, fromMarkdown(t).filter((b) => sealOf(b, w).state === "none").map((b) => plain(b).slice(0, 400)).slice(0, 20), ko);
  }

  // ───────── 답 받기. 쓸 수 없는 답이면 이유를 돌려준다.
  take(taskId: string, a: Row, raw: string, cut = false): { ok: boolean; why?: string } {
    const hit = this.stepOf(taskId); if (!hit || hit.s.status !== "doing" || hit.w.status !== "doing") return { ok: false, why: "closed" }; const { w, s } = hit;
    const whole = s.part ? Gate.join(s.part, raw) : raw; cut ||= ["draft", "revise"].includes(s.kind) && raw.length > 400 && !!Gate.truncated(whole);
    if (cut && ["draft", "revise"].includes(s.kind) && (s.parts || 0) < 2) { s.part = whole; s.parts = (s.parts || 0) + 1; this.h.setTask(taskId, "done"); this.send(w, s, a); return { ok: true }; }
    const bad = this.read(w, s, a, whole, cut); this.mark(a, !bad); if (bad) return { ok: false, why: bad }; delete s.part;
    s.status = "done"; s.end = Date.now(); delete s.note; delete s.error; this.save(w); this.h.setTask(taskId, "done"); this.next(this.load(w.id)!); return { ok: true };
  }
  private seal(w: Work, text: string, who: string) { for (const b of fromMarkdown(text)) { const k = keyOf(b); if (k) { const m = (w.marks[k] ||= { by: [] }); if (!m.by.includes(who)) m.by.push(who); } } }
  private add1(w: Work, who: string, f: { quote: string; problem: string; fix: string }, state: Finding["state"]) {
    const same = w.findings.find((x) => x.state === state && x.quote.replace(/\s/g, "") === f.quote.replace(/\s/g, "")); if (same) { if (!same.by.includes(who)) { same.by.push(who); if (same.problem !== f.problem) same.problem = `${same.problem} / ${f.problem}`.slice(0, 600); } return; }
    w.findings.push({ n: Math.max(0, ...w.findings.map((x) => x.n)) + 1, by: [who], ...f, state });
  }
  private read(w: Work, s: Step, a: Row, raw: string, cut: boolean): string | null {
    const now = s.base ?? this.text(w);
    if (s.kind === "plan") { const p = parsePlan(raw, w.goal, MAX_PARTS); if (!p) return "format"; w.plan = p; return null; }
    if (s.kind === "part") { const { body, notes } = Board.split(raw); if (body.replace(/\s/g, "").length < 30) return "short"; if (Gate.echo(body, this.prompt(w, { ...s, note: undefined }))) return "echo"; s.out = body.slice(0, 6000); for (const [k, t] of notes) Board.add((w.board ||= []), a.handle, k, t); return null; }
    if (s.kind === "draft") { const d = readDraft(raw, cut); if (!d.text) return d.bad!; w.first = d.text; w.title = titleOf(d.text, w.goal); w.writer = a.handle; w.doc_id = this.h.newDoc(w.title, a.handle, fromMarkdown(d.text)).id; return null; }
    if (s.kind === "review" || s.kind === "spot") { const r = readFindings(pickJson(raw), now, s.kind === "spot" ? 3 : 4); if (!r) return "format"; for (const f of r.list) this.add1(w, a.handle, f, s.kind === "spot" ? "split" : "open"); this.seal(w, now, a.handle); s.error = undefined; return null; }
    if (s.kind === "revise") {
      const fs = w.findings.filter((f) => s.only?.includes(f.n)), r = readRevise(raw, fs, now, cut); if (!r.text) return r.bad!;
      const was = this.h.blocks(w.doc_id!) || [], next = fromMarkdown(r.text), g = this.swap(w, next, a.handle); if (!g) return "format";
      for (const f of w.findings) if (f.at && g[f.at]) f.at = g[f.at];
      for (const f of fs) { const x = r.answers!.get(f.n)!; f.said = x.said; f.answer = x.answer; f.state = "claimed"; const old = f.quote && was.find((b) => plain(b).replace(/\s/g, "").includes(f.quote.replace(/\s/g, ""))); const k = old && keyOf(old); if (k) f.at = g[k] || k; }
      return null;
    }
    const mine = w.findings.filter((f) => s.only?.includes(f.n)), r = readRecheck(raw, mine, now); if (!r) return "format";
    for (const f of mine) { const x = r.results.get(f.n); if (!x) continue; f.why = x.why; f.state = f.ruled_by ? "ruled" : x.ok ? (f.said === "keep" ? "kept" : "fixed") : "split"; }
    for (const f of r.found) this.add1(w, a.handle, f, "split"); this.seal(w, now, a.handle); return null;
  }
  // 안 바뀐 문단은 그대로 두고 바뀐 곳만 갈아 끼운다.
  private swap(w: Work, next: Partial<Block>[], by: string): Record<string, string> | null {
    const was = this.h.blocks(w.doc_id!); if (!was) return null; const { keep, gap } = diff(was, next), ops: any[] = [], stay = new Map(keep.map(([i, j]) => [j, was[i].id]));
    let run: Partial<Block>[] = [], after: string | undefined; const flush = () => { if (run.length) ops.push({ op: "markdown", text: toMarkdown(run as Block[]), ...(after ? { after } : { first: true }) }); run = []; };
    next.forEach((b, j) => { const k = stay.get(j); if (k) { flush(); after = k; } else run.push(b); }); flush();
    const kept = new Set(keep.map(([i]) => was[i].id)); for (const b of was) if (!kept.has(b.id)) ops.push({ op: "delete", id: b.id });
    if (!ops.length) return gap; for (let i = 0; i < ops.length; i += 150) if (this.h.editDoc(w.doc_id!, ops.slice(i, i + 150), by).status !== 200) return null; return gap;
  }

  // ───────── 다음 단계
  private next(w: Work) {
    if (w.status !== "doing") return; const last = w.steps.at(-1)!; if (last.kind === "part") return this.launch(w); if (w.steps.some((s) => s.status === "doing")) return; if (last.kind === "plan") return this.deal(w, w.plan || playbook(w.goal)); const agent = (h: string) => this.h.one("select * from agents where handle=? and enabled=1", h);
    if (last.kind === "draft") { const rs = w.reviewers.map(agent).filter((r): r is Row => !!r); if (!rs.length) return this.stuck(w, "no_reviewer"); const now = this.text(w); for (const r of rs) this.add(w = this.load(w.id)!, "review", r, { base: now }); return; }
    if (last.kind === "review") { if (!w.steps.some((s) => s.kind === "review" && s.status === "done")) return this.stuck(w, last.error || "no_reviewer"); return this.revise(w); }
    if (last.kind === "revise" && last.status === "done") return this.recheck(w, last.only!);
    return this.finish(w);
  }
  private revise(w: Work) { const only = w.findings.filter((f) => f.state === "open").map((f) => f.n), a = this.h.one("select * from agents where handle=? and enabled=1", w.writer) || this.team().writer; if (!only.length) return this.finish(w); if (!a) return this.stuck(w, "no_team"); this.add(w, "revise", a, { only, base: this.text(w) }); }
  private recheck(w: Work, only: number[]) {
    const now = this.text(w), by = new Map<string, number[]>(); for (const n of only) { const f = w.findings.find((x) => x.n === n)!; for (const h of f.by) by.set(h, [...(by.get(h) || []), n]); }
    // 둘이 같은 곳을 짚었으면 앞사람이 대표로 본다. 부를 수 없게 된 AI의 지적은 '재확인 전'으로 남는다.
    const seen = new Set<number>(); let sent = false; for (const [h, ns] of by) { const a = this.h.one("select * from agents where handle=? and enabled=1", h), mine = ns.filter((n) => !seen.has(n)); if (!a || !mine.length) continue; mine.forEach((n) => seen.add(n)); sent = true; this.add((w = this.load(w.id)!), "recheck", a, { only: mine, base: now }); } if (sent) return;
    // 사람이 부탁해 고친 곳은 지적한 AI가 없다. 바뀐 문단만 다른 회사 AI가 본다.
    for (const f of w.findings) if (only.includes(f.n) && f.ruled_by) f.state = "ruled"; if (!this.spot(w)) this.finish(w);
  }
  private spot(w: Work): boolean {
    if (!(this.h.blocks(w.doc_id!) || []).some((x) => sealOf(x, w).state === "none")) return false; const wr = this.h.one("select * from agents where handle=?", w.writer), ok = (x: Row) => this.h.auto(x) && (!wr || this.other(x, wr));
    const a = this.agents().find((x) => w.reviewers.includes(x.handle) && ok(x)) || this.agents().find(ok); if (!a) return false; w.status = "doing"; if (!w.reviewers.includes(a.handle)) w.reviewers.push(a.handle); this.add(w, "spot", a, { base: this.text(w) }); return true;
  }
  private finish(w: Work) { const lost = w.findings.some((f) => f.ask && f.state === "open"); w.findings = w.findings.filter((f) => !(f.ask && f.state === "open")); w.status = "done"; delete w.reason; if (lost) w.reason = "ask_failed"; for (const s of w.steps) { delete s.base; delete s.out; } for (const f of w.findings) if (f.state === "open") f.state = "split"; this.save(w); }
  private stuck(w: Work, why: string) { w.status = "stuck"; w.reason = why; this.save(w); }

  // 못 쓴 답은 한 번 더 시키고, 그래도 안 되면 다른 회사 AI에게 넘긴다. 확인 한 자리가 비어도 나머지 한 자리로 끝까지 간다.
  fail(taskId: string, code: string, fatal = false) {
    const hit = this.stepOf(taskId); this.h.setTask(taskId, "failed", { error: code }); if (!hit || hit.s.status !== "doing" || hit.w.status !== "doing") return; const { w, s } = hit, a = this.h.one("select * from agents where id=? and enabled=1", s.agent);
    if (a && fatal && code !== "removed" && code !== "free_empty") this.mark(a, false); delete s.part; delete s.parts;
    s.tries++; const down = ["provider_down", "timeout", "model_not_found"].includes(code); if (!fatal && !down && a && s.tries < MAX_TRIES) { s.note = code; return this.send(w, s, a); }
    // 서로 다른 AI 둘이 같은 까닭으로 아예 답하지 않으면 그쪽 전체가 멈춘 것이다. 나머지를 하나씩 불러 보며 기다리게 하지 않고 이유를 말한다.
    if (["provider_down", "timeout"].includes(code) && new Set([s.agent, ...w.steps.filter((x) => x.status === "failed" && x.error === code).map((x) => x.agent)]).size >= 2 && !w.steps.some((x) => x.status === "done")) { s.status = "failed"; s.error = code; s.end = Date.now(); for (const x of w.steps) if (x.status === "doing") { x.status = "failed"; x.error = "stopped"; x.end = Date.now(); this.h.setTask(x.task, "cancelled"); } return this.stuck(w, code); }
    const used = new Set(w.steps.filter((x) => x.kind === s.kind && x.pid === s.pid && (s.kind !== "part" || x.status === "failed" || x === s)).map((x) => x.agent)), writer = this.h.one("select * from agents where handle=?", w.writer);
    const sub = ["part", "draft", "review", "revise"].includes(s.kind) ? this.agents().find((x) => this.h.auto(x) && !used.has(x.id) && (s.kind !== "review" || !writer || this.other(x, writer)) && (s.kind !== "draft" || !w.reviewers.includes(x.handle) || w.reviewers.length > 1)) : undefined;
    s.status = "failed"; s.error = code; s.end = Date.now(); this.save(w);
    if (sub) { if (s.kind === "draft") w.reviewers = w.reviewers.filter((x) => x !== sub.handle); if (s.kind === "review") w.reviewers = w.reviewers.map((x) => (x === s.who ? sub.handle : x)); return this.add(w, s.kind, sub, { only: s.only, base: s.base, pid: s.pid, title: s.title }); }
    if (s.kind === "draft") return this.stuck(w, code); if (s.kind === "review") w.reviewers = w.reviewers.filter((x) => x !== s.who || w.reviewers.length === 1); this.save(w); this.next(w);
  }
  gone(agentId: string) { for (const r of this.h.q("select s.task_id from work_steps s join tasks t on t.id=s.task_id where t.agent_id=? and t.status in ('queued','delivered','blocked','cancelled')", agentId)) { const x = this.stepOf(r.task_id); if (x && x.s.status === "doing") this.fail(r.task_id, "removed", true); } }

  // ───────── 사람이 하는 일
  async act(uid: string, handle: string, wid: string, what: string, n: string | undefined, b: any): Promise<Res> {
    const w = this.load(wid); if (!w) return err(404, "not_found", "Not found"); const say = () => ok({ work: this.pub(this.load(wid)!) });
    if (what === "stop") { if (w.status !== "doing") return say(); w.status = "stopped"; for (const s of w.steps) if (s.status === "doing") { s.status = "failed"; s.error = "stopped"; s.end = Date.now(); this.h.setTask(s.task, "cancelled"); } this.save(w); return say(); }
    if (what === "resume") {
      if (!["stuck", "stopped"].includes(w.status)) return err(409, "stale", "This work is not waiting"); if (this.list().some((x) => x.status === "doing")) return err(409, "work_busy", "Finish or stop the current work first");
      const last = w.steps.at(-1)!, redo = w.steps.filter((s) => s.kind === last.kind && s.status === "failed"), rs = w.steps.some((s) => s.kind === "review" && s.status === "done"); w.status = "doing"; delete w.reason;
      if (["plan", "part"].includes(last.kind)) { w.plan ? this.launch(w) : this.deal(w, playbook(w.goal)); return say(); }
      if (last.kind === "draft") { const a = this.agents().find((x) => x.handle === w.writer && this.h.auto(x)) || this.team().writer; if (!a) return err(409, "no_team", "No assistant can answer right now"); w.writer = a.handle; if (!w.reviewers.some((r) => r !== a.handle)) w.reviewers = this.team().reviewers.map((r) => r.handle); this.add(w, "draft", a); return say(); }
      if (last.kind === "review" && !rs) { const wr = this.h.one("select * from agents where handle=?", w.writer), t = this.agents().filter((x) => this.h.auto(x) && (!wr || this.other(x, wr))).slice(0, 2); if (!t.length) return err(409, "no_reviewer", "Checking needs an assistant from another company"); w.reviewers = t.map((x) => x.handle); const base = this.text(w); let c = w; for (const a of t) { this.add(c, "review", a, { base }); c = this.load(wid)!; } return say(); }
      const a = this.h.one("select * from agents where id=? and enabled=1", redo.at(-1)?.agent || ""); if (!a) { this.finish(w); return say(); } this.add(w, last.kind, a, { only: last.only, base: this.text(w) }); return say();
    }
    if (w.status === "doing") return err(409, "work_busy", "Wait until this round is finished"); if (!w.doc_id || !this.h.blocks(w.doc_id)) return err(404, "doc_not_found", "The document was deleted");
    if (what === "rule") {
      const f = w.findings.find((x) => x.n === Number(n)); if (!f) return err(404, "not_found", "Not found"); f.ruled_by = handle;
      if (b.action === "keep") { f.state = "ruled"; f.said = "keep"; const bl = this.h.blocks(w.doc_id)!.find((x) => (f.at ? keyOf(x) === f.at : sealOf(x, { marks: {}, findings: [f] }).findings.length)); const k = bl && keyOf(bl); if (k) { f.at = k; const m = (w.marks[k] ||= { by: [] }); if (!m.by.includes(handle)) m.by.push(handle); } this.save(w); return say(); }
      if (b.action !== "fix") return err(400, "invalid_action", "action must be keep or fix"); if (this.list().some((x) => x.status === "doing")) return err(409, "work_busy", "Finish or stop the current work first");
      const a = this.h.one("select * from agents where handle=? and enabled=1", w.writer) || this.team().writer; if (!a) return err(409, "no_team", "No assistant can answer right now"); w.status = "doing"; f.state = "open"; this.add(w, "revise", a, { only: [f.n], base: this.text(w) }); return say();
    }
    // 다 된 글에 말로 더 부탁한다. 쓴 AI가 고치고, 달라진 문단만 다른 회사 AI가 다시 본다.
    if (what === "ask") {
      const text = str(b.text, 1000), quote = str(b.quote, 300); if (text.length < 2) return err(400, "empty_goal", "Say what to change"); if (this.list().some((x) => x.status === "doing")) return err(409, "work_busy", "Finish or stop the current work first");
      const a = this.agents().find((x) => x.handle === w.writer && this.h.auto(x)) || this.team().writer; if (!a) return err(409, "no_team", "No assistant can answer right now");
      const f: Finding = { n: Math.max(0, ...w.findings.map((x) => x.n)) + 1, by: [handle], quote, problem: text, fix: "", state: "open", ruled_by: handle, ask: true }; w.findings.push(f); w.status = "doing"; delete w.reason; this.add(w, "revise", a, { only: [f.n], base: this.text(w) }); return say();
    }
    if (what === "check") {
      const left = this.h.blocks(w.doc_id)!.filter((x) => sealOf(x, w).state === "none"); if (!left.length) return say(); if (this.list().some((x) => x.status === "doing")) return err(409, "work_busy", "Finish or stop the current work first");
      if (!this.spot(w)) return err(409, "no_reviewer", "Checking needs an assistant from another company"); return say();
    }
    return err(404, "not_found", "Not found");
  }
}
