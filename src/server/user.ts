// 사람 1명 = Durable Object 1개. 세션과 "내가 들어간 방 목록", 월간 인계 집계를 가진다.
import { DurableObject } from "cloudflare:workers";
import { FREE_MONTHLY_HANDOFF_LIMIT } from "../shared/uac";
import { rand, sha, str, type Env, type Row } from "./util";

const DAY = 864e5, SESSION_DAYS = 60, PERIOD_RE = /^\d{4}-\d{2}$/;
// 결제 연동 전이라 요금제는 free 하나뿐이다. 관리·테스트용으로 plan 문자열만 저장해 둔다.
const PLAN_LIMITS: Record<string, number> = { free: FREE_MONTHLY_HANDOFF_LIMIT };

export class User extends DurableObject<Env> {
  private sql: SqlStorage; private made = false;
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env); this.sql = ctx.storage.sql;
    this.made = this.sql.exec("select 1 from sqlite_master where name='profile'").toArray().length > 0;
    if (this.made) this.extra(); // PR-3에서 더한 표를 이미 있던 사용자 DO에도 만든다.
  }
  private schema() {
    this.made = true;
    this.sql.exec(`create table if not exists profile(uid text primary key, name text, email text, picture text, provider text, created integer);
      create table if not exists sessions(hash text primary key, id text, ua text, created integer, last integer, expires integer);
      create table if not exists rooms(id text primary key, title text, role text, at integer);`);
    this.extra();
  }
  private extra() {
    this.sql.exec(`create table if not exists usage(period text primary key, handoffs integer not null default 0);
      create table if not exists usage_events(period text, idem text, at integer, primary key(period, idem));
      create table if not exists settings(k text primary key, v text);
      create table if not exists pro_waitlist(uid text primary key, email text, note text, created_at integer);`);
  }
  private q(s: string, ...a: any[]): Row[] { return !this.made ? [] : this.sql.exec(s, ...a).toArray() as Row[]; }

  async open(p: { uid: string; name: string; email?: string; picture?: string; provider: string }, ua: string): Promise<string> {
    const now = Date.now(); if (!this.made) this.schema();
    this.q("insert into profile values(?,?,?,?,?,?) on conflict(uid) do update set email=excluded.email, picture=excluded.picture", p.uid, str(p.name, 40) || "Guest", p.email || "", p.picture || "", p.provider, now);
    const s = rand(32);
    this.q("delete from sessions where expires<?", now);
    this.q("insert into sessions values(?,?,?,?,?,?)", await sha(s), rand(6), str(ua, 160), now, now, now + SESSION_DAYS * DAY);
    this.q("delete from sessions where hash not in (select hash from sessions order by last desc limit 20)");
    return `${p.uid}.${s}`;
  }
  async verify(secret: string): Promise<Row | null> {
    const h = await sha(secret), s = this.q("select * from sessions where hash=? and expires>?", h, Date.now())[0]; if (!s) return null;
    if (Date.now() - s.last > 36e5) this.q("update sessions set last=? where hash=?", Date.now(), h);
    return { ...this.q("select uid,name,email,picture,provider from profile")[0], session: s.id };
  }
  me() { return { rooms: this.q("select * from rooms order by at desc"), sessions: this.q("select id,ua,created,last from sessions order by last desc") }; }
  rename(name: string) { this.q("update profile set name=?", str(name, 40) || "Guest"); }
  closeSession(id: string) { this.q("delete from sessions where id=?", id); }
  closeOthers(keep: string) { this.q("delete from sessions where id<>?", keep); }
  addRoom(id: string, title: string, role: string) { this.q("insert into rooms values(?,?,?,?) on conflict(id) do update set title=excluded.title, role=excluded.role, at=excluded.at", id, title, role, Date.now()); }
  touchRoom(id: string, title: string) { this.q("update rooms set title=? where id=?", title, id); }
  seen(id: string) { this.q("update rooms set at=? where id=?", Date.now(), id); }
  forgetRoom(id: string) { this.q("delete from rooms where id=?", id); }
  count() { return this.q("select id from rooms where role='owner'").length; }

  // ───────── 월간 인계 집계 (PR-3). 실제 handoff()가 일어난 순간에만 방에서 불린다.
  // 같은 방·같은 작업(멱등키)은 그 달(UTC YYYY-MM)에 한 번만 센다.
  countHandoff(period: string, idem: string): { counted: boolean; handoffs: number } {
    if (!this.made || !PERIOD_RE.test(period) || !idem) return { counted: false, handoffs: 0 };
    const k = str(idem, 200);
    if (this.q("select 1 from usage_events where period=? and idem=?", period, k).length) return { counted: false, handoffs: this.handoffs(period) };
    this.q("insert into usage_events(period, idem, at) values(?,?,?)", period, k, Date.now());
    this.q("insert into usage(period, handoffs) values(?, 1) on conflict(period) do update set handoffs=handoffs+1", period);
    return { counted: true, handoffs: this.handoffs(period) };
  }
  private handoffs(period: string): number { return Number(this.q("select handoffs from usage where period=?", period)[0]?.handoffs || 0); }
  private plan(): string { return String(this.q("select v from settings where k='plan'")[0]?.v || "free"); }
  // 관리·테스트용 내부 통로. 공개 HTTP 경로는 없다(결제 연동 전이라 free 외 요금제는 자동 부여하지 않는다).
  setPlan(plan: string) { if (!this.made) this.schema(); this.q("insert into settings(k,v) values('plan',?) on conflict(k) do update set v=excluded.v", str(plan, 20) || "free"); }
  usage(period: string) {
    if (!this.made) this.schema();
    const plan = this.plan(), handoffs = this.handoffs(period), limit = PLAN_LIMITS[plan] ?? FREE_MONTHLY_HANDOFF_LIMIT;
    const pi = this.q("select created_at from pro_waitlist limit 1")[0];
    return { plan, period, handoffs, limit, remaining: Math.max(0, limit - handoffs), soft_limit_reached: handoffs >= limit, pro_interest: !!pi, pro_interest_at: pi ? Number(pi.created_at) : null };
  }
  // ───────── Pro 출시 알림 신청 (PR-4). 결제·가격·자동 승급 없음. 이 계정 DO에 신청 사실만 남긴다.
  proInterest(note: any): { already: boolean; created_at: number } {
    if (!this.made) this.schema();
    const cur = this.q("select created_at from pro_waitlist limit 1")[0];
    if (cur) return { already: true, created_at: Number(cur.created_at) };
    const p = this.q("select uid, email from profile limit 1")[0] || {}, at = Date.now();
    this.q("insert into pro_waitlist(uid, email, note, created_at) values(?,?,?,?)", String(p.uid || ""), str(p.email, 200), str(note, 500), at);
    return { already: false, created_at: at };
  }
  // 손님 → Google 로그인 전환 때 그 달까지 쌓인 인계 수를 새 계정으로 옮긴다(손님 DO는 곧 지워진다).
  exportUsage() { return { usage: this.q("select period, handoffs from usage"), events: this.q("select period, idem, at from usage_events"), waitlist: this.q("select uid, email, note, created_at from pro_waitlist") }; }
  adoptUsage(d: { usage?: Row[]; events?: Row[]; waitlist?: Row[] }) {
    if (!this.made) this.schema();
    for (const e of (d?.events || []).slice(0, 5000)) if (PERIOD_RE.test(String(e.period)) && e.idem) this.q("insert or ignore into usage_events(period, idem, at) values(?,?,?)", e.period, str(e.idem, 200), Number(e.at) || Date.now());
    for (const u of d?.usage || []) if (PERIOD_RE.test(String(u.period))) this.q("insert into usage(period, handoffs) values(?,?) on conflict(period) do update set handoffs=handoffs+excluded.handoffs", u.period, Number(u.handoffs) || 0);
    for (const w of (d?.waitlist || []).slice(0, 20)) if (w?.uid) this.q("insert or ignore into pro_waitlist(uid, email, note, created_at) values(?,?,?,?)", String(w.uid), str(w.email, 200), str(w.note, 500), Number(w.created_at) || Date.now());
  }
  async wipe() { await this.ctx.storage.deleteAll(); this.made = false; }
}

// 로그인 전에도 걸리는 IP 단위 제한. 방·손님 계정을 무한히 만드는 것을 막는다.
export class Gate extends DurableObject<Env> {
  private hits: number[] = [];
  async pass(max: number, windowMs: number): Promise<number> {
    const now = Date.now(); this.hits = this.hits.filter((t) => now - t < windowMs);
    if (this.hits.length >= max) return Math.ceil((this.hits[0] + windowMs - now) / 1000);
    this.hits.push(now); return 0;
  }
}
