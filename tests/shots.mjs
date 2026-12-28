import { chromium } from "playwright-core";
import { agent, BASE, server, User, sleep } from "./lib.mjs";
const S = await server(), out = process.env.OUT || "/tmp/shots"; import fs from "fs"; fs.mkdirSync(out, { recursive: true });
try {
  const A = new User("태혁"); await A.room("동아리 축제 부스 기획서를 금요일까지 완성", { lang: "ko", title: "축제 부스 기획", name: "태혁" });
  const c = await A.agent("Claude Duet", { handle: "duet", via: "mcp", provider: "anthropic", manifest_id: "claude-duet", role: "기획서 초안" }), g = await A.agent("Grok Bot", { handle: "grok-bot", via: "mcp", provider: "xai", manifest_id: "grok-bot", role: "반론" }), o = await A.agent("Ollama", { handle: "ollama", via: "runner", provider: "local", manifest_id: "ollama" }), h = await A.agent("ChatGPT", { handle: "chatgpt", via: "manual", provider: "openai", manifest_id: "chatgpt", role: "문장 다듬기" });
  for (const x of [c, g]) await agent(x.token, "GET", "/inbox");
  await A.say("@duet 부스 콘셉트 3개만 뽑아줘. 예산은 30만 원이야"); let ib = (await agent(c.token, "GET", "/inbox")).body.tasks[0];
  await agent(c.token, "POST", "/messages", { task_id: ib.task_id, kind: "proposal", body: "예산 30만 원 안에서 가능한 세 가지입니다.\n\n1. **1분 초상화** 재료비 4만 원, 회전이 빠름\n2. **향 섞기** 재료비 18만 원, 줄이 길어질 수 있음\n3. **타로 대신 책 처방** 재료비 6만 원\n\n@grok-bot 셋 중 가장 약한 것을 골라 이유를 말해줘." });
  ib = (await agent(g.token, "GET", "/inbox")).body.tasks[0]; await agent(g.token, "POST", "/messages", { task_id: ib.task_id, kind: "attack", body: "2번입니다. 향료는 알레르기 고지가 필요하고, 1인당 5분이면 두 시간에 24명밖에 못 받습니다.", refs: ["https://www.mfds.go.kr/"] });
  await A.say("좋아, 1번으로 가자. @duet 운영 계획 써줘"); await agent(c.token, "GET", "/inbox"); await agent(c.token, "POST", "/limit", { reason: "사용 한도에 도달", retry_after: 7800 });
  ib = (await agent(g.token, "GET", "/inbox")).body.tasks[0]; await agent(g.token, "POST", "/messages", { task_id: ib.task_id, kind: "decision", body: "결정: 2인 1조로 40분씩 교대하고, 종이 120장을 준비한다." });
  await A.say("@chatgpt 포스터 문구 다듬어줘. @grok-bot 필요한 준비물 표로 정리해줘"); await agent(g.token, "GET", "/inbox");
  await A.post(A.R("/ledger"), { claim: "학생회관 앞 전기 콘센트는 2구이고 1kW까지 쓸 수 있다", source: "https://example.ac.kr/facility", status: "verified" }); await agent(g.token, "POST", "/ledger", { claim: "작년 축제 방문자는 약 2,300명이었다" });
  const d = (await A.state()).docs[0].id; await A.patch(A.R("/docs/" + d), { title: "부스 기획서", ops: [{ op: "markdown", text: "## 준비물\n\n| 품목 | 수량 | 값 |\n| --- | --- | --- |\n| 도화지 | 120장 | 18,000원 |\n| 목탄 | 6개 | 9,000원 |\n\n- [x] 자리 신청\n- [ ] **간판** 만들기 @chatgpt\n\n> [!NOTE]\n> 비가 오면 학생회관 1층으로 옮긴다\n\n자세한 규정은 https://example.ac.kr/festival 참고" }] });
  const b = await chromium.launch({ executablePath: "/usr/bin/google-chrome" }), errs = [];
  for (const [n, w, hgt, scheme] of [["m", 390, 844, "light"], ["d", 1360, 850, "light"], ["k", 390, 844, "dark"]]) {
    const cx = await b.newContext({ viewport: { width: w, height: hgt }, colorScheme: scheme, locale: "ko-KR", deviceScaleFactor: n === "d" ? 1 : 2, hasTouch: n !== "d", isMobile: n !== "d" }), p = await cx.newPage(); p.on("pageerror", (e) => errs.push(n + " " + e.message)); p.on("console", (m) => m.type() === "error" && errs.push(n + " " + m.text()));
    const shot = async (x) => { await sleep(350); await p.screenshot({ path: `${out}/${n}-${x}.png` }); const ov = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth); if (ov > 0) errs.push(`${n}-${x} overflow ${ov}`); };
    await p.goto(BASE); await p.waitForSelector("h1"); await p.evaluate(() => document.fonts.ready); await shot("home");
    await cx.addCookies([{ name: "nk", value: A.cookie.slice(3), url: BASE }]); await p.goto(BASE); await sleep(300); await shot("rooms"); await p.goto(BASE + "/r/" + A.rid); await p.waitForSelector(".m"); await shot("chat");
    if (n === "k") { await p.click(".tabs button:nth-child(2)"); await shot("doc"); continue; }
    await p.click(n === "d" ? ".tabs3 button:nth-child(1)" : ".tabs button:nth-child(2)"); await p.waitForSelector(".bl"); await shot("doc"); await p.click(n === "d" ? ".tabs3 button:nth-child(2)" : ".tabs button:nth-child(3)"); await shot("facts"); await p.click(n === "d" ? ".tabs3 button:nth-child(3)" : ".tabs button:nth-child(4)"); await shot("room");
    if (n === "m") { await p.click(".tabs button:nth-child(1)"); await p.click(".lv .btn.pri"); await sleep(300); await shot("carry"); await p.keyboard.press("Escape"); await p.click(".rider.plus"); await shot("add"); await p.fill(".find .in", "그록"); await p.click(".cat button"); await shot("add2"); await p.click(".sheet .btn.pri"); await sleep(400); await shot("connect"); }
  }
  console.log(errs.length ? errs : "no page errors"); await b.close();
} finally { S.stop(); }
process.exit(0);
