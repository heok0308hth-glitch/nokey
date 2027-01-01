// 고친 결함이 되살아나지 않는지 하나씩 본다.
import WebSocket from "ws"; import { agent, BASE, check, hook, report, section, server, sleep, until, User } from "./lib.mjs";
const S = await server();
try {
  const U = new User("Fix"); await U.room(); const mk = (n, o = {}) => U.agent(n, { handle: n, provider: n, ...o });
  section("끊으면 그 자리에서 끊긴다");
  const a = await mk("a1"); await agent(a.token, "GET", "/inbox"); const w = agent(a.token, "GET", "/wait?timeout_seconds=20"), t0 = Date.now(); await sleep(300); await U.del(U.R(`/agents/${a.id}/token`)); const r = await w; check("연결을 끊으면 기다리던 요청이 바로 끝난다", Date.now() - t0 < 3000, [r.status, Date.now() - t0]); await U.say("비밀"); check("끊긴 토큰으로는 읽지 못한다", (await agent(a.token, "GET", "/room")).status === 401);
  const b = await mk("b1", { via: "runner" }), ws = new WebSocket(BASE.replace("http", "ws") + "/v1/agent/ws", ["nokey.v1", "bearer." + b.token]); let gone = false; ws.on("close", () => (gone = true)); await new Promise((x) => ws.on("open", x)); await U.post(U.R(`/agents/${b.id}/token`)); check("새 주소를 만들면 옛 연결이 닫힌다", (await until(() => gone || ws.readyState >= 2, 3000)) === true);
  const c = await mk("c1"); await U.patch(U.R("/agents/" + c.id), { enabled: false }); const off = await agent(c.token, "POST", "/messages", { body: "x" }); check("꺼 둔 AI는 쓰지 못한다", off.status === 403 && off.body.error.code === "agent_off", off.body);
  section("두 번 처리되지 않는다");
  const d = await mk("d1"), e = await mk("e1"); await agent(e.token, "GET", "/inbox"); await U.say("@d1 해줘"); const tk = (await U.state()).tasks.find((x) => x.agent_id === d.id), two = await Promise.all([1, 2, 3].map(() => U.post(U.R(`/tasks/${tk.id}/handoff`), { to: e.id }))); check("같은 일을 동시에 넘겨도 한 번만 넘어간다", two.filter((x) => x.status === 200).length === 1 && (await U.state()).tasks.filter((x) => x.from_task === tk.id).length === 1, two.map((x) => x.status)); check("사용량도 한 번만 센다", (await until(async () => (await U.get("/v1/me/usage")).body.handoffs === 1, 5000)) === true);
  const sg = await mk("s1", { docs: "suggest" }), doc = (await U.state()).docs[0].id; await agent(sg.token, "POST", `/docs/${doc}/edit`, { markdown: "제안한 줄" }); const q = (await U.state()).approvals[0], dec = await Promise.all([U.post(U.R("/approvals/" + q.id), { approve: true }), U.post(U.R("/approvals/" + q.id), { approve: true })]); check("승인을 두 번 눌러도 한 번만 들어간다", dec.map((x) => x.status).filter((x) => x === 200).length === 1 && (await U.get(U.R("/docs/" + doc))).body.markdown.split("제안한 줄").length === 2, dec.map((x) => x.status));
  section("놓치지 않는다");
  const f = await mk("f1"); await agent(f.token, "GET", "/inbox"); await U.say("@f1 하나"); const g = Date.now(), now = await agent(f.token, "GET", "/wait?timeout_seconds=10"); check("이미 온 요청이 있으면 기다리지 않는다", now.status === 200 && Date.now() - g < 1500, now.body);
  let hits = 0; const hk = await hook((q2, r2, body) => { hits++; r2.statusCode = hits < 2 ? 503 : 200; r2.end(JSON.stringify({ text: "웹훅 답" })); }); await mk("h1", { via: "webhook", webhook_url: hk.url }); await U.say("@h1 안녕"); check("웹훅이 잠깐 죽어도 다시 보내 답을 받는다", !!(await until(async () => (await U.state()).messages.find((m) => m.body === "웹훅 답"), 45000)), hits); hk.close();
  check("서버 오류 로그 0", !/"level":"error"|Uncaught/.test(S.log()), S.log().slice(-300));
} finally { S.stop(); }
const o = report("고친 결함"); process.exit(o.fail ? 1 : 0);
