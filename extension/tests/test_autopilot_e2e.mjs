#!/usr/bin/env node
// NOKEY Assist — Auto-Pilot E2E with the real unpacked MV3 extension in headless Chromium.
//
// Boots:
//   - a mock NOKEY v2 server (cookie session, /v1/me, /v1/rooms/:id, tasks/:id/carry GET+POST,
//     tasks/:id/answer POST, CORS for chrome-extension:// origins)
//   - a mock AI site tab at https://<first registry host>/new (Playwright route fulfill)
//   - the unpacked extension from extension/ (real background service worker + content.js)
//
// Scenarios:
//   E1 MV3 service worker loads; optional host permissions were not forced at install
//   E2 host permissions granted (Chrome's own permissions.contains == true)
//   E3 poll → GET carry → POST carry → content.js in tab → POST answer (only new reply)
//   E4 idempotency: same task re-queued → 0 extra sends / 0 extra answers
//   E5 usage-limit reply → limit text posted to /answer + alert + site cooldown
//   E6 Emergency Stop (popup STOP) cancels the in-flight tab job, turns Auto-Pilot off
//   E7 signed-out session → SIGNED_OUT phase + login alert
//   E8 popup renders Auto-Pilot UI + manual helper section
//
// Run: node extension/tests/test_autopilot_e2e.mjs
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const EVID = path.join(HERE, 'evidence');
fs.mkdirSync(EVID, { recursive: true });

const LIB_DIRS = ['/workspace/tmp-chromelibs/root/usr/lib/x86_64-linux-gnu', '/workspace/tmp/duet-libs/usr/lib/x86_64-linux-gnu'].filter((d) => fs.existsSync(d));
if (LIB_DIRS.length) process.env.LD_LIBRARY_PATH = [...LIB_DIRS, process.env.LD_LIBRARY_PATH || ''].join(':');

let chromium;
try { ({ chromium } = await import('playwright')); }
catch (e) {
  const pwPkg = process.env.PLAYWRIGHT_PACKAGE || '/workspace/.local/lib/python3.12/site-packages/playwright/driver/package/index.mjs';
  ({ chromium } = await import(pathToFileURL(pwPkg).href));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, timeout = 30000, interval = 200) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { try { const v = await fn(); if (v) return v; } catch (e) { /* retry */ } await sleep(interval); }
  return null;
}
const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, pass: ok, detail: detail === undefined ? '' : String(detail).slice(0, 400) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? ' | ' + String(detail).slice(0, 260) : ''));
  return ok;
}

const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters', 'registry.json'), 'utf8'));
const ADAPTER_ID = Object.keys(registry.adapters)[0];
const ADAPTER = registry.adapters[ADAPTER_ID];
const SITE_URL = ADAPTER.homeUrl;
const SITE_ORIGIN_PATTERN = ADAPTER.origins[0]; // e.g. https://host/*
const SITE_PREFIX = SITE_ORIGIN_PATTERN.replace(/\*$/, '');

// ===========================================================================
// 1. Mock NOKEY v2 server
// ===========================================================================
const S = {
  signedOut: false, cookieSeen: 0, reqLog: [], seq: 1,
  agents: [{ id: 'ag_manual', handle: 'helper-one', name: 'Helper One', role: 'AI', freedom: 'balanced', via: 'manual', manifest_id: '', provider: 'custom', docs: 'suggest', status: 'ready', enabled: true, pos: 1, line: 0, retry_at: null, last_seen: 0, last_error: null, webhook: null, online: null }],
  messages: [], tasks: [], carryGets: [], carryPosts: [], answers: [], count: 0,
};
function injectTask(taskId, body) {
  S.seq += 1;
  S.messages.push({ seq: S.seq, id: 'm_' + taskId, who: 'human', handle: 'you', name: 'You', kind: 'message', body, refs: [], reply_to: null, task_id: null, verdict: '', meta: null, idem: null, created: Date.now() });
  S.tasks.push({ id: taskId, message_id: 'm_' + taskId, agent_id: 'ag_manual', status: 'queued', reply_id: null, from_task: null, error: null, created: Date.now(), updated: Date.now() });
}
function snapshot() {
  return {
    room: { id: 'room_e2e', title: 'E2E Room', goal: 'verify auto-pilot', lang: 'ko', guards: { max_turns: 8, token_cap: 200000, tokens_used: 0 } },
    me: { uid: 'u_1', handle: 'you', name: 'You', role: 'owner' },
    seq: S.seq, members: [{ uid: 'u_1', handle: 'you', name: 'You', role: 'owner' }],
    agents: S.agents, docs: [], messages: S.messages.slice(-80), more: false,
    tasks: S.tasks.map((t) => ({ ...t })), approvals: [], ledger: [], online: [],
  };
}
function makeServer() {
  return http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('utf8');
    let body = null; try { body = raw ? JSON.parse(raw) : null; } catch { body = {}; }
    const u = new URL(req.url, 'http://localhost');
    const p = u.pathname;
    const originHdr = req.headers.origin || '';
    const cors = {
      'Access-Control-Allow-Origin': originHdr || '*',
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Idempotency-Key',
      Vary: 'Origin',
    };
    const json = (code, obj, extra) => { res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', ...cors, ...(extra || {}) }); res.end(JSON.stringify(obj)); };
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }

    const hasCookie = /(?:^|;\s*)nk=test/.test(req.headers.cookie || '');
    if (hasCookie) S.cookieSeen++;
    S.reqLog.push({ m: req.method, p, origin: originHdr, cookie: hasCookie, at: Date.now() });

    if (p === '/setcookie') { res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'nk=test; Path=/; SameSite=Lax' }); res.end('<!doctype html><title>cookie</title>ok'); return; }
    if (p === '/_test/state') return json(200, { tasks: S.tasks, messages: S.messages, carryGets: S.carryGets, carryPosts: S.carryPosts, answers: S.answers, reqLog: S.reqLog, cookieSeen: S.cookieSeen });
    if (p === '/_test/inject' && req.method === 'POST') { injectTask(body.taskId, body.body); return json(200, { ok: true }); }
    if (p === '/_test/mode' && req.method === 'POST') { if (body.signedOut !== undefined) S.signedOut = !!body.signedOut; if (body.requeue) { const t = S.tasks.find((x) => x.id === body.requeue); if (t) t.status = 'queued'; } if (body.restore) { const t = S.tasks.find((x) => x.id === body.restore); if (t) t.status = 'done'; } return json(200, { ok: true }); }
    if (p === '/_test/clear' && req.method === 'POST') { S.reqLog.length = 0; return json(200, { ok: true }); }

    if (p === '/v1/me' && req.method === 'GET') {
      if (!hasCookie || S.signedOut) return json(200, { me: null });
      return json(200, { me: { uid: 'u_1', name: 'You', email: '', picture: '', provider: 'guest', session: 's1' }, rooms: [{ id: 'room_e2e', title: 'E2E Room', role: 'owner', at: Date.now() }], sessions: [] });
    }
    const roomMatch = p.match(/^\/v1\/rooms\/([^/]+)$/);
    if (roomMatch && req.method === 'GET') {
      if (!hasCookie) return json(404, { error: { code: 'not_found', message: 'Not found' } });
      return json(200, snapshot());
    }
    const carryMatch = p.match(/^\/v1\/rooms\/([^/]+)\/tasks\/([^/]+)\/carry$/);
    if (carryMatch) {
      const tid = decodeURIComponent(carryMatch[2]);
      const t = S.tasks.find((x) => x.id === tid);
      if (!t) return json(404, { error: { code: 'not_found', message: 'Not found' } });
      if (req.method === 'GET') {
        if (!hasCookie) return json(404, { error: { code: 'not_found', message: 'Not found' } });
        S.carryGets.push({ taskId: tid, at: Date.now() });
        const prompt = `You are @helper-one in a shared room.\nRoom: E2E Room\n\nYour task, from @you\nFULL-PROMPT ${tid} — answer the question briefly.\n\nReply in Korean.`;
        return json(200, { prompt, wake: 'wake' });
      }
      if (req.method === 'POST') {
        if (!/^(chrome|moz)-extension:\/\//.test(originHdr)) return json(403, { error: { code: 'bad_origin', message: 'Requests must come from this site' } });
        if (!hasCookie) return json(404, { error: { code: 'not_found', message: 'Not found' } });
        S.carryPosts.push({ taskId: tid, at: Date.now() });
        if (t.status === 'queued') t.status = 'delivered';
        return json(200, { task: { ...t } });
      }
    }
    const answerMatch = p.match(/^\/v1\/rooms\/([^/]+)\/tasks\/([^/]+)\/answer$/);
    if (answerMatch && req.method === 'POST') {
      const tid = decodeURIComponent(answerMatch[2]);
      const t = S.tasks.find((x) => x.id === tid);
      if (!t) return json(404, { error: { code: 'not_found', message: 'Not found' } });
      if (!/^(chrome|moz)-extension:\/\//.test(originHdr)) return json(403, { error: { code: 'bad_origin', message: 'Requests must come from this site' } });
      if (!hasCookie) return json(401, { error: { code: 'signed_out', message: 'Sign in' } });
      const text = String((body && body.text) || '');
      const limitFlag = !!(body && body.limit === true);
      S.answers.push({ taskId: tid, text, limit: limitFlag, at: Date.now() });
      if (limitFlag) { t.status = 'handed'; return json(200, { status: 'limited', tasks: [] }); }
      t.status = 'done'; t.reply_id = 'm_reply_' + tid;
      return json(201, { message: { id: t.reply_id } });
    }
    return json(404, { error: { code: 'not_found', message: 'Not found' } });
  });
}
const server = makeServer();
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;
const BASE = 'http://127.0.0.1:' + PORT;
const CTRL = BASE;

// ===========================================================================
// 2. Mock AI site page (structure of the first registry adapter)
// ===========================================================================
const MOCK_SITE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Mock AI site</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;max-width:760px}
[data-testid="assistant-message"]{padding:8px 12px;border:1px solid #ddd;border-radius:8px;margin:6px 0;white-space:pre-wrap}
.ProseMirror{min-height:24px;border:1px solid #aaa;padding:8px;border-radius:8px;white-space:pre-wrap;outline:none}
.bar{display:flex;gap:8px;align-items:flex-end;margin-top:12px}
button{padding:8px 12px}
</style></head><body>
<main>
  <div id="thread"><div data-testid="assistant-message">PREVIOUS-ANSWER: must not be posted back</div></div>
  <div class="bar">
    <div contenteditable="true" class="ProseMirror" role="textbox" aria-label="Message"></div>
    <button type="button" data-testid="send-button" aria-label="Send message">Send</button>
  </div>
</main>
<script>
(function () {
  var thread = document.getElementById('thread'), input = document.querySelector('.ProseMirror'), bar = document.querySelector('.bar');
  var log = window.__mock = { submits: [], done: 0, last: '', limitMode: false, slowMode: false };
  window.__mockGet = function () { return { submits: log.submits.slice(), done: log.done, last: log.last, limitMode: log.limitMode, slowMode: log.slowMode }; };
  window.__mockSet = function (k, v) { log[k] = v; };
  function txt() { return String(input.innerText || input.textContent || '').trim(); }
  function finish(full, stop) {
    var a = document.createElement('div'); a.setAttribute('data-testid', 'assistant-message'); thread.appendChild(a);
    var chunks = log.slowMode ? 40 : 5, step = log.slowMode ? 300 : 70, i = 0, size = Math.max(3, Math.ceil(full.length / chunks));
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
    var stop = document.createElement('button'); stop.type = 'button'; stop.setAttribute('data-testid', 'stop-button'); stop.setAttribute('aria-label', 'Stop response'); stop.textContent = 'Stop'; bar.appendChild(stop);
    var full = log.limitMode ? "You've reached your usage limit. Try again in 2 hours."
      : (log.replyText ? log.replyText : ('E2E-ANSWER-' + (log.done + 1) + ' :: ' + t.replace(/\\s+/g, ' ').slice(0, 50) + ' :: done'));
    setTimeout(function () { finish(full, stop); }, 250);
  }
  document.querySelector('[data-testid="send-button"]').addEventListener('click', submit);
  input.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } });
})();
</script></body></html>`;

// ===========================================================================
// 3. Launch unpacked extension, grant optional host permissions, relaunch
// ===========================================================================
const PROFILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nokey-assist-e2e-'))); // profile folder
const launchOpts = {
  channel: 'chromium', headless: true,
  args: ['--disable-extensions-except=' + ROOT, '--load-extension=' + ROOT, '--no-sandbox', '--disable-gpu'],
};
async function launch() {
  const ctx = await chromium.launchPersistentContext(PROFILE, launchOpts);
  let sw = ctx.serviceWorkers()[0];
  if (!sw) sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
  return { ctx, sw, extId: new URL(sw.url()).host };
}
let { ctx: context, sw, extId } = await launch();
check('E1: extension loads as MV3 service worker (background.js)', sw.url().endsWith('/background.js') && (await sw.evaluate(() => chrome.runtime.getManifest().manifest_version)) === 3, sw.url());
check('E1: optional host permissions are not pre-granted at install', (await sw.evaluate((o) => chrome.permissions.contains({ origins: [o] }), SITE_ORIGIN_PATTERN)) === false && (await sw.evaluate(() => chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] }))) === false);

// close, edit Chrome Preferences the same way Chrome does after the user clicks Allow, relaunch
await context.close(); await sleep(500);
{
  const fp = path.join(PROFILE, 'Default', 'Preferences');
  const prefs = JSON.parse(fs.readFileSync(fp, 'utf8'));
  const ext = prefs.extensions.settings[extId];
  for (const k of ['active_permissions', 'granted_permissions']) {
    if (!ext[k]) ext[k] = { api: [], explicit_host: [], manifest_permissions: [], scriptable_host: [] };
    for (const t of ['explicit_host', 'scriptable_host']) {
      if (!Array.isArray(ext[k][t])) ext[k][t] = [];
      for (const o of [SITE_ORIGIN_PATTERN, 'http://127.0.0.1/*']) if (!ext[k][t].includes(o)) ext[k][t].push(o);
    }
  }
  fs.writeFileSync(fp, JSON.stringify(prefs));
}
({ ctx: context, sw, extId } = await launch());
check('E2: host permission granted for the site + 127.0.0.1 mock NOKEY (chrome.permissions.contains)', (await sw.evaluate((o) => chrome.permissions.contains({ origins: [o] }), SITE_ORIGIN_PATTERN)) === true && (await sw.evaluate(() => chrome.permissions.contains({ origins: ['http://127.0.0.1/*'] }))) === true);

await context.route(SITE_PREFIX + '**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MOCK_SITE }));
const sitePage = await context.newPage();
await sitePage.goto(SITE_URL);
await sitePage.waitForFunction(() => !!window.__mockGet, null, { timeout: 10000 });

// NOKEY cookie session (same as the person having visited NOKEY in this browser)
const cookiePage = await context.newPage();
await cookiePage.goto(BASE + '/setcookie');
await cookiePage.waitForTimeout(200);
await cookiePage.close();

// configure extension storage the same way the popup writes it
await sw.evaluate(({ base, key, site }) => chrome.storage.local.set({
  origin: base,
  'autopilot.roomId': 'auto',
  'autopilot.bindings': { [key]: { site, tabId: null } },
  'autopilot.enabled': false,
}), { base: BASE, key: 'room_e2e::ag_manual', site: ADAPTER_ID });

const stored = async () => sw.evaluate(() => chrome.storage.local.get(null));
const popup = await context.newPage();
await popup.goto('chrome-extension://' + extId + '/popup.html');
await popup.waitForSelector('#pilot', { state: 'attached' });
const sendMsg = (msg) => popup.evaluate((m) => new Promise((resolve) => chrome.runtime.sendMessage({ source: 'nokey-assist', ...m }, resolve)), msg);
const T = async () => (await (await fetch(CTRL + '/_test/state')).json());

// ===========================================================================
// Scenario 1 — queued manual task → carry → tab → answer
// ===========================================================================
injectTask('t_e2e1', '@helper-one please answer the E2E question.');
await sw.evaluate(() => chrome.storage.local.set({ 'autopilot.enabled': true }));
const ans1 = await waitFor(async () => { const s = await T(); return s.answers.find((a) => a.taskId === 't_e2e1'); }, 45000, 300);
check('E3: Auto-Pilot picked the queued manual task and posted an answer to /answer', !!ans1, ans1 ? ans1.text.slice(0, 90) : 'timeout');
if (!ans1) { const stD = await stored(); console.log('DEBUG state:', JSON.stringify(stD['nokey.state'] || {}).slice(0, 1200)); console.log('DEBUG reqLog:', JSON.stringify((await T()).reqLog.slice(-12))); }
if (ans1) {
  check('E3: ONLY the new reply was posted (old reply ignored)', ans1.text.startsWith('E2E-ANSWER-1') && !ans1.text.includes('PREVIOUS-ANSWER'), ans1.text.slice(0, 120));
  const mock1 = await sitePage.evaluate(() => window.__mockGet());
  check('E3: reply echoes the task prompt (full prompt reached the tab)', mock1.submits[0] && mock1.submits[0].includes('FULL-PROMPT t_e2e1') && mock1.submits[0].includes('You are @helper-one'), mock1.submits[0] && mock1.submits[0].slice(0, 120));
}
{
  const s = await T();
  const mock = await sitePage.evaluate(() => window.__mockGet());
  const st = await stored();
  check('E3: carry GET + carry POST each once, origin = chrome-extension://', s.carryGets.filter((c) => c.taskId === 't_e2e1').length === 1 && s.carryPosts.filter((c) => c.taskId === 't_e2e1').length === 1, JSON.stringify({ g: s.carryGets.length, p: s.carryPosts.length }));
  check('E3: POST requests carried the extension Origin (server helper origin check passed)', s.reqLog.some((r) => r.m === 'POST' && /^chrome-extension:\/\//.test(r.origin) && r.cookie), s.reqLog.filter((r) => r.m === 'POST').slice(0, 3).map((r) => r.p + '|' + r.origin.slice(0, 24) + '|cookie=' + r.cookie).join(' ; '));
  check('E3: mock site tab received the prompt exactly once', mock.submits.length === 1 && mock.submits[0].includes('FULL-PROMPT t_e2e1'), mock.submits.length);
  check('E3: task status is done on the server', s.tasks.find((t) => t.id === 't_e2e1').status === 'done', s.tasks.find((t) => t.id === 't_e2e1').status);
  const carried = await waitFor(async () => { const x = (await stored())['autopilot.carried'] || {}; return x.t_e2e1 && x.t_e2e1.state === 'done' ? x.t_e2e1 : null; }, 5000, 150);
  check('E3: idempotency entry persisted in chrome.storage.local (state=done)', !!(carried && carried.state === 'done' && carried.roomId === 'room_e2e'), JSON.stringify(carried || ((await stored())['autopilot.carried'] || {}).t_e2e1));
  check('E3: live state shows last answer result', st['nokey.state'] && st['nokey.state'].lastResult && st['nokey.state'].lastResult.ok === true, JSON.stringify(st['nokey.state'] && st['nokey.state'].lastResult));
}

// ===========================================================================
// Scenario 2 — idempotency: same task re-queued by a stale/delivered snapshot
// ===========================================================================
{
  await fetch(CTRL + '/_test/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ requeue: 't_e2e1' }) });
  await sleep(6500); // at least one poll cycle
  const s = await T();
  const mock = await sitePage.evaluate(() => window.__mockGet());
  check('E4: re-queued carried task → 0 extra carries, 0 extra answers, 0 extra tab submits',
    s.carryPosts.filter((c) => c.taskId === 't_e2e1').length === 1 && s.answers.filter((a) => a.taskId === 't_e2e1').length === 1 && mock.submits.length === 1,
    JSON.stringify({ posts: s.carryPosts.length, answers: s.answers.length, submits: mock.submits.length }));
  await fetch(CTRL + '/_test/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ restore: 't_e2e1' }) });
}

// ===========================================================================
// Scenario 3 — usage limit → limit text posted, alert + site cooldown
// ===========================================================================
{
  await sitePage.evaluate(() => window.__mockSet('limitMode', true));
  injectTask('t_e2e2', '@helper-one second question that hits the usage limit.');
  const ans2 = await waitFor(async () => { const s = await T(); return s.answers.find((a) => a.taskId === 't_e2e2'); }, 45000, 300);
  check('E5: limit reply → the limit line is posted to /answer with limit:true (server marks limited + hands off)', !!ans2 && /usage limit/i.test(ans2.text) && ans2.limit === true, ans2 ? JSON.stringify({ limit: ans2.limit, text: ans2.text.slice(0, 80) }) : 'timeout');
  const st = await stored();
  const alerts = (st['nokey.state'] && st['nokey.state'].alerts) || [];
  const cd = st['autopilot.cooldown'] || {};
  check('E5: limit alert recorded', alerts.some((a) => a.kind === 'limit' && a.code === 'usage_limit' && a.site === ADAPTER_ID), JSON.stringify(alerts.slice(-2)).slice(0, 220));
  check('E5: site cooldown set (~2h from "Try again in 2 hours")', !!cd['site:' + ADAPTER_ID] && cd['site:' + ADAPTER_ID].until - Date.now() > 90 * 60 * 1000 && cd['site:' + ADAPTER_ID].until - Date.now() < 130 * 60 * 1000, cd['site:' + ADAPTER_ID] ? Math.round((cd['site:' + ADAPTER_ID].until - Date.now()) / 60000) + ' min' : 'none');
  await sitePage.evaluate(() => window.__mockSet('limitMode', false));
  await sendMsg({ type: 'CLEAR_COOLDOWN' });
  await sleep(300);
}

// ===========================================================================
// Scenario 3b — PR-2: a short normal reply that mentions 429 / Retry-After stays an answer
// ===========================================================================
{
  await sitePage.evaluate(() => window.__mockSet('replyText', 'Return 429 too many requests and a Retry-After header.'));
  injectTask('t_e2e2b', '@helper-one answer about HTTP 429 and Retry-After.');
  const ans3 = await waitFor(async () => { const s = await T(); return s.answers.find((a) => a.taskId === 't_e2e2b'); }, 45000, 300);
  check('E10: short normal reply mentioning "429 too many requests" is posted as an ANSWER without the limit flag', !!ans3 && ans3.limit !== true && ans3.text === 'Return 429 too many requests and a Retry-After header.', ans3 ? JSON.stringify({ limit: ans3.limit, text: ans3.text.slice(0, 70) }) : 'timeout');
  const s3 = await T();
  check('E10: mock server task is done (not handed) after the explanation answer', !!ans3 && s3.tasks.find((t) => t.id === 't_e2e2b').status === 'done', ans3 && s3.tasks.find((t) => t.id === 't_e2e2b').status);
  const st3 = await stored();
  const cd3 = st3['autopilot.cooldown'] || {};
  check('E10: no site cooldown recorded for the normal answer', !cd3['site:' + ADAPTER_ID], JSON.stringify(cd3['site:' + ADAPTER_ID] || null));
  await sitePage.evaluate(() => window.__mockSet('replyText', ''));
}

// ===========================================================================
// Scenario 4 — Emergency Stop while the tab is streaming
// ===========================================================================
{
  await sitePage.evaluate(() => window.__mockSet('slowMode', true));
  injectTask('t_e2e3', '@helper-one third question — slow streaming then stop.');
  const posted = await waitFor(async () => { const s = await T(); return s.carryPosts.find((c) => c.taskId === 't_e2e3'); }, 30000, 200);
  check('E6: slow task started (POST carry reached)', !!posted);
  // make sure the tab really started streaming
  const streaming = await waitFor(async () => (await sitePage.evaluate(() => !!document.querySelector('[data-testid="stop-button"]'))), 8000, 100);
  check('E6: mock tab is mid-stream (stop button visible)', !!streaming);
  const runningRow = await waitFor(async () => popup.evaluate(() => {
    const r = [...document.querySelectorAll('#apQueue .q')].find((e) => e.getAttribute('data-state') === 'running');
    return r ? { task: r.getAttribute('data-task'), state: r.getAttribute('data-state'), stColor: getComputedStyle(r.querySelector('.st')).color } : null;
  }), 6000, 100);
  check('E6: popup queue row carries real data-state/data-task attributes while running (el() fix)', !!runningRow && runningRow.task === 't_e2e3', JSON.stringify(runningRow));
  const stopRes = await sendMsg({ type: 'STOP' });
  check('E6: STOP returns state.phase=STOPPED and turns autopilot.enabled false', stopRes && stopRes.ok && stopRes.state.phase === 'STOPPED' && (await stored())['autopilot.enabled'] === false, stopRes && stopRes.state && stopRes.state.phase);
  const cancelled = await waitFor(async () => { const st = await stored(); const e = st['autopilot.carried'] && st['autopilot.carried'].t_e2e3; return e && e.state === 'cancelled' ? e : null; }, 8000, 150);
  check('E6: in-flight tab job cancelled → carried entry state=cancelled', !!cancelled, JSON.stringify(cancelled || (((await stored())['autopilot.carried'] || {}).t_e2e3) || null));
  await sleep(1500);
  const s = await T();
  check('E6: cancelled task never reached /answer', !s.answers.some((a) => a.taskId === 't_e2e3'), s.answers.map((a) => a.taskId).join(','));
  const st = await stored();
  check('E6: stop alert recorded + schedule cleared', ((st['nokey.state'] && st['nokey.state'].alerts) || []).some((a) => a.kind === 'stopped' && a.code === 'kill_switch') && (await sw.evaluate(() => chrome.alarms.get('nokey-autopilot-tick').then((a) => !a))), JSON.stringify((st['nokey.state'].alerts || []).slice(-1)).slice(0, 160));
  {
    const nk = st['nokey.state'] || {};
    check('E6: STOP clears residual queue/active (no leftover Running state)', Array.isArray(nk.queue) && nk.queue.length === 0 && nk.active === null && Array.isArray(stopRes.state.queue) && stopRes.state.queue.length === 0 && stopRes.state.active === null, JSON.stringify({ phase: nk.phase, queue: nk.queue, active: nk.active }));
    const ui = await waitFor(async () => {
      const v = await popup.evaluate(() => ({ rows: document.querySelectorAll('#apQueue .q').length, running: [...document.querySelectorAll('#apQueue .q')].filter((e) => /Running|실행 중/.test(e.textContent)).length, badge: (document.getElementById('apPhase') || {}).getAttribute('data-phase') || '' }));
      return v.rows === 0 && v.running === 0 && v.badge === 'STOPPED' ? v : null;
    }, 6000, 200);
    check('E6: popup after STOP shows Stopped badge and no Running row', !!ui && ui.rows === 0 && ui.running === 0 && ui.badge === 'STOPPED', JSON.stringify(ui || await popup.evaluate(() => ({ rows: document.querySelectorAll('#apQueue .q').length, badge: (document.getElementById('apPhase') || {}).getAttribute('data-phase') }))));
    const attrUi = await waitFor(async () => popup.evaluate(() => {
      const stopped = document.querySelector('#apAlerts .alert[data-kind="stopped"]');
      const alertKinds = [...document.querySelectorAll('#apAlerts .alert')].map((e) => e.getAttribute('data-kind'));
      return stopped ? { stoppedKind: stopped.getAttribute('data-kind'), alertKinds, bg: getComputedStyle(stopped).backgroundColor } : null;
    }), 4000, 150);
    check('E6: popup el() sets data-kind as a real attribute so .alert[data-kind=stopped] CSS matches', !!attrUi && attrUi.stoppedKind === 'stopped' && attrUi.bg !== 'rgb(244, 247, 251)', JSON.stringify(attrUi));
  }
  await sitePage.evaluate(() => window.__mockSet('slowMode', false));
}

// ===========================================================================
// Scenario 5 — signed-out NOKEY session → SIGNED_OUT phase + login alert
// ===========================================================================
{
  await fetch(CTRL + '/_test/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signedOut: true }) });
  await sw.evaluate(() => chrome.storage.local.set({ 'autopilot.enabled': true }));
  const signedOut = await waitFor(async () => { const st = await stored(); const s = st['nokey.state'] || {}; return s.phase === 'SIGNED_OUT' && (s.alerts || []).some((a) => a.kind === 'login' && a.code === 'nokey_signed_out') ? s : null; }, 15000, 250);
  check('E7: signed-out session → phase SIGNED_OUT + login alert', !!signedOut, signedOut && signedOut.detail);
  await sendMsg({ type: 'STOP' });
  await fetch(CTRL + '/_test/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ signedOut: false }) });
}

// ===========================================================================
// Scenario 6 — popup UI renders Auto-Pilot card + manual helper list
// ===========================================================================
{
  await popup.reload();
  await popup.waitForSelector('#pilot:not([hidden])', { timeout: 10000 });
  await sleep(800);
  const info = await popup.evaluate(() => ({
    phase: document.getElementById('apPhase') && document.getElementById('apPhase').textContent,
    toggle: document.getElementById('apToggle') && document.getElementById('apToggle').textContent,
    stop: document.getElementById('apStop') && !document.getElementById('apStop').hidden,
    binds: document.querySelectorAll('#apBindList .bind').length,
    sites: document.querySelectorAll('#apSites .site').length,
    manualTitle: document.getElementById('manualTitle') && document.getElementById('manualTitle').textContent,
    manualCards: document.querySelectorAll('#list article').length,
    queueRows: document.querySelectorAll('#apQueue .q').length,
  }));
  check('E8: popup renders Auto-Pilot card (phase badge, toggle, site binding, sites)', !!info.toggle && info.sites >= 3 && info.binds >= 1, JSON.stringify(info));
  check('E8: popup renders the manual helper section (original flow kept)', info.manualTitle && info.manualTitle.length > 0, info.manualTitle);
  await popup.screenshot({ path: path.join(EVID, 'popup_autopilot.png'), fullPage: true });
  await popup.setViewportSize({ width: 400, height: 620 });
  await popup.screenshot({ path: path.join(EVID, 'popup_autopilot_viewport.png') });
}

await context.close();

// ===========================================================================
// Scenario 7 — wait-timeout duplicate-send regression (shortened-timeout copy of the same extension)
// The old code re-sent the same prompt up to 4 times after a 180 s timeout. Now the timeout must
// only re-READ the reply (resume): total submits to the site = 1.
// ===========================================================================
{
  const SRC = ROOT;                                         // extension/
  const FAST_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'nokey-assist-fast-'));
  const FAST_DIR = path.join(FAST_TMP, 'extension');
  fs.cpSync(SRC, FAST_DIR, { recursive: true });
  const regPath = path.join(FAST_DIR, 'adapters', 'registry.json');
  const fastReg = JSON.parse(fs.readFileSync(regPath, 'utf8'));
  const FAST_TIMEOUT = 4000, FAST_STABLE = 800;
  fastReg.shared.timeoutMs = FAST_TIMEOUT; fastReg.shared.stabilizeMs = FAST_STABLE;
  for (const a of Object.values(fastReg.adapters)) a.completion = { ...(a.completion || {}), timeoutMs: FAST_TIMEOUT, stabilizeMs: FAST_STABLE, pollMs: 100 };
  fs.writeFileSync(regPath, JSON.stringify(fastReg, null, 2));

  const PROFILE2 = fs.mkdtempSync(path.join(os.tmpdir(), 'nokey-assist-e2e-fast-'));
  const opts2 = { channel: 'chromium', headless: true, args: ['--disable-extensions-except=' + FAST_DIR, '--load-extension=' + FAST_DIR, '--no-sandbox', '--disable-gpu'] };
  let ctx2 = await chromium.launchPersistentContext(PROFILE2, opts2);
  let sw2 = ctx2.serviceWorkers()[0]; if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker', { timeout: 20000 });
  const extId2 = new URL(sw2.url()).host;
  await ctx2.close(); await sleep(500);
  {
    const fp = path.join(PROFILE2, 'Default', 'Preferences');
    const prefs = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const ext = prefs.extensions.settings[extId2];
    for (const k of ['active_permissions', 'granted_permissions']) {
      if (!ext[k]) ext[k] = { api: [], explicit_host: [], manifest_permissions: [], scriptable_host: [] };
      for (const t of ['explicit_host', 'scriptable_host']) {
        if (!Array.isArray(ext[k][t])) ext[k][t] = [];
        for (const o of [SITE_ORIGIN_PATTERN, 'http://127.0.0.1/*']) if (!ext[k][t].includes(o)) ext[k][t].push(o);
      }
    }
    fs.writeFileSync(fp, JSON.stringify(prefs));
  }
  ctx2 = await chromium.launchPersistentContext(PROFILE2, opts2);
  sw2 = ctx2.serviceWorkers()[0]; if (!sw2) sw2 = await ctx2.waitForEvent('serviceworker', { timeout: 20000 });
  await ctx2.route(SITE_PREFIX + '**', (route) => route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: MOCK_SITE }));
  const site2 = await ctx2.newPage();
  await site2.goto(SITE_URL);
  await site2.waitForFunction(() => !!window.__mockGet, null, { timeout: 10000 });
  const cookie2 = await ctx2.newPage(); await cookie2.goto(BASE + '/setcookie'); await cookie2.waitForTimeout(200); await cookie2.close();
  await sw2.evaluate(({ base, key, site }) => chrome.storage.local.set({
    origin: base, 'autopilot.roomId': 'auto', 'autopilot.bindings': { [key]: { site, tabId: null } }, 'autopilot.enabled': false,
  }), { base: BASE, key: 'room_e2e::ag_manual', site: ADAPTER_ID });
  const store2 = async () => sw2.evaluate(() => chrome.storage.local.get(null));

  await site2.evaluate(() => window.__mockSet('slowMode', true)); // 40 chunks × 300 ms ≈ 12 s stream > FAST_TIMEOUT
  injectTask('t_e2e_timeout', '@helper-one question whose answer outlives the wait timeout.');
  await sw2.evaluate(() => chrome.storage.local.set({ 'autopilot.enabled': true }));

  const locked = await waitFor(async () => { const e = ((await store2())['autopilot.carried'] || {}).t_e2e_timeout; return e && e.submitted === true ? e : null; }, 20000, 200);
  check('E9: JOB_SUBMITTED persisted the submit lock (entry.submitted=true) right after the prompt was sent', !!locked && locked.attempts === 1, JSON.stringify(locked));
  const timeoutEntry = await waitFor(async () => { const e = ((await store2())['autopilot.carried'] || {}).t_e2e_timeout; return e && e.state === 'failed' && e.lastError === 'timeout' ? e : null; }, FAST_TIMEOUT + 15000, 200);
  check('E9: wait timeout after submit → failed/timeout with submitted=true, attempts=1, resumes=0 (no re-arm for send)', !!timeoutEntry && timeoutEntry.submitted === true && timeoutEntry.attempts === 1 && (timeoutEntry.resumes || 0) === 0, JSON.stringify(timeoutEntry));
  const midS = await T();
  const mockMid = await site2.evaluate(() => window.__mockGet());
  check('E9: at the timeout the site had received the prompt ONLY ONCE', mockMid.submits.length === 1, 'submits=' + mockMid.submits.length + ' task=' + (midS.tasks.find((t) => t.id === 't_e2e_timeout') || {}).status);

  const ansT = await waitFor(async () => { const s = await T(); return s.answers.find((a) => a.taskId === 't_e2e_timeout'); }, 60000, 300);
  const mockEnd = await site2.evaluate(() => window.__mockGet());
  const finalS = await T();
  const entryEnd = ((await store2())['autopilot.carried'] || {}).t_e2e_timeout || {};
  check('E9: after the timeout the answer was read by read-only resume and posted once', !!ansT && /E2E-ANSWER-1/.test(ansT.text) && finalS.answers.filter((a) => a.taskId === 't_e2e_timeout').length === 1, ansT ? ansT.text.slice(0, 90) : 'timeout');
  check('E9: total prompt submits to the site = 1 across the timeout (old code sent up to 4)', mockEnd.submits.length === 1, 'submits=' + mockEnd.submits.length);
  check('E9: carry GET/POST each called once (resume does not re-carry)', finalS.carryGets.filter((c) => c.taskId === 't_e2e_timeout').length === 1 && finalS.carryPosts.filter((c) => c.taskId === 't_e2e_timeout').length === 1, JSON.stringify({ g: finalS.carryGets.filter((c) => c.taskId === 't_e2e_timeout').length, p: finalS.carryPosts.filter((c) => c.taskId === 't_e2e_timeout').length }));
  check('E9: carried entry ended done with resumes≥1, submitted=true, attempts=1', entryEnd.state === 'done' && entryEnd.submitted === true && entryEnd.attempts === 1 && (entryEnd.resumes || 0) >= 1, JSON.stringify(entryEnd));

  await ctx2.close();
  try { fs.rmSync(PROFILE2, { recursive: true, force: true }); fs.rmSync(FAST_TMP, { recursive: true, force: true }); } catch { /* ignore */ }
}
await new Promise((r) => server.close(r));

const passed = results.filter((r) => r.pass).length;
fs.writeFileSync(path.join(EVID, 'autopilot_e2e_report.json'), JSON.stringify({ when: new Date().toISOString(), adapterId: ADAPTER_ID, summary: { total: results.length, passed, failed: results.length - passed }, results }, null, 2));
console.log('\n' + passed + '/' + results.length + ' Auto-Pilot E2E checks passed');
process.exit(passed === results.length ? 0 : 1);
