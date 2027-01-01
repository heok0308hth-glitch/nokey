// Ensemble 원본(9e1dbe9)의 GateTest, PartsTest, ConductorTest 가운데 옮겨 온 부품에 해당하는 사례를 같은 입력, 같은 기대값으로 다시 본다.
import { build } from "esbuild";
import { check, report, section } from "./lib.mjs";
const load = async (entry) => { const r = await build({ entryPoints: [entry], bundle: true, write: false, format: "esm", platform: "neutral", mainFields: ["module", "main"] }); return import("data:text/javascript;base64," + Buffer.from(r.outputFiles[0].text).toString("base64")); };
const { Gate, Board, Dispatch, pickJson, parsePlan, playbook } = await load("src/shared/ensemble.ts"), W = await load("src/shared/work.ts"), B = await load("src/shared/blocks.ts");

section("저장 검사 (GateTest)");
const echoed = "당신\n\n[회사 프로젝트 · 티켓 S3-1] PM Claude가 너에게 배정했다. 이 결과는 다른 회사 AI가 아래 기준으로 채점한다(8점 미만이면 반려). 프로젝트 「모바일용 블렌더 제작.」 채점 기준(각 10점): 정확성 … 파일에 들어갈 완성된 내용만 출력(마크다운, 제목부터). 인사·설명·되묻기 금지.";
const cutQuote = "# 02_분석\n\n## 인사이트 4: MVP 기능 컷\n\n" + "근거와 수치가 이어진다. ".repeat(20) + "\n\nAR 미리보기는 추가 엔지니어링이 필요하고, “", cutTable = "# Ht 3D 제품 기획서\n\n" + "본문 ".repeat(60) + "\n\n## ⑥ 성능 예산\n\n| 항목 | 목표 | 근거 |\n|---|---|---|\n| 목표 FPS | 60fps (중급 기기), 30fps 최소 | 모바일 WebGL 실측에서";
check("사용자 말풍선 이름표와 지시문 표식", Gate.echo(echoed) && Gate.echo("You\n" + "x".repeat(300)));
const pr = "[ensemble:ticket] Ticket T2, assigned to you by PM Claude. " + "The deliverable must compare the five mobile sculpting apps on price, platforms and export formats. ".repeat(4);
check("지시문을 그대로 돌려준 답", Gate.echo("Sure!\n" + pr.slice(15), pr)); check("정상 답은 통과", !Gate.echo("# Mobile sculpting apps\n\nNomad Sculpt leads on export formats; Feather 3D on price.", pr)); check("짧은 인용은 괜찮다", !Gate.echo("The brief asks us to compare the five mobile sculpting apps. Here is the table.", pr));
const dr = "# Plan\n\n" + "Nomad Sculpt exports glTF, OBJ and STL; Feather 3D focuses on drawing in space. ".repeat(6), rv = `[ensemble:revise] Goal: compare mobile 3D tools for a phone-first product decision\nThe reviewer asked for:\n- cite prices\nOriginal:\n${dr}\nRewrite the complete deliverable with exactly these fixes applied.`; check("고친 글은 원본을 많이 되풀이해도 된다", !Gate.echo(dr + "\nPrices: Nomad Sculpt is a one-time purchase.", rv));
for (const [n, t, p] of [["열린 따옴표", cutQuote], ["쓰다 만 표", cutTable], ["닫히지 않은 코드", "# Code\n\n```kotlin\nfun main() {\n"], ["닫히지 않은 중괄호", "fun main() {\n  println(1)\n", "src/Main.kt"]]) check("끊긴 답: " + n, !!Gate.truncated(t, p));
for (const [n, t, p] of [["표로 끝남", "# Done\n\n| a | b |\n|---|---|\n| 1 | 2 |"], ["닫힌 따옴표", "# Done\n\nIt ends cleanly. “Quoted.”"], ["닫힌 코드", "fun main() {\n  println(1)\n}\n", "src/Main.kt"]]) check("끝난 답: " + n, Gate.truncated(t, p) === null);
check("저장된 사고 사례 네 개를 거른다", !Gate.check(echoed, "01.md").ok && Gate.check(echoed, "01.md").echo && !Gate.check(cutQuote, "02.md").ok && Gate.check(cutTable, "03.md").truncated && !Gate.check("# Draft\n\nTBD\n\n[board]\nfact: …", "04.md").ok); check("실제 내용은 통과", Gate.check("# Risks\n\n" + "Each risk has a probability, an impact and a mitigation week. ".repeat(5), "04.md").ok);
check("이어 받기: 겹친 끝부분을 지운다", Gate.join("The plan ends with the budget", "with the budget table attached.") === "The plan ends with the budget table attached."); check("이어 받기: 코드 울타리를 지운다", Gate.join("fun a() {\n", "```kotlin\n  b()\n}\n```", "src/A.kt") === "fun a() {\n  b()\n}");

section("칠판, 입찰, JSON (PartsTest)");
let s = Board.split("The body.\n\n[board]\nfact: deadline is Dec 12 (notice)\ndecision: poster category\nquestion: none"); check("영어 칠판", s.body === "The body." && s.notes.map((n) => n[0]).join() === "fact,decision"); s = Board.split("본문입니다.\n\n[칠판]\n사실: 마감은 12월 12일\n주의: 상금 오기"); check("한국어 칠판", s.body === "본문입니다." && s.notes.map((n) => n[0]).join() === "fact,warning"); check("칠판 없는 답은 그대로", Board.split("No board here.").notes.length === 0);
const bd = []; Board.add(bd, "Gemini", "fact", "deadline 12/12"); Board.add(bd, "ChatGPT", "warning", "prize amount is wrong"); Board.add(bd, "Gemini", "fact", "deadline 12/12"); check("중복은 빼고 주의를 앞에", bd.length === 2 && Board.digest(bd).startsWith("- warning"));
const five = ["Claude", "ChatGPT", "Gemini", "Grok", "DeepSeek"].map((n) => ({ key: n, name: n, lanes: n === "DeepSeek" ? 2 : 1 })), rate = { Claude: 9, ChatGPT: 8, Gemini: 7, Grok: 6, DeepSeek: 7 }, who = Dispatch.assign(Array(8).fill("write"), five, five[0], (m) => rate[m.name], () => "Claude"), cnt = {}; who.forEach((m) => (cnt[m.name] = (cnt[m.name] || 0) + 1));
check("셋 이상이면 진행자는 일감을 받지 않고 몰리지 않는다", !cnt.Claude && Math.max(...Object.values(cnt)) <= 3 && cnt.DeepSeek >= 1, cnt); check("둘이면 진행자도 일한다", Dispatch.assign(["a", "b"], five.slice(0, 2), five[0], (m) => rate[m.name]).some((m) => m.name === "Claude"));
check("수다 속 JSON, 문자열 안의 괄호", pickJson("noise {junk ```json\n{\"a\":\"x } y {\",\"b\":[1,2]}\n``` tail").a === "x } y {");

section("계획 (ConductorTest)");
const plan = parsePlan('Here is the plan.\n```json\n{"deliverable":"Table","criteria":["December"],"tasks":[{"id":"t1","title":"Find competitions","who":"Gemini"},{"id":"t2","title":"Analyse rules {important}","who":"ChatGPT","prompt":"Summarise"},{"id":"t3","title":"Table","prompt":"Build","after":["t1","t2","t9","t3"]}],"final":{"how":"table, then schedule"}}\n```', "g", 3);
check("수다 섞인 계획을 읽고 없는 선행 작업은 뺀다", plan.parts.length === 3 && plan.parts[2].after.join() === "t1,t2" && plan.how === "table, then schedule"); check("서로 기다리는 계획은 풀어 준다", parsePlan('{"tasks":[{"id":"a","title":"A","after":["b"]},{"id":"b","title":"B","after":["a"]}]}', "g", 3).parts[0].after.length === 0); check("읽을 수 없으면 정해진 순서", parsePlan("prose", "g", 3) === null && ["코드 짜줘", "시장 조사", "편지 써줘"].every((g) => playbook(g).parts.length === 2));

section("지적과 확인");
const doc = "# 여행 계획\n\n첫날은 부산에 도착해 해운대를 걷는다.\n\n총 비용은 30만원이다.\n\n- 숙박 20만원\n- 식비 15만원", w = { marks: {}, findings: [] };
const f = W.readFindings(W.pickJson('{"findings":[{"quote":"총 비용은 30만원이다.","problem":"합계가 35만원","fix":"35만원"},{"quote":"둘째 날은 경주로 간다.","problem":"없는 문장","fix":"x"}]}'), doc, 4); check("문서에 없는 문장을 짚은 지적은 버린다", f.list.length === 1 && f.dropped === 1);
const fs = [{ n: 1, by: ["glm"], ...f.list[0], state: "open" }], fixed = doc.replace("30만원이다", "35만원이다"), r = W.readRevise(`ANSWERS\n1: FIX 합계를 맞췄다\nDOCUMENT\n${fixed}`, fs, doc); check("고친 답을 읽는다", r.text === fixed && r.answers.get(1).said === "fix" && r.answers.get(1).answer === "합계를 맞췄다"); check("고쳤다면서 그대로인 글은 '유지'로 본다", W.readRevise(`ANSWERS\n1: FIX 고침\nDOCUMENT\n${doc}`, fs, doc).answers.get(1).said === "keep"); check("반 토막 난 문서는 받지 않는다", W.readRevise("ANSWERS\n1: FIX x\nDOCUMENT\n# 여행 계획\n\n첫날은 부산에 도착해 해운대를 걷는다. 그리고 숙소에서 쉬며 저녁을 먹고 다음 날 일정을 천천히 정한다.", fs, doc.repeat(3)).bad === "cut");
const was = B.fromMarkdown(doc), now = B.fromMarkdown(fixed), d = W.diff(was, now); check("바뀐 문단만 갈아 끼운다", d.keep.length === was.length - 1 && d.gap[W.keyOf(was[2])] === W.keyOf(now[2]));
for (const b of was) { const k = W.keyOf(b); if (k) w.marks[k] = { by: ["glm"] }; } check("고친 문단은 확인이 풀리고 나머지는 그대로", W.sealOf(now[2], w).state === "none" && W.sealOf(now[1], w).state === "checked" && W.sealOf(now[0], w).state === "skip");
const x = report("Ensemble 부품"); process.exit(x.fail ? 1 : 0);
