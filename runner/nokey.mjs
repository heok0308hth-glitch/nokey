#!/usr/bin/env node
// NOKEY runner: connects a model or command on this computer to one NOKEY room.
// No dependencies, no open ports. API keys stay in this computer's environment and are never sent to NOKEY.
//
//   node nokey.mjs <api address> <token> --ollama llama3.2
//   node nokey.mjs <api address> <token> --openai http://localhost:1234/v1 --model my-model [--key-env MY_KEY]
//   node nokey.mjs <api address> <token> --exec "my-tool --flag"     (the task arrives on stdin, stdout is the reply)
//   node nokey.mjs <api address> <token> --stdio                     (MCP over stdio, for clients that cannot use an address)
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";

const MAX = 11800, sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function parseArgs(a) {
  const o = { rest: [] }, flags = { "--ollama": "ollama", "--openai": "openai", "--model": "model", "--key-env": "keyEnv", "--exec": "exec", "--timeout": "timeout" };
  for (let i = 0; i < a.length; i++) { if (a[i] === "--stdio") o.stdio = true; else if (flags[a[i]]) o[flags[a[i]]] = a[++i]; else if (a[i].startsWith("--")) throw new Error("Unknown option " + a[i]); else o.rest.push(a[i]); }
  o.api = (o.rest[0] || process.env.NOKEY_API || "").replace(/\/+$/, ""); o.token = o.rest[1] || process.env.NOKEY_TOKEN || "";
  if (!/^https?:\/\/.+\/v1\/agent$/.test(o.api) || !/^nka_/.test(o.token)) throw new Error("Usage: node nokey.mjs <api address> <token> --ollama <model> | --openai <url> --model <model> | --exec \"<command>\" | --stdio");
  const n = ["ollama", "openai", "exec", "stdio"].filter((k) => o[k]).length; if (n !== 1) throw new Error("Choose exactly one of --ollama, --openai, --exec, --stdio");
  if (o.ollama) { o.openai = process.env.OLLAMA_HOST ? process.env.OLLAMA_HOST.replace(/^(?!http)/, "http://").replace(/\/+$/, "") + "/v1" : "http://localhost:11434/v1"; o.model = o.ollama; }
  if (o.openai && !o.model) throw new Error("--openai needs --model"); if (o.keyEnv && !process.env[o.keyEnv]) throw new Error(`Environment variable ${o.keyEnv} is empty`);
  o.timeout = Number(o.timeout || 280) * 1000; return o;
}
class LimitError extends Error { constructor(retry, msg) { super(msg); this.retry = retry; } }

export async function* chat(o, prompt, signal) {
  const r = await fetch(o.openai.replace(/\/+$/, "") + "/chat/completions", { method: "POST", signal, headers: { "Content-Type": "application/json", ...(o.keyEnv ? { Authorization: "Bearer " + process.env[o.keyEnv] } : {}) }, body: JSON.stringify({ model: o.model, stream: true, messages: [{ role: "user", content: prompt }] }) });
  if (r.status === 429) throw new LimitError(Number(r.headers.get("retry-after")) || undefined, "HTTP 429 from the model server");
  if (!r.ok) throw new Error(`Model server answered HTTP ${r.status}: ${(await r.text()).slice(0, 200)}`);
  if (!(r.headers.get("content-type") || "").includes("event-stream")) { yield (await r.json()).choices?.[0]?.message?.content || ""; return; }
  let buf = ""; const dec = new TextDecoder();
  for await (const c of r.body) { buf += dec.decode(c, { stream: true }); let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!l.startsWith("data:")) continue; const d = l.slice(5).trim(); if (d === "[DONE]") return; try { const t = JSON.parse(d).choices?.[0]?.delta?.content; if (t) yield t; } catch { /* skip a broken line */ } } }
}
async function* command(o, prompt, signal) {
  const p = spawn(o.exec, { shell: true, signal, stdio: ["pipe", "pipe", "pipe"] }); let err = ""; p.stderr.on("data", (d) => (err = (err + d).slice(-400))); p.stdin.on("error", () => {}); p.stdin.end(prompt);
  const end = new Promise((ok, no) => { p.on("error", no); p.on("close", ok); }); p.stdout.setEncoding("utf8"); for await (const c of p.stdout) yield c.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
  const code = await end; if (code) throw new Error(`Command ended with code ${code}. ${err.trim()}`);
}
async function call(o, path, body) {
  for (let i = 0; ; i++) {
    try { const r = await fetch(o.api + path, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer " + o.token }, body: JSON.stringify(body) }), j = await r.json().catch(() => ({})); if (r.status === 401) { console.error("The token was cancelled or has expired. Get a new one in the room."); process.exit(2); } if (r.status < 500 && !(r.status === 429 && j.error?.code === "rate_limited")) return { status: r.status, body: j }; if (i >= 5) return { status: r.status, body: j }; } catch (e) { if (i >= 5) throw e; }
    await sleep(1000 * 2 ** i);
  }
}
async function work(o, task, send) {
  const t0 = Date.now(), ctl = AbortSignal.timeout(o.timeout); let text = "", last = 0; console.log(`→ ${task.from}: ${task.body.replace(/\s+/g, " ").slice(0, 80)}`);
  try {
    for await (const c of o.exec ? command(o, task.prompt, ctl) : chat(o, task.prompt, ctl)) { text += c; if (Date.now() - last > 300) { last = Date.now(); send({ t: "stream", task_id: task.task_id, text: text.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").slice(0, MAX) }); } }
    text = text.replace(/<think>[\s\S]*?<\/think>/g, "").trim(); if (!text) throw new Error("The model returned nothing");
    for (let i = 0; i * MAX < text.length; i++) { const r = await call(o, "/messages", { body: text.slice(i * MAX, (i + 1) * MAX), task_id: task.task_id, idempotency_key: `run:${task.task_id}:${i}` }); if (r.status >= 400) throw new Error(`${r.body.error?.code}: ${r.body.error?.message}`); }
    console.log(`✓ replied in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  } catch (e) {
    const why = e.name === "TimeoutError" || e.name === "AbortError" ? "No reply within the time limit" : String(e.message).slice(0, 180); console.error("✗ " + why);
    if (e instanceof LimitError) await call(o, "/limit", { signal: "http_429", reason: e.message, retry_after: e.retry }); else await call(o, `/tasks/${task.task_id}/fail`, { reason: why });
  }
}
async function run(o) {
  let tries = 0, busy = Promise.resolve(); const seen = new Set();
  for (;;) {
    await new Promise((done) => {
      const ws = new WebSocket(o.api.replace(/^http/, "ws") + "/ws", ["nokey.v1", "bearer." + o.token]); let beat, alive = Date.now(); const send = (x) => { if (ws.readyState === 1) ws.send(JSON.stringify(x)); };
      ws.onopen = () => { tries = 0; beat = setInterval(() => { if (Date.now() - alive > 70000) ws.close(); else ws.send("ping"); }, 25000); };
      ws.onmessage = (e) => { alive = Date.now(); if (e.data === "pong") return; const m = JSON.parse(e.data); if (m.t === "hello") console.log(`Connected as ${m.you} in "${m.room}". Waiting for tasks. Press Ctrl+C to stop.`); if (m.t === "task" && !seen.has(m.task.task_id)) { seen.add(m.task.task_id); busy = busy.then(() => work(o, m.task, send)).catch((x) => console.error(x.message)); } };
      ws.onerror = () => {}; ws.onclose = (e) => { clearInterval(beat); if (e.code === 4003) { console.error("The room disconnected this runner."); process.exit(2); } if (e.code === 4001) { console.error("Another runner took over with the same token."); process.exit(2); } done(); };
    });
    const w = Math.min(30000, 1000 * 2 ** tries++); console.log(`Reconnecting in ${w / 1000}s`); await sleep(w);
  }
}
async function stdio(o) {
  const url = o.api.replace(/\/v1\/agent$/, "/mcp");
  for await (const l of createInterface({ input: process.stdin })) {
    if (!l.trim()) continue; let id = null;
    try { id = JSON.parse(l).id ?? null; const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: "Bearer " + o.token }, body: l }); if (r.status !== 202) process.stdout.write((await r.text()) + "\n"); }
    catch (e) { if (id !== null) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: String(e.message) } }) + "\n"); }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) { let o; try { o = parseArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(1); } await (o.stdio ? stdio(o) : run(o)); }
