// 화면을 실제 서버에 붙여 눌러 본다. 배치는 보지 못하고(그것은 ui.mjs), 무엇이 보이고 눌렀을 때 무엇이 되는지를 본다.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import WebSocket from "ws";
import { BASE, sleep, until } from "./lib.mjs";
export async function page(path = "/", o = {}) {
  const jar = { cookie: o.cookie || "" }, d = new JSDOM(readFileSync("dist/index.html", "utf8").replace(/<script[^>]*><\/script>/, "").replace(/<link[^>]*>/g, ""), { url: BASE + path, pretendToBeVisual: true, runScripts: "outside-only" }), w = d.window, errs = [];
  Object.defineProperty(w.navigator, "language", { value: o.lang || "ko-KR" }); const clip = { text: "" }; Object.defineProperty(w.navigator, "clipboard", { value: { writeText: async (t) => { clip.text = t; }, readText: async () => clip.text } }); w.matchMedia = (q) => ({ matches: /coarse/.test(q), addEventListener() {}, removeEventListener() {} });
  w.fetch = async (u, i = {}) => { const r = await fetch(new URL(u, w.location.href), { method: i.method, body: i.body, headers: { ...(i.headers || {}), Origin: BASE, ...(jar.cookie ? { Cookie: jar.cookie } : {}), ...(o.headers || {}) } }); for (const c of r.headers.getSetCookie()) if (c.startsWith("nk=")) jar.cookie = c.split(";")[0]; return r; };
  w.WebSocket = class extends WebSocket { constructor(u) { super(u, { headers: { Cookie: jar.cookie, Origin: BASE } }); } }; w.AbortSignal = AbortSignal; w.Element.prototype.scrollTo = () => {}; w.Element.prototype.scrollIntoView = () => {}; w.TextEncoder = TextEncoder; w.TextDecoder = TextDecoder; if (!w.crypto.randomUUID) w.crypto.randomUUID = () => crypto.randomUUID();
  Object.defineProperty(w.HTMLElement.prototype, "offsetParent", { get() { return this.parentNode; } }); w.addEventListener("error", (e) => errs.push(String(e.error || e.message))); w.addEventListener("unhandledrejection", (e) => errs.push(String(e.reason)));
  w.eval(readFileSync("dist/app.js", "utf8")); const $ = (q) => w.document.querySelector(q), $$ = (q) => [...w.document.querySelectorAll(q)]; let taps = 0, fields = 0;
  const p = { w, $, $$, errs, jar, clip, text: () => w.document.body.textContent, see: (x, ms) => until(() => (x instanceof RegExp ? x.test(w.document.body.textContent) : !!$(x)), ms), find: (q, t) => $$(q).find((e) => e.textContent.includes(t)), count: () => ({ taps, fields }),
    tap: async (e) => { const el = typeof e === "string" ? $(e) : e; if (!el) throw new Error("없는 단추: " + e); if (el.disabled) throw new Error("눌리지 않는 단추: " + el.textContent); taps++; el.click(); await sleep(30); }, type: async (q, v) => { const el = typeof q === "string" ? $(q) : q; fields++; const P = el.tagName === "TEXTAREA" ? w.HTMLTextAreaElement : el.tagName === "SELECT" ? w.HTMLSelectElement : w.HTMLInputElement; Object.getOwnPropertyDescriptor(P.prototype, "value").set.call(el, v); el.dispatchEvent(new w.Event(el.tagName === "SELECT" ? "change" : "input", { bubbles: true })); await sleep(30); }, close: () => w.close() };
  await sleep(150); return p;
}
