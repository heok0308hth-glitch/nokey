// NOKEY Assist popup — manual helper (original NOKEY 2.0 flow) + Auto-Pilot control.
// No site names live here: site choices and labels come from adapters/registry.json.
const Core = globalThis.NokeyCore, AP = globalThis.NokeyAutoPilot;
const ko = (navigator.language || '').startsWith('ko'), T = (k, e) => (ko ? k : e), $ = (i) => document.getElementById(i);
const say = (s) => { $('msg').textContent = s; };
const DEFAULT_ORIGIN = 'https://nokey.sealnote.workers.dev';
const el = (t, p = {}, ...c) => {
  const e = document.createElement(t);
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null) continue;
    // data-*/aria-* are not element properties: assign them as real attributes so popup.css selectors like
    // .q[data-state=…] and .alert[data-kind=limit] actually match.
    if (k in e && !k.startsWith('data-') && !k.startsWith('aria-')) e[k] = v;
    else e.setAttribute(k, String(v));
  }
  e.append(...c);
  return e;
};

let origin = '', registry = null, me = null, meRooms = [], snapshots = [];
let state = null, bindings = {}, roomSel = 'auto';
let refreshTimer = null, renderBusy = false;

const K = { origin: 'origin', enabled: 'autopilot.enabled', roomId: 'autopilot.roomId', bindings: 'autopilot.bindings', state: 'nokey.state' };

const api = async (m, p, b) => {
  const r = await fetch(origin + '/v1' + p, { method: m, credentials: 'include', headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || 'HTTP ' + r.status);
  return j;
};
function send(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ source: 'nokey-assist', ...msg }, (res) => {
        if (chrome.runtime.lastError) resolve(null); else resolve(res);
      });
    } catch { resolve(null); }
  });
}

// ---- the two functions below run inside the tab the person is looking at ----
function putText(text) {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 120 && r.height > 14 && getComputedStyle(e).visibility !== 'hidden'; }, all = [...document.querySelectorAll('textarea,[contenteditable=true],[contenteditable=\'\'],[role=textbox]')].filter((e) => vis(e) && !e.disabled && !e.readOnly);
  const e = all.includes(document.activeElement) ? document.activeElement : all.sort((a, b) => { const x = a.getBoundingClientRect(), y = b.getBoundingClientRect(); return y.width * y.height + y.top - (x.width * x.height + x.top); })[0]; if (!e) return false; e.focus();
  if (e.tagName === 'TEXTAREA') { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(e, text); e.dispatchEvent(new Event('input', { bubbles: true })); return e.value.length > 0; }
  getSelection().selectAllChildren(e); const d = new DataTransfer(); d.setData('text/plain', text); const free = e.dispatchEvent(new ClipboardEvent('paste', { clipboardData: d, bubbles: true, cancelable: true })); if (free && !e.textContent.includes(text.slice(0, 20))) document.execCommand('insertText', false, text); return e.textContent.trim().length > 0;
}
const readSelection = () => getSelection().toString().trim();
async function inTab(func, args = []) { const [t] = await chrome.tabs.query({ active: true, currentWindow: true }); const [r] = await chrome.scripting.executeScript({ target: { tabId: t.id }, func, args }); return r.result; }

// ------------------------------------------------------------------ formatting helpers
function hhmm(ts) { try { return new Date(ts).toLocaleTimeString(ko ? 'ko-KR' : 'en-GB', { hour12: false, hour: '2-digit', minute: '2-digit' }); } catch { return ''; } }
function hhmmss(ts) { try { return new Date(ts).toLocaleTimeString(ko ? 'ko-KR' : 'en-GB', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }); } catch { return ''; } }
function eta(ms) { const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return s + T('초', 's'); const m = Math.round(s / 60); if (m < 60) return m + T('분', 'm'); return (Math.round(m / 60 * 10) / 10) + T('시간', 'h'); }
const PHASE = { OFF: ['꺼짐', 'Off'], IDLE: ['대기', 'Idle'], RUNNING: ['실행 중', 'Running'], WAITING: ['대기 중', 'Waiting'], STOPPED: ['즉시 중지됨', 'Stopped'], SIGNED_OUT: ['로그인 필요', 'Sign-in needed'], ERROR: ['오류', 'Error'] };
function phaseText(p) { const v = PHASE[p] || [p, p]; return T(v[0], v[1]); }
const QSTATE = {
  ready: ['준비됨', 'Ready'], retry_ready: ['재시도 준비', 'Retry ready'], retry_wait: ['재시도 대기', 'Retry wait'], in_flight: ['실행 중', 'In flight'],
  resume_ready: ['답 읽기 준비', 'Read reply ready'], resume_wait: ['답 읽기 대기', 'Read reply wait'], needs_human: ['사람 확인 필요', 'Needs you'],
  running: ['실행 중', 'Running'], failed_max: ['실패 (재시도 한도)', 'Failed (max)'], done: ['완료', 'Done'], manual_carried: ['수동으로 전달됨', 'Delivered by hand'],
  unbound: ['사이트 연결 필요', 'Bind a site'], site_cooldown: ['사이트 대기', 'Site cooldown'], room_cooldown: ['방 대기', 'Room cooldown'],
  no_tab: ['사이트 탭 없음', 'Site tab not open'], need_permission: ['사이트 권한 필요', 'Site permission needed'],
};
function qText(st) { const v = QSTATE[st] || [st, st]; return T(v[0], v[1]); }

// ------------------------------------------------------------------ adapters
async function loadRegistry() {
  if (registry) return registry;
  try { const j = await (await fetch(chrome.runtime.getURL('adapters/registry.json'))).json(); if (Core.validateRegistry(j).ok) registry = j; } catch { /* keep null */ }
  return registry;
}

// ------------------------------------------------------------------ render: Auto-Pilot
function applyState(s) { if (s && typeof s === 'object') state = s; }

async function renderPilot() {
  if (renderBusy) return;
  renderBusy = true;
  try {
    const got = await chrome.storage.local.get([K.enabled, K.roomId, K.bindings, K.state]);
    const enabled = got[K.enabled] === true;
    roomSel = typeof got[K.roomId] === 'string' && got[K.roomId] ? got[K.roomId] : 'auto';
    bindings = AP.sanitizeBindings(got[K.bindings] || {});
    if (!state) state = got[K.state] || {};
    const st = state || {};
    const phase = enabled ? (st.phase && st.phase !== 'OFF' ? st.phase : 'IDLE') : (st.phase === 'STOPPED' ? 'STOPPED' : 'OFF');

    $('apTitle').textContent = T('AI 사이트 자동 조종', 'AI site Auto-Pilot');
    const badge = $('apPhase'); badge.textContent = phaseText(phase); badge.setAttribute('data-phase', phase);
    $('apDetail').textContent = st.detail || (enabled ? T('확인 대기 중', 'Waiting to poll') : T('자동 조종이 꺼져 있습니다', 'Auto-Pilot is off'));
    $('apToggle').textContent = enabled ? T('일시정지', 'Pause') : T('자동 조종 켜기', 'Turn Auto-Pilot on');
    $('apToggle').className = enabled ? '' : 'pri';
    $('apStop').hidden = !enabled;
    $('apStop').textContent = T('■ 즉시 중지', '■ Emergency stop');
    $('apNow').textContent = T('지금 확인', 'Check now');
    $('apTools').hidden = !enabled;

    const alerts = Array.isArray(st.alerts) ? st.alerts : [];
    const now = Date.now();
    const alertBox = $('apAlerts'); alertBox.replaceChildren(...alerts.slice(-6).map((a) => {
      const extra = a.until && a.until > now ? ' · ' + hhmm(a.until) + T('까지', '') : '';
      return el('div', { className: 'alert', 'data-kind': a.kind || 'info' }, (a.text || '') + extra, el('span', { className: 'when', textContent: hhmmss(a.at) }));
    }));
    $('apClearAlerts').hidden = !alerts.length;
    $('apClearAlerts').textContent = T('알림 지우기', 'Clear alerts');
    const cd = (st.cooldowns || []).filter((c) => c.until > now);
    $('apCooldown').hidden = !cd.length;
    $('apCooldown').textContent = T('대기/한도 해제', 'Clear cooldown');
    const failed = (st.queue || []).some((q) => q.state === 'failed_max' || q.state === 'needs_human' || q.error);
    $('apRetry').hidden = !failed;
    $('apRetry').textContent = T('실패 항목 다시 시도', 'Retry failed');

    // queue
    const queue = Array.isArray(st.queue) ? st.queue : [];
    const qbox = $('apQueue');
    if (!queue.length) qbox.replaceChildren(el('p', { className: 'sub', textContent: enabled ? T('대기 중인 수동 작업이 없습니다.', 'No manual task is waiting.') : '' }));
    else qbox.replaceChildren(...queue.map((q) => {
      let extra = '';
      if (q.nextAt && q.nextAt > now) extra = ' · ' + eta(q.nextAt - now);
      if (q.cooldownUntil && q.cooldownUntil > now) extra = ' · ' + eta(q.cooldownUntil - now);
      const site = q.adapterId ? (registry?.adapters?.[q.adapterId]?.label || q.adapterId) : '';
      return el('div', { className: 'q', 'data-state': q.state, 'data-task': q.taskId },
        el('span', { className: 'who', textContent: '@' + q.handle + (site ? ' · ' + site : '') }),
        el('span', { className: 'st', textContent: qText(q.state) + extra }));
    }));

    // room select
    const rooms = Array.isArray(st.rooms) && st.rooms.length ? st.rooms : (meRooms || []);
    const selRoom = $('apRoom'); selRoom.replaceChildren(el('option', { value: 'auto', textContent: T('가장 최근 방 (자동)', 'Most recent room (auto)') }), ...rooms.map((r) => el('option', { value: r.id, textContent: r.title || r.id })));
    selRoom.value = rooms.some((r) => r.id === roomSel) ? roomSel : 'auto';
    $('apRoomLbl').textContent = T('자동 조종할 방', 'Room for Auto-Pilot');
    $('apSettingsSum').textContent = T('사이트 연결 · 권한 설정', 'Site binding & permissions');

    // log
    const logs = Array.isArray(st.logs) ? st.logs : [];
    $('apLogSum').textContent = T('활동 기록', 'Activity log') + (logs.length ? ' (' + logs.length + ')' : '');
    $('apLog').replaceChildren(...logs.slice(-20).reverse().map((l) => el('li', { 'data-lvl': l.lvl || 'info' }, el('time', { textContent: hhmmss(l.t) }), l.text || '')));

    await renderBindings();
    await renderSites();
  } finally { renderBusy = false; }
}

async function renderBindings() {
  const box = $('apBindList');
  if (!registry) { box.replaceChildren(el('p', { className: 'sub', textContent: T('사이트 목록을 불러오지 못했습니다.', 'Could not load the site registry.') })); return; }
  const adapterIds = Object.keys(registry.adapters || {});
  const rows = [];
  for (const snap of snapshots) {
    const rid = snap.room && snap.room.id, title = (snap.room && snap.room.title) || '';
    for (const a of snap.agents || []) {
      if (a.via !== 'manual' || !a.enabled) continue;
      const key = AP.bindingKey(rid, a.id);
      const b = bindings[key] || { site: '', tabId: null };
      const resolved = AP.resolveAdapterFor(a, registry, b);
      const adapterId = resolved ? resolved.adapterId : '';
      const siteSel = el('select', { 'data-role': 'site' }, el('option', { value: '', textContent: T('자동 (이름으로 맞춤)', 'Auto (by name)') }), ...adapterIds.map((id) => el('option', { value: id, textContent: registry.adapters[id].label || id })));
      siteSel.value = b.site && registry.adapters[b.site] ? b.site : '';
      let tabs = [];
      if (adapterId) { try { tabs = await chrome.tabs.query({ url: registry.adapters[adapterId].origins || [] }); } catch { tabs = []; } }
      const tabSel = el('select', { 'data-role': 'tab' }, el('option', { value: '', textContent: T('사이트 탭 아무거나', 'Any matching tab') }), ...tabs.map((t) => { let host = ''; try { host = new URL(t.url).host; } catch { /* ignore */ } return el('option', { value: String(t.id), textContent: '#' + t.id + ' · ' + host }); }));
      if (b.tabId != null && !tabs.some((t) => t.id === b.tabId)) tabSel.append(el('option', { value: String(b.tabId), textContent: '#' + b.tabId + T(' (닫힘)', ' (closed)') }));
      tabSel.value = b.tabId != null ? String(b.tabId) : '';
      const save = async () => {
        const next = { ...bindings };
        const tabVal = tabSel.value === '' ? null : Number(tabSel.value);
        next[key] = { site: siteSel.value, tabId: Number.isFinite(tabVal) && tabVal > 0 ? tabVal : null };
        bindings = next;
        await chrome.storage.local.set({ [K.bindings]: bindings });
      };
      siteSel.onchange = async () => { await save(); await renderPilot(); };
      tabSel.onchange = save;
      const hint = adapterId ? (resolved.auto ? T('자동 감지: ', 'Auto: ') + (registry.adapters[adapterId].label || adapterId) : '') : T('사이트를 직접 고르세요', 'Pick a site');
      rows.push(el('div', { className: 'bind', 'data-key': key },
        el('div', { className: 'name', textContent: '@' + a.handle + ' · ' + a.name + ' — ' + title }),
        el('div', { className: 'bindrow' }, siteSel, tabSel),
        el('span', { className: 'sub', textContent: hint })));
    }
  }
  const hint = $('apBindHint');
  if (!snapshots.length) hint.textContent = T('방을 불러오면 수동 도우미(AI) 목록이 여기에 나타납니다.', 'Manual assistants in your rooms appear here.');
  else if (!rows.length) hint.textContent = T('이 방에 수동 도우미로 등록된 AI가 없습니다. NOKEY 방에서 연결 방식을 "수동(manual)"으로 만드세요.', 'No assistant in this room uses the manual connection.');
  else hint.textContent = T('각 수동 도우미가 어느 사이트 탭에서 답할지 고르세요. 비워 두면 이름(handle)으로 자동으로 맞춥니다.', 'Pick which site tab answers each manual assistant. Leave empty to match by its handle/name.');
  box.replaceChildren(...rows);
}

async function renderSites() {
  const box = $('apSites');
  if (!registry) { box.replaceChildren(); return; }
  const ids = Object.keys(registry.adapters || {});
  const rows = [];
  for (const id of ids) {
    const a = registry.adapters[id] || {};
    const origins = a.origins || [];
    let granted = false;
    try { granted = await chrome.permissions.contains({ origins }); } catch { granted = false; }
    const hosts = origins.map((p) => p.replace(/^https?:\/\//, '').replace(/\/\*$/, '')).join(', ');
    if (granted) rows.push(el('div', { className: 'site', 'data-site': id }, el('span', { textContent: (a.label || id) + ' · ' + hosts }), el('span', { className: 'ok', textContent: T('권한 허용됨', 'Access granted') })));
    else {
      const btn = el('button', { className: 'pri', textContent: T('사이트 권한 허용', 'Allow site access') });
      btn.onclick = async () => {
        try {
          const ok = await chrome.permissions.request({ origins });
          if (!ok) say(T('권한이 허용되지 않았습니다.', 'Access was not granted.'));
          await renderPilot();
        } catch (e) { say(String((e && e.message) || e)); }
      };
      rows.push(el('div', { className: 'site', 'data-site': id }, el('span', { textContent: (a.label || id) + ' · ' + hosts }), btn));
    }
  }
  box.replaceChildren(...rows);
}

// ------------------------------------------------------------------ manual helper cards (original flow)
function renderManual() {
  const list = $('list'), cards = [];
  for (const s of snapshots) {
    const r = s.room;
    for (const t of s.tasks || []) {
      const a = s.agents.find((x) => x.id === t.agent_id), m = s.messages.find((x) => x.id === t.message_id);
      if (a?.via !== 'manual' || !['queued', 'delivered'].includes(t.status)) continue;
      const base = `/rooms/${r.id}/tasks/${t.id}`;
      cards.push(el('article', {},
        el('b', { textContent: a.name }), el('span', { className: 'sub', textContent: '  ' + r.title }),
        el('p', { textContent: (m?.body || '').slice(0, 120) }),
        el('div', { className: 'row' },
          el('button', { className: 'pri', textContent: T('이 탭 입력창에 넣기', 'Put into this tab'), onclick: async () => { try { const { prompt } = await api('GET', base + '/carry'); if (await inTab(putText, [prompt])) { await api('POST', base + '/carry', {}); say(T('넣었습니다. 확인하고 직접 보내세요.', 'Done. Check it, then press send yourself.')); void load(); } else say(T('입력창을 찾지 못했습니다. 입력창을 한 번 누른 뒤 다시 하세요.', 'No input found. Click the input once, then try again.')); } catch (e) { say(e.message); } } }),
          el('button', { textContent: T('선택한 글을 답으로', 'Use selected text as reply'), onclick: async () => { try { const text = await inTab(readSelection); if (!text) return say(T('답 부분을 드래그해서 고른 뒤 누르세요.', 'Select the reply on the page first.')); await api('POST', base + '/answer', { text }); say(T('방에 올렸습니다.', 'Posted to the room.')); void load(); } catch (e) { say(e.message); } } }))));
    }
  }
  list.replaceChildren(...(cards.length ? cards : [el('p', { className: 'sub', textContent: T('전달할 요청이 없습니다.', 'No task is waiting to be passed on.') })]));
}

// ------------------------------------------------------------------ load
async function load() {
  const got = await chrome.storage.local.get([K.origin, K.enabled, K.roomId, K.bindings, K.state]);
  origin = String(got[K.origin] || '').replace(/\/+$/, ''); state = got[K.state] || state;
  if (!origin) {
    // Default server: if this browser already allowed it, connect straight away; otherwise keep the address pre-filled for one click.
    let granted = false;
    try { granted = await chrome.permissions.contains({ origins: [DEFAULT_ORIGIN + '/*'] }); } catch { granted = false; }
    if (granted) { origin = DEFAULT_ORIGIN; await chrome.storage.local.set({ [K.origin]: DEFAULT_ORIGIN }); }
    else $('origin').value = DEFAULT_ORIGIN;
  }
  $('setup').hidden = !!origin; $('reset').hidden = !origin; $('app').hidden = !origin;
  if (!origin) return;
  await loadRegistry();
  $('manualTitle').textContent = T('수동 도우미', 'Manual helper');
  $('list').replaceChildren(el('p', { className: 'sub', textContent: T('불러오는 중', 'Loading') }));
  try {
    const res = await api('GET', '/me');
    me = res.me; meRooms = res.rooms || [];
    snapshots = [];
    if (!me) {
      $('list').replaceChildren(el('p', { className: 'sub', textContent: T('이 브라우저에서 NOKEY를 열어 방에 들어간 뒤 다시 누르세요.', 'Open NOKEY in this browser, enter a room, then try again.') }), el('button', { className: 'pri', textContent: T('NOKEY 열기', 'Open NOKEY'), onclick: () => chrome.tabs.create({ url: origin }) }));
    } else {
      for (const r of meRooms.slice(0, 5)) { const s = await api('GET', '/rooms/' + r.id).catch(() => null); if (s) snapshots.push(s); }
      renderManual();
    }
  } catch (e) { $('list').replaceChildren(el('p', { className: 'sub', textContent: e.message })); }
  const st = await send({ type: 'GET_STATE' });
  if (st && st.state) applyState(st.state);
  await renderPilot();
}

async function refreshState() {
  const r = await send({ type: 'GET_STATE' });
  if (r && r.state) { applyState(r.state); await renderPilot(); }
}

// ------------------------------------------------------------------ wiring
$('l1').textContent = T('NOKEY 주소', 'NOKEY address'); $('l2').textContent = T('이 주소 하나에만 접근 권한을 요청합니다.', 'Access is requested for this one address.');
$('save').textContent = T('연결', 'Connect'); $('reset').textContent = T('주소 바꾸기', 'Change address');
$('reset').onclick = async () => { await chrome.storage.local.clear(); location.reload(); };
$('setup').onsubmit = async (e) => {
  e.preventDefault(); let u; try { u = new URL($('origin').value); } catch { return; }
  if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) return say(T('https 주소가 필요합니다.', 'Use an https address.'));
  if (!(await chrome.permissions.request({ origins: [`${u.protocol}//${u.hostname}/*`] }))) return say(T('권한이 있어야 연결됩니다.', 'Permission is needed to connect.'));
  await chrome.storage.local.set({ [K.origin]: u.origin }); location.reload();
};

$('apToggle').onclick = async () => {
  const cur = (await chrome.storage.local.get(K.enabled))[K.enabled] === true;
  await chrome.storage.local.set({ [K.enabled]: !cur });
  if (!cur) { say(T('자동 조종을 켰습니다. 사이트 탭과 권한을 확인하세요.', 'Auto-Pilot is on.')); await send({ type: 'POLL_NOW' }); }
  else say(T('자동 조종을 일시정지했습니다.', 'Auto-Pilot paused.'));
  await refreshState();
};
$('apStop').onclick = async () => {
  $('apStop').disabled = true;
  const r = await send({ type: 'STOP' });
  $('apStop').disabled = false;
  if (r && r.state) applyState(r.state);
  say(T('자동 조종을 즉시 멈췄습니다.', 'Auto-Pilot stopped.'));
  await renderPilot();
};
$('apNow').onclick = async () => { await send({ type: 'POLL_NOW' }); await refreshState(); };
$('apRetry').onclick = async () => { const r = await send({ type: 'RETRY_FAILED' }); if (r && r.state) applyState(r.state); say(T('실패한 항목을 다시 시도합니다.', 'Failed tasks will be retried.')); await renderPilot(); };
$('apCooldown').onclick = async () => { const r = await send({ type: 'CLEAR_COOLDOWN' }); if (r && r.state) applyState(r.state); await renderPilot(); };
$('apClearAlerts').onclick = async () => { const r = await send({ type: 'CLEAR_ALERTS' }); if (r && r.state) applyState(r.state); await renderPilot(); };
$('apRoom').onchange = async () => { roomSel = $('apRoom').value; await chrome.storage.local.set({ [K.roomId]: roomSel }); await send({ type: 'POLL_NOW' }); await refreshState(); };

chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && (changes[K.state] || changes[K.enabled] || changes[K.bindings])) { if (changes[K.state]) applyState(changes[K.state].newValue); void renderPilot(); } });

load().then(() => { refreshTimer = setInterval(async () => { const r = await send({ type: 'GET_STATE' }); if (r && r.state) { applyState(r.state); await renderPilot(); } }, 1500); });
