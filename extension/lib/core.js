// NOKEY Assist — shared pure helpers (no chrome.* / DOM access).
// Loaded with importScripts() in the service worker, a <script> tag in the popup,
// and imported directly by the Node unit tests.
(function (root) {
  'use strict';

  var REGISTRY_SCHEMA = 'nokey-assist-registry/v1';
  var SELECTOR_KEYS = ['composer', 'send', 'stop', 'assistantMessage', 'limitBanner'];
  var ORIGIN_PATTERN_RE = /^https:\/\/[^\s/*]+(?::\d+)?\/\*$/;

  function str(v) { return typeof v === 'string' ? v.trim() : ''; }

  // ---------------------------------------------------------------- registry validation
  function validRegexList(list) {
    if (!Array.isArray(list)) return true;
    for (var i = 0; i < list.length; i++) {
      if (typeof list[i] !== 'string' || !list[i]) return false;
      try { new RegExp(list[i], 'i'); } catch (e) { return false; }
    }
    return true;
  }
  function validSelectorList(list, errors, where) {
    if (!Array.isArray(list) || !list.length) { errors.push(where + ': needs a non-empty array'); return false; }
    var ok = true;
    for (var i = 0; i < list.length; i++) {
      var s = list[i];
      if (typeof s !== 'string' || !s.trim() || s.length > 300 || /[\r\n<]/.test(s)) { errors.push(where + ': bad selector entry'); ok = false; break; }
    }
    return ok;
  }
  function validCompletion(c, errors, where) {
    if (!c || typeof c !== 'object') { errors.push(where + ': missing completion'); return false; }
    var ok = true;
    var st = Number(c.stabilizeMs), to = Number(c.timeoutMs), po = Number(c.pollMs);
    if (!(st > 0)) { errors.push(where + ': stabilizeMs must be > 0'); ok = false; }
    if (!(to >= 1000) || to > 900000) { errors.push(where + ': timeoutMs out of range'); ok = false; }
    if (!(po > 0) || po > 60000) { errors.push(where + ': pollMs out of range'); ok = false; }
    return ok;
  }

  function validateRegistry(obj) {
    var errors = [];
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return { ok: false, errors: ['registry must be an object'] };
    }
    if (obj.schema !== REGISTRY_SCHEMA) errors.push('schema must be ' + REGISTRY_SCHEMA);
    if (!(Number.isFinite(Number(obj.version)) && Number(obj.version) >= 1 && Math.floor(Number(obj.version)) === Number(obj.version))) errors.push('version must be a positive integer');

    var shared = obj.shared;
    if (!shared || typeof shared !== 'object') errors.push('shared is missing');
    else {
      if (!(Number(shared.stabilizeMs) > 0) || !(Number(shared.timeoutMs) >= 1000) || !(Number(shared.pollMs) > 0)) errors.push('shared completion numbers invalid');
      if (!validRegexList(shared.limitPatterns)) errors.push('shared.limitPatterns has an invalid regex');
      if (!validRegexList(shared.bannerPatterns)) errors.push('shared.bannerPatterns has an invalid regex');
      if (!validRegexList(shared.loginUrlPatterns)) errors.push('shared.loginUrlPatterns has an invalid regex');
      if (!validRegexList(shared.loginTextPatterns)) errors.push('shared.loginTextPatterns has an invalid regex');
    }

    var generic = obj.generic;
    if (!generic || typeof generic !== 'object') errors.push('generic is missing');
    else if (!generic.selectors || typeof generic.selectors !== 'object') errors.push('generic.selectors is missing');
    else {
      for (var gi = 0; gi < SELECTOR_KEYS.length; gi++) {
        var gk = SELECTOR_KEYS[gi];
        if (gk === 'limitBanner') continue; // optional
        validSelectorList(generic.selectors[gk], errors, 'generic.selectors.' + gk);
      }
      if (generic.selectors.limitBanner !== undefined) validSelectorList(generic.selectors.limitBanner, errors, 'generic.selectors.limitBanner');
    }

    var adapters = obj.adapters;
    if (!adapters || typeof adapters !== 'object' || Array.isArray(adapters) || !Object.keys(adapters).length) {
      errors.push('adapters must be a non-empty object');
    } else {
      var ids = Object.keys(adapters);
      if (!obj.defaultAdapter || ids.indexOf(obj.defaultAdapter) < 0) errors.push('defaultAdapter must name an adapter');
      for (var i = 0; i < ids.length; i++) {
        var id = ids[i], a = adapters[id];
        if (!a || typeof a !== 'object') { errors.push(id + ': not an object'); continue; }
        if (!str(a.label)) errors.push(id + ': label missing');
        if (!Array.isArray(a.aliases) || !a.aliases.length || !a.aliases.every(function (x) { return typeof x === 'string' && x.trim(); })) errors.push(id + ': aliases missing');
        if (!Array.isArray(a.origins) || !a.origins.length) errors.push(id + ': origins missing');
        else for (var j = 0; j < a.origins.length; j++) { if (typeof a.origins[j] !== 'string' || !ORIGIN_PATTERN_RE.test(a.origins[j])) { errors.push(id + ': bad origin ' + String(a.origins[j]).slice(0, 40)); break; } }
        if (!a.selectors || typeof a.selectors !== 'object') errors.push(id + ': selectors missing');
        else {
          for (var k = 0; k < SELECTOR_KEYS.length; k++) validSelectorList(a.selectors[SELECTOR_KEYS[k]], errors, id + '.selectors.' + SELECTOR_KEYS[k]);
        }
        validCompletion(a.completion, errors, id + '.completion');
        if (a.limit && !validRegexList(a.limit.extraPatterns)) errors.push(id + ': limit.extraPatterns has an invalid regex');
        if (a.limit && a.limit.bannerPatterns !== undefined && !validRegexList(a.limit.bannerPatterns)) errors.push(id + ': limit.bannerPatterns has an invalid regex');
        if (a.limit && a.limit.loginUrlPatterns !== undefined && !validRegexList(a.limit.loginUrlPatterns)) errors.push(id + ': limit.loginUrlPatterns has an invalid regex');
        if (a.limit && a.limit.loginTextPatterns !== undefined && !validRegexList(a.limit.loginTextPatterns)) errors.push(id + ': limit.loginTextPatterns has an invalid regex');
      }
    }
    return { ok: errors.length === 0, errors: errors.slice(0, 20) };
  }

  // ---------------------------------------------------------------- usage-limit retry estimator
  function computeUntil(text, t0) {
    var DEFAULT_MS = 30 * 60 * 1000;
    var t = Number(t0) || Date.now();
    var s = String(text || '');
    var m = s.match(/(?:try again in|resets?\s+in|again in|다시\s*시도[^0-9]{0,12})\s*(?:about\s+|약\s*)?(\d+|an?|one)\s*(hours?|hrs?|h\b|minutes?|mins?|m\b|seconds?|secs?|s\b|days?|d\b|시간|분|초|일)/i);
    if (!m) return t + DEFAULT_MS;
    var n = m[1].toLowerCase();
    n = (n === 'a' || n === 'an' || n === 'one') ? 1 : parseInt(n, 10);
    if (!Number.isFinite(n) || n <= 0) return t + DEFAULT_MS;
    var u = m[2].toLowerCase();
    var mul = 60;
    if (/^(hours?|hrs?|h|시간)/.test(u)) mul = 3600;
    else if (/^(minutes?|mins?|m|분)/.test(u)) mul = 60;
    else if (/^(seconds?|secs?|s|초)/.test(u)) mul = 1;
    else if (/^(days?|d|일)/.test(u)) mul = 86400;
    var ms = n * mul * 1000 + 5000;
    return t + Math.max(60 * 1000, Math.min(ms, 24 * 3600 * 1000));
  }

  var api = {
    REGISTRY_SCHEMA: REGISTRY_SCHEMA,
    SELECTOR_KEYS: SELECTOR_KEYS,
    ORIGIN_PATTERN_RE: ORIGIN_PATTERN_RE,
    validateRegistry: validateRegistry,
    computeUntil: computeUntil,
  };
  root.NokeyCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
