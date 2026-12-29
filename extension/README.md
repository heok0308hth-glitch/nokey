# NOKEY Assist (Chrome MV3 extension)

Two modes in one extension:

1. **Manual helper (original NOKEY 2.0 flow)** — the popup lists manual tasks from your NOKEY rooms.
   - **이 탭 입력창에 넣기 / Put into this tab** — reads the task prompt (`GET /v1/rooms/:id/tasks/:tid/carry`), pastes it into the AI tab you are looking at, and marks the task delivered (`POST .../carry`). You press send.
   - **선택한 글을 답으로 / Use selected text as reply** — takes the text you selected in the tab and posts it (`POST .../answer`).
2. **AI 사이트 자동 조종 (Auto-Pilot)** — while switched ON, the background service worker polls the
   room with your normal NOKEY browser session, picks **queued tasks of manual assistants** that are bound
   to a site adapter, drives the signed-in AI tab (inject → send → wait for the stream → extract only the new
   reply), and posts it back with `POST /v1/rooms/:id/tasks/:tid/answer`. If the page shows a usage
   limit, that line is posted to `/answer` with `limit:true` so the NOKEY server itself marks the assistant
   limited and hands the task to the next AI. A usage limit is taken only from (a) a visible limit banner
   (`selectors.limitBanner`, the explicit DOM signal, `limitSource: 'banner'`) or (b) a reply bubble whose
   whole text is a short standalone limit notice (≤240 chars, starts as a notice to the reader, no
   explanation wording; `limitSource: 'notice'`). A normal reply that merely mentions limits or 429
   ("Return 429 too many requests and a Retry-After header.", "한도에 도달하면 …") stays an answer. A big red
   **■ 즉시 중지 / Emergency stop** button turns Auto-Pilot off,
   clears the schedule and cancels the in-flight tab job.

No API keys. No vendor names in `background.js`, `content.js`, `popup.js`, `popup.html`, `lib/` —
every site-specific selector, limit regex and login regex lives in `adapters/registry.json`.

## Install (unpacked)

1. Open `chrome://extensions`, turn on **Developer mode**.
2. **Load unpacked** → pick this `extension/` folder.
3. Pin **NOKEY Assist** → open it. The NOKEY address field is pre-filled with the live server
   (`https://nokey.sealnote.workers.dev`); press **Connect**. Chrome asks for access to that one
   address (stored as an optional host permission). To use another server, type its address in the
   same field first. If this browser already granted access to the live server, the popup connects
   to it straight away without showing the setup form.
4. (Manual) Open a NOKEY room in the same browser, then open the popup again — manual tasks appear under
   **Manual helper**.
5. (Auto-Pilot)
   - Expand **Site binding & permissions**.
   - Press **Allow site access / 사이트 권한 허용** next to each AI site you want to drive. Chrome shows its
     own permission bubble; nothing broad is requested at install time.
   - For each manual assistant in the room, pick the site (leave *Auto* to match by handle/name/provider
     aliases) and optionally a specific tab.
   - Open that AI site tab and make sure you are signed in.
   - Press **Turn Auto-Pilot on / 자동 조종 켜기**.

## Message protocol

| Direction | Message | Payload |
| --- | --- | --- |
| background → content | `{ source: 'nokey-assist', type: 'RUN_JOB', job }` | `{ jobId, adapterId, adapter, prompt }` — or `{ jobId, adapterId, adapter, resume: true }` to only READ the reply of an already-submitted job (no typing, no send) |
| content → background | `JOB_SUBMITTED` | `{ taskId, at, submitMode }` — sent right after the prompt is submitted; the worker persists the submit lock (`entry.submitted`) |
| content → background (response) | `{ ok, text }` or `{ ok:false, limited:true, limitSource:'banner'\|'notice', limitText }` or `{ ok:false, error }` | `error ∈ composer_not_found / login_required / timeout / cancelled / resume_unavailable / script_error` |
| background → content | `{ source: 'nokey-assist', type: 'CANCEL_JOB' }` | Emergency stop cancels the in-flight job |
| content → background | `SELF_HEAL`, `PICK_RESULT`, `PING`, `START_PICK`, `CANCEL_PICK`, `GET_PICK_STATE` | self-heal cache + optional element picker |
| popup → background | `GET_STATE`, `POLL_NOW`, `STOP`, `CLEAR_ALERTS`, `CLEAR_COOLDOWN`, `RETRY_FAILED` | returns `{ ok, state }` |

## Files

```
manifest.json            MV3, permissions: activeTab, scripting, storage, alarms
                         optional_host_permissions: https://*/*, http://localhost/*, http://127.0.0.1/*
                         (no host_permissions, no manifest content_scripts — content.js is injected on demand)
background.js            NOKEY v2 API client + Auto-Pilot loop (alarms + timer), tab lookup, job dispatch,
                         idempotency guard (autopilot.carried), backoff/cooldown, alerts, Emergency Stop
content.js               ported from work/duet-bridge-mv3/content.js: insert → send → wait for stream →
                         extract only new reply; limit banner/text detection; login-required detection;
                         self-heal fallback chain; element picker; CANCEL_JOB
lib/core.js              registry schema validation + usage-limit retry estimator
lib/autopilot.js         pure Auto-Pilot logic: adapter matching, adapterConfigFor, planQueue state machine
                         (claimed/dispatched/submitted/failed/backoff/resume/cooldown/cancelled/done), HTTP classifier, alerts/logs
adapters/registry.json   declarative site adapters (3 built-in sites + generic fallback) with selectors,
                         completion rules, limit patterns, login URL/text patterns
popup.html/.css/.js      bilingual (ko/en) popup: manual helper + Auto-Pilot card, queue, alerts, bindings,
                         site permissions, activity log, Emergency Stop
tests/                   unit tests, mock-DOM tests (Playwright), full MV3 E2E (Playwright), evidence/
```

## Storage keys (`chrome.storage.local`)

`origin`, `autopilot.enabled`, `autopilot.roomId`, `autopilot.bindings`, `autopilot.carried` (per-task
idempotency + attempts + backoff), `autopilot.cooldown` (`site:<adapter>` / `room:<roomId>`),
`autopilot.alerts`, `autopilot.logs`, `autopilot.healed`, `autopilot.overrides`, `nokey.state` (live state
for the popup). Logs are redacted: token-shaped strings (`nka_…`, `nki_…`, `dt_inv_…`, `rc_…`) become
`[redacted]` before they are stored.

## Tests

```bash
node --check background.js content.js popup.js lib/core.js lib/autopilot.js
node tests/test_units.mjs             # 99 checks: registry, estimator, adapter match, queue state machine + submit lock, HTTP, static safety
node tests/test_content_dom.mjs       # 26 checks: content.js in headless Chromium mock pages (send→stream→extract, limit, login, cancel, self-heal, timeout→resume, 429-mention answers are not limits)
node tests/test_autopilot_e2e.mjs     # 39 checks: real unpacked MV3 extension + mock NOKEY v2 server + mock AI tab (incl. timeout duplicate-send regression, limit:true flag)
```

Evidence JSON and popup screenshots are written to `tests/evidence/`.

## Honest limits

- **Real logged-in sites are not verified live.** The DOM adapters (selectors for the three bundled sites)
  were exercised only against mock pages with the same structure and against a mock NOKEY v2 server. A real
  site redesign may still need the self-heal fallback, the element picker, or an updated `registry.json`.
- **Login-required / usage-limit detection is phrase-based** (`loginUrlPatterns`, `loginTextPatterns`,
  `limitPatterns`, `bannerPatterns` in `registry.json`). New wording needs a registry update. A reply bubble
  is only treated as a limit when its whole text is a short standalone notice (the server applies the same
  rule in `src/shared/uac.ts`); a normal answer that mentions limits or 429 is posted as an answer.
- **Granting site access is a user click** in Chrome's own permission bubble; the extension can only request
  it and read the result.
- **Driving a site through its UI may conflict with that service's terms of use.** Use your own accounts.
- **Idempotency is per task id, with a submit lock.** Every task is claimed in `autopilot.carried` before
the tab is touched. As soon as the prompt is actually submitted, the content script sends `JOB_SUBMITTED`
and the worker stores `entry.submitted` — after that the prompt is **never typed or sent again**. A wait
timeout (or a worker crash) only re-READS the reply on the same page (`resume_ready` / `resume_wait`, up to
3 read-only resumes), and if the page state is gone the task becomes `needs_human` (the popup tells you to
copy the answer with **선택한 글을 답으로**). Only failures *before* submission (composer missing, carry
error, …) retry with backoff (30 s → 2 min → 10 min → 30 min, max 4 attempts). **Retry failed** on a
submitted entry re-arms read-only resumes, never a resend.
- **Only manual assistants** (`via: "manual"`) are driven; tasks of MCP/REST/runner/webhook assistants are
  left for their own connections. Auto-Pilot also never touches tasks that were delivered by hand.
- A site tab must be open (and the site accessible) for the bound adapter; otherwise the queue shows
  `사이트 탭 없음 / Site tab not open` or `사이트 권한 필요 / Site permission needed`.
