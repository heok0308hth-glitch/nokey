import http from "node:http"; import { mkdirSync, writeFileSync } from "node:fs";
import { BASE, check, report, section, server, sleep, until } from "./lib.mjs";
import { J, mock } from "./mock.mjs";
import { page } from "./dom.mjs";
const M = await mock(); M.delay = 350; const S = await server({ FREE_BASE: M.url, KEY_SECRET: "test-secret-0123456789", FREE_GUEST_DAILY: "6000" }), dump = process.env.DUMP; if (dump) mkdirSync(dump, { recursive: true });
const snap = (p, n) => dump && writeFileSync(`${dump}/${n}.html`, p.w.document.documentElement.outerHTML);
try {
  section("처음 온 사람: 한 줄에서 완성본까지");
  const p = await page(); await p.see(".new textarea"); snap(p, "1-home"); check("첫 화면에 키나 로그인을 묻는 칸이 없다", !p.$("input") && !/API 키를|sk-/.test(p.$(".new").textContent)); check("예시 글이 실제 부품으로 보인다", p.$$(".fig .pz-m").length === 3); const c0 = p.count();
  await p.type(".new textarea", "부산 2박 3일 여행 계획을 짜줘"); await p.tap(".new .btn.pri"); check("방이 열리고 일이 바로 시작된다", await p.see(".wk .ws", 8000)); check("누가 무엇을 하는지 보인다", await p.see(/일 나누기/)); await p.see(/맡음/, 15000); snap(p, "2-doing"); check("멈추기가 보인다", !!p.find(".work .btn", "멈추기"));
  check("완성본이 나온다", await p.see(".sum", 30000), p.text().slice(0, 300)); const c = p.count(); check("첫 결과까지 입력 1칸, 누르기 1번", c.taps - c0.taps === 1 && c.fields - c0.fields === 1, c); await sleep(400); snap(p, "3-done");
  check("문단마다 확인한 AI가 보인다", p.$$(".paper .pz-m i[class^=l]").length >= 5); check("갈린 곳만 묻는다", p.$$(".dis article").length === 1 && /태종대/.test(p.$(".dis").textContent)); await p.tap(p.$$(".pz-m").find((x) => x.closest(".pz").textContent.includes("35만원이다"))); check("점을 누르면 짚은 말과 고친 말이 나온다", /35만원이다/.test(p.$(".pz-d").textContent) && /고침/.test(p.$(".pz-d").textContent), p.$(".pz-d")?.textContent); snap(p, "4-detail");
  await p.tap(p.find(".dis .btn", "그대로 두기")); check("정하면 사라진다", await until(() => !p.$(".dis"))); await p.tap(p.find(".acts .btn", "확인 기록까지")); check("확인 기록까지 복사된다", p.clip.text.includes("35만원이다") && p.clip.text.includes("## 확인 기록") && /GLM/.test(p.clip.text), p.clip.text.slice(-300)); await p.tap(p.find(".acts .btn", "링크로 공유")); check("공유 주소가 복사된다", await until(() => /\/s\/nkw_/.test(p.clip.text)));
  const q = await page(new URL(p.clip.text).pathname); check("로그인 없이 공유 글이 열린다", await q.see(".shr .paper")); snap(q, "5-shared"); check("공유 글에는 고치는 단추가 없다", !q.find(".btn", "고치기") && !q.$("#ask-more")); q.close();
  await p.type("#ask-more", "더 짧게 줄여 줘"); await p.tap(".work-w .go"); check("말로 더 부탁한다", await p.see(/1곳 고치기/)); check("부탁이 끝난다", await p.see(".sum", 20000));

  section("대화와 연결");
  const tab = async (n) => p.tap(p.find(".tabs button", n)); await tab("대화"); await p.type(".chat .composer textarea", "안녕하세요"); await p.tap(".chat .go"); check("부르지 않아도 기본 AI가 답한다", await p.see(".m.ai", 8000)); snap(p, "6-chat");
  await tab("설정"); await p.see(".ags"); check("AI 상태가 보인다", p.$$(".ags li").length === 3); await p.tap(p.$(".ags .ag-n")); await p.tap(p.find(".ag-b .btn", "상태 확인")); check("눌러서 상태를 확인한다", await p.see(/답함 \(/)); await p.tap(p.find(".sec .btn", "키 만들기")); check("방 키가 한 번 보인다", await p.see(/nkr_/)); snap(p, "7-room"); await p.tap(p.find(".sec .btn", "AI에게 줄 안내 복사")); check("AI에게 줄 안내가 복사된다", /\/v1\/guide/.test(p.clip.text) && /nkr_/.test(p.clip.text));
  const llm = http.createServer((a, r) => { r.setHeader("Content-Type", "application/json"); r.end(a.url.endsWith("/models") ? J({ data: [{ id: "m-1" }] }) : J({ choices: [{ message: { content: "키로 답함" } }] })); }); await new Promise((x) => llm.listen(0, "127.0.0.1", x));
  await p.tap(p.find(".riders button", "AI 추가")); await p.see(".cat"); snap(p, "8-add"); await p.type(".sheet .find .in", "Other API"); await p.tap(".sheet .cat button"); await p.type(".sheet input[type=url]", `http://127.0.0.1:${llm.address().port}/v1`); await p.type(".sheet input[type=password]", "sk-test-1234567890"); await p.tap(p.find(".sheet .btn", "키 확인하고")); check("키를 확인하고 모델을 고른다", await p.see(/m-1/)); snap(p, "9-key"); await p.tap(p.find(".sheet .btn.pri", "추가")); check("키로 붙인 AI가 방에 앉는다", await until(() => p.$$(".ags li").length === 4)); check("넣은 키가 화면에 남지 않는다", !p.w.document.documentElement.outerHTML.includes("sk-test")); llm.close();
  check("화면 오류 0", p.errs.length === 0, p.errs); p.close();

  section("무료 몫이 끝났을 때, 영어");
  const e = await page("/", { lang: "en-US" }); await e.see(".new textarea"); check("영어로 보인다", /No key, no sign-up/.test(e.text())); M.rule = () => ({ error: "3036: daily free allocation used", status: 429 }); await e.type(".new textarea", "Plan a trip to Busan for two"); await e.tap(".new .btn.pri"); check("이유와 다음에 할 일을 말한다", await e.see(/free AI is used up for everyone/, 10000), e.text().slice(0, 600)); snap(e, "10-empty"); { const k = await page("/"); await k.see(".new textarea"); await k.type(".new textarea", "동아리 축제 부스 기획서"); await k.tap(".new .btn.pri"); check("무료 몫이 찼을 때 다음 길을 먼저 보인다", await k.see(/내 AI 연결하기/, 10000) && /\d시|\d:\d\d/.test(k.text()), k.text().slice(0, 300)); snap(k, "11-empty-ko"); await k.tap(".top .ib"); await k.see(".mine"); snap(k, "12-rooms"); k.close(); } M.rule = null; check("화면 오류 0 (영어)", e.errs.length === 0, e.errs); e.close();
} catch (x) { console.error(x); check("중단 없이 끝난다", false, String(x)); } finally { S.stop(); M.close(); }
const r = report("화면 흐름"); process.exit(r.fail ? 1 : 0);
