// NOKEY Assist — content script (ported from the DUET MV3 bridge)
// Injected on the AI site tab by the service worker: inserts the NOKEY task prompt into the
// composer, submits it, waits for the stream to finish (stop button gone + text stable), and
// returns ONLY the new reply text (the baseline count of existing assistant messages is
// snapshotted first). Also detects usage-limit text and a login-required page.
// All selectors/patterns come from the adapter config. No site names live in this file.
//
// Self-healing: when the configured selectors match nothing (site redesign), the job
// switches to the generic heuristic fallback lists, records which fallback worked, and
// reports it to the background worker (warning log + cache) so the next job uses it.
// Element picker: START_PICK arms a one-click picker; the click builds a stable CSS
// selector and sends PICK_RESULT to the background (saved to chrome.storage.local).
(() => {
  'use strict';
  if (window.__nokeyAssistContentLoaded) return;
  window.__nokeyAssistContentLoaded = true;
  try { document.documentElement.dataset.nokeyAssist = 'ready'; } catch (e) {}

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const debugRing = [];
  function dbg(ev) {
    try {
      debugRing.push({ t: Date.now(), ...ev });
      if (debugRing.length > 40) debugRing.shift();
      window.__nokeyAssistDebug = debugRing;
    } catch (e) {}
  }
  let jobChain = Promise.resolve();
  let picker = null;
  let cancelFlag = false;
  let cancelNo = 0; // set by CANCEL_JOB (Auto-Pilot Emergency Stop)
  // jobId → in-page job state kept after a timeout, so a retry only RE-READS the reply (never re-submits)
  const pendingJobs = new Map();

  function notifyBackground(payload) {
    try {
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        const ret = chrome.runtime.sendMessage({ source: 'nokey-assist', ...payload });
        if (ret && typeof ret.catch === 'function') ret.catch(() => {});
      }
    } catch (e) {}
  }

  // ------------------------------------------------------------------ dom utils
  function isVisible(el) {
    if (!el || !el.isConnected || el.hidden) return false;
    const rects = el.getClientRects();
    if (!rects || rects.length === 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  }
  function qsaSafe(sel) {
    try { return Array.from(document.querySelectorAll(sel)); } catch (e) { return []; }
  }
  function pickFirstWith(selectors, opts) {
    const visibleOnly = !opts || opts.visibleOnly !== false;
    for (const sel of selectors || []) {
      const nodes = qsaSafe(sel);
      for (const n of nodes) if (!visibleOnly || isVisible(n)) return { el: n, sel };
    }
    return { el: null, sel: null };
  }
  function pickFirst(selectors, opts) { return pickFirstWith(selectors, opts).el; }
  function elText(el) {
    if (!el) return '';
    const t = el.innerText != null ? el.innerText : el.textContent;
    return String(t || '').trim();
  }
  function isDisabled(el) {
    return !!el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hasAttribute('disabled');
  }
  function compilePatterns(list) {
    const out = [];
    for (const p of list || []) {
      try { out.push(new RegExp(p, 'i')); } catch (e) {}
    }
    return out;
  }
  function lineAt(text, idx) {
    const a = text.lastIndexOf('\n', idx) + 1;
    let b = text.indexOf('\n', idx);
    if (b < 0) b = text.length;
    return text.slice(a, b).trim().slice(0, 240);
  }
  function firstMatchLine(text, regexes) {
    const t = String(text || '');
    for (const re of regexes) {
      const m = t.match(re);
      if (m) return lineAt(t, m.index);
    }
    return '';
  }
  // A usage-limit notice is the page telling the reader the quota is spent. A normal reply that
  // only talks about limits ("Return 429 too many requests and a Retry-After header.", "429 에러는…") is
  // not one: the notice must be short, start as a notice to the reader, say only the retry/reset
  // part after it, and carry no explanation or instruction wording. The server applies the same
  // rule to /answer text (src/shared/uac.ts detectLimit).
  const LIMIT_NOTICE_START = [
    /^(?:(?:oops|sorry|whoops|error|warning|notice|alert)[\s,!.:-]*)?you(?:'ve| have|'re| are)?\s+(?:(?:now|just)\s+)?(?:reached|hit|exceeded|used up|run out of|ran out of|out of)\b/i,
    /^(?:your|the)\s+(?:[\w-]+\s+){0,4}(?:limit|quota|allowance)\s+(?:has been\s+|will\s+|is\s+)?(?:reached|exceeded|hit|resets?|reset|is up|up|used up|exhausted|expired)\b/i,
    /^(?:[\w-]+\s+){0,3}limit\s+(?:reached|exceeded|hit|resets?|will reset|is reached|is up)\b/i,
    /^(?:[\w-]+\s+){0,3}quota\s+(?:exceeded|reached|exhausted|used up)\b/i,
    /^too many requests\b/i,
    /^insufficient[_\s]?quota\b/i,
    /^rate\s?limit(?:ed| exceeded)\b/i,
    /^(?:(?:죄송합니다|죄송하지만|안내|알림)[\s,.!:-]*)?(?:현재\s+)?(?:오늘의\s+|이번\s+(?:주|달|일)\s+|무료\s+)?(?:사용|메시지|요청|질문|크레딧)\s*한도(?:에|를|가|은|는)?\s*(?:도달|초과|소진|걸렸|모두|다\s*사용|다\s*썼)/,
    /^(?:한도에\s*(?:도달|걸렸)|한도를?\s*(?:초과|모두\s*사용|다\s*사용|소진)|한도가\s*(?:초과|소진))/,
    /^(?:오늘의\s+|무료\s+)?(?:메시지|질문|요청|크레딧)(?:를|을)?\s*(?:모두|다)\s*사용/,
  ];
  const LIMIT_NOTICE_NEXT_EN = /^(?:$|[\s]*[.!?,;:()—–·…-]|[\s]+(?:at|in|for|until|on|by|to|of|the|your|our|my|a|an|this|that|it|is|has|have|will|resets?|reset|please|try|wait|you|upgrade|again|after|and|or|now|free|today|tomorrow)\b)/i;
  const LIMIT_NOTICE_NEXT_KO = /^(?:$|[\s]*[.!?,;:()—–·…-]|[\s]*(?:했|하|됐|되었|입니다|습니다|어요|예요|이에요|다시|기다|후|뒤|까지|초기화|잠시|내일|모레|오늘|사용|썼|초과|도달|소진|걸렸))/;
  const LIMIT_NOTICE_PROSE = /\b(when|if|because|means|refers? to|for example|e\.g\.|such as|returns?|responds? with|header|status code|api|endpoint|example|explain)\b|(하면|한다면|할\s*때|했을\s*때|될\s*때|하는\s*때|경우|때문|이란|라는\s*뜻|예를\s*들면|반환|헤더|상태\s*코드|설명|예시|의미)/i;
  function isLimitNotice(text) {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    if (!t || t.length > 240) return false;
    if (LIMIT_NOTICE_PROSE.test(t)) return false;
    for (const re of LIMIT_NOTICE_START) {
      const m = t.match(re); if (!m) continue;
      const rest = t.slice(m[0].length);
      if (LIMIT_NOTICE_NEXT_EN.test(rest) || LIMIT_NOTICE_NEXT_KO.test(rest)) return true;
    }
    return false;
  }

  // Login-required signs: URL lands on a sign-in address, or the page (top text / open dialog)
  // shows a sign-in prompt while the composer is missing. Phrase-based and best-effort.
  function detectLogin(adapter) {
    const urlPats = compilePatterns(adapter && adapter.loginUrlPatterns);
    const href = String(location.href || '');
    const path = String(location.pathname || '') + String(location.search || '');
    for (const re of urlPats) {
      const m = (href + ' ' + path).match(re);
      if (m) return { kind: 'url', line: m[0].slice(0, 120) };
    }
    const txtPats = compilePatterns(adapter && adapter.loginTextPatterns);
    if (!txtPats.length) return null;
    let sample = '';
    try {
      const dialog = document.querySelector('[role="dialog"], dialog[open]');
      sample = ((dialog && isVisible(dialog) ? elText(dialog) : '') + '\n' + (document.body ? document.body.innerText.slice(0, 4000) : '')).slice(0, 5000);
    } catch (e) { sample = ''; }
    if (!sample) return null;
    for (const re of txtPats) {
      const m = sample.match(re);
      if (m) return { kind: 'text', line: lineAt(sample, m.index).slice(0, 120) };
    }
    return null;
  }

  function isUserishNode(n) {
    try {
      const cls = typeof n.className === 'string' ? n.className : '';
      const meta = [cls, n.getAttribute('data-role') || '', n.getAttribute('data-author') || '', n.getAttribute('data-message-author-role') || '', n.getAttribute('data-testid') || '', n.getAttribute('aria-label') || ''].join(' ');
      return /(^|[\s_-])(user|human|self|question|prompt|outgoing)([\s_-]|$)/i.test(meta);
    } catch (e) { return false; }
  }
  function validMessageNode(n, composer) {
    if (!isVisible(n)) return false;
    if (composer && (n === composer || n.contains(composer) || composer.contains(n))) return false;
    if (isUserishNode(n)) return false;
    return true;
  }
  // First selector in priority order that yields at least one valid message node.
  function chooseMessageSelector(selectors, composer) {
    for (const sel of selectors || []) {
      const nodes = qsaSafe(sel).filter((n) => validMessageNode(n, composer));
      if (nodes.length) return { sel, nodes };
    }
    return { sel: null, nodes: [] };
  }
  function messageNodesFor(sel, composer) {
    if (!sel) return [];
    return qsaSafe(sel).filter((n) => validMessageNode(n, composer));
  }

  // ------------------------------------------------------------------ stable CSS selector generation (picker + heuristic cache)
  function isStableId(id) {
    if (!id || id.length > 48) return false;
    if (/^[:\d]|^(r|radix|react|mui|ember|ext-gen|yui)/i.test(id)) return false;
    if (/[0-9a-f]{8,}/i.test(id)) return false;
    return /^[A-Za-z][\w-]*$/.test(id);
  }
  function stableClasses(el) {
    const out = [];
    try {
      for (const c of Array.from(el.classList || [])) {
        if (!c || c.length > 40 || c.length < 2) continue;
        if (/^(css|sc|jsx|svelte|emotion|styled|chakra|tw|bx|jss|makeStyles)[-_]/i.test(c)) continue;
        if (/[0-9a-f]{6,}/i.test(c)) continue;
        out.push(c);
      }
    } catch (e) {}
    return out;
  }
  function cssEsc(s) {
    try { return (window.CSS && typeof CSS.escape === 'function') ? CSS.escape(s) : String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&'); }
    catch (e) { return String(s); }
  }
  function attrSel(tag, attr, val) {
    if (val == null) return '';
    const v = String(val).trim();
    if (!v || v.length > 60 || /["\\\n\r]/.test(v)) return '';
    return tag + '[' + attr + '="' + v.replace(/"/g, '\\"') + '"]';
  }
  function qsaCount(sel) { return sel ? qsaSafe(sel).length : 0; }
  function selectorWorks(sel, el) {
    try { return !!sel && !!el && typeof el.matches === 'function' && el.matches(sel) && qsaCount(sel) > 0; }
    catch (e) { return false; }
  }
  const ATTR_CANDIDATES = ['data-testid', 'data-test', 'data-cy', 'data-qa', 'aria-label', 'name', 'placeholder', 'title'];

  // Unique selector for a single control (input box, send button).
  function uniqueSel(el) {
    if (!el || el.nodeType !== 1) return '';
    const tag = el.tagName.toLowerCase();
    const id = el.getAttribute('id');
    if (isStableId(id)) { const s = '#' + cssEsc(id); if (qsaCount(s) === 1 && selectorWorks(s, el)) return s; }
    for (const a of ATTR_CANDIDATES) {
      const s = attrSel(tag, a, el.getAttribute(a));
      if (s && selectorWorks(s, el) && qsaCount(s) === 1) return s;
    }
    const cls = stableClasses(el);
    if (cls.length) {
      const s = tag + '.' + cls.map(cssEsc).join('.');
      if (selectorWorks(s, el) && qsaCount(s) === 1) return s;
    }
    // walk up: tag + classes/attributes + nth-of-type until unique
    const parts = [];
    let cur = el;
    for (let depth = 0; depth < 6 && cur && cur.nodeType === 1 && cur !== document.documentElement; depth++) {
      const t = cur.tagName.toLowerCase();
      if (t === 'body') break;
      const cid = cur.getAttribute('id');
      if (depth > 0 && isStableId(cid)) {
        const sid = '#' + cssEsc(cid);
        if (qsaCount(sid) === 1) {
          parts.unshift(sid);
          const anchored = parts.join(' > ');
          if (selectorWorks(anchored, el) && qsaCount(anchored) === 1) return anchored;
          break;
        }
      }
      let seg = t;
      const c = stableClasses(cur).slice(0, 2);
      if (c.length) seg += '.' + c.map(cssEsc).join('.');
      else {
        for (const a of ['data-testid', 'aria-label', 'role', 'contenteditable', 'type', 'name']) {
          const v = cur.getAttribute(a);
          if (a === 'contenteditable' && v !== 'true') continue;
          const s2 = attrSel(t, a, v);
          if (s2 && qsaCount(s2) <= 80) { seg = s2; break; }
        }
      }
      const parent = cur.parentElement;
      if (parent) {
        const same = Array.from(parent.children).filter((x) => x.tagName === cur.tagName);
        if (same.length > 1) seg += ':nth-of-type(' + (same.indexOf(cur) + 1) + ')';
      }
      parts.unshift(seg);
      const cand = parts.join(' > ');
      if (selectorWorks(cand, el) && qsaCount(cand) === 1) return cand;
      cur = cur.parentElement;
    }
    const full = parts.join(' > ');
    return selectorWorks(full, el) ? full : '';
  }

  // Group selector for reply bubbles: must match every message block of the same kind.
  function groupSel(el) {
    if (!el || el.nodeType !== 1) return '';
    const tag = el.tagName.toLowerCase();
    for (const a of ['data-message-author-role', 'data-role', 'data-author', 'data-testid', 'data-type', 'aria-label', 'role']) {
      const v = el.getAttribute(a);
      if (!v) continue;
      const s = attrSel(tag, a, v);
      if (s && selectorWorks(s, el)) {
        const n = qsaCount(s);
        if (n >= 1 && n <= 200) return s;
      }
    }
    const cls = stableClasses(el);
    if (cls.length) {
      for (let n = cls.length; n >= 1; n--) {
        const s = tag + '.' + cls.slice(0, n).map(cssEsc).join('.');
        if (selectorWorks(s, el)) {
          const c = qsaCount(s);
          if (c >= 1 && c <= 200) return s;
        }
      }
    }
    // relative to the nearest stable ancestor (no positional nth-of-type)
    let anc = el.parentElement;
    for (let depth = 0; anc && depth < 5; depth++) {
      const a = uniqueSel(anc);
      if (a && qsaCount(a) <= 20) {
        const s = a + ' > ' + tag;
        if (selectorWorks(s, el) && qsaCount(s) <= 200) return s;
      }
      anc = anc.parentElement;
    }
    if (selectorWorks(tag, el) && qsaCount(tag) <= 120) return tag;
    return uniqueSel(el);
  }
  function generateSelector(el, role) {
    return role === 'assistantMessage' ? groupSel(el) : uniqueSel(el);
  }
  function sameClassSig(a, b) {
    const ca = stableClasses(a), cb = stableClasses(b);
    if (!ca.length || !cb.length) return false;
    return ca.some((x) => cb.includes(x));
  }

  // ------------------------------------------------------------------ element picker
  const ROLE_LABELS = { composer: 'message input box', send: 'send button', assistantMessage: 'reply bubble' };
  const ROLE_SHORT = { composer: 'input', send: 'send', assistantMessage: 'reply' };

  function pickTargetForRole(target, role) {
    let el = target && target.nodeType === 1 ? target : ((target && target.parentElement) || null);
    if (!el) return null;
    if (role === 'composer') {
      const c = el.closest('[contenteditable="true"], textarea, input[type="text"], input:not([type]), [role="textbox"]');
      return c || el;
    }
    if (role === 'send') {
      const b = el.closest('button, [role="button"], input[type="submit"], a');
      return b || el;
    }
    // assistantMessage: climb out of inner wrappers until the parent holds repeated blocks
    let cur = el;
    for (let i = 0; i < 8 && cur.parentElement; i++) {
      const p = cur.parentElement;
      const pTag = p.tagName;
      if (pTag === 'BODY' || pTag === 'MAIN' || pTag === 'HTML') break;
      const sameTag = Array.from(p.children).filter((c) => c.tagName === cur.tagName);
      if (sameTag.length >= 2) {
        const shares = sameTag.some((c) => c !== cur && sameClassSig(c, cur));
        if (shares || sameTag.length >= 3 || !stableClasses(cur).length) break;
      }
      if (p.children.length > 8) break;
      cur = p;
    }
    return cur;
  }

  function pageToast(text) {
    try {
      const t = document.createElement('div');
      t.setAttribute('data-nokey-pick', 'toast');
      t.textContent = text;
      Object.assign(t.style, {
        position: 'fixed', bottom: '18px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483647',
        background: '#111', color: '#fff', font: '600 12px/1.4 system-ui,sans-serif', padding: '7px 14px',
        borderRadius: '8px', pointerEvents: 'none', boxShadow: '0 2px 10px rgba(0,0,0,.35)', maxWidth: '92vw',
        whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
      });
      document.documentElement.appendChild(t);
      setTimeout(() => { try { t.remove(); } catch (e) {} }, 2800);
    } catch (e) {}
  }

  function cancelPicker(silent) {
    if (!picker) return;
    try {
      window.removeEventListener('mousemove', picker.move, true);
      window.removeEventListener('click', picker.click, true);
      window.removeEventListener('keydown', picker.key, true);
      picker.banner.remove();
      picker.box.remove();
    } catch (e) {}
    picker = null;
    if (!silent) notifyBackground({ type: 'PICK_CANCELLED' });
  }

  function startPicker(role) {
    cancelPicker(true);
    if (!ROLE_LABELS[role]) return { ok: false, error: 'unknown_role' };
    const banner = document.createElement('div');
    banner.setAttribute('data-nokey-pick', 'banner');
    banner.textContent = 'NOKEY Assist — click the ' + ROLE_LABELS[role] + ' on this page · Esc to cancel';
    Object.assign(banner.style, {
      position: 'fixed', top: '10px', left: '50%', transform: 'translateX(-50%)', zIndex: '2147483647',
      background: '#111', color: '#fff', font: '600 12px/1.4 system-ui,sans-serif', padding: '6px 12px',
      borderRadius: '999px', pointerEvents: 'none', boxShadow: '0 2px 10px rgba(0,0,0,.35)',
      maxWidth: '90vw', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis',
    });
    const box = document.createElement('div');
    box.setAttribute('data-nokey-pick', 'box');
    Object.assign(box.style, {
      position: 'fixed', zIndex: '2147483646', pointerEvents: 'none', border: '2px solid #2b55d4',
      background: 'rgba(43,85,212,.12)', borderRadius: '6px', display: 'none', boxSizing: 'border-box',
    });
    document.documentElement.appendChild(banner);
    document.documentElement.appendChild(box);

    const move = (e) => {
      const t = pickTargetForRole(e.target, role);
      if (!t || t === banner || t === box) { box.style.display = 'none'; return; }
      const r = t.getBoundingClientRect();
      Object.assign(box.style, { display: 'block', left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    };
    const click = (e) => {
      if (e.target === banner || e.target === box) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
      const el = pickTargetForRole(e.target, role);
      let selector = '', count = 0;
      if (el) { selector = generateSelector(el, role); count = selector ? qsaCount(selector) : 0; }
      const payload = {
        type: 'PICK_RESULT', role, ok: !!selector, selector, count,
        origin: location.origin, url: location.href, tag: el ? el.tagName.toLowerCase() : '',
      };
      cancelPicker(true);
      pageToast(selector
        ? ('NOKEY Assist: picked ' + ROLE_LABELS[role] + ' → ' + selector + ' (' + count + ' match' + (count === 1 ? '' : 'es') + ')')
        : 'NOKEY Assist: could not build a selector for that element');
      notifyBackground(payload);
    };
    const key = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancelPicker(false);
        pageToast('NOKEY Assist: picker cancelled');
      }
    };
    window.addEventListener('mousemove', move, true);
    window.addEventListener('click', click, true);
    window.addEventListener('keydown', key, true);
    picker = { role, banner, box, move, click, key };
    return { ok: true, armed: true, role };
  }

  // ------------------------------------------------------------------ text injection
  function insertText(composer, text) {
    try { composer.focus(); } catch (e) {}
    const tag = (composer.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input') {
      const proto = tag === 'textarea' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      try { if (desc && desc.set) desc.set.call(composer, text); else composer.value = text; }
      catch (e) { composer.value = text; }
      composer.dispatchEvent(new Event('input', { bubbles: true }));
      return;
    }
    // contenteditable (ProseMirror / Quill / plain)
    try {
      const sel = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(composer);
      sel.removeAllRanges();
      sel.addRange(range);
    } catch (e) {}
    let inserted = false;
    try { inserted = document.execCommand('insertText', false, text); } catch (e) { inserted = false; }
    if (!inserted || !elText(composer)) {
      composer.textContent = text;
      try { composer.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: text })); }
      catch (e) { composer.dispatchEvent(new Event('input', { bubbles: true })); }
    }
  }
  function composerHasText(composer) {
    if (!composer) return false;
    if ('value' in composer && (composer.tagName === 'TEXTAREA' || composer.tagName === 'INPUT')) return String(composer.value || '').length > 0;
    return elText(composer).length > 0;
  }
  function pressEnter(composer) {
    try { composer.focus(); } catch (e) {}
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true, composed: true };
    composer.dispatchEvent(new KeyboardEvent('keydown', opts));
    composer.dispatchEvent(new KeyboardEvent('keypress', opts));
    composer.dispatchEvent(new KeyboardEvent('keyup', opts));
  }
  // Heuristic send button (last resort for any adapter whose send selectors failed).
  function heuristicSendButton(composer, adapter) {
    let scope = null;
    try { scope = composer.closest('form') || composer.closest('main') || document.body; } catch (e) { scope = document.body; }
    if (!scope) scope = document.body;
    const btns = Array.from(scope.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(isVisible);
    const re = /(send|submit|ask|\uC804\uC1A1|\uBCF4\uB0B4|\uC9C8\uBB38)/i;
    for (const b of btns) {
      const t = (b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.getAttribute('data-testid') || '') + ' ' + (b.value || '') + ' ' + (b.textContent || '');
      if (re.test(t) && !isDisabled(b)) return b;
    }
    const enabled = btns.filter((b) => !isDisabled(b));
    if (!enabled.length) return null;
    return adapter && adapter.generic ? enabled[enabled.length - 1] : null;
  }
  // Generic composer heuristic: the largest visible editable element on the page.
  function heuristicComposer() {
    const nodes = qsaSafe('[contenteditable="true"], textarea, [role="textbox"]').filter((n) => {
      if (!isVisible(n) || isDisabled(n)) return false;
      const tag = (n.tagName || '').toLowerCase();
      if (tag === 'textarea' || tag === 'input') return !n.readOnly;
      return n.isContentEditable || n.getAttribute('contenteditable') === 'true';
    });
    if (!nodes.length) return null;
    let best = null, bestArea = -1;
    for (const n of nodes) {
      let area = 0;
      try { const r = n.getBoundingClientRect(); area = Math.max(0, r.width) * Math.max(0, r.height); } catch (e) {}
      if (area > bestArea) { best = n; bestArea = area; }
    }
    return best || nodes[0];
  }

  async function submitComposer(composer, ctx, forceEnter) {
    const { sel, adapter, healedSel, fallbackSel, heal, healSel } = ctx;
    const tryBtn = (list, kind) => {
      if (!Array.isArray(list) || !list.length) return null;
      const r = pickFirstWith(list, { visibleOnly: true });
      if (r.el) { heal.send = kind; healSel.send = r.sel; return r.el; }
      return null;
    };
    let btn = null;
    if (!forceEnter) {
      btn = tryBtn(sel.send, 'adapter');
      if (!btn) btn = tryBtn(healedSel.send, 'healed');
      if (!btn) btn = tryBtn(fallbackSel.send, 'fallback');
      if (!btn) {
        const h = heuristicSendButton(composer, adapter);
        if (h) { btn = h; heal.send = 'heuristic'; healSel.send = generateSelector(h, 'send'); }
      }
      if (!btn) heal.send = heal.send || 'adapter';
      if (btn) {
        for (let i = 0; i < 12; i++) {
          if (!isDisabled(btn)) { try { btn.click(); } catch (e) {} return 'button'; }
          await sleep(150);
        }
      }
    }
    pressEnter(composer);
    return 'enter';
  }

  // ------------------------------------------------------------------ main job
  async function runJob(job) {
    cancelFlag = !!job && job.cancelNo !== undefined && job.cancelNo !== cancelNo; // stopped while it was still waiting in line
    if (cancelFlag) return { ok: false, error: 'cancelled', elapsedMs: 0 };
    if (job && job.resume) return await resumeJob(job);
    const t0 = Date.now();
    const adapter = (job && job.adapter) || {};
    const sel = adapter.selectors || {};
    const healedSel = adapter.healedSelectors || {};
    const fallbackSel = adapter.fallbackSelectors || {};
    const comp = adapter.completion || {};
    const stabilizeMs = Number(comp.stabilizeMs) > 0 ? Number(comp.stabilizeMs) : 2500;
    const timeoutMs = Number(comp.timeoutMs) > 0 ? Number(comp.timeoutMs) : (Number(job && job.timeoutMs) || 180000);
    const pollMs = Number(comp.pollMs) > 0 ? Number(comp.pollMs) : 280;
    const shortLimitMax = Number(comp.shortLimitMaxChars) > 0 ? Number(comp.shortLimitMaxChars) : 600;
    const limitStableMs = Number(comp.limitStableMs) > 0 ? Number(comp.limitStableMs) : 600;
    const limitRe = compilePatterns(adapter.limitPatterns);
    const bannerRe = compilePatterns((adapter.bannerPatterns && adapter.bannerPatterns.length) ? adapter.bannerPatterns : adapter.limitPatterns);
    const deadline = t0 + timeoutMs;
    const generic = !!adapter.generic;

    // self-heal bookkeeping: probe[key] = 'adapter' | 'healed' | 'fallback' | 'heuristic'
    const heal = { composer: null, send: null, assistantMessage: null };
    const healSel = {};
    const stopSels = [...(sel.stop || []), ...(Array.isArray(fallbackSel.stop) ? fallbackSel.stop : [])];
    const limitBannerSels = [...(sel.limitBanner || []), ...(Array.isArray(fallbackSel.limitBanner) ? fallbackSel.limitBanner : [])];
    const hadHealed = !!(healedSel && ((healedSel.composer && healedSel.composer.length) || (healedSel.send && healedSel.send.length) || (healedSel.assistantMessage && healedSel.assistantMessage.length)));
    function done(res) {
      const anyNon = ['composer', 'send', 'assistantMessage'].some((k) => heal[k] && heal[k] !== 'adapter');
      if (anyNon || hadHealed) {
        notifyBackground({
          type: 'SELF_HEAL', ok: !!(res && res.ok),
          adapterKey: adapter.healKey || adapter.adapterId || '', adapterId: adapter.adapterId || '',
          origin: location.origin, href: location.href, probe: { ...heal }, selectors: { ...healSel },
        });
      }
      return res;
    }

    // 1) composer: adapter selectors -> healed cache -> generic fallback -> largest visible editable
    const tryComposer = () => {
      let r = pickFirstWith(sel.composer, { visibleOnly: true });
      if (r.el) { heal.composer = 'adapter'; return r.el; }
      r = pickFirstWith(healedSel.composer, { visibleOnly: true });
      if (r.el) { heal.composer = 'healed'; healSel.composer = r.sel; return r.el; }
      r = pickFirstWith(fallbackSel.composer, { visibleOnly: true });
      if (r.el) { heal.composer = 'fallback'; healSel.composer = r.sel; return r.el; }
      const h = heuristicComposer();
      if (h) { heal.composer = 'heuristic'; healSel.composer = generateSelector(h, 'composer'); return h; }
      return null;
    };
    let composer = tryComposer();
    if (!composer) {
      dbg({ event: 'composer_wait' });
      const until = Date.now() + Math.min(10000, Math.max(2000, timeoutMs));
      while (!composer && Date.now() < until) { if (cancelFlag) return done({ ok: false, error: 'cancelled', elapsedMs: Date.now() - t0 }); await sleep(300); composer = tryComposer(); }
    }
    if (!composer) {
      const loginHit = detectLogin(adapter);
      if (loginHit) return done({ ok: false, error: 'login_required', loginText: loginHit.line || '', loginMatch: loginHit.kind, elapsedMs: Date.now() - t0 });
      return done({ ok: false, error: 'composer_not_found', elapsedMs: Date.now() - t0 });
    }
    dbg({ event: 'composer', probe: heal.composer, sel: healSel.composer || null });

    // 2) if the AI is already generating, wait for it to finish first
    {
      const until = Date.now() + 15000;
      while (pickFirst(stopSels, { visibleOnly: true }) && Date.now() < until) { if (cancelFlag) return done({ ok: false, error: 'cancelled', elapsedMs: Date.now() - t0 }); await sleep(400); }
    }

    // 3) baseline snapshot — existing assistant messages before sending
    const chooseAnyMessage = () => {
      let st = chooseMessageSelector(sel.assistantMessage, composer);
      if (st.sel) return { ...st, kind: 'adapter' };
      st = chooseMessageSelector(healedSel.assistantMessage, composer);
      if (st.sel) return { ...st, kind: 'healed' };
      st = chooseMessageSelector(fallbackSel.assistantMessage, composer);
      if (st.sel) return { ...st, kind: 'fallback' };
      return { sel: null, nodes: [], kind: null };
    };
    let chosen = chooseAnyMessage();
    let msgSel = chosen.sel;
    let baselineCount = chosen.nodes.length;
    if (chosen.kind) {
      heal.assistantMessage = chosen.kind;
      if (chosen.kind !== 'adapter') healSel.assistantMessage = chosen.sel;
    }
    const baselineMsgs = chosen.nodes.slice(0, 300);
    const baselineTexts = new Set(baselineMsgs.map((n) => elText(n).replace(/\s+/g, ' ').trim().slice(0, 160)));

    // 4) insert prompt (and re-try once if the editor state did not take it)
    if (cancelFlag) return done({ ok: false, error: 'cancelled', elapsedMs: Date.now() - t0 });
    const prompt = String((job && job.prompt) || '');
    insertText(composer, prompt);
    await sleep(120);
    if (!composerHasText(composer)) {
      insertText(composer, prompt);
      await sleep(150);
    }

    // 5) submit
    if (cancelFlag) return done({ ok: false, error: 'cancelled', elapsedMs: Date.now() - t0 });
    const ctx = { sel, adapter, healedSel, fallbackSel, heal, healSel };
    const fromPath = location.pathname;
    let submitMode = await submitComposer(composer, ctx, false);
    dbg({ event: 'submitted', submitMode, baselineCount, probe: { ...heal } });
    const submittedAt = Date.now();

    // The prompt is now on the site. The background worker gets JOB_SUBMITTED right away and persists
    // the submit lock (entry.submitted): from here a timeout only RE-READS the reply on this page
    // (resume) — this job never inserts or submits the prompt a second time.
    const normPrompt = prompt.replace(/\s+/g, ' ').trim();
    const st = {
      jobId: String((job && job.jobId) || ''), prompt, normPrompt,
      adapter, adapterKey: adapter.healKey || adapter.adapterId || '', adapterId: adapter.adapterId || '',
      sel, healedSel, fallbackSel, heal, healSel, hadHealed, composer, chosen, msgSel, baselineCount, baselineTexts, baselineEls: new WeakSet(baselineMsgs), fromPath, convPath: '',
      stabilizeMs, timeoutMs, pollMs, shortLimitMax, limitStableMs, limitRe, bannerRe, stopSels, limitBannerSels,
      submitMode, sentAt: submittedAt, lastText: '', stableSince: 0, sawStop: false, triedFallback: false, triedReselect: false,
      submittedAt, t0,
    };
    pendingJobs.set(st.jobId, st);
    notifyBackground({ type: 'JOB_SUBMITTED', taskId: st.jobId, at: submittedAt, submitMode });
    return await waitForReply(st, deadline);
  }

  // Wait for the answer to a prompt that is ALREADY on the page. Used by the first run and by a
  // read-only resume after a timeout. This function never inserts text and never submits.
  async function waitForReply(st, deadline) {
    const { adapter, sel, healedSel, fallbackSel, heal, healSel, composer, stopSels, limitBannerSels } = st;
    function done(res) {
      const anyNon = ['composer', 'send', 'assistantMessage'].some((k) => heal[k] && heal[k] !== 'adapter');
      if (anyNon || st.hadHealed) {
        notifyBackground({
          type: 'SELF_HEAL', ok: !!(res && res.ok),
          adapterKey: st.adapterKey, adapterId: st.adapterId,
          origin: location.origin, href: location.href, probe: { ...heal }, selectors: { ...healSel },
        });
      }
      return res;
    }
    const ctx = { sel, adapter, healedSel, fallbackSel, heal, healSel };
    const chooseAnyMessage = () => {
      let r = chooseMessageSelector(sel.assistantMessage, composer);
      if (r.sel) return { ...r, kind: 'adapter' };
      r = chooseMessageSelector(healedSel.assistantMessage, composer);
      if (r.sel) return { ...r, kind: 'healed' };
      r = chooseMessageSelector(fallbackSel.assistantMessage, composer);
      if (r.sel) return { ...r, kind: 'fallback' };
      return { sel: null, nodes: [], kind: null };
    };

    while (Date.now() < deadline) {
      if (cancelFlag) return done({ ok: false, error: 'cancelled', partialText: st.lastText.slice(0, 400), elapsedMs: Date.now() - st.t0 });
      // The first address change after sending is the site opening the new conversation. Any later one means
      // the person moved to another conversation, whose text must not be taken as this task's reply.
      const here = location.pathname;
      if (here !== st.fromPath && (!st.convPath || (!st.lastText && Date.now() - st.submittedAt < 10000))) st.convPath = here;
      if (here !== (st.convPath || st.fromPath)) return done({ ok: false, error: 'resume_unavailable', moved: true, elapsedMs: Date.now() - st.t0 });
      // a) visible limit banner
      for (const s of limitBannerSels) {
        for (const b of qsaSafe(s)) {
          if (!isVisible(b)) continue;
          const line = firstMatchLine(elText(b), st.bannerRe);
          if (line) return done({ ok: false, limited: true, limitSource: 'banner', limitText: line, elapsedMs: Date.now() - st.t0 });
        }
      }

      // b) new assistant messages since baseline
      if (!st.msgSel) {
        const c = chooseAnyMessage();
        if (c.sel) {
          st.msgSel = c.sel; st.baselineCount = 0;
          if (st.chosen.kind === null) { heal.assistantMessage = c.kind; if (c.kind !== 'adapter') healSel.assistantMessage = c.sel; }
          st.chosen = c;
        }
      }
      let nodes = messageNodesFor(st.msgSel, composer);
      // site re-rendered mid-stream: the chosen selector now matches nothing -> try the fallback chain
      if (st.msgSel && nodes.length === 0 && st.baselineCount > 0 && !st.triedReselect) {
        st.triedReselect = true;
        const alt = chooseAnyMessage();
        if (alt.sel && alt.sel !== st.msgSel) {
          const before = alt.nodes.filter((n) => st.baselineTexts.has(elText(n).replace(/\s+/g, ' ').trim().slice(0, 160))).length;
          st.msgSel = alt.sel;
          st.baselineCount = Math.min(before, alt.nodes.length);
          heal.assistantMessage = alt.kind;
          if (alt.kind !== 'adapter') healSel.assistantMessage = alt.sel;
          nodes = alt.nodes;
          dbg({ event: 'reselect', kind: alt.kind, baselineCount: st.baselineCount });
        }
      }
      // Compare elements, not positions: sites that drop old messages from the page shift every index.
      let newNodes = nodes.filter((n, i) => !st.baselineEls.has(n) && !(i < st.baselineCount && st.baselineTexts.has(elText(n).replace(/\s+/g, ' ').trim().slice(0, 160))));
      // heuristic sites often echo the prompt in its own bubble — drop that echo
      newNodes = newNodes.filter((n) => {
        const t = elText(n).replace(/\s+/g, ' ').trim();
        if (!t) return false;
        if (st.normPrompt && (t === st.normPrompt || (t.length >= 20 && st.normPrompt.startsWith(t) && t.length > st.normPrompt.length * 0.5))) return false;
        return true;
      });
      const text = newNodes.map(elText).filter(Boolean).join('\n\n').trim();
      const stopVisible = !!pickFirst(stopSels, { visibleOnly: true });
      if (stopVisible) st.sawStop = true;

      // c) nothing started AND the composer still holds the text -> only then press Enter again.
      //    An emptied composer means the site accepted the send; pressing Enter again could send twice.
      if (!text && !st.triedFallback && Date.now() - st.sentAt > 2500) {
        st.triedFallback = true;
        if (composerHasText(composer)) {
          st.submitMode = await submitComposer(composer, ctx, true);
          dbg({ event: 'submit_fallback', submitMode: st.submitMode });
          st.sentAt = Date.now();
        }
      }

      if (text) {
        if (text !== st.lastText) { st.lastText = text; st.stableSince = Date.now(); }
        const stableFor = Date.now() - st.stableSince;
        // A reply bubble counts as a usage limit only when the WHOLE reply is a limit notice
        // (short, notice-shaped, no explanation wording) and matches a limit pattern. A normal
        // answer that mentions limits or 429 stays an answer. A visible limit banner (a) is the
        // explicit DOM signal and is always taken as a limit.
        const replyFlat = text.replace(/\s+/g, ' ').trim();
        const shortLimit = replyFlat.length <= st.shortLimitMax && isLimitNotice(replyFlat) && !!firstMatchLine(replyFlat, st.limitRe);
        if (!stopVisible && shortLimit && stableFor >= st.limitStableMs) {
          return done({ ok: false, limited: true, limitSource: 'notice', limitText: replyFlat.slice(0, 240), elapsedMs: Date.now() - st.t0 });
        }
        if (!stopVisible && stableFor >= st.stabilizeMs) {
          return done({ ok: true, limited: false, text, sawStop: st.sawStop, submitMode: st.submitMode, elapsedMs: Date.now() - st.t0, healed: heal });
        }
      } else {
        st.lastText = '';
        st.stableSince = 0;
      }
      await sleep(st.pollMs);
    }
    if (!st.sawStop && !st.lastText) {
      const loginHit = detectLogin(adapter);
      if (loginHit) return done({ ok: false, error: 'login_required', loginText: loginHit.line || '', loginMatch: loginHit.kind, elapsedMs: Date.now() - st.t0 });
    }
    return done({ ok: false, error: 'timeout', submitted: true, partialText: st.lastText.slice(0, 400), sawStop: st.sawStop, elapsedMs: Date.now() - st.t0 });
  }

  // Read-only resume after a timeout: keep waiting for the reply to the prompt submitted in the
  // earlier run. Never inserts or submits anything. If this page no longer has the job state
  // (tab reloaded, navigated, …) it answers resume_unavailable and the worker hands it to a person.
  async function resumeJob(job) {
    const id = String((job && job.jobId) || '');
    const t0 = Date.now();
    const st = pendingJobs.get(id);
    if (!st) return { ok: false, error: 'resume_unavailable', resume: true, jobId: id, elapsedMs: 0 };
    const comp = (job && job.adapter && job.adapter.completion) || {};
    const timeoutMs = Number(comp.timeoutMs) > 0 ? Number(comp.timeoutMs) : (Number(st.timeoutMs) > 0 ? st.timeoutMs : 180000);
    st.t0 = t0;
    dbg({ event: 'resume', jobId: id });
    const res = await waitForReply(st, t0 + timeoutMs);
    if (res && (res.ok || res.limited)) pendingJobs.delete(id);
    return { ...res, resume: true };
  }

  // ------------------------------------------------------------------ messaging
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.source !== 'nokey-assist') return;
    if (msg.type === 'PING') {
      sendResponse({ ok: true, href: location.href, title: document.title });
      return;
    }
    if (msg.type === 'START_PICK') {
      sendResponse(startPicker(msg.role));
      return;
    }
    if (msg.type === 'CANCEL_PICK') {
      cancelPicker(true);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'CANCEL_JOB') {
      cancelNo++; cancelFlag = true;
      sendResponse({ ok: true, cancelling: true });
      return;
    }
    if (msg.type === 'GET_PICK_STATE') {
      sendResponse({ ok: true, picking: picker ? picker.role : null });
      return;
    }
    if (msg.type === 'RUN_JOB') {
      const job = { ...(msg.job || {}), cancelNo };
      jobChain = jobChain
        .then(() => runJob(job))
        .catch((e) => ({ ok: false, error: 'script_error: ' + ((e && e.message) || String(e)) }));
      jobChain.then((res) => sendResponse(res));
      return true;
    }
  });
})();
