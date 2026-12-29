// NOKEY Assist — Manifest V3 Service Worker
//
// Two jobs:
//   1. Manual assist (the original NOKEY 2.0 flow): the popup reads the room, puts a manual task
//      prompt into the tab the person is looking at, and posts back the text they select.
//   2. Auto-Pilot: while switched ON, poll the person's NOKEY room (same browser cookie session),
//      pick queued tasks of manual assistants that are bound to a site adapter (adapters/registry.json),
//      inject the prompt into that signed-in AI site tab via content.js, wait for the reply, and
//      post it back with POST /v1/rooms/:id/tasks/:taskId/answer.
//
// Safety properties:
//   - No API keys, no vendor names in this file (site rules live in adapters/registry.json only).
//   - Every task is claimed in chrome.storage.local (autopilot.carried) BEFORE the tab is touched,
//     so a re-delivered or re-polled task is never sent twice.
//   - Once the content script reports the prompt was SUBMITTED (JOB_SUBMITTED → entry.submitted),
//     the task is locked: a timeout or crash only re-READS the reply on the page (resume), never
//     inserts or sends the prompt again. After MAX_RESUMES read-only resumes it waits for a person.
//   - Per-task retry backoff, room/site cooldowns, login-required and usage-limit alerts.
//   - Emergency Stop: turns Auto-Pilot off, clears the schedule, cancels the in-flight tab job.
//   - No fake state: everything shown in the popup comes from real HTTP/DOM results.

importScripts('lib/core.js', 'lib/autopilot.js');

const Core = globalThis.NokeyCore;
const AP = globalThis.NokeyAutoPilot;

const ALARM = 'nokey-autopilot-tick';
const DEFAULT_POLL_MS = 5000;
const DEFAULT_ORIGIN = 'https://nokey.sealnote.workers.dev';
const K = {
  origin: 'origin',
  enabled: 'autopilot.enabled',
  roomId: 'autopilot.roomId',
  bindings: 'autopilot.bindings',
  carried: 'autopilot.carried',
  cooldown: 'autopilot.cooldown',
  alerts: 'autopilot.alerts',
  logs: 'autopilot.logs',
  healed: 'autopilot.healed',
  overrides: 'autopilot.overrides',
  state: 'nokey.state',
};

// ------------------------------------------------------------------ module state
let registry = null;
let origin = '';
let enabled = false;
let roomId = 'auto';
let bindings = {};
let carried = {};
let cooldown = {};
let alerts = [];
let logs = [];
let healed = {};
let overrides = {};
let state = baseState();
let timer = null;
let busy = false;
let queuedTick = false;
let active = null;
let stopEpoch = 0;
let ready = null;

function baseState() {
  return {
    enabled: false, phase: 'OFF', detail: '', origin: '', signedIn: null,
    rooms: [], roomId: 'auto', queue: [], active: null, lastPollAt: 0, nextPollAt: 0,
    lastResult: null, alerts: [], cooldowns: [], logs: [], bindings: {}, updatedAt: 0,
  };
}

// ------------------------------------------------------------------ utils
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function clone(v) { return JSON.parse(JSON.stringify(v)); }
function nowMs() { return Date.now(); }
function compact(s, n) { const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t; }

class AssistError extends Error {
  constructor(message, info) { super(message); this.name = 'AssistError'; if (info) Object.assign(this, info); }
}

async function fetchJson(url, opts, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs || 20000);
  try {
    const res = await fetch(url, { ...(opts || {}), signal: ctrl.signal });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 500) }; }
    return { ok: res.ok, status: res.status, data, headers: res.headers };
  } catch (e) {
    const msg = e && e.name === 'AbortError' ? 'request timed out' : ('network error: ' + ((e && e.message) || e));
    throw new AssistError(msg, { kind: 'network' });
  } finally { clearTimeout(t); }
}

// ------------------------------------------------------------------ storage
async function saveKey(key, value) { try { await chrome.storage.local.set({ [key]: value }); } catch { /* quota / shutdown */ } }
async function saveCarried() { await saveKey(K.carried, carried); }
async function saveCooldown() { await saveKey(K.cooldown, cooldown); }
async function saveAlerts() { await saveKey(K.alerts, alerts); }
async function saveLogs() { await saveKey(K.logs, logs); }

function addLog(lvl, text) {
  logs = AP.addLog(logs, lvl, text, nowMs());
  saveLogs();
}
function addAlert(alert) {
  alerts = AP.addAlert(alerts, alert, nowMs());
  saveAlerts();
}

async function pushState() {
  state.enabled = enabled;
  state.origin = origin;
  state.roomId = roomId;
  state.bindings = clone(bindings);
  state.alerts = clone(alerts).slice(-AP.MAX_ALERTS);
  state.logs = clone(logs).slice(-AP.MAX_LOGS);
  state.cooldowns = Object.keys(cooldown).map((k) => ({ key: k, until: cooldown[k].until, reason: cooldown[k].reason })).filter((c) => c.until > nowMs());
  state.updatedAt = nowMs();
  delete state.logsCache;
  try { await chrome.storage.local.set({ [K.state]: clone(state) }); } catch { /* ignore */ }
  return state;
}

function publicState() { return clone(state); }

// ------------------------------------------------------------------ load
function init() {
  if (!ready) ready = loadAll();
  return ready;
}

async function loadRegistry() {
  if (registry) return registry;
  try {
    const res = await fetch(chrome.runtime.getURL('adapters/registry.json'));
    const reg = await res.json();
    const v = Core.validateRegistry(reg);
    if (!v.ok) throw new Error('registry invalid: ' + v.errors.join('; '));
    registry = reg;
  } catch (e) {
    registry = { schema: Core.REGISTRY_SCHEMA, version: 0, defaultAdapter: '', shared: {}, adapters: {}, generic: { selectors: {} } };
    addLog('error', 'adapters/registry.json 로드 실패: ' + ((e && e.message) || e));
  }
  return registry;
}

async function loadAll() {
  await loadRegistry();
  const got = await chrome.storage.local.get([K.origin, K.enabled, K.roomId, K.bindings, K.carried, K.cooldown, K.alerts, K.logs, K.healed, K.overrides, K.state]);
  origin = String(got[K.origin] || DEFAULT_ORIGIN).replace(/\/+$/, '');
  enabled = got[K.enabled] === true;
  roomId = typeof got[K.roomId] === 'string' && got[K.roomId] ? got[K.roomId] : 'auto';
  bindings = AP.sanitizeBindings(got[K.bindings] || {});
  carried = (got[K.carried] && typeof got[K.carried] === 'object') ? got[K.carried] : {};
  cooldown = (got[K.cooldown] && typeof got[K.cooldown] === 'object') ? got[K.cooldown] : {};
  alerts = Array.isArray(got[K.alerts]) ? got[K.alerts] : [];
  logs = Array.isArray(got[K.logs]) ? got[K.logs] : [];
  healed = (got[K.healed] && typeof got[K.healed] === 'object') ? got[K.healed] : {};
  overrides = (got[K.overrides] && typeof got[K.overrides] === 'object') ? got[K.overrides] : {};
  const cached = (got[K.state] && typeof got[K.state] === 'object') ? got[K.state] : {};
  state = { ...baseState(), ...cached };
  state.phase = enabled ? 'IDLE' : 'OFF';
  state.detail = enabled ? '확인 대기 중' : '자동 조종이 꺼져 있습니다';
  state.active = null;
  await pushState();
  if (enabled) startLoop(400);
}

async function loadCfg() {
  await init();
  const got = await chrome.storage.local.get([K.origin, K.enabled, K.roomId, K.bindings, K.carried, K.cooldown, K.alerts, K.logs, K.healed, K.overrides]);
  origin = String(got[K.origin] || DEFAULT_ORIGIN).replace(/\/+$/, '');
  enabled = got[K.enabled] === true;
  roomId = typeof got[K.roomId] === 'string' && got[K.roomId] ? got[K.roomId] : 'auto';
  bindings = AP.sanitizeBindings(got[K.bindings] || {});
  carried = (got[K.carried] && typeof got[K.carried] === 'object') ? got[K.carried] : {};
  cooldown = (got[K.cooldown] && typeof got[K.cooldown] === 'object') ? got[K.cooldown] : {};
  alerts = Array.isArray(got[K.alerts]) ? got[K.alerts] : [];
  logs = Array.isArray(got[K.logs]) ? got[K.logs] : [];
  healed = (got[K.healed] && typeof got[K.healed] === 'object') ? got[K.healed] : {};
  overrides = (got[K.overrides] && typeof got[K.overrides] === 'object') ? got[K.overrides] : {};
  return { origin, enabled, roomId, bindings, carried, cooldown, alerts, logs, healed, overrides };
}

// ------------------------------------------------------------------ API (cookie session from the NOKEY tab/browser)
async function api(method, path, body, timeoutMs) {
  if (!origin) throw new AssistError('NOKEY 주소가 설정되지 않았습니다', { kind: 'no_origin' });
  const opts = { method, credentials: 'include', headers: {} };
  if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
  return fetchJson(origin + '/v1' + path, opts, timeoutMs || 20000);
}

// ------------------------------------------------------------------ loop
function schedule(ms) {
  clearTimeout(timer);
  if (!enabled) return;
  timer = setTimeout(() => { timer = null; tick().catch(() => {}); }, Math.max(50, ms));
}

function startLoop(delayMs) {
  try { chrome.alarms.create(ALARM, { periodInMinutes: 0.5 }); } catch { /* alarms unavailable */ }
  schedule(delayMs == null ? 300 : delayMs);
}

function stopLoop() {
  clearTimeout(timer); timer = null;
  try { chrome.alarms.clear(ALARM); } catch { /* ignore */ }
}

async function tick() {
  if (busy) { queuedTick = true; return; }
  busy = true;
  let nextMs = 0;
  try {
    nextMs = await cycle();
  } catch (e) {
    state.phase = 'ERROR';
    state.detail = compact('확인 중 오류: ' + ((e && e.message) || e), 200);
    addLog('error', state.detail);
    await pushState();
    nextMs = 15000;
  } finally {
    busy = false;
    state.lastPollAt = nowMs();
    if (enabled && nextMs > 0) { state.nextPollAt = nowMs() + nextMs; await pushState(); schedule(nextMs); }
    else { state.nextPollAt = 0; await pushState(); }
    if (queuedTick) { queuedTick = false; schedule(200); }
  }
}

function fmtEta(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return s + '초';
  const m = Math.round(s / 60);
  if (m < 60) return m + '분';
  const h = Math.round(m / 60 * 10) / 10;
  return h + '시간';
}

const ROOM_ALERTS = {
  stopped: '방이 일시정지되었습니다 — 소유자가 재개할 때까지 기다립니다.',
  consensus: '결정 2건이 사람 확인을 기다려 AI 응답이 멈췄습니다 — 방에서 확인하세요.',
  max_turns: 'AI 차례가 끝났습니다 — 방에서 사람이 답하거나 계속을 누르세요.',
  token_cap: '방의 토큰 예산을 다 썼습니다 — 방 설정에서 늘리거나 초기화하세요.',
  rate_limited: '요청이 너무 잦아 잠시 쉬고 다시 시도합니다.',
  cooldown: '방 쿨다운 중입니다 — 잠시 후 다시 시도합니다.',
  repeat: '같은 답이 반복되어 등록하지 않았습니다.',
};

function applyApiResult(cls, room, item, entry, t, what) {
  if (cls.action === 'room_backoff') {
    cooldown = AP.cleanCooldowns(cooldown, t);
    AP.setCooldown(cooldown, 'room:' + room.id, t + cls.delayMs, cls.code);
    saveCooldown();
    addAlert({ kind: 'room', code: cls.code, roomId: room.id, handle: item.handle, until: t + cls.delayMs, text: (ROOM_ALERTS[cls.code] || ('방에서 잠시 멈췄습니다 (' + cls.code + ') — ' + fmtEta(cls.delayMs) + ' 후 다시 시도합니다.')) });
    AP.markFailed(entry, cls.code, t, { delayMs: cls.delayMs });
    addLog('warn', `${what} → ${cls.code} (${fmtEta(cls.delayMs)} 대기)`);
  } else if (cls.action === 'login') {
    addAlert({ kind: 'login', code: 'nokey_' + cls.code, roomId: room.id, text: 'NOKEY 세션이 만료되었거나 권한이 없습니다 — 브라우저에서 NOKEY를 다시 열어 로그인하세요.' });
    AP.markFailed(entry, cls.code, t, { delayMs: Math.max(cls.delayMs, 60000) });
    addLog('warn', `${what} → 세션 오류 ${cls.code}`);
  } else if (cls.action === 'no_retry') {
    AP.markFailed(entry, cls.code, t, { noRetry: true });
    addAlert({ kind: 'error', code: cls.code, roomId: room.id, handle: item.handle, text: ROOM_ALERTS[cls.code] || ('답을 등록하지 못했습니다 (' + cls.code + ')' + (cls.message ? ': ' + compact(cls.message, 120) : '')) });
    addLog('error', `${what} → ${cls.code} (재시도 안 함)`);
  } else if (cls.action === 'drop') {
    AP.markFailed(entry, cls.code, t, { noRetry: true });
    addLog('warn', `${what} → ${cls.code} (작업이 사라짐)`);
  } else {
    AP.markFailed(entry, cls.code, t, { delayMs: cls.delayMs });
    addAlert({ kind: 'error', code: cls.code, roomId: room.id, handle: item.handle, text: '답을 등록하지 못했습니다 (' + cls.code + ') — ' + fmtEta(cls.delayMs) + ' 후 다시 시도합니다.' });
    addLog('warn', `${what} → ${cls.code} (${fmtEta(cls.delayMs)} 후 재시도)`);
  }
}

// ------------------------------------------------------------------ one cycle
async function cycle() {
  await loadCfg();
  state.enabled = enabled;
  if (!enabled) { state.phase = 'OFF'; state.detail = '자동 조종이 꺼져 있습니다'; state.queue = []; state.active = null; await pushState(); return 0; }
  if (!origin) { state.phase = 'ERROR'; state.detail = '먼저 NOKEY 주소를 연결하세요.'; await pushState(); return 30000; }

  // 1) who am I (cookie session)
  let meRes;
  try { meRes = await api('GET', '/me', undefined, 15000); }
  catch (e) { state.phase = 'ERROR'; state.detail = compact('NOKEY에 연결하지 못했습니다: ' + ((e && e.message) || e), 180); await pushState(); return 15000; }
  if (!meRes.ok) {
    state.phase = 'ERROR'; state.detail = 'NOKEY 응답 ' + meRes.status;
    addLog('error', 'GET /me → HTTP ' + meRes.status);
    await pushState(); return 20000;
  }
  const me = meRes.data && meRes.data.me;
  state.signedIn = !!me;
  if (!me) {
    state.phase = 'SIGNED_OUT'; state.detail = 'NOKEY에 로그인한 브라우저에서 방에 들어간 뒤 다시 시도하세요.';
    if (!alerts.some((a) => a.kind === 'login' && a.code === 'nokey_signed_out')) addAlert({ kind: 'login', code: 'nokey_signed_out', text: 'NOKEY 로그인이 필요합니다 — 브라우저에서 NOKEY를 열어 방에 들어가세요.' });
    state.queue = [];
    await pushState(); return 60000;
  }
  const roomsArr = Array.isArray(meRes.data.rooms) ? meRes.data.rooms : [];
  state.rooms = roomsArr.map((r) => ({ id: r.id, title: r.title }));
  const room = (roomId && roomId !== 'auto') ? roomsArr.find((r) => r.id === roomId) : roomsArr[0];
  if (!room) { state.phase = 'IDLE'; state.detail = '이 계정에 방이 없습니다.'; state.queue = []; await pushState(); return 30000; }

  // 2) room snapshot
  let snapRes;
  try { snapRes = await api('GET', '/rooms/' + encodeURIComponent(room.id), undefined, 20000); }
  catch (e) { state.phase = 'ERROR'; state.detail = compact('방을 읽지 못했습니다: ' + ((e && e.message) || e), 180); await pushState(); return 15000; }
  if (!snapRes.ok) {
    const cls = AP.classifyHttp(snapRes.status, snapRes.data, snapRes.headers, nowMs());
    state.phase = cls.action === 'login' ? 'SIGNED_OUT' : 'ERROR';
    state.detail = '방 응답 ' + snapRes.status + (cls.code ? ' (' + cls.code + ')' : '');
    addLog('error', 'GET /rooms/' + room.id + ' → HTTP ' + snapRes.status);
    await pushState(); return 20000;
  }
  const snapshot = snapRes.data;
  const t0 = nowMs();
  cooldown = AP.cleanCooldowns(cooldown, t0);

  // 3) plan queue (pure logic)
  const plan = AP.planQueue(snapshot, { carried, bindings, registry, cooldown, now: t0 });
  state.queue = plan.map((p) => ({
    taskId: p.taskId, roomId: p.roomId, handle: p.handle, adapterId: p.adapterId, auto: p.auto,
    state: p.state, attempts: p.attempts, nextAt: p.nextAt || (p.entry && p.entry.nextAt) || 0,
    cooldownUntil: p.cooldownUntil || 0, tabId: p.tabId, error: (p.entry && p.entry.lastError) || '',
    resume: !!p.resume, resumes: (p.entry && p.entry.resumes) || 0, submitted: !!(p.entry && p.entry.submitted),
  }));

  // 4) run the first runnable task whose tab + permission are ready
  const runnable = plan.filter((p) => p.state === 'ready' || p.state === 'retry_ready' || p.state === 'resume_ready');
  let chosen = null;
  for (const item of runnable) {
    const row = state.queue.find((q) => q.taskId === item.taskId);
    const adapter = registry.adapters[item.adapterId];
    if (!adapter) { if (row) row.state = 'unbound'; continue; }
    let granted = false;
    try { granted = await chrome.permissions.contains({ origins: adapter.origins }); } catch { granted = false; }
    if (!granted) { if (row) row.state = 'need_permission'; continue; }
    const tab = await findTabFor(item, adapter);
    if (!tab) { if (row) row.state = 'no_tab'; continue; }
    const adapterConfig = AP.adapterConfigFor(registry, item.adapterId, { overrides, healed });
    if (!adapterConfig) { if (row) row.state = 'unbound'; continue; }
    chosen = { item, row, adapter, tab, adapterConfig };
    break;
  }

  if (!chosen) {
    const anyCooldown = plan.some((p) => p.state === 'site_cooldown' || p.state === 'room_cooldown' || p.state === 'retry_wait' || p.state === 'resume_wait');
    const pending = plan.filter((p) => !['done', 'manual_carried'].includes(p.state));
    const onlyHuman = pending.length > 0 && pending.every((p) => p.state === 'needs_human');
    state.phase = pending.length ? (anyCooldown ? 'WAITING' : 'IDLE') : 'IDLE';
    state.detail = pending.length
      ? (onlyHuman
        ? '사람 확인이 필요한 작업이 있습니다 — 사이트 탭에서 답을 확인해 "선택한 글을 답으로"로 올리세요.'
        : (anyCooldown ? '대기 중 — 다음 재시도/쿨다운을 기다립니다.' : '할 일은 있지만 지금 실행할 수 없습니다 (사이트 탭·권한·연결 확인).'))
      : '대기 중인 수동 작업이 없습니다.';
    await pushState();
    return DEFAULT_POLL_MS;
  }

  await executeJob(chosen, room, snapshot);
  AP.pruneCarried(carried, nowMs());
  await saveCarried();
  await pushState();
  return DEFAULT_POLL_MS;
}

// ------------------------------------------------------------------ tabs & content job
async function findTabFor(item, adapter) {
  const origins = adapter.origins || [];
  if (item.tabId != null) {
    try { const t = await chrome.tabs.get(item.tabId); if (t && !t.discarded && AP.urlMatchesAny(t.url || '', origins)) return t; } catch { /* tab gone */ }
  }
  try {
    const tabs = await chrome.tabs.query({ url: origins });
    const live = (tabs || []).filter((t) => t && !t.discarded && AP.urlMatchesAny(t.url || '', origins));
    if (!live.length) return null;
    live.sort((a, b) => (b.active ? 1 : 0) - (a.active ? 1 : 0) || (a.id - b.id));
    return live[0];
  } catch { return null; }
}

function sendJob(tabId, job) {
  return new Promise((resolve) => {
    let settled = false;
    const wait = (job.adapter.completion.timeoutMs || 180000) + 20000;
    const timerId = setTimeout(() => { if (!settled) { settled = true; resolve({ ok: false, error: 'timeout' }); } }, wait);
    try {
      chrome.tabs.sendMessage(tabId, { source: 'nokey-assist', type: 'RUN_JOB', job }, (res) => {
        if (settled) return; settled = true; clearTimeout(timerId);
        if (chrome.runtime.lastError) resolve({ ok: false, error: 'tab_unreachable', detail: String(chrome.runtime.lastError.message || '') });
        else resolve(res || { ok: false, error: 'no_response' });
      });
    } catch (e) {
      if (!settled) { settled = true; clearTimeout(timerId); resolve({ ok: false, error: 'tab_error', detail: String((e && e.message) || e) }); }
    }
  });
}

async function executeJob(chosen, room, snapshot) {
  const { item, adapterConfig, tab } = chosen;
  const epoch = stopEpoch;
  const t = nowMs();

  // 0) Read-only resume: an earlier attempt already put this prompt on the site (entry.submitted).
  //    Never fetch or re-mark the carry here, and never type the prompt again — only read the reply.
  if (item.resume) {
    const rentry = item.entry;
    if (!rentry) return;
    AP.noteResume(rentry, t);
    await saveCarried();
    active = { taskId: item.taskId, handle: item.handle, adapterId: item.adapterId, tabId: tab.id, since: nowMs(), resume: true };
    state.active = clone(active);
    state.phase = 'RUNNING';
    state.detail = `@${item.handle} → ${adapterConfig.label} 응답 읽기 중 (재전송 없음)`;
    if (chosen.row) chosen.row.state = 'running';
    await pushState();

    let rres;
    try {
      await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
      rres = await sendJob(tab.id, { jobId: item.taskId, adapterId: item.adapterId, adapter: adapterConfig, resume: true });
    } catch (e) {
      rres = { ok: false, error: 'tab_error', detail: String((e && e.message) || e) };
    } finally {
      active = null; state.active = null;
    }
    const tr = nowMs();
    if (epoch !== stopEpoch || !enabled) {
      AP.markCancelled(rentry, tr);
      addLog('warn', '즉시 중지로 작업 취소됨');
      await saveCarried(); return;
    }
    await handleJobResult(rres, chosen, room, rentry, tr);
    await saveCarried();
    return;
  }

  // 1) read the prompt the room prepared for this manual task
  let carryGet;
  try { carryGet = await api('GET', `/rooms/${room.id}/tasks/${item.taskId}/carry`, undefined, 20000); }
  catch (e) { addLog('warn', 'carry 조회 실패: ' + ((e && e.message) || e)); state.phase = 'ERROR'; state.detail = '요청 내용을 받지 못했습니다.'; return; }
  if (!carryGet.ok) {
    if (!item.entry) AP.claimTask(carried, item, t);
    const entry = carried[item.taskId];
    const cls = AP.classifyHttp(carryGet.status, carryGet.data, carryGet.headers, t);
    applyApiResult(cls, room, item, entry, t, 'GET carry');
    await saveCarried(); return;
  }
  const prompt = String((carryGet.data && carryGet.data.prompt) || '');
  if (!prompt.trim()) {
    const entry = item.entry || AP.claimTask(carried, item, t);
    AP.markFailed(entry, 'empty_prompt', t, { noRetry: true });
    addLog('error', '빈 프롬프트 — 건너뜀');
    await saveCarried(); return;
  }

  // 2) claim BEFORE touching the tab (idempotency guard persisted in chrome.storage.local)
  const entry = item.entry || AP.claimTask(carried, item, t);
  AP.markDispatched(entry, t);
  await saveCarried();

  // 3) mark the task delivered on the server (same call the manual "put into tab" button makes)
  let carryPost;
  try { carryPost = await api('POST', `/rooms/${room.id}/tasks/${item.taskId}/carry`, {}, 20000); }
  catch (e) { carryPost = { ok: false, status: 0, data: { error: { code: 'network', message: String((e && e.message) || e) } }, headers: null }; }
  if (!carryPost.ok) {
    const cls = AP.classifyHttp(carryPost.status, carryPost.data, carryPost.headers, nowMs());
    applyApiResult(cls, room, item, entry, nowMs(), 'POST carry');
    await saveCarried(); return;
  }

  // A stop pressed while the carry requests were in flight — leave the tab untouched.
  if (epoch !== stopEpoch || !enabled) {
    AP.markCancelled(entry, nowMs());
    addLog('warn', '즉시 중지로 작업 취소됨');
    await saveCarried(); return;
  }

  // 4) drive the signed-in AI site tab
  active = { taskId: item.taskId, handle: item.handle, adapterId: item.adapterId, tabId: tab.id, since: nowMs() };
  state.active = clone(active);
  state.phase = 'RUNNING';
  state.detail = `@${item.handle} → ${adapterConfig.label} 탭에서 실행 중`;
  if (chosen.row) chosen.row.state = 'running';
  await pushState();

  let res;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
    res = await sendJob(tab.id, { jobId: item.taskId, adapterId: item.adapterId, adapter: adapterConfig, prompt });
  } catch (e) {
    res = { ok: false, error: 'tab_error', detail: String((e && e.message) || e) };
  } finally {
    active = null; state.active = null;
  }
  const t1 = nowMs();

  // A stop pressed while the tab was working wins over whatever came back.
  if (epoch !== stopEpoch || !enabled) {
    AP.markCancelled(entry, t1);
    addLog('warn', '즉시 중지로 작업 취소됨');
    await saveCarried(); return;
  }

  await handleJobResult(res, chosen, room, entry, t1);
  await saveCarried();
}

// Turn a content-script result into state: post the answer, record a limit, or schedule what comes next.
// If entry.submitted is true the prompt is already on the site: failures only schedule read-only resumes.
async function handleJobResult(res, chosen, room, entry, t1) {
  const { item } = chosen;
  const record = (ok, code, text) => { state.lastResult = { taskId: item.taskId, handle: item.handle, ok: !!ok, code: code || '', text: compact(text || '', 120), at: t1 }; };

  if (res && res.ok && res.text) {
    const answer = String(res.text).slice(0, 12000);
    let ans;
    try { ans = await api('POST', `/rooms/${room.id}/tasks/${item.taskId}/answer`, { text: answer }, 30000); }
    catch (e) { ans = { ok: false, status: 0, data: { error: { code: 'network', message: String((e && e.message) || e) } }, headers: null }; }
    if (ans.ok) {
      AP.markSucceeded(entry, t1);
      addLog('ok', `@${item.handle} 답 등록 완료 (${compact(item.taskId, 14)}${res.resume ? ', 답 읽기 재개' : ''})`);
      record(true, 'answered', '답을 방에 등록했습니다.');
      state.phase = 'IDLE'; state.detail = '답을 등록했습니다.';
    } else {
      const cls = AP.classifyHttp(ans.status, ans.data, ans.headers, t1);
      applyApiResult(cls, room, item, entry, t1, 'POST answer');
      record(false, cls.code || ('http_' + ans.status), cls.message || '');
      state.phase = 'WAITING'; state.detail = '답 등록이 거절되었습니다 (' + (cls.code || ans.status) + ')';
    }
  } else if (res && res.limited) {
    // The page showed a usage limit instead of an answer (a visible limit banner, or a reply bubble
    // that is nothing but a limit notice). Send that line to /answer with limit:true so the NOKEY
    // server marks the assistant limited and hands the task to the next AI. A normal reply that
    // merely mentions limits is not res.limited and goes through the answer branch above.
    const limitText = String(res.limitText || 'usage limit').slice(0, 500);
    let ans;
    try { ans = await api('POST', `/rooms/${room.id}/tasks/${item.taskId}/answer`, { text: limitText, limit: true }, 30000); }
    catch (e) { ans = { ok: false, status: 0, data: { error: { code: 'network', message: String((e && e.message) || e) } }, headers: null }; }
    const until = Core.computeUntil(limitText, t1);
    cooldown = AP.cleanCooldowns(cooldown, t1);
    AP.setCooldown(cooldown, 'site:' + item.adapterId, until, limitText);
    saveCooldown();
    addAlert({ kind: 'limit', code: 'usage_limit', site: item.adapterId, handle: item.handle, until, text: `@${item.handle} 사용 한도 감지 — 서버가 다음 AI로 인계를 시도합니다. 약 ${fmtEta(until - t1)} 후 이 사이트를 다시 씁니다.` });
    if (ans.ok) { AP.markSucceeded(entry, t1); addLog('warn', `@${item.handle} 한도 감지 → 한도 보고 등록·인계 요청`); record(true, 'limited', limitText); }
    else {
      const cls = AP.classifyHttp(ans.status, ans.data, ans.headers, t1);
      applyApiResult(cls, room, item, entry, t1, 'POST answer (limit)');
      record(false, cls.code, limitText);
    }
    state.phase = 'WAITING'; state.detail = '사용 한도 감지 — 다른 AI 인계 대기';
  } else if (res && res.error === 'login_required') {
    AP.markFailed(entry, 'login_required', t1, { delayMs: 5 * 60 * 1000 });
    addAlert({ kind: 'login', code: 'site_login', site: item.adapterId, handle: item.handle, text: `@${item.handle}: 사이트 로그인이 필요합니다 — 그 탭에서 로그인한 뒤 '실패 항목 다시 시도'를 누르세요.` });
    addLog('warn', `@${item.handle}: 사이트 로그인 필요`);
    record(false, 'login_required', res.loginText || '');
    state.phase = 'WAITING'; state.detail = '사이트 로그인이 필요합니다';
  } else if (res && res.error === 'cancelled') {
    AP.markCancelled(entry, t1);
    addLog('warn', '@' + item.handle + ': 작업 취소됨');
    record(false, 'cancelled', '');
  } else {
    const code = (res && res.error) || 'no_response';
    let delayMs = 30000;
    if (code === 'composer_not_found' || code === 'tab_unreachable' || code === 'tab_error') delayMs = 60000;
    if (code === 'timeout') delayMs = entry.submitted ? AP.RESUME_DELAY_MS : 120000;
    const noRetry = code === 'resume_unavailable';
    AP.markFailed(entry, code, t1, noRetry ? { noRetry: true } : { delayMs });
    const texts = {
      composer_not_found: '입력창을 찾지 못했습니다 — 사이트 화면이 바뀌었을 수 있습니다. 탭을 열어 확인하세요.',
      timeout: entry.submitted ? '응답 시간이 초과되었습니다 — 같은 요청은 다시 보내지 않고 답만 다시 읽습니다.' : '응답 시간이 초과되었습니다 (180초).',
      resume_unavailable: '이미 사이트에 보낸 요청입니다 — 자동으로 다시 보내지 않습니다. 사이트 탭에서 답을 확인한 뒤 "선택한 글을 답으로"로 올리세요.',
      tab_unreachable: '탭에 연결하지 못했습니다 — 탭을 새로고침해 주세요.',
      tab_error: '탭에 스크립트를 넣지 못했습니다 — 사이트 권한을 확인하세요.',
      no_response: '탭에서 응답이 오지 않았습니다.',
    };
    addAlert({ kind: 'error', code, site: item.adapterId, handle: item.handle, text: texts[code] || ('탭 작업 실패: ' + code) });
    addLog('error', `@${item.handle} 탭 작업 실패: ${code}${entry.submitted ? ' (재전송 잠금 유지)' : (' (' + fmtEta(delayMs) + ' 후 재시도)')}`);
    record(false, code, (res && res.detail) || '');
    state.phase = 'WAITING';
    state.detail = code === 'resume_unavailable'
      ? '답을 다시 읽지 못했습니다 — 사람 확인 필요'
      : (code === 'timeout' && entry.submitted)
        ? '응답 대기 — 같은 요청은 다시 보내지 않고 답만 다시 읽습니다'
        : ('탭 작업 실패 (' + code + ') — ' + fmtEta(delayMs) + ' 후 재시도');
  }
}

// ------------------------------------------------------------------ emergency stop
async function emergencyStop() {
  stopEpoch++;
  enabled = false;
  try { await chrome.storage.local.set({ [K.enabled]: false }); } catch { /* ignore */ }
  stopLoop();
  let cancelledTab = 0;
  if (active) {
    try { chrome.tabs.sendMessage(active.tabId, { source: 'nokey-assist', type: 'CANCEL_JOB' }); cancelledTab = 1; } catch { /* ignore */ }
  }
  active = null;
  addAlert({ kind: 'stopped', code: 'kill_switch', text: '즉시 중지됨 — 예약된 확인과 재시도가 모두 멈췄습니다.' });
  addLog('warn', 'Emergency Stop — Auto-Pilot stopped by the user' + (cancelledTab ? ' (in-flight tab job cancelled)' : ''));
  state.enabled = false; state.phase = 'STOPPED'; state.detail = '즉시 중지됨 — 예약된 확인과 재시도가 모두 멈췄습니다.';
  state.queue = []; state.active = null; // no leftover Running row from the last poll
  state.nextPollAt = 0;
  await pushState();
  return state;
}

// ------------------------------------------------------------------ messages from popup / content
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || msg.source !== 'nokey-assist') return;

  // content script telemetry: self-heal cache + element picker overrides
  if (msg.type === 'SELF_HEAL') {
    (async () => {
      await init();
      if (msg.ok && msg.selectors && msg.adapterKey) {
        healed[msg.adapterKey] = { origin: msg.origin || '', selectors: msg.selectors, hits: ((healed[msg.adapterKey] || {}).hits || 0) + 1, at: nowMs() };
        await saveKey(K.healed, healed);
        addLog('info', '자가치유 선택자 저장: ' + msg.adapterKey);
      }
      sendResponse({ ok: true });
    })().catch(() => {});
    return true;
  }
  if (msg.type === 'PICK_RESULT') {
    (async () => {
      await init();
      if (msg.ok && msg.selector && msg.role) {
        let key = '';
        const reg = registry || {};
        for (const [id, a] of Object.entries(reg.adapters || {})) {
          if (AP.urlMatchesAny(msg.url || msg.origin || '', a.origins || [])) { key = id; break; }
        }
        if (!key) key = 'origin:' + (msg.origin || '');
        const cur = overrides[key] || { selectors: {} };
        cur.selectors = { ...(cur.selectors || {}), [msg.role]: [msg.selector] };
        cur.at = nowMs();
        overrides[key] = cur;
        await saveKey(K.overrides, overrides);
      }
      sendResponse({ ok: true });
    })().catch(() => {});
    return true;
  }

  (async () => {
    try {
      await init();
      // NOTE: these handlers never call loadCfg() while a tab job may be running — replacing the
      // module's carried/cooldown objects mid-job would make executeJob save a stale copy.
      if (msg.type === 'JOB_SUBMITTED') {
        // The content script just put the prompt on the site. Persist the submit lock before anything else:
        // from here a timeout/crash may only re-read the reply, never send the prompt again.
        const id = String(msg.taskId || '');
        const e = carried[id];
        if (e && !e.submitted) {
          AP.markSubmitted(e, nowMs());
          await saveCarried();
          addLog('info', `@${e.handle || '?'} 사이트에 전송됨 — 재전송 잠금 (${compact(id, 14)})`);
          await pushState();
        }
        sendResponse({ ok: true, submitted: !!(e && e.submitted) });
      } else if (msg.type === 'GET_STATE') {
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'POLL_NOW') {
        if (busy) { queuedTick = true; sendResponse({ ok: true, state: publicState() }); return; }
        await loadCfg();
        if (enabled) { await tick(); }
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'STOP') {
        await emergencyStop();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'CLEAR_ALERTS') {
        alerts = [];
        await saveAlerts();
        state.alerts = [];
        await pushState();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'CLEAR_COOLDOWN') {
        cooldown = {};
        await saveCooldown();
        addAlert({ kind: 'info', code: 'cooldown_cleared', text: '대기/한도 표시를 지웠습니다.' });
        addLog('info', '사용자: 대기/한도 해제');
        await pushState();
        sendResponse({ ok: true, state: publicState() });
      } else if (msg.type === 'RETRY_FAILED') {
        const n = AP.resetFailed(carried);
        await saveCarried();
        if (n) addLog('info', `사용자: 실패/취소 항목 ${n}건 다시 시도 예약`);
        await pushState();
        if (enabled && n) schedule(200);
        sendResponse({ ok: true, retried: n, state: publicState() });
      } else {
        sendResponse({ ok: false, error: 'unknown_type' });
      }
    } catch (e) { sendResponse({ ok: false, error: String((e && e.message) || e) }); }
  })();
  return true;
});

// ------------------------------------------------------------------ lifecycle
chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm || alarm.name !== ALARM) return;
  tick().catch(() => {});
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (Object.prototype.hasOwnProperty.call(changes, K.enabled)) {
    enabled = changes[K.enabled].newValue === true;
    if (enabled) { startLoop(250); } else { stopLoop(); state.enabled = false; state.phase = state.phase === 'STOPPED' ? 'STOPPED' : 'OFF'; state.nextPollAt = 0; state.detail = state.phase === 'STOPPED' ? state.detail : '자동 조종이 꺼져 있습니다'; pushState(); }
  } else if (enabled && (changes[K.origin] || changes[K.roomId] || changes[K.bindings])) {
    schedule(250);
  }
});

chrome.runtime.onInstalled.addListener(() => { ready = null; init(); });
chrome.runtime.onStartup.addListener(() => { ready = null; init(); });
