// 사람 1명 = Durable Object 1개. 세션과 "내가 들어간 방 목록"만 가진다.
import { DurableObject } from "cloudflare:workers";
import { rand, sha, str, type Env, type Row } from "./util";

const DAY = 864e5, SESSION_DAYS = 60;

export class User extends DurableObject<Env> {
  private sql: SqlStorage; private made = false;
  constructor(ctx: DurableObjectState, env: Env) { super(ctx, env); this.sql = ctx.storage.sql; this.made = this.sql.exec("select 1 from sqlite_master where name='profile'").toArray().length > 0; }
  private schema() {
    this.made = true;
    this.sql.exec(`create table if not exists profile(uid text primary key, name text, email text, picture text, provider text, created integer);
      create table if not exists sessions(hash text primary key, id text, ua text, created integer, last integer, expires integer);
      create table if not exists rooms(id text primary key, title text, role text, at integer);`);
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
