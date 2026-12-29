#!/usr/bin/env node
// NOKEY Assist — content.js mock-DOM tests (Playwright headless Chromium, no extension install).
// Loads the real content.js into mock AI-site pages and drives the same RUN_JOB / CANCEL_JOB
// messages background.js sends:
//   D1 normal: inject -> send -> streaming -> stabilize -> extract ONLY the new reply
//   D2 usage-limit reply text -> limited
//   D3 usage-limit banner -> limited
//   D4 login-required page -> login_required
//   D5 missing composer -> composer_not_found
//   D6 Emergency Stop (CANCEL_JOB) while streaming -> cancelled quickly
//   D7 self-heal: adapter selectors miss -> generic fallback works
// Run: node extension/tests/test_content_dom.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import '../lib/core.js';
import '../lib/autopilot.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const EVID = path.join(HERE, 'evidence');
fs.mkdirSync(EVID, { recursive: true });

const LIB_DIRS = ['/workspace/tmp-chromelibs/root/usr/lib/x86_64-linux-gnu', '/workspace/tmp/duet-libs/usr/lib/x86_64-linux-gnu'].filter((d) => fs.existsSync(d));
if (LIB_DIRS.length) process.env.LD_LIBRARY_PATH = [...LIB_DIRS, process.env.LD_LIBRARY_PATH || ''].join(':');

let chromium;
try {
  ({ chromium } = await import('playwright'));
} catch (e) {
  const pwPkg = process.env.PLAYWRIGHT_PACKAGE || '/workspace/.local/lib/python3.12/site-packages/playwright/driver/package/index.mjs';
  ({ chromium } = await import(pathToFileURL(pwPkg).href));
}

const AP = globalThis.NokeyAutoPilot;
const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters', 'registry.json'), 'utf8'));
const adapterId = Object.keys(registry.adapters)[0];
const baseCfg = AP.adapterConfigFor(registry, adapterId, {});

const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, pass: ok, detail: detail === undefined ? '' : String(detail).slice(0, 400) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? ' | ' + String(detail).slice(0, 240) : ''));
  return ok;
}

// Mock AI site page (uses the first registry adapter's structure: ProseMirror-like composer,
// data-testid send/stop/assistant-message selectors, role=alert banner)
const MOCK_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mock AI site</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;max-width:760px}
[data-testid="assistant-message"]{padding:8px 12px;border:1px solid #ddd;border-radius:8px;margin:6px 0;white-space:pre-wrap}
.ProseMirror{min-height:24px;border:1px solid #aaa;padding:8px;border-radius:8px;white-space:pre-wrap;outline:none}
.bar{display:flex;gap:8px;align-items:flex-end;margin-top:12px}
button{padding:8px 12px}
</style></head><body>
<main>
  <div id="thread">
    <div data-testid="assistant-message">OLD-ANSWER: previous reply that must be ignored</div>
  </div>
  <div class="bar">
    <div contenteditable="true" class="ProseMirror" role="textbox" aria-label="Message"></div>
    <button type="button" data-testid="send-button" aria-label="Send message">Send</button>
  </div>
  <div id="banner"></div>
</main>
<script>
(function () {
  var qs = new URLSearchParams(location.search), mode = qs.get('mode') || 'normal';
  var thread = document.getElementById('thread'), input = document.querySelector('.ProseMirror'), sendBtn = document.querySelector('[data-testid="send-button"]');
  var bar = document.querySelector('.bar');
  var log = window.__mock = { mode: mode, submits: [], done: 0, last: '', replyText: '' };
  window.__mockGet = function () { return { submits: log.submits.slice(), done: log.done, last: log.last }; };
  window.__mockSet = function (k, v) { log[k] = v; };
  function txt() { return String(input.innerText || input.textContent || '').trim(); }
  function finish(full, stop) {
    var a = document.createElement('div'); a.setAttribute('data-testid', 'assistant-message'); thread.appendChild(a);
    var chunks = mode === 'slow' ? 24 : 5, step = mode === 'slow' ? 260 : 70, i = 0, size = Math.max(3, Math.ceil(full.length / chunks));
    var t = setInterval(function () {
      i = Math.min(full.length, i + size); a.textContent = full.slice(0, i);
      if (i >= full.length) { clearInterval(t); if (stop) stop.remove(); log.done++; log.last = full; }
    }, step);
  }
  function submit() {
    if (document.querySelector('[data-testid="stop-button"]')) return;
    var t = txt(); if (!t) return;
    log.submits.push(t); input.textContent = '';
    var u = document.createElement('div'); u.setAttribute('data-role', 'user'); u.textContent = t; thread.appendChild(u);
    if (mode === 'banner') { var b = document.createElement('div'); b.setAttribute('role', 'alert'); b.textContent = "You've reached your usage limit. Try again in 3 hours."; document.getElementById('banner').appendChild(b); return; }
    var stop = document.createElement('button'); stop.type = 'button'; stop.setAttribute('data-testid', 'stop-button'); stop.setAttribute('aria-label', 'Stop response'); stop.textContent = 'Stop'; bar.appendChild(stop);
    var full = log.replyText ? log.replyText : (mode === 'limit' ? "You've reached your usage limit. Try again in 2 hours."
      : ('DOM-ANSWER-' + (log.done + 1) + ' :: ' + t.replace(/\\\\s+/g, ' ').slice(0, 60) + ' :: done'));
    setTimeout(function () { finish(full, stop); }, 250);
  }
  sendBtn.addEventListener('click', submit);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
})();
</script></body></html>`;

const LOGIN_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body>
<main><h1>Sign in to continue</h1><p>Please log in to use this assistant.</p><a href="/login">Log in</a></main></body></html>`;

const BLANK_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Blank</title></head><body><main><h1>Nothing here</h1></main></body></html>`;

const GENERIC_HTML = `<!doctype html><html><head><meta charset="utf-8"><title>Generic AI site</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;max-width:720px}
.message{padding:8px 12px;border:1px solid #ddd;border-radius:8px;margin:6px 0;white-space:pre-wrap}
.input-area{min-height:24px;border:1px solid #aaa;padding:8px;border-radius:8px;white-space:pre-wrap;outline:none}
form{display:flex;gap:8px;align-items:flex-end;margin-top:12px}
</style></head><body><main>
<div id="thread"><div class="message from-bot">OLD-REPLY: previous answer that must be ignored</div></div>
<form id="ask"><div class="input-area" contenteditable="true" role="textbox" data-placeholder="Ask anything"></div><button type="button" id="go">Send</button></form>
</main><script>
(function () {
  var thread = document.getElementById('thread'), input = document.querySelector('.input-area'), log = window.__mockGeneric = { submits: [], done: 0 };
  function txt() { return String(input.innerText || input.textContent || '').trim(); }
  document.getElementById('go').addEventListener('click', function () {
    var t = txt(); if (!t) return; log.submits.push(t); input.textContent = '';
    var stop = document.createElement('button'); stop.setAttribute('data-testid', 'generic-stop'); stop.setAttribute('aria-label', 'Stop generating'); stop.textContent = 'Stop'; document.getElementById('ask').appendChild(stop);
    setTimeout(function () {
      var a = document.createElement('div'); a.className = 'message from-bot'; thread.appendChild(a);
      var full = 'GENERIC-ANSWER-1 :: ' + t.slice(0, 50) + ' :: done'; var i = 0, size = Math.ceil(full.length / 4);
      var timer = setInterval(function () { i = Math.min(full.length, i + size); a.textContent = full.slice(0, i); if (i >= full.length) { clearInterval(timer); stop.remove(); log.done++; } }, 70);
    }, 200);
  });
})();
</script></body></html>`;

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://127.0.0.1');
  let body = MOCK_HTML, status = 200;
  if (u.pathname === '/login') body = LOGIN_HTML;
  else if (u.pathname === '/blank') body = BLANK_HTML;
  else if (u.pathname === '/generic') body = GENERIC_HTML;
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });
const context = await browser.newContext({ viewport: { width: 860, height: 640 } });

async function loadPage(url) {
  const page = await context.newPage();
  await page.goto(url);
  await page.evaluate(() => {
    window.__sent = [];
    window.chrome = { runtime: { onMessage: { addListener(fn) { window.__nokeyListener = fn; } }, sendMessage(m) { window.__sent.push(m); return Promise.resolve({ ok: true }); } } };
  });
  await page.addScriptTag({ path: path.join(ROOT, 'content.js') });
  return page;
}
async function runJob(page, job) {
  await page.evaluate((j) => {
    window.__res = null;
    window.__nokeyListener({ source: 'nokey-assist', type: 'RUN_JOB', job: j }, {}, (res) => { window.__res = res; });
  }, job);
  await page.waitForFunction(() => window.__res !== null, null, { timeout: 45000 });
  return page.evaluate(() => window.__res);
}
function fastCfg(over = {}) {
  const cfg = JSON.parse(JSON.stringify(baseCfg));
  cfg.completion = { ...cfg.completion, stabilizeMs: 550, pollMs: 50, limitStableMs: 200, timeoutMs: 12000, ...(over.completion || {}) };
  return Object.assign(cfg, over.extra || {});
}
function makeJob(id, prompt, cfg) { return { jobId: id, adapterId, adapter: cfg || fastCfg(), prompt }; }

// ---- D1 normal ----
{
  const page = await loadPage(base + '/chat');
  const prompt = 'Summarize the three market trends in one line.';
  const res = await runJob(page, makeJob('d1', prompt));
  const mock = await page.evaluate(() => window.__mockGet());
  check('D1: normal job returns ok with new reply only', res && res.ok === true && res.text.startsWith('DOM-ANSWER-1') && !res.text.includes('OLD-ANSWER'), res && (res.error || res.text));
  check('D1: prompt echoed in reply, old bubble untouched (2 assistant nodes)', res && res.ok && res.text.includes('Summarize the three market') && mock.submits.length === 1 && mock.submits[0] === prompt && (await page.evaluate(() => document.querySelectorAll('[data-testid="assistant-message"]').length)) === 2, mock.submits.length);
  check('D1: submitted via adapter send button', res && res.submitMode === 'button', res && res.submitMode);
  check('D1: content script announced ready + did not send SELF_HEAL when selectors matched', (await page.evaluate(() => document.documentElement.dataset.nokeyAssist)) === 'ready' && (await page.evaluate(() => window.__sent.filter((m) => m.type === 'SELF_HEAL').length)) === 0);
  await page.close();
}

// ---- D2 limit text ----
{
  const page = await loadPage(base + '/chat?mode=limit');
  const res = await runJob(page, makeJob('d2', 'Second prompt that hits a limit.'));
  const mock = await page.evaluate(() => window.__mockGet());
  check('D2: usage-limit reply text -> limited (not an answer)', res && res.limited === true && res.ok !== true && /usage limit/i.test(res.limitText || ''), res && JSON.stringify(res).slice(0, 180));
  check('D2: a reply-bubble notice is marked limitSource=notice', res && res.limitSource === 'notice', res && res.limitSource);
  check('D2: tab received the prompt once', mock.submits.length === 1 && mock.submits[0].includes('Second prompt'), mock.submits.length);
  await page.close();
}

// ---- D3 limit banner ----
{
  const page = await loadPage(base + '/chat?mode=banner');
  const res = await runJob(page, makeJob('d3', 'Third prompt on a limit banner page.'));
  check('D3: visible limit banner -> limited', res && res.limited === true && /usage limit/i.test(res.limitText || ''), res && JSON.stringify(res).slice(0, 180));
  check('D3: a visible limit banner is the explicit DOM signal (limitSource=banner)', res && res.limitSource === 'banner', res && res.limitSource);
  check('D3: banner path adds no assistant message', (await page.evaluate(() => document.querySelectorAll('[data-testid="assistant-message"]').length)) === 1);
  await page.close();
}

// ---- D4 login required ----
{
  const page = await loadPage(base + '/login');
  const res = await runJob(page, makeJob('d4', 'Login page probe', fastCfg({ completion: { timeoutMs: 1500 } })));
  check('D4: login page (no composer + sign-in text/url) -> login_required', res && res.error === 'login_required', res && JSON.stringify(res).slice(0, 180));
  await page.close();
}

// ---- D5 composer missing ----
{
  const page = await loadPage(base + '/blank');
  const res = await runJob(page, makeJob('d5', 'Blank page probe', fastCfg({ completion: { timeoutMs: 1500 } })));
  check('D5: blank page -> composer_not_found', res && res.error === 'composer_not_found' && res.ok !== true, res && JSON.stringify(res).slice(0, 180));
  await page.close();
}

// ---- D6 Emergency Stop while streaming ----
{
  const page = await loadPage(base + '/chat?mode=slow');
  await page.evaluate((j) => {
    window.__res = null;
    window.__nokeyListener({ source: 'nokey-assist', type: 'RUN_JOB', job: j }, {}, (res) => { window.__res = res; });
  }, makeJob('d6', 'Slow streaming prompt for cancel test.', fastCfg({ completion: { timeoutMs: 30000 } })));
  await sleep(1200);
  const tCancel = Date.now();
  const cancelAck = await page.evaluate(() => { let r = null; window.__nokeyListener({ source: 'nokey-assist', type: 'CANCEL_JOB' }, {}, (x) => { r = x; }); return r; });
  await page.waitForFunction(() => window.__res !== null, null, { timeout: 10000 });
  const res = await page.evaluate(() => window.__res);
  const dt = Date.now() - tCancel;
  check('D6: CANCEL_JOB acknowledged', cancelAck && cancelAck.ok === true && cancelAck.cancelling === true, JSON.stringify(cancelAck));
  check('D6: in-flight job stops with error=cancelled quickly (<3s)', res && res.error === 'cancelled' && res.ok !== true && dt < 3000, (res && res.error) + ' after ' + dt + 'ms');
  await page.close();
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ---- D7 self-heal generic fallback ----
{
  const page = await loadPage(base + '/generic');
  const cfg = fastCfg({ extra: {} });
  cfg.selectors = { ...cfg.selectors, composer: ['#no-such-composer'], send: ['#no-such-send'], assistantMessage: ['#no-such-message'] };
  cfg.healedSelectors = {};
  const res = await runJob(page, makeJob('d7', 'Heal me with the generic fallback.', cfg));
  const sent = await page.evaluate(() => window.__sent);
  const heal = sent.find((m) => m.type === 'SELF_HEAL');
  check('D7: broken adapter selectors -> generic fallback still answers', res && res.ok === true && res.text.startsWith('GENERIC-ANSWER-1') && !res.text.includes('OLD-REPLY'), res && (res.error || res.text));
  check('D7: SELF_HEAL reported with the fallback selectors that worked', !!heal && heal.ok === true && !!heal.selectors && !!heal.selectors.composer, heal && JSON.stringify(heal.selectors || {}).slice(0, 140));
  await page.close();
}

// ---- D8 timeout → read-only resume returns the reply without re-submitting ----
{
  const page = await loadPage(base + '/chat?mode=slow'); // ~6.2 s stream
  const res1 = await runJob(page, makeJob('d8', 'Slow prompt that outlives the first wait.', fastCfg({ completion: { timeoutMs: 1500, stabilizeMs: 500 } })));
  const mock1 = await page.evaluate(() => window.__mockGet());
  const sent1 = await page.evaluate(() => window.__sent.slice());
  check('D8: first wait times out with error=timeout + submitted=true', res1 && res1.error === 'timeout' && res1.submitted === true, res1 && JSON.stringify(res1).slice(0, 180));
  check('D8: content announced JOB_SUBMITTED to the background right after the send', sent1.some((m) => m.type === 'JOB_SUBMITTED' && m.taskId === 'd8'), JSON.stringify(sent1.map((m) => m.type)));
  check('D8: prompt reached the tab exactly once during the timeout', mock1.submits.length === 1, mock1.submits.length);
  const res2 = await runJob(page, { jobId: 'd8', adapterId, adapter: fastCfg({ completion: { timeoutMs: 15000, stabilizeMs: 500 } }), resume: true });
  const mock2 = await page.evaluate(() => window.__mockGet());
  check('D8: resume returns the finished reply (resume=true) and NEVER submits the prompt again', res2 && res2.ok === true && res2.resume === true && String(res2.text || '').startsWith('DOM-ANSWER-1') && mock2.submits.length === 1, res2 && JSON.stringify({ ok: res2.ok, error: res2.error, text: String(res2.text || '').slice(0, 60), submits: mock2.submits.length }));
  await page.close();
}

// ---- D9 resume on a page with no saved job state → resume_unavailable, nothing typed/sent ----
{
  const page = await loadPage(base + '/chat');
  const res = await runJob(page, { jobId: 'never-submitted', adapterId, adapter: fastCfg({ completion: { timeoutMs: 2000 } }), resume: true });
  const mock = await page.evaluate(() => window.__mockGet());
  const typed = await page.evaluate(() => (document.querySelector('.ProseMirror').innerText || '').trim());
  check('D9: resume with no saved page state -> resume_unavailable (no send)', res && res.error === 'resume_unavailable' && res.ok !== true && mock.submits.length === 0, res && JSON.stringify(res));
  check('D9: composer stayed empty on resume_unavailable', typed === '', JSON.stringify(typed.slice(0, 40)));
  await page.close();
}

// ---- D10-D13 PR-2: a short normal reply that mentions limits / 429 is an ANSWER, not a limit ----
for (const t of [
  { id: 'd10', text: 'Return 429 too many requests and a Retry-After header.', name: 'D10: English 429 instruction reply (51 chars)' },
  { id: 'd11', text: '429 에러는 서버가 요청을 너무 많이 받았을 때 돌려주는 응답입니다. 한도에 도달하면 Retry-After 헤더를 함께 보냅니다.', name: 'D11: Korean 429/limit explanation reply (<=240 chars)' },
  { id: 'd12', text: 'The API returns 429 when the rate limit reached. '.repeat(6).trim(), name: 'D12: 276-char reply mentioning rate limit (241-600 band)' },
]) {
  const page = await loadPage(base + '/chat');
  await page.evaluate((txt) => window.__mockSet('replyText', txt), t.text);
  const res = await runJob(page, makeJob(t.id, 'Explain what happened.'));
  check(t.name + ' -> normal answer (ok:true, not limited)', res && res.ok === true && res.limited !== true && String(res.text || '').includes(t.text.slice(0, 30)), res && JSON.stringify(res).slice(0, 200));
  await page.close();
}
// ---- D13: a short standalone notice in the reply bubble (no banner) is still a limit ----
{
  const page = await loadPage(base + '/chat');
  await page.evaluate(() => window.__mockSet('replyText', 'Your limit resets at 5 PM.'));
  const res = await runJob(page, makeJob('d13', 'Fourth prompt on a limited account.'));
  check('D13: standalone notice reply (no retry phrase pattern "try again in") -> limited/notice', res && res.limited === true && res.limitSource === 'notice' && /limit resets/i.test(res.limitText || ''), res && JSON.stringify(res).slice(0, 200));
  await page.close();
}

await context.close();
await browser.close();
await new Promise((r) => server.close(r));

const passed = results.filter((r) => r.pass).length;
fs.writeFileSync(path.join(EVID, 'content_dom_report.json'), JSON.stringify({ when: new Date().toISOString(), adapterId, summary: { total: results.length, passed, failed: results.length - passed }, results }, null, 2));
console.log('\n' + passed + '/' + results.length + ' content DOM checks passed');
process.exit(passed === results.length ? 0 : 1);
