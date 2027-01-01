// NOKEY Assist — Auto-Pilot pure logic (no chrome.* / DOM access).
// Queue planning, per-task idempotency entries, backoff, HTTP result classification and
// adapter resolution. Background.js wires this to chrome.tabs / chrome.storage / content.js;
// unit tests exercise the same functions with a fake clock.
(function (root) {
  'use strict';

  var SCHEMA = 'nokey-autopilot/v1';
  var MAX_ATTEMPTS = 4;
  var BACKOFF_MS = [30 * 1000, 2 * 60 * 1000, 10 * 60 * 1000, 30 * 60 * 1000];
  var STALE_MS = 6 * 60 * 1000;      // a 'dispatched'/'submitted' entry older than this is treated as crashed mid-job
  // Once the prompt has reached the site (entry.submitted), the task is NEVER typed/sent again:
  // a timeout only re-reads the answer on the same page. Automatic read-only resumes are capped,
  // then the task waits for a person.
  var MAX_RESUMES = 3;
  var RESUME_DELAY_MS = 15 * 1000;
  var MAX_CARRIED = 2000;
  var MAX_ALERTS = 12;
  var MAX_LOGS = 80;
  var PRUNE_MS = 7 * 24 * 3600 * 1000;
  var SEL_KEYS = ['composer', 'send', 'stop', 'assistantMessage', 'limitBanner'];
  var OPEN = ['queued', 'delivered'];

  function cleanHandle(h) { return String(h == null ? '' : h).trim().replace(/^@+/, '').toLowerCase(); }
  function bindingKey(roomId, agentId) { return String(roomId) + '::' + String(agentId); }
  function backoffFor(attempts) {
    var i = Math.max(0, Math.min(BACKOFF_MS.length - 1, (Number(attempts) | 0) - 1));
    return BACKOFF_MS[i];
  }
  function uniq(list) { return list.filter(function (x, i) { return list.indexOf(x) === i; }); }

  // Mask anything that looks like a NOKEY credential before it reaches a log line.
  var SECRET_RE = /\b(nka_|nki_|nkr_|nkw_|nks_|whsec_|sk-|nk_[a-z]_|dt_inv_|dt_agt_|dt_own_|rc_)[A-Za-z0-9_-]{2,}/g;
  function redactSecrets(text) {
    return String(text == null ? '' : text).replace(SECRET_RE, function (m, p) { return p + '[redacted]'; });
  }

  // ---------------------------------------------------------------- adapter matching
  // Match patterns are https origin wildcards like "https://host/*" (port, if any, must match).
  function patternMatches(pattern, url) {
    try {
      var p = String(pattern || '');
      var u = new URL(String(url || ''));
      var star = p.indexOf('*');
      var pp = new URL(star >= 0 ? p.slice(0, star) : p);
      return u.protocol === pp.protocol && u.host === pp.host;
    } catch (e) { return false; }
  }
  function urlMatchesAny(url, patterns) {
    for (var i = 0; i < (patterns || []).length; i++) if (patternMatches(patterns[i], url)) return true;
    return false;
  }

  // Guess a site adapter from the NOKEY agent's own words (handle / name / manifest id / provider).
  function autoBindAdapter(agent, registry) {
    if (!agent || !registry || !registry.adapters) return '';
    var hay = uniq([agent.handle, agent.name, agent.manifest_id, agent.provider].map(cleanHandle).filter(Boolean));
    if (!hay.length) return '';
    var ids = Object.keys(registry.adapters);
    for (var i = 0; i < ids.length; i++) {
      var id = ids[i], a = registry.adapters[id] || {};
      var words = uniq([id].concat(a.aliases || [], a.providerAliases || []).map(cleanHandle).filter(Boolean));
      for (var x = 0; x < hay.length; x++) for (var y = 0; y < words.length; y++) if (hay[x] === words[y]) return id;
    }
    for (var i2 = 0; i2 < ids.length; i2++) {
      var id2 = ids[i2], a2 = registry.adapters[id2] || {};
      var w2 = uniq([id2].concat(a2.aliases || [], a2.providerAliases || []).map(cleanHandle).filter(Boolean)).filter(function (w) { return w.length >= 3; });
      for (var h = 0; h < hay.length; h++) {
        if (hay[h].length < 3) continue;
        for (var k = 0; k < w2.length; k++) if (hay[h].indexOf(w2[k]) >= 0 || w2[k].indexOf(hay[h]) >= 0) return id2;
      }
    }
    return '';
  }

  // binding.site wins when it names a registry adapter; otherwise fall back to auto-match.
  function resolveAdapterFor(agent, registry, binding) {
    if (!registry || !registry.adapters) return null;
    var want = binding && binding.site ? String(binding.site) : '';
    if (want && registry.adapters[want]) return { adapterId: want, auto: false };
    var auto = autoBindAdapter(agent, registry);
    if (auto) return { adapterId: auto, auto: true };
    return null;
  }

  // Build the adapter config the content script expects (selectors, completion rules, limit/login patterns).
  function adapterConfigFor(registry, adapterId, opts) {
    var o = opts || {};
    if (!registry || !registry.adapters || !registry.adapters[adapterId]) return null;
    var a = registry.adapters[adapterId], shared = registry.shared || {}, lim = a.limit || {};
    var generic = registry.generic || {};
    var ov = (o.overrides && o.overrides[adapterId]) || {};
    var healed = (o.healed && o.healed[adapterId]) || {};
    var selectors = {};
    for (var i = 0; i < SEL_KEYS.length; i++) {
      var k = SEL_KEYS[i];
      var own = (a.selectors && Array.isArray(a.selectors[k])) ? a.selectors[k] : [];
      var osel = Array.isArray(ov[k]) ? ov[k] : [];
      selectors[k] = uniq(osel.concat(own));
    }
    var healedSel = {};
    ['composer', 'send', 'assistantMessage'].forEach(function (k) { if (healed[k]) healedSel[k] = [healed[k]]; });
    var comp = a.completion || {};
    function num(v, d) { var n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; }
    return {
      adapterId: adapterId, healKey: adapterId, label: a.label || adapterId, generic: false,
      homeUrl: a.homeUrl || '', origins: Array.isArray(a.origins) ? a.origins : [],
      selectors: selectors, healedSelectors: healedSel,
      fallbackSelectors: generic.selectors || {},
      completion: {
        stabilizeMs: num(comp.stabilizeMs, num(shared.stabilizeMs, 2500)),
        timeoutMs: num(comp.timeoutMs, num(shared.timeoutMs, 180000)),
        pollMs: num(comp.pollMs, num(shared.pollMs, 280)),
        shortLimitMaxChars: num(comp.shortLimitMaxChars, num(shared.shortLimitMaxChars, 600)),
        limitStableMs: num(comp.limitStableMs, num(shared.limitStableMs, 600)),
      },
      limitPatterns: (shared.limitPatterns || []).concat(lim.extraPatterns || []),
      bannerPatterns: (shared.bannerPatterns || []).concat(lim.bannerPatterns || []),
      loginUrlPatterns: (shared.loginUrlPatterns || []).concat(a.loginUrlPatterns || [], lim.loginUrlPatterns || []),
      loginTextPatterns: (shared.loginTextPatterns || []).concat(a.loginTextPatterns || [], lim.loginTextPatterns || []),
    };
  }

  // ---------------------------------------------------------------- cooldown helpers
  function setCooldown(cooldowns, key, until, reason) {
    cooldowns[key] = { until: until, reason: String(reason || '').slice(0, 200), at: Date.now() };
    return cooldowns;
  }
  function activeCooldown(cooldowns, key, now) {
    var c = cooldowns && cooldowns[key];
    return c && c.until > now ? c : null;
  }
  function cleanCooldowns(cooldowns, now) {
    var out = {};
    Object.keys(cooldowns || {}).forEach(function (k) { var c = cooldowns[k]; if (c && c.until > now) out[k] = c; });
    return out;
  }

  // ---------------------------------------------------------------- queue planning
  // snapshot: GET /v1/rooms/:id response. Returns one plan item per open manual task.
  // item.state: ready | retry_ready | retry_wait | resume_ready | resume_wait | needs_human | in_flight |
  //             failed_max | done | manual_carried | unbound | site_cooldown | room_cooldown
  // item.resume = true → the prompt was already sent (or may have been): only READ the reply,
  //   never insert/submit the prompt again.
  function planQueue(snapshot, opts) {
    var o = opts || {}, now = o.now || Date.now(), out = [];
    if (!snapshot || !snapshot.room) return out;
    var carried = o.carried || {}, cooldowns = o.cooldown || {}, bindings = o.bindings || {};
    var agents = {};
    (snapshot.agents || []).forEach(function (a) { agents[a.id] = a; });
    (snapshot.tasks || []).forEach(function (t) {
      var a = agents[t.agent_id];
      if (!a || a.via !== 'manual' || !a.enabled) return;
      if (OPEN.indexOf(t.status) < 0) return;
      var entry = carried[t.id] || null;
      // The room put the same task back in the queue after this entry was closed: it is a new request.
      if (entry && (entry.state === 'done' || entry.state === 'cancelled') && t.status === 'queued' && Number(t.updated) > (entry.lastAt || 0)) entry = null;
      var bind = bindings[bindingKey(snapshot.room.id, a.id)] || {};
      var res = resolveAdapterFor(a, o.registry, bind);
      var item = {
        taskId: t.id, roomId: snapshot.room.id, agentId: a.id, handle: a.handle, name: a.name,
        messageId: t.message_id, status: t.status,
        adapterId: res ? res.adapterId : '', auto: !!(res && res.auto),
        tabId: (typeof bind.tabId === 'number') ? bind.tabId : null,
        state: 'ready', entry: entry, nextAt: 0, attempts: 0, cooldownUntil: 0, resume: false,
      };
      if (!res) item.state = 'unbound';
      else if (!entry && t.status === 'delivered') item.state = 'manual_carried';
      else if (entry) {
        item.attempts = entry.attempts || 0;
        var staleRe = function () { return (entry.resumes || 0) >= MAX_RESUMES ? 'needs_human' : 'resume_ready'; };
        if (entry.state === 'done' || entry.state === 'cancelled') item.state = 'done';
        else if (entry.state === 'dispatched' || entry.state === 'submitted') {
          // mid-job crash (no result recorded): read only — the prompt may already be on the site.
          if (now - (entry.lastAt || entry.at || 0) > STALE_MS) { item.state = staleRe(); if (item.state === 'resume_ready') item.resume = true; }
          else item.state = 'in_flight';
        } else if (entry.state === 'failed') {
          if (entry.submitted) {
            if (entry.giveUp || (entry.resumes || 0) >= MAX_RESUMES) item.state = 'needs_human';
            else if ((entry.nextAt || 0) <= now) { item.state = 'resume_ready'; item.resume = true; }
            else { item.state = 'resume_wait'; item.nextAt = entry.nextAt || 0; }
          } else if ((entry.attempts || 0) >= MAX_ATTEMPTS) item.state = 'failed_max';
          else if ((entry.nextAt || 0) <= now) item.state = 'retry_ready';
          else { item.state = 'retry_wait'; item.nextAt = entry.nextAt || 0; }
        } else if (entry.state === 'claimed') {
          item.state = (entry.attempts || 0) < MAX_ATTEMPTS ? 'retry_ready' : 'failed_max';
        }
      }
      if (item.state === 'ready' || item.state === 'retry_ready') {
        var sc = activeCooldown(cooldowns, 'site:' + item.adapterId, now);
        var rb = activeCooldown(cooldowns, 'room:' + snapshot.room.id, now);
        if (rb) { item.state = 'room_cooldown'; item.cooldownUntil = rb.until; item.cooldownReason = rb.reason; }
        else if (sc) { item.state = 'site_cooldown'; item.cooldownUntil = sc.until; item.cooldownReason = sc.reason; }
      }
      out.push(item);
    });
    return out;
  }

  // ---------------------------------------------------------------- per-task idempotency entry
  function claimTask(carried, item, now) {
    var e = {
      roomId: item.roomId, handle: item.handle, agentId: item.agentId,
      at: now, lastAt: now, state: 'claimed', attempts: 0, nextAt: 0, lastError: '',
    };
    carried[item.taskId] = e;
    return e;
  }
  function markDispatched(entry, now) {
    entry.state = 'dispatched'; entry.attempts = (entry.attempts || 0) + 1; entry.lastAt = now; entry.nextAt = 0;
    return entry;
  }
  // Called as soon as the content script reports the prompt was actually submitted on the site.
  // From here on the task is locked: timeouts/failures never lead to another submit.
  function markSubmitted(entry, now) {
    entry.submitted = true;
    if (!entry.submittedAt) entry.submittedAt = now;
    entry.lastAt = now;
    if (entry.state !== 'done' && entry.state !== 'cancelled' && entry.state !== 'failed') entry.state = 'submitted';
    return entry;
  }
  // A read-only re-check of the reply (no prompt inserted, no send).
  function noteResume(entry, now) {
    entry.resumes = (entry.resumes || 0) + 1;
    entry.lastAt = now;
    if (entry.state !== 'done' && entry.state !== 'cancelled') entry.state = 'submitted';
    return entry;
  }
  function markSucceeded(entry, now) {
    entry.state = 'done'; entry.lastAt = now; entry.nextAt = 0; entry.lastError = '';
    return entry;
  }
  function markCancelled(entry, now) {
    entry.state = 'cancelled'; entry.lastAt = now; entry.nextAt = 0; entry.lastError = 'cancelled';
    return entry;
  }
  // opts: { delayMs, noRetry }
  // A failed entry that was already submitted (entry.submitted) only ever re-arms a read-only
  // resume; a failed entry that was never submitted (composer missing, carry error, …) retries normally.
  function markFailed(entry, err, now, opts) {
    var o = opts || {};
    entry.state = 'failed'; entry.lastAt = now; entry.lastError = String(err || '').slice(0, 240);
    var attempts = entry.attempts || 0;
    if (o.noRetry) {
      entry.nextAt = 0;
      if (entry.submitted) entry.giveUp = true;
    } else if (entry.submitted) {
      entry.nextAt = now + (o.delayMs != null ? Math.max(0, Number(o.delayMs) || 0) : RESUME_DELAY_MS);
    } else if (attempts >= MAX_ATTEMPTS) entry.nextAt = 0;
    else entry.nextAt = now + (o.delayMs != null ? Math.max(0, Number(o.delayMs) || 0) : backoffFor(attempts));
    return entry;
  }
  function resetFailed(carried) {
    var n = 0;
    Object.keys(carried || {}).forEach(function (id) {
      var e = carried[id];
      if (!e || (e.state !== 'failed' && e.state !== 'cancelled')) return;
      e.nextAt = 0; e.state = 'failed'; e.lastError = '';
      if (e.submitted) { e.resumes = 0; delete e.giveUp; } // read-only resume again, never a resend
      else e.attempts = 0;
      n++;
    });
    return n;
  }
  function pruneCarried(carried, now) {
    var t = now || Date.now(), ids = Object.keys(carried || {});
    ids.forEach(function (id) {
      var e = carried[id];
      if (!e) return;
      if ((e.state === 'done' || e.state === 'cancelled') && t - (e.lastAt || e.at || 0) > PRUNE_MS) delete carried[id];
    });
    var left = Object.keys(carried);
    if (left.length > MAX_CARRIED) {
      left.sort(function (a, b) { return (carried[a].at || 0) - (carried[b].at || 0); });
      left.slice(0, left.length - MAX_CARRIED).forEach(function (id) { delete carried[id]; });
    }
    return carried;
  }

  // ---------------------------------------------------------------- HTTP result classification
  function headerValue(headers, name) {
    if (!headers) return '';
    if (typeof headers.get === 'function') { try { return headers.get(name) || ''; } catch (e) { return ''; } }
    var want = String(name).toLowerCase();
    for (var k in headers) if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === want) return String(headers[k]);
    return '';
  }
  function parseRetryAfter(v, now) {
    if (v == null || v === '') return 0;
    var n = Number(v);
    if (Number.isFinite(n) && n >= 0) return Math.round(n * 1000);
    var d = Date.parse(String(v));
    if (!Number.isNaN(d)) return Math.max(0, d - (now || Date.now()));
    return 0;
  }
  function errorInfo(data) {
    var e = data && data.error;
    if (e && typeof e === 'object') return { code: String(e.code || ''), message: String(e.message || '') };
    if (typeof e === 'string') return { code: e, message: String((data && data.message) || '') };
    return { code: '', message: String((data && data.message) || '') };
  }
  // Returns { action, code, message, delayMs, needsHuman }
  // action: ok | room_backoff | login | retry | no_retry | drop
  function classifyHttp(status, data, headers, now) {
    var t = now || Date.now(), info = errorInfo(data || {});
    var ra = parseRetryAfter(headerValue(headers, 'Retry-After'), t);
    if (!ra) ra = parseRetryAfter(headerValue(headers, 'RateLimit-Reset'), t);
    if (status === 200 || status === 201) return { action: 'ok', code: '', message: '', delayMs: 0, needsHuman: false };
    if (status === 423) {
      var stopped = info.code === 'stopped';
      return { action: 'room_backoff', code: info.code || 'stopped', message: info.message, delayMs: Math.max(ra, stopped ? 300000 : 120000), needsHuman: true };
    }
    if (status === 429) {
      var cap = ['max_turns', 'token_cap', 'consensus', 'stopped'].indexOf(info.code) >= 0;
      return { action: 'room_backoff', code: info.code || 'rate_limited', message: info.message, delayMs: Math.max(ra, cap ? 300000 : 30000), needsHuman: cap };
    }
    if (status === 401 || status === 403) return { action: 'login', code: info.code || 'signed_out', message: info.message, delayMs: 60000, needsHuman: true };
    if (status === 404) return { action: 'drop', code: info.code || 'not_found', message: info.message, delayMs: 0, needsHuman: false };
    if (status === 409) return { action: 'no_retry', code: info.code || 'conflict', message: info.message, delayMs: 0, needsHuman: true };
    if (status === 400 || status === 413 || status === 422) return { action: 'no_retry', code: info.code || 'bad_request', message: info.message, delayMs: 0, needsHuman: true };
    if (status >= 500) return { action: 'retry', code: info.code || 'server_error', message: info.message, delayMs: Math.max(ra, 60000), needsHuman: false };
    return { action: 'retry', code: info.code || ('http_' + status), message: info.message, delayMs: Math.max(ra, 30000), needsHuman: false };
  }

  // ---------------------------------------------------------------- alerts / logs
  function addAlert(alerts, alert, now) {
    var t = now || Date.now();
    var list = Array.isArray(alerts) ? alerts.slice() : [];
    var a = Object.assign({ at: t }, alert || {});
    var last = list[list.length - 1];
    if (last && last.kind === a.kind && last.code === a.code && last.text === a.text && last.site === a.site && last.handle === a.handle && t - last.at < 60000) return list;
    // one open alert per (kind, code, site/handle) — replace older duplicates so the list stays readable
    list = list.filter(function (x) { return !(x.kind === a.kind && x.code === a.code && x.site === a.site && x.handle === a.handle); });
    list.push(a);
    return list.slice(-MAX_ALERTS);
  }
  function addLog(logs, lvl, text, now) {
    var list = Array.isArray(logs) ? logs.slice() : [];
    list.push({ t: now || Date.now(), lvl: lvl || 'info', text: redactSecrets(text).slice(0, 300) });
    return list.slice(-MAX_LOGS);
  }
  function sanitizeBindings(raw) {
    var out = {};
    if (!raw || typeof raw !== 'object') return out;
    Object.keys(raw).forEach(function (k) {
      var b = raw[k];
      if (!b || typeof b !== 'object') return;
      var site = typeof b.site === 'string' ? b.site.trim().slice(0, 40) : '';
      var tabId = (typeof b.tabId === 'number' && Number.isFinite(b.tabId) && b.tabId > 0) ? Math.floor(b.tabId) : null;
      out[String(k).slice(0, 120)] = { site: site, tabId: tabId };
    });
    return out;
  }

  var api = {
    SCHEMA: SCHEMA, MAX_ATTEMPTS: MAX_ATTEMPTS, BACKOFF_MS: BACKOFF_MS, STALE_MS: STALE_MS, MAX_ALERTS: MAX_ALERTS, MAX_LOGS: MAX_LOGS,
    MAX_RESUMES: MAX_RESUMES, RESUME_DELAY_MS: RESUME_DELAY_MS,
    cleanHandle: cleanHandle, bindingKey: bindingKey, backoffFor: backoffFor, redactSecrets: redactSecrets,
    patternMatches: patternMatches, urlMatchesAny: urlMatchesAny, autoBindAdapter: autoBindAdapter, resolveAdapterFor: resolveAdapterFor,
    adapterConfigFor: adapterConfigFor, setCooldown: setCooldown, activeCooldown: activeCooldown, cleanCooldowns: cleanCooldowns,
    planQueue: planQueue, claimTask: claimTask, markDispatched: markDispatched, markSubmitted: markSubmitted, noteResume: noteResume,
    markSucceeded: markSucceeded, markCancelled: markCancelled,
    markFailed: markFailed, resetFailed: resetFailed, pruneCarried: pruneCarried,
    headerValue: headerValue, parseRetryAfter: parseRetryAfter, errorInfo: errorInfo, classifyHttp: classifyHttp,
    addAlert: addAlert, addLog: addLog, sanitizeBindings: sanitizeBindings,
  };
  root.NokeyAutoPilot = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
