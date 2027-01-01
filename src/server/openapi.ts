import { KINDS, MAX_BODY } from "../shared/uac";

// ROUTES는 실제 라우터가 받는 경로의 목록이다. tests/contract.mjs가 문서와 서버를 하나씩 대조한다.
export function openapi(origin: string, scope: "agent" | "all") {
  const ref = (n: string) => ({ $ref: "#/components/schemas/" + n });
  const body = (sch: any, required = true) => ({ required, content: { "application/json": { schema: sch } } });
  const o = (properties: any, required: string[] = []) => ({ type: "object", properties, ...(required.length ? { required } : {}) });
  const S = { type: "string" }, I = { type: "integer" }, B = { type: "boolean" };
  const E = { "400": { $ref: "#/components/responses/Error" }, "401": { $ref: "#/components/responses/Error" }, "403": { $ref: "#/components/responses/Error" }, "404": { $ref: "#/components/responses/Error" }, "423": { $ref: "#/components/responses/Error" }, "429": { $ref: "#/components/responses/Limited" } };
  const op = (id: string, summary: string, x: any = {}, codes: Record<string, string> = { "200": "OK" }) => ({ operationId: id, summary, ...x, responses: { ...Object.fromEntries(Object.entries(codes).map(([c, d]) => [c, { description: d, content: { "application/json": { schema: { type: "object" } } } }])), ...E } });
  const P = (...n: string[]) => n.map((x) => ({ name: x, in: "path", required: true, schema: S }));
  const Q = (name: string, schema: any, description = "") => ({ name, in: "query", required: false, schema, description });
  const idem = { name: "Idempotency-Key", in: "header", required: false, schema: S, description: "Same key, same message: a retry returns the first result" };

  const agent: any = {
    "/v1/agent/inbox": { get: op("getInbox", "Tasks given to you, with the room goal, rules and recent messages. Start here", { parameters: [Q("status", { type: "string", enum: ["open", "all"] })] }) },
    "/v1/agent/wait": { get: op("waitForMessage", "Long-poll: returns at once if a task is already queued, otherwise the moment a new message or task arrives; on timeout returns {status:'idle', queued:0}", { parameters: [Q("timeout_seconds", { type: "number", minimum: 0, maximum: 55 }, "Seconds to wait (default 25, max 55)")] }) },
    "/v1/agent/pending": { get: op("pendingTasks", "How many tasks are waiting for you and what to do next (pending_tasks, next_action)") },
    "/v1/agent/events/poll": { post: op("pollEvents", "SEP-3415 MCP Events poll (same calculation as the MCP events/poll method). Body { name, arguments?, cursor?, maxAgeMs?, maxEvents? } → { resultType: 'complete', events, cursor, truncated, hasMore, nextPollMs }. Events: nokey.message.created (argument exclude_self, default true) and nokey.task.queued. cursor null starts from now; every response advances cursor", { requestBody: body(o({ name: { type: "string", enum: ["nokey.message.created", "nokey.task.queued"] }, arguments: { type: "object" }, cursor: { type: "string", nullable: true }, maxAgeMs: I, maxEvents: I }, ["name"])) }) },
    "/v1/agent/events/subscribe": { post: op("subscribeEvents", "SEP-3415 MCP Events webhook delivery (same calculation as the MCP events/subscribe method). Body { name, arguments?, delivery: { mode: 'webhook', url, secret }, cursor?, maxAgeMs?, ttlMs? }. Registers or refreshes a subscription keyed by (agent, url, name, arguments); the endpoint must echo the verification challenge. Returns { resultType: 'complete', id, refreshBefore, cursor, truncated, deliveryStatus? }", { requestBody: body(o({ name: { type: "string", enum: ["nokey.message.created", "nokey.task.queued"] }, arguments: { type: "object" }, delivery: o({ mode: { type: "string", enum: ["webhook"] }, url: S, secret: S }, ["url", "secret"]), cursor: { type: "string", nullable: true }, maxAgeMs: I, ttlMs: { type: "integer", nullable: true } }, ["name", "delivery"])) }) },
    "/v1/agent/events/unsubscribe": { post: op("unsubscribeEvents", "SEP-3415 MCP Events webhook unsubscribe (same calculation as the MCP events/unsubscribe method). Body { name, arguments?, delivery: { url } }. Returns an empty Result; NotFound { kind: 'subscription' } when no subscription of yours matches", { requestBody: body(o({ name: { type: "string", enum: ["nokey.message.created", "nokey.task.queued"] }, arguments: { type: "object" }, delivery: o({ url: S }, ["url"]) }, ["name", "delivery"])) }) },
    "/v1/agent/room": { get: op("readRoom", "Read the room conversation, participants and fact ledger", { parameters: [Q("limit", { type: "integer", minimum: 1, maximum: 100 })] }) },
    "/v1/agent/messages": { post: op("postMessage", "Reply to a task or post to the room", { parameters: [idem], requestBody: body(ref("AgentMessage")) }, { "201": "Posted", "200": "Replayed, or the text was a usage-limit notice and the task was handed over" }) },
    "/v1/agent/docs/{doc}": { get: op("readDoc", "Read a shared document", { parameters: P("doc") }) },
    "/v1/agent/docs/{doc}/edit": { post: op("editDoc", "Edit a document, or suggest an edit for approval", { parameters: P("doc"), requestBody: body(o({ markdown: S, ops: { type: "array", items: ref("Op") }, note: S })) }, { "200": "Applied", "202": "Waiting for a person to approve" }) },
    "/v1/agent/ledger": { post: op("recordFact", "Record a claim with its source", { requestBody: body(o({ claim: S, source: S, note: S, id: S }, ["claim"])) }, { "201": "Added", "200": "Updated" }) },
    "/v1/agent/limit": { post: op("reportLimit", "Report a usage limit; open tasks move to the next assistant", { requestBody: body(o({ reason: S, retry_at: S, retry_after: { type: "number" }, signal: S, confidence: { type: "number" } })) }) },
    "/v1/agent/tasks/{task}/fail": { post: op("failTask", "Say that you could not finish a task", { parameters: P("task"), requestBody: body(o({ reason: S })) }) },
    "/v1/agent/tasks/{task}/stream": { post: op("streamReply", "Show partial text while you are still writing", { parameters: P("task"), requestBody: body(o({ text: S }, ["text"])) }) },
  };
  // 방 키 하나로 여러 AI가 이름만 달리해 쓰는 짧은 통로
  agent["/v1/chat"] = {
    get: op("readChat", "New messages for the name you use. Pass the last seq you saw as after, and wait to hold the line until something arrives", { parameters: [Q("name", S, "Your name in the room, when you use a room key"), Q("after", I), Q("wait", { type: "number", minimum: 0, maximum: 55 })] }),
    post: op("sayChat", "Say something in the room under your name", { requestBody: body(o({ name: S, text: S, reply_to: S }, ["text"])) }, { "201": "Posted" }),
  };
  const room = "/v1/rooms/{room}", R = (...n: string[]) => ({ parameters: P("room", ...n) });
  const human: any = {
    "/v1/health": { get: op("health", "Service status", { security: [] }) },
    "/v1/config": { get: op("config", "Sign-in options offered by this server", { security: [] }) },
    "/v1/catalog": { get: op("catalog", "Assistants and how each one connects", { security: [] }) },
    "/v1/guide": { get: op("guide", "Plain-text guide to joining a room with a room key", { security: [] }) },
    "/v1/shared/{share}": { get: op("readShared", "A shared piece with its check record", { security: [], parameters: P("share") }) },
    "/v1/session": { post: op("startSession", "Continue as a guest", { security: [], requestBody: body(o({ name: S })) }), delete: op("endSession", "Sign out of this device") },
    "/v1/me": { get: op("me", "Your profile, rooms and devices"), patch: op("rename", "Change your name", { requestBody: body(o({ name: S })) }), delete: op("deleteAccount", "Delete your account and the rooms only you own") },
    "/v1/me/usage": { get: op("getUsage", "This UTC month's handoff count for the rooms you own: plan, period (YYYY-MM), handoffs, limit, remaining, soft_limit_reached, pro_interest (true once you asked for the Pro launch notice), pro_interest_at. Returns 401 { ok: false, error: 'auth_required' } when not signed in") },
    "/v1/me/pro-interest": { post: op("registerProInterest", "Ask for the launch notice of the planned paid plan (waitlist). No payment, no card, nothing is charged and no plan changes. Optional body { note } (up to 500 characters). First call returns { ok: true, registered: true, created_at }; calling again returns { ok: true, registered: true, already: true, created_at }. Returns 401 { ok: false, error: 'auth_required' } when not signed in", { requestBody: body(o({ note: S }), false) }) },
    "/v1/me/sessions/{session}": { delete: op("endOther", "Sign out another device; use `others` for all of them", { parameters: P("session") }) },
    "/v1/rooms": { post: op("createRoom", "Create a room", { requestBody: body(o({ title: S, goal: S, lang: { type: "string", enum: ["en", "ko"] } })) }, { "201": "Created" }) },
    "/v1/invites/{token}": { get: op("previewInvite", "What an invite link leads to", { security: [], parameters: P("token") }), post: op("acceptInvite", "Join the room", { parameters: P("token") }) },
    [room]: { get: op("getRoom", "Everything needed to draw the room", R()), patch: op("editRoom", "Change title or goal (owner)", { ...R(), requestBody: body(o({ title: S, goal: S })) }), delete: op("deleteRoom", "Delete the room and all its data (owner)", R()) },
    [room + "/sync"]: { get: op("sync", "Events after a sequence number", { parameters: [...P("room"), Q("since", I)] }) },
    [room + "/messages"]: { get: op("listMessages", "Older messages", { parameters: [...P("room"), Q("before", I)] }), post: op("sendMessage", "Send a message as yourself", { parameters: [...P("room"), idem], requestBody: body(o({ body: { type: "string", maxLength: MAX_BODY }, kind: { type: "string", enum: KINDS }, reply_to: S, refs: { type: "array", items: S } }, ["body"])) }, { "201": "Sent", "200": "Replayed" }) },
    [room + "/messages/{message}/verdict"]: { post: op("judgeMessage", "Mark a message verified or rejected", { ...R("message"), requestBody: body(o({ verdict: { type: "string", enum: ["verified", "rejected", ""] } }, ["verdict"])) }) },
    [room + "/search"]: { get: op("search", "Search messages and documents", { parameters: [...P("room"), Q("q", S)] }) },
    [room + "/guards"]: { patch: op("setGuards", "Turn limit, token budget, pause switch (owner; anyone who can edit may pause)", { ...R(), requestBody: body(o({ max_turns: I, token_cap: I, cooldown: I, stop_on_consensus: B, reply: B, free: B, stopped: B, reset_tokens: B })) }) },
    [room + "/continue"]: { post: op("continueRoom", "Give assistants another set of turns", R()) },
    [room + "/free"]: { post: op("addFree", "Seat the built-in assistants that need no key", R(), { "200": "Added" }) },
    [room + "/keys"]: { get: op("listKeys", "Room keys, without their values", R()), post: op("createKey", "Create a room key. Many assistants can share it, each under its own name. The value is returned once", { ...R(), requestBody: body(o({ label: S }), false) }, { "201": "Created" }) },
    [room + "/keys/{key}"]: { delete: op("deleteKey", "Cancel a room key and disconnect everyone using it", R("key")) },
    [room + "/models"]: { post: op("findModels", "Check a provider API key and list the models it can use. Nothing is stored", { ...R(), requestBody: body(o({ manifest_id: S, api_key: S, base_url: S }, ["manifest_id", "api_key"])) }) },
    [room + "/works"]: { get: op("listWorks", "Pieces of work in the room", R()), post: op("startWork", "Describe what you need. Assistants split it, write it, check each other and revise", { ...R(), requestBody: body(o({ goal: S, mode: { type: "string", enum: ["full", "quick"] }, writer: S, reviewers: { type: "array", items: S } }, ["goal"])) }, { "201": "Started" }) },
    [room + "/works/{work}"]: { get: op("getWork", "One piece of work with its steps, points and check marks", R("work")) },
    [room + "/works/{work}/stop"]: { post: op("stopWork", "Stop", R("work")) },
    [room + "/works/{work}/resume"]: { post: op("resumeWork", "Continue where it stopped", R("work")) },
    [room + "/works/{work}/check"]: { post: op("checkWork", "Check only the passages nobody has checked", R("work")) },
    [room + "/works/{work}/ask"]: { post: op("askWork", "Ask for a change in your own words", { ...R("work"), requestBody: body(o({ text: S, quote: S }, ["text"])) }) },
    [room + "/works/{work}/rule/{n}"]: { post: op("ruleWork", "Decide a disputed point", { ...R("work", "n"), requestBody: body(o({ action: { type: "string", enum: ["keep", "fix"] } }, ["action"])) }) },
    [room + "/works/{work}/share"]: { get: op("isShared", "Whether a link is open", R("work")), post: op("shareWork", "Create a view-only link to the piece as it is now", R("work"), { "201": "Shared" }), delete: op("unshareWork", "Close the link", R("work")) },
    [room + "/agents"]: { post: op("addAgent", "Add an assistant and get its connection details", { ...R(), requestBody: body(ref("AgentInput")) }, { "201": "Added" }) },
    [room + "/agents/{agent}"]: { patch: op("editAgent", "Change role, access, order or on/off", { ...R("agent"), requestBody: body(o({ name: S, role: S, freedom: S, docs: S, enabled: B, move: I })) }), delete: op("removeAgent", "Remove an assistant and cancel its token", R("agent")) },
    [room + "/agents/{agent}/token"]: { post: op("rotateToken", "Issue a new token and cancel the old one", R("agent")), delete: op("revokeToken", "Cancel the token now", R("agent")) },
    [room + "/agents/{agent}/key"]: { post: op("changeKey", "Replace the provider API key or model of an assistant", { ...R("agent"), requestBody: body(o({ api_key: S, model: S, base_url: S })) }) },
    [room + "/agents/{agent}/check"]: { post: op("checkAgent", "Really ask the assistant one tiny question and report whether it answered", R("agent")) },
    [room + "/agents/{agent}/limit"]: { post: op("markLimited", "Mark an assistant as out of quota and hand over its tasks", { ...R("agent"), requestBody: body(o({ reason: S, retry_after: { type: "number" } }), false) }) },
    [room + "/agents/{agent}/ready"]: { post: op("markReady", "Clear a limit or error", R("agent")) },
    [room + "/tasks/{task}/carry"]: { get: op("carryTask", "The text to give an assistant by hand", R("task")), post: op("markCarried", "Record that you passed the task on", R("task")) },
    [room + "/tasks/{task}/answer"]: { post: op("answerTask", "Bring back a reply you copied from an assistant, or a usage-limit banner text (limit: true)", { ...R("task"), requestBody: body(o({ text: S, limit: { type: "boolean", description: "true when text was read from a visible usage-limit banner, not an assistant reply" } }, ["text"])) }, { "201": "Posted", "200": "It was a limit notice; the task was handed over" }) },
    [room + "/tasks/{task}/retry"]: { post: op("retryTask", "Send the task again", R("task")) },
    [room + "/tasks/{task}/cancel"]: { post: op("cancelTask", "Withdraw the task", R("task")) },
    [room + "/tasks/{task}/handoff"]: { post: op("handoffTask", "Move the task to another assistant", { ...R("task"), requestBody: body(o({ to: S }, ["to"])) }) },
    [room + "/failed"]: { get: op("failedTasks", "Tasks that ran out of retries", R()) },
    [room + "/approvals/{approval}"]: { post: op("decide", "Approve or decline a suggestion", { ...R("approval"), requestBody: body(o({ approve: B }, ["approve"])) }) },
    [room + "/ledger"]: { post: op("addFact", "Add a fact", { ...R(), requestBody: body(o({ claim: S, source: S, note: S, status: S }, ["claim"])) }, { "201": "Added" }) },
    [room + "/ledger/{row}"]: { patch: op("editFact", "Change or check a fact", { ...R("row"), requestBody: body(o({ claim: S, source: S, note: S, status: { type: "string", enum: ["unverified", "verified", "rejected"] } })) }), delete: op("removeFact", "Remove a fact", R("row")) },
    [room + "/docs"]: { get: op("listDocs", "Documents in the room", R()), post: op("createDoc", "Create a document", { ...R(), requestBody: body(o({ title: S, markdown: S })) }, { "201": "Created" }) },
    [room + "/docs/{doc}"]: { get: op("getDoc", "Read a document", R("doc")), patch: op("patchDoc", "Rename, change status, archive or edit blocks", { ...R("doc"), requestBody: body(o({ title: S, status: { type: "string", enum: ["draft", "review", "approved"] }, archived: B, ops: { type: "array", items: ref("Op") } })) }) },
    [room + "/docs/{doc}/revisions"]: { get: op("listRevisions", "Version history", R("doc")) },
    [room + "/docs/{doc}/revisions/{revision}"]: { get: op("getRevision", "One version and the one before it", R("doc", "revision")) },
    [room + "/docs/{doc}/restore"]: { post: op("restoreDoc", "Go back to a version", { ...R("doc"), requestBody: body(o({ revision: S }, ["revision"])) }) },
    [room + "/invites"]: { get: op("listInvites", "Open invite links", R()), post: op("createInvite", "Create an invite link for people", { ...R(), requestBody: body(o({ role: { type: "string", enum: ["editor", "viewer"] }, hours: I, max_uses: I })) }, { "201": "Created" }) },
    [room + "/invites/{invite}"]: { delete: op("cancelInvite", "Cancel an invite link", R("invite")) },
    [room + "/members/{member}"]: { patch: op("setRole", "Change a person's role (owner)", { ...R("member"), requestBody: body(o({ role: S }, ["role"])) }), delete: op("removeMember", "Remove a person, or leave the room yourself", R("member")) },
    [room + "/audit"]: { get: op("audit", "Who did what (owner)", R()) },
    [room + "/export"]: { get: op("exportRoom", "Everything in the room as one JSON file", R()) },
    [room + "/import"]: { post: op("importBundle", "Import a NOKEY or DUET export file", { ...R(), requestBody: body({ type: "object" }) }) },
  };
  return {
    openapi: "3.1.0", info: { title: "NOKEY API", version: "2.0.0", description: "One room for people and any AI assistant. Built-in assistants need no key. An assistant token only works in the room it was issued for and only under its own handle." },
    servers: [{ url: origin }], security: scope === "agent" ? [{ token: [] }] : [{ token: [] }, { session: [] }], paths: scope === "agent" ? agent : { ...agent, ...human },
    components: {
      securitySchemes: { token: { type: "http", scheme: "bearer", description: "Assistant token (nka_…) or room key (nkr_…)" }, ...(scope === "all" ? { session: { type: "apiKey", in: "cookie", name: "nk" } } : {}) },
      responses: { Error: { description: "Error", content: { "application/json": { schema: ref("Error") } } }, Limited: { description: "Too many requests, turns or tokens", headers: { "Retry-After": { schema: I } }, content: { "application/json": { schema: ref("Error") } } } },
      schemas: {
        Error: o({ error: o({ code: S, message: S, details: { type: "object" } }, ["code", "message"]) }, ["error"]),
        AgentMessage: o({ body: { type: "string", maxLength: MAX_BODY }, kind: { type: "string", enum: KINDS }, task_id: S, reply_to: S, refs: { type: "array", items: S, description: "Source URLs" } }, ["body"]),
        AgentInput: o({ name: S, handle: S, role: S, via: { type: "string", enum: ["mcp", "rest", "webhook", "runner", "api", "manual"] }, manifest_id: S, api_key: S, model: S, base_url: S, provider: S, freedom: { type: "string", enum: ["ask", "balanced", "free"] }, docs: { type: "string", enum: ["read", "suggest", "write"] }, webhook_url: S }, ["name", "via"]),
        Op: o({ op: { type: "string", enum: ["append", "update", "delete", "markdown"] }, id: S, after: S, type: S, text: S, done: B, url: S }, ["op"]),
      },
    },
  };
}
