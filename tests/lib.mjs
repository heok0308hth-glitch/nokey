import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import WebSocket from "ws";

export const PORT = Number(process.env.PORT || 8790), BASE = `http://127.0.0.1:${PORT}`;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0; const failed = [];
export function check(name, cond, info = "") { if (cond) { pass++; if (process.env.V) console.log("  ok  " + name); } else { fail++; failed.push(name); console.log("  FAIL " + name, info === "" ? "" : typeof info === "string" ? info : JSON.stringify(info).slice(0, 400)); } }
export const section = (s) => console.log("\n" + s);
export function report(title) { console.log(`\n${title}: ${pass}/${pass + fail} passed`); return { title, pass, fail, failed }; }

export async function server(vars = {}, o = {}) {
  const v = Object.entries({ DEV_LOCAL: "1", ...vars }).flatMap(([k, x]) => ["--var", `${k}:${x}`]);
  const p = spawn("npx", ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", o.dir || mkdtempSync(join(tmpdir(), "nk-")), "--log-level", process.env.LOG || "error", ...v], { stdio: ["ignore", "pipe", "pipe"], detached: true, cwd: o.cwd });
  let log = ""; p.stdout.on("data", (d) => { log += d; if (process.env.LOG) process.stdout.write(d); }); p.stderr.on("data", (d) => { log += d; if (process.env.LOG) process.stderr.write(d); });
  for (let i = 0; i < 80; i++) { await sleep(500); try { if ((await fetch(BASE + "/v1/health")).ok) return { log: () => log, stop: () => { try { process.kill(-p.pid, "SIGTERM"); } catch {} } }; } catch {} }
  console.error(log); throw new Error("server did not start");
}

export class User {
  constructor(name) { this.name = name; this.cookie = ""; }
  async req(method, path, body, headers = {}) {
    const r = await fetch(BASE + path, { method, redirect: "manual", headers: { ...(method !== "GET" ? { Origin: BASE } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    for (const c of r.headers.getSetCookie()) if (c.startsWith("nk=")) this.cookie = c.split(";")[0];
    const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j, headers: r.headers };
  }
  get(p) { return this.req("GET", p); } post(p, b = {}, h) { return this.req("POST", p, b, h); } patch(p, b) { return this.req("PATCH", p, b); } del(p) { return this.req("DELETE", p, {}); }
  async room(goal = "Test goal", extra = {}) { const r = await this.post("/v1/rooms", { goal, title: "Room " + this.name, name: this.name, ...extra }); this.rid = r.body.room.id; return this.rid; }
  R(p = "") { return `/v1/rooms/${this.rid}${p}`; }
  async agent(name, o = {}) { const r = await this.post(this.R("/agents"), { name, via: "rest", provider: name, ...o }); if (r.status !== 201) throw new Error(JSON.stringify(r.body)); return { ...r.body.agent, ...(r.body.connect || {}) }; }
  async say(body, o = {}) { return (await this.post(this.R("/messages"), { body, ...o })).body.message; }
  async state() { return (await this.get(this.R())).body; }
  ws(since = 0) { const w = new WebSocket(BASE.replace("http", "ws") + this.R("/ws?since=" + since), { headers: { Cookie: this.cookie, Origin: BASE } }); w.log = []; w.on("message", (m) => w.log.push(JSON.parse(m))); return new Promise((ok, no) => { w.on("open", () => ok(w)); w.on("error", no); }); }
}
export async function agent(token, method, path, body, headers = {}) {
  const r = await fetch(BASE + "/v1/agent" + path, { method, headers: { Authorization: "Bearer " + token, ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, body: j, headers: r.headers };
}
export async function until(fn, ms = 8000) { const t = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t > ms) return null; await sleep(60); } }
export function hook(handler) { const s = http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => handler(q, r, b)); }); return new Promise((ok) => s.listen(0, "127.0.0.1", () => ok({ url: `http://127.0.0.1:${s.address().port}/hook`, close: () => s.close() }))); }
