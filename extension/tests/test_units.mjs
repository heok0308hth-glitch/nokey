#!/usr/bin/env node
// NOKEY Assist — pure unit tests (Node only, no browser):
//   registry schema/validation, usage-limit estimator, adapter matching/detection,
//   Auto-Pilot queue state machine (claim / idempotency / backoff / cooldown / stop),
//   HTTP result classification, alerts/log redaction, manifest & no-secret static checks.
// Run: node extension/tests/test_units.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../lib/core.js';
import '../lib/autopilot.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const REPO = path.resolve(ROOT, '..');
const EVID = path.join(HERE, 'evidence');
fs.mkdirSync(EVID, { recursive: true });
const Core = globalThis.NokeyCore;
const AP = globalThis.NokeyAutoPilot;

const results = [];
function check(name, cond, detail) {
  const ok = !!cond;
  results.push({ name, pass: ok, detail: detail === undefined ? '' : String(detail).slice(0, 300) });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail !== undefined && detail !== '' ? ' | ' + String(detail).slice(0, 220) : ''));
  return ok;
}

const registry = JSON.parse(fs.readFileSync(path.join(ROOT, 'adapters', 'registry.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'manifest.json'), 'utf8'));
const adapterIds = Object.keys(registry.adapters);
const [A1, A2, A3] = adapterIds; // three bundled site adapters, read from the registry (no names hardcoded here)

// ============================================================ 1) registry validation
{
  const v = Core.validateRegistry(registry);
  check('R1: bundled registry passes validateRegistry', v.ok, v.errors.join('; ') || 'ok');
  check('R1: schema is nokey-assist-registry/v1', registry.schema === 'nokey-assist-registry/v1', registry.schema);
  check('R1: bundled adapters >= 3 with origins + selectors + completion', adapterIds.length >= 3 && adapterIds.every((id) => registry.adapters[id].origins.length && registry.adapters[id].selectors.composer.length && registry.adapters[id].completion.timeoutMs >= 1000), adapterIds.join(','));
  check('R1: shared login patterns are present', Array.isArray(registry.shared.loginUrlPatterns) && registry.shared.loginUrlPatterns.length > 0 && registry.shared.loginTextPatterns.length > 0);
  const clone = () => JSON.parse(JSON.stringify(registry));
  { const x = clone(); x.schema = 'duet-bridge-registry/v1'; check('R2: wrong schema rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.version = 0; check('R2: version 0 rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.adapters[A1].origins = ['http://insecure.example/*']; check('R2: non-https origin rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.adapters[A1].selectors.composer = []; check('R2: empty selector array rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.shared.limitPatterns.push('([unclosed'); check('R2: invalid limit regex rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.shared.loginUrlPatterns.push('([unclosed'); check('R2: invalid login regex rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); delete x.generic; check('R2: missing generic block rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.defaultAdapter = 'nope'; check('R2: defaultAdapter must exist', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
  { const x = clone(); x.adapters[A1].selectors.composer = ['div<script>']; check('R2: selector with angle brackets rejected', !Core.validateRegistry(x).ok, Core.validateRegistry(x).errors[0]); }
}

// ============================================================ 2) usage-limit retry estimator
{
  const t0 = 1_000_000;
  check('L1: "Try again in 3 hours" -> 3h + 5s', Core.computeUntil('Try again in 3 hours', t0) === t0 + 3 * 3600e3 + 5000);
  check('L1: "Your limit resets in 30 minutes" -> 30m + 5s', Core.computeUntil('Your limit resets in 30 minutes', t0) === t0 + 30 * 60e3 + 5000);
  check('L1: Korean "다시 시도 10분" -> 10m + 5s', Core.computeUntil('한도 초과. 다시 시도 10분 후', t0) === t0 + 10 * 60e3 + 5000);
  check('L1: no phrase -> default 30m', Core.computeUntil('limit reached', t0) === t0 + 30 * 60e3);
  check('L1: 1 second clamps to 60s minimum', Core.computeUntil('try again in 1 second', t0) === t0 + 60e3);
  check('L1: 100 days clamps to 24h maximum', Core.computeUntil('try again in 100 days', t0) === t0 + 24 * 3600e3);
}

// ============================================================ 3) adapter matching / config
{
  check('A1: urlMatchesAny matches https origin wildcard', AP.urlMatchesAny('https://site.example/chat/123', ['https://site.example/*']) === true);
  check('A1: urlMatchesAny rejects other origin/protocol', AP.urlMatchesAny('http://site.example/chat', ['https://site.example/*']) === false && AP.urlMatchesAny('https://other.example/chat', ['https://site.example/*']) === false);
  const a1 = registry.adapters[A1];
  const alias = a1.aliases[0];
  const ag1 = { id: 'a1', handle: alias, name: alias, via: 'manual', provider: 'custom' };
  const ag2 = { id: 'a2', handle: alias + '-g1', name: 'Slot 1', via: 'manual', provider: 'custom' };
  const ag3 = { id: 'a3', handle: 'zzz-unknown', name: 'Unknown Helper', via: 'manual', provider: 'some-other-co' };
  const ag4 = { id: 'a4', handle: 'helper', name: 'helper', via: 'manual', provider: a1.providerAliases[0] };
  check('A2: autoBindAdapter by exact alias', AP.autoBindAdapter(ag1, registry) === A1, AP.autoBindAdapter(ag1, registry));
  check('A2: autoBindAdapter by alias with suffix (claude-g1 style)', AP.autoBindAdapter(ag2, registry) === A1, AP.autoBindAdapter(ag2, registry));
  check('A2: autoBindAdapter by provider alias', AP.autoBindAdapter(ag4, registry) === A1, AP.autoBindAdapter(ag4, registry));
  check('A2: unknown agent does not bind', AP.autoBindAdapter(ag3, registry) === '', AP.autoBindAdapter(ag3, registry));
  check('A3: explicit binding.site wins over auto', AP.resolveAdapterFor(ag1, registry, { site: A2 }).adapterId === A2 && AP.resolveAdapterFor(ag1, registry, { site: A2 }).auto === false);
  check('A3: empty binding.site falls back to auto', AP.resolveAdapterFor(ag2, registry, { site: '' }).adapterId === A1 && AP.resolveAdapterFor(ag2, registry, { site: '' }).auto === true);
  const cfg = AP.adapterConfigFor(registry, A1, { overrides: { [A1]: { composer: ['#picked'] } }, healed: { [A1]: { send: 'button.healed' } } });
  check('A4: adapterConfigFor merges picked override first', cfg.selectors.composer[0] === '#picked' && cfg.selectors.composer.length === registry.adapters[A1].selectors.composer.length + 1);
  check('A4: adapterConfigFor exposes healed selectors + generic fallback + login patterns', cfg.healedSelectors.send[0] === 'button.healed' && cfg.fallbackSelectors.composer.length > 0 && cfg.loginUrlPatterns.length > 0 && cfg.loginTextPatterns.length > 0);
  check('A4: adapterConfigFor returns null for unknown site', AP.adapterConfigFor(registry, 'nope') === null);
}

// ============================================================ 4) queue / idempotency state machine
function snap(over = {}) {
  return {
    room: { id: 'room_test', title: 'Test Room' }, me: { handle: 'me', role: 'owner' },
    agents: [
      { id: 'ag1', handle: registry.adapters[A1].aliases[0], name: 'Slot A1', via: 'manual', enabled: true, provider: 'custom', status: 'ready' },
      { id: 'ag2', handle: 'unknown-helper', name: 'Unknown', via: 'manual', enabled: true, provider: 'custom', status: 'ready' },
      { id: 'ag3', handle: 'api-helper', name: 'API', via: 'rest', enabled: true, provider: 'custom', status: 'ready' },
      { id: 'ag4', handle: registry.adapters[A2].aliases[0], name: 'Disabled', via: 'manual', enabled: false, provider: 'custom', status: 'ready' },
    ],
    tasks: [
      { id: 't1', message_id: 'm1', agent_id: 'ag1', status: 'queued' },
      { id: 't2', message_id: 'm2', agent_id: 'ag2', status: 'queued' },
      { id: 't3', message_id: 'm3', agent_id: 'ag1', status: 'done' },
      { id: 't4', message_id: 'm4', agent_id: 'ag3', status: 'queued' },
      { id: 't5', message_id: 'm5', agent_id: 'ag4', status: 'queued' },
    ],
    ...over,
  };
}
{
  const now = 10_000_000;
  const carried = {}, cooldown = {}, bindings = {};
  let plan = AP.planQueue(snap(), { carried, bindings, registry, cooldown, now });
  check('Q1: only open tasks of enabled manual agents are planned', plan.length === 2 && plan.map((p) => p.taskId).sort().join(',') === 't1,t2', plan.map((p) => p.taskId + ':' + p.state).join(' '));
  const t1 = plan.find((p) => p.taskId === 't1'), t2 = plan.find((p) => p.taskId === 't2');
  check('Q1: t1 is ready with auto-bound adapter', t1.state === 'ready' && t1.adapterId === A1 && t1.auto === true);
  check('Q1: t2 is unbound (no matching adapter)', t2.state === 'unbound' && t2.adapterId === '');

  // claim before touching the tab → idempotent (not runnable again)
  const entry = AP.claimTask(carried, t1, now);
  AP.markDispatched(entry, now);
  check('Q2: claim + markDispatched stores attempts=1 state=dispatched', entry.state === 'dispatched' && entry.attempts === 1 && carried.t1 === entry);
  plan = AP.planQueue(snap(), { carried, bindings, registry, cooldown, now: now + 1000 });
  check('Q2: same snapshot re-polled → in_flight, never sent twice', plan.find((p) => p.taskId === 't1').state === 'in_flight');

  // failure → backoff 30s then 2m ...
  AP.markFailed(entry, 'timeout', now + 1000);
  check('Q3: first failure schedules 30s backoff', entry.state === 'failed' && entry.nextAt === now + 1000 + 30_000);
  plan = AP.planQueue(snap(), { carried, bindings, registry, cooldown, now: now + 10_000 });
  check('Q3: retry not due → retry_wait', plan.find((p) => p.taskId === 't1').state === 'retry_wait');
  plan = AP.planQueue(snap(), { carried, bindings, registry, cooldown, now: now + 1000 + 30_000 });
  check('Q3: retry due → retry_ready', plan.find((p) => p.taskId === 't1').state === 'retry_ready');

  // retry #2 fails → 2m backoff
  AP.markDispatched(entry, now + 40_000); AP.markFailed(entry, 'timeout', now + 40_000);
  check('Q3: second failure schedules 2m backoff', entry.attempts === 2 && entry.nextAt === now + 40_000 + 120_000);
  AP.markDispatched(entry, now + 200_000); AP.markFailed(entry, 'timeout', now + 200_000);
  AP.markDispatched(entry, now + 800_000); AP.markFailed(entry, 'timeout', now + 800_000);
  check('Q3: 4th failure → failed_max (no more auto retries)', entry.attempts === 4 && plan_q_state(carried, now + 5_000_000) === 'failed_max', plan_q_state(carried, now + 5_000_000));

  // user presses "retry failed"
  const n = AP.resetFailed(carried);
  check('Q4: resetFailed re-queues failed task', n === 1 && entry.attempts === 0 && entry.nextAt === 0 && plan_q_state(carried, now + 5_000_000) === 'retry_ready');

  // success
  AP.markDispatched(entry, now + 5_000_000); AP.markSucceeded(entry, now + 5_000_001);
  check('Q5: success → done (never planned again)', plan_q_state(carried, now + 5_000_000) === 'done');

  // delivered + not ours → manual_carried (auto-pilot leaves human-carried tasks alone)
  const c2 = {};
  let p2 = AP.planQueue(snap({ tasks: [{ id: 't9', message_id: 'm9', agent_id: 'ag1', status: 'delivered' }] }), { carried: c2, bindings, registry, cooldown, now });
  check('Q6: delivered task not carried by Auto-Pilot → manual_carried (ignored)', p2[0].state === 'manual_carried');

  // delivered + our failed retry → retry_ready
  const c3 = { t9: { roomId: 'room_test', handle: 'x', agentId: 'ag1', at: now, lastAt: now, state: 'failed', attempts: 1, nextAt: now - 1, lastError: 'timeout' } };
  p2 = AP.planQueue(snap({ tasks: [{ id: 't9', message_id: 'm9', agent_id: 'ag1', status: 'delivered' }] }), { carried: c3, bindings, registry, cooldown, now });
  check('Q6: delivered task that Auto-Pilot already carried and failed → retry_ready', p2[0].state === 'retry_ready');

  // crash mid-dispatch → stale after STALE_MS → READ-ONLY resume (the prompt may already be on the site)
  const c4 = { t8: { roomId: 'room_test', handle: 'x', agentId: 'ag1', at: now, lastAt: now, state: 'dispatched', attempts: 1, nextAt: 0, lastError: '' } };
  const s8 = snap({ tasks: [{ id: 't8', message_id: 'm8', agent_id: 'ag1', status: 'delivered' }] });
  check('Q7: in-flight younger than STALE_MS stays in_flight', AP.planQueue(s8, { carried: c4, bindings, registry, cooldown, now: now + AP.STALE_MS - 1000 })[0].state === 'in_flight');
  const stale8 = AP.planQueue(s8, { carried: c4, bindings, registry, cooldown, now: now + AP.STALE_MS + 1 })[0];
  check('Q7: stale dispatched entry → resume_ready (read only, never retry_ready)', stale8.state === 'resume_ready' && stale8.resume === true && stale8.attempts === 1, JSON.stringify({ state: stale8.state, resume: stale8.resume, attempts: stale8.attempts }));

  // site / room cooldown
  const cd = {};
  AP.setCooldown(cd, 'site:' + A1, now + 60_000, 'limit');
  check('Q8: site cooldown blocks ready task', AP.planQueue(snap(), { carried: {}, bindings, registry, cooldown: cd, now })[0].state === 'site_cooldown');
  check('Q8: after cooldown expires task is ready again', AP.planQueue(snap(), { carried: {}, bindings, registry, cooldown: cd, now: now + 60_001 })[0].state === 'ready');
  AP.setCooldown(cd, 'room:room_test', now + 30_000, 'max_turns');
  check('Q8: room cooldown takes precedence', AP.planQueue(snap(), { carried: {}, bindings, registry, cooldown: cd, now })[0].state === 'room_cooldown');

  // cancel (kill switch) → not auto retried, but retry failed re-arms it
  const c5 = { tx: { roomId: 'room_test', handle: 'x', agentId: 'ag1', at: now, lastAt: now, state: 'dispatched', attempts: 1, nextAt: 0, lastError: '' } };
  AP.markCancelled(c5.tx, now + 2000);
  const sx = snap({ tasks: [{ id: 'tx', message_id: 'mx', agent_id: 'ag1', status: 'delivered' }] });
  check('Q9: cancelled entry is not retried automatically', AP.planQueue(sx, { carried: c5, bindings, registry, cooldown: {}, now: now + 10_000_000 })[0].state === 'done');
  AP.resetFailed(c5);
  check('Q9: "retry failed" re-arms cancelled entry', AP.planQueue(sx, { carried: c5, bindings, registry, cooldown: {}, now: now + 10_000_000 })[0].state === 'retry_ready');

  // explicit binding (tab + site)
  const b2 = { [AP.bindingKey('room_test', 'ag2')]: { site: A2, tabId: 77 } };
  const p3 = AP.planQueue(snap(), { carried: {}, bindings: b2, registry, cooldown: {}, now });
  const t2b = p3.find((p) => p.taskId === 't2');
  check('Q10: explicit binding.site + tabId resolves unbound agent', t2b.state === 'ready' && t2b.adapterId === A2 && t2b.tabId === 77);

  // prune keeps recent, drops old done
  const c6 = { old: { state: 'done', at: 0, lastAt: 0 }, fresh: { state: 'done', at: now, lastAt: now } };
  AP.pruneCarried(c6, now + 7 * 24 * 3600e3 - 1000);
  check('Q11: pruneCarried drops done entries older than 7 days', !c6.old && !!c6.fresh, Object.keys(c6).join(','));
}
function plan_q_state(carried, now) {
  const s = snap({ tasks: [{ id: 't1', message_id: 'm1', agent_id: 'ag1', status: 'delivered' }] });
  return AP.planQueue(s, { carried, bindings: {}, registry, cooldown: {}, now })[0].state;
}

// ============================================================ 4b) submit lock: timeout never re-sends
// Regression for the 180 s timeout duplicate-send bug: once the prompt reached the site (submitted),
// planQueue must never return retry_ready again — only read-only resume states, then needs_human.
{
  const now = 20_000_000;
  const bindings = {};
  const s1 = snap({ tasks: [{ id: 't1', message_id: 'm1', agent_id: 'ag1', status: 'queued' }] });
  const carried = {};
  let item = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now })[0];
  const entry = AP.claimTask(carried, item, now);
  AP.markDispatched(entry, now);
  AP.markSubmitted(entry, now + 500);                       // content.js reported the prompt was submitted
  check('SL1: markSubmitted locks the entry (state=submitted, submitted=true, attempts=1)', entry.state === 'submitted' && entry.submitted === true && entry.attempts === 1 && entry.submittedAt === now + 500, JSON.stringify(entry));
  const during = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: now + 1000 })[0];
  check('SL1: while waiting for the reply → in_flight (not runnable)', during.state === 'in_flight', during.state);

  // 180 s timeout after submit
  AP.markFailed(entry, 'timeout', now + 180_000, { delayMs: AP.RESUME_DELAY_MS });
  const wait = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: now + 181_000 })[0];
  check('SL2: timeout after submit → resume_wait (NOT retry_ready)', wait.state === 'resume_wait' && wait.resume === false && entry.state === 'failed' && entry.submitted === true, JSON.stringify({ state: wait.state, nextAt: wait.nextAt - now }));
  const due = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: now + 180_000 + AP.RESUME_DELAY_MS })[0];
  check('SL2: after RESUME_DELAY_MS → resume_ready with resume=true, attempts still 1', due.state === 'resume_ready' && due.resume === true && due.attempts === 1, JSON.stringify({ state: due.state, resume: due.resume, attempts: due.attempts }));

  // a resume attempt times out again: still no resend; capped at MAX_RESUMES → needs_human
  let t = now + 180_000 + AP.RESUME_DELAY_MS;
  let sawRetryReady = false;
  for (let i = 0; i < AP.MAX_RESUMES; i++) {
    const it = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: t })[0];
    if (it.state !== 'resume_ready' || it.resume !== true) sawRetryReady = true;
    AP.noteResume(entry, t);
    AP.markFailed(entry, 'timeout', t + 180_000, { delayMs: AP.RESUME_DELAY_MS });
    t = t + 180_000 + AP.RESUME_DELAY_MS;
  }
  check('SL3: 4 timeouts (1 submit + 3 resumes) → retry_ready never appeared, attempts stayed 1', !sawRetryReady && entry.attempts === 1 && entry.resumes === AP.MAX_RESUMES, JSON.stringify({ attempts: entry.attempts, resumes: entry.resumes }));
  const capped = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: t + 10_000_000 })[0];
  check('SL3: after MAX_RESUMES → needs_human (not runnable, waits for the person)', capped.state === 'needs_human' && capped.resume === false, capped.state);

  // "Retry failed" on a submitted entry re-arms READ-ONLY resume only
  AP.resetFailed(carried);
  const rearmed = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: t + 10_000_000 })[0];
  check('SL4: resetFailed on a submitted entry → resume_ready (resume=true), never retry_ready', rearmed.state === 'resume_ready' && rearmed.resume === true && entry.submitted === true && entry.attempts === 1 && entry.resumes === 0, JSON.stringify({ state: rearmed.state, resume: rearmed.resume, resumes: entry.resumes }));

  // resume could not find the page state → giveUp → needs_human
  AP.markFailed(entry, 'resume_unavailable', t + 10_000_000, { noRetry: true });
  const givenUp = AP.planQueue(s1, { carried, bindings, registry, cooldown: {}, now: t + 10_000_001 })[0];
  check('SL5: resume_unavailable (noRetry) → needs_human, submitted lock stays', givenUp.state === 'needs_human' && entry.submitted === true && entry.giveUp === true, JSON.stringify({ state: givenUp.state, giveUp: entry.giveUp }));

  // JOB_SUBMITTED arriving late (after the answer was already posted) must not undo done
  const e2 = { state: 'failed', attempts: 1, lastAt: 1, submitted: false };
  AP.markSucceeded(e2, now);
  AP.markSubmitted(e2, now + 10);
  check('SL6: markSubmitted after done keeps state=done and records submitted', e2.state === 'done' && e2.submitted === true, JSON.stringify(e2));

  // an entry that was never submitted still retries normally (pre-submit failure = safe to retry)
  const c2 = {};
  const e3 = AP.claimTask(c2, AP.planQueue(s1, { carried: c2, bindings, registry, cooldown: {}, now })[0], now);
  AP.markDispatched(e3, now);
  AP.markFailed(e3, 'composer_not_found', now + 1000, { delayMs: 60000 });
  const pre = AP.planQueue(s1, { carried: c2, bindings, registry, cooldown: {}, now: now + 61001 })[0];
  check('SL7: pre-submit failure (composer_not_found) still → retry_ready (no lock was set)', pre.state === 'retry_ready' && !e3.submitted && pre.resume === false, pre.state);

  // stored submitted entry that is stale (worker crashed after submit) → resume_ready, not retry_ready
  const c3 = { t1: { roomId: 'room_test', handle: 'x', agentId: 'ag1', at: now, lastAt: now, state: 'submitted', submitted: true, attempts: 1, resumes: 0, nextAt: 0, lastError: '' } };
  const st3 = AP.planQueue(s1, { carried: c3, bindings, registry, cooldown: {}, now: now + AP.STALE_MS + 1 })[0];
  check('SL8: stale submitted entry → resume_ready (resume=true), never a resend', st3.state === 'resume_ready' && st3.resume === true, st3.state);
}

// ============================================================ 5) HTTP classification
{
  const now = 2_000_000;
  const H = (o) => ({ get: (k) => o[k] || null });
  check('H1: 200 -> ok', AP.classifyHttp(200, { message: {} }, H({}), now).action === 'ok');
  {
    const c = AP.classifyHttp(429, { error: { code: 'max_turns', message: 'Assistants have used their turns.' } }, H({ 'Retry-After': '12' }), now);
    check('H2: 429 max_turns -> room_backoff, needsHuman, >=5m', c.action === 'room_backoff' && c.code === 'max_turns' && c.needsHuman === true && c.delayMs >= 300000, JSON.stringify(c));
  }
  {
    const c = AP.classifyHttp(429, { error: { code: 'rate_limited' } }, H({ 'Retry-After': '45' }), now);
    check('H2: 429 rate_limited uses Retry-After', c.action === 'room_backoff' && c.delayMs === 45000 && c.needsHuman === false, JSON.stringify(c));
  }
  {
    const c = AP.classifyHttp(423, { error: { code: 'stopped' } }, H({}), now);
    check('H3: 423 stopped -> room_backoff needsHuman >=5m', c.action === 'room_backoff' && c.code === 'stopped' && c.needsHuman === true && c.delayMs >= 300000, JSON.stringify(c));
  }
  {
    const c = AP.classifyHttp(423, { error: { code: 'consensus' } }, H({}), now);
    check('H3: 423 consensus -> room_backoff', c.action === 'room_backoff' && c.code === 'consensus' && c.needsHuman === true, JSON.stringify(c));
  }
  check('H4: 401 -> login action', AP.classifyHttp(401, { error: { code: 'signed_out' } }, H({}), now).action === 'login');
  check('H4: 403 -> login action', AP.classifyHttp(403, { error: { code: 'bad_origin' } }, H({}), now).action === 'login');
  check('H5: 404 -> drop', AP.classifyHttp(404, { error: { code: 'not_found' } }, H({}), now).action === 'drop');
  check('H5: 409 repeat -> no_retry', AP.classifyHttp(409, { error: { code: 'repeat' } }, H({}), now).action === 'no_retry');
  check('H5: 400 empty_body -> no_retry', AP.classifyHttp(400, { error: { code: 'empty_body' } }, H({}), now).action === 'no_retry');
  check('H6: 500 -> retry >=60s', AP.classifyHttp(500, { error: { code: 'internal' } }, H({}), now).action === 'retry' && AP.classifyHttp(500, {}, H({}), now).delayMs >= 60000);
  check('H7: parseRetryAfter seconds + HTTP date + junk', AP.parseRetryAfter('45', now) === 45000 && AP.parseRetryAfter(new Date(now + 30000).toUTCString(), now) === 30000 && AP.parseRetryAfter('junk', now) === 0);
}

// ============================================================ 6) alerts / logs / redaction
{
  const now = 5_000_000;
  let a = [];
  a = AP.addAlert(a, { kind: 'limit', code: 'usage_limit', site: A1, text: 'limit' }, now);
  a = AP.addAlert(a, { kind: 'limit', code: 'usage_limit', site: A1, text: 'limit' }, now + 5000);
  check('S1: identical alert within 60s is not duplicated', a.length === 1, a.length);
  a = AP.addAlert(a, { kind: 'limit', code: 'usage_limit', site: A2, text: 'limit' }, now + 6000);
  check('S1: same alert kind for another site is kept', a.length === 2, a.length);
  for (let i = 0; i < 20; i++) a = AP.addAlert(a, { kind: 'error', code: 'e' + i, text: 'err ' + i }, now + 10000 + i);
  check('S1: alerts are capped', a.length <= AP.MAX_ALERTS, a.length);
  // synthetic shapes built at runtime (keeps literal token-looking strings out of the repo)
  const synA = ['nka', 'rabcdefghij', '0123456789abcdef'].join('_'), synB = ['dt', 'inv', 'secretvalue999'].join('_'), synC = ['rc', 'roomcode123'].join('_');
  const red = AP.redactSecrets('Authorization: Bearer ' + synA + ' and invite ' + synB + ' and ' + synC);
  check('S2: redactSecrets masks NOKEY token shapes', !red.includes('secretvalue999') && !red.includes('roomcode123') && !red.includes('0123456789abcdef') && red.includes('[redacted]'), red.replace(synA, synA.slice(0, 4) + '…'));
  let logs = AP.addLog([], 'warn', 'failed with ' + synA, now);
  check('S2: addLog stores redacted text only', !JSON.stringify(logs).includes('0123456789abcdef') && logs[0].text.includes('[redacted]'), logs[0].text);
  const sb = AP.sanitizeBindings({ a: { site: 'x', tabId: 5 }, b: { site: 123, tabId: -1 }, c: null });
  check('S3: sanitizeBindings keeps valid, drops junk', sb.a && sb.a.site === 'x' && sb.a.tabId === 5 && sb.b.tabId === null && sb.b.site === '' && !sb.c, JSON.stringify(sb));
  check('S4: bindingKey format', AP.bindingKey('r123', 'a_1') === 'r123::a_1');
  check('S5: backoffFor clamps', AP.backoffFor(1) === 30000 && AP.backoffFor(4) === 1800000 && AP.backoffFor(99) === 1800000);
}

// ============================================================ 7) manifest & static safety checks
{
  check('M1: MV3 manifest with service worker + alarms', manifest.manifest_version === 3 && manifest.background?.service_worker === 'background.js' && manifest.permissions.includes('alarms'));
  check('M1: keeps scripting/storage/activeTab, adds no "tabs" permission', ['scripting', 'storage', 'activeTab'].every((p) => manifest.permissions.includes(p)) && !manifest.permissions.includes('tabs'));
  check('M2: optional host permissions only (no silent broad host_permissions/content_scripts)', !manifest.host_permissions && !manifest.content_scripts && manifest.optional_host_permissions.includes('https://*/*') && manifest.optional_host_permissions.includes('http://localhost/*') && manifest.optional_host_permissions.includes('http://127.0.0.1/*'));
  check('M2: version bumped to 2.1.0', manifest.version === '2.1.0', manifest.version);

  const runtimeFiles = ['background.js', 'content.js', 'popup.js', 'popup.html', 'manifest.json', 'lib/core.js', 'lib/autopilot.js'];
  const texts = Object.fromEntries(runtimeFiles.map((f) => [f, fs.readFileSync(path.join(ROOT, f), 'utf8')]));
  // vendor word boundary: catalog ids/providers must only appear in adapters/registry.json
  let words = [];
  try {
    const cat = JSON.parse(fs.readFileSync(path.join(REPO, 'src', 'server', 'catalog.json'), 'utf8'));
    words = [...new Set(cat.filter((c) => !['custom', 'local'].includes(c.provider)).flatMap((c) => [c.id, c.provider]))].filter((w) => !['cursor', 'google', 'command', 'meta', 'dot'].includes(w));
  } catch { /* catalog not present next to the extension: skip word list */ }
  let leaks = [];
  for (const [f, s] of Object.entries(texts)) for (const w of words) if (new RegExp('\\b' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(s)) leaks.push(f + ':' + w);
  check('M3: no catalog vendor names in extension runtime code (only adapters/registry.json)', leaks.length === 0, leaks.join(', ') || (words.length + ' words checked'));
  check('M3: adapters/registry.json is the only file carrying site names', fs.readFileSync(path.join(ROOT, 'adapters', 'registry.json'), 'utf8').includes('aliases'));

  const secretPats = [/dt_inv_[A-Za-z0-9_-]{2,}/, /dt_agt_[A-Za-z0-9_-]{2,}/, /dt_own_[A-Za-z0-9_-]{2,}/, /\brc_[A-Za-z0-9]{6,}/, /\bnka_[A-Za-z0-9]{6,}/, /\bnki_[A-Za-z0-9]{6,}/, /supabase\.co/, /eyJ[A-Za-z0-9_-]{10,}/];
  let secHits = [];
  for (const [f, s] of Object.entries({ ...texts, 'adapters/registry.json': fs.readFileSync(path.join(ROOT, 'adapters', 'registry.json'), 'utf8') })) for (const re of secretPats) if (re.test(s)) secHits.push(f + ':' + re.source.slice(0, 18));
  check('M4: no hardcoded tokens / room codes / old relay host in extension runtime files', secHits.length === 0, secHits.join(', '));
  check('M4: no example room id / doc id / room code hardcoded', !/doc_round1|room_doc_round1/.test(JSON.stringify(texts)) && !/\brc_[0-9a-f]{8}\b/.test(JSON.stringify(texts)));
  check('M5: background.js wires the real NOKEY v2 helper endpoints', ['/me', '/rooms/', '/carry', '/answer'].every((p) => texts['background.js'].includes("'" + p + "'") || texts['background.js'].includes(p)) && texts['background.js'].includes('credentials: \'include\''));
  check('M5: background.js persists carried task ids (idempotency) before carry POST', texts['background.js'].indexOf('AP.claimTask') < texts['background.js'].indexOf('POST carry') && texts['background.js'].includes('saveCarried'));
  check('M6: content.js uses the nokey-assist message source only', texts['content.js'].includes("'nokey-assist'") && !texts['content.js'].includes('duet-bridge'));
  check('M7: popup keeps the manual flow buttons', ['이 탭 입력창에 넣기', '선택한 글을 답으로'].every((t) => texts['popup.js'].includes(t)) && ['/carry', '/answer'].every((p) => texts['popup.js'].includes(p)));
  check('M8: kill switch cancels in-flight tab job and turns Auto-Pilot off', texts['background.js'].includes('CANCEL_JOB') && texts['background.js'].includes('emergencyStop') && texts['content.js'].includes('cancelFlag'));
  check('M9: submit lock wired — content sends JOB_SUBMITTED, background persists it and resumes read-only', texts['content.js'].includes("type: 'JOB_SUBMITTED'") && texts['background.js'].includes("msg.type === 'JOB_SUBMITTED'") && texts['background.js'].includes('AP.markSubmitted') && texts['background.js'].includes('resume: true') && texts['content.js'].includes('async function resumeJob'));
  check('M10: popup el() sets data-* through setAttribute (not Object.assign)', /setAttribute\(k, String\(v\)\)/.test(texts['popup.js']) && !texts['popup.js'].includes('Object.assign(document.createElement'));
}

const passed = results.filter((r) => r.pass).length;
const failed = results.length - passed;
fs.writeFileSync(path.join(EVID, 'units_report.json'), JSON.stringify({ when: new Date().toISOString(), summary: { total: results.length, passed, failed }, results }, null, 2));
console.log('\n' + passed + '/' + results.length + ' unit checks passed');
process.exit(failed ? 1 : 0);
