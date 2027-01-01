// 시험용 모델. 실제 AI가 아니라, 부탁 글의 종류를 알아보고 정해진 답을 돌려준다. 흐름과 복구를 보는 것이지 글의 질을 재는 것이 아니다.
import http from "node:http";
export const DOC = "# 부산 2박 3일 여행 계획\n\n첫날은 오후에 부산역에 도착해 숙소에 짐을 두고 해운대를 걷는다.\n\n둘째 날은 감천문화마을을 오전에 보고 오후에는 자갈치시장에서 점심을 먹는다.\n\n## 예산\n\n| 항목 | 금액 |\n| --- | --- |\n| 숙박 | 20만원 |\n| 식비 | 15만원 |\n\n두 사람의 총 비용은 30만원이다.\n\n마지막 날은 태종대를 들른 뒤 부산역에서 돌아온다.";
export const FIXED = DOC.replace("총 비용은 30만원이다", "총 비용은 35만원이다");
export const kindOf = (p) => (/\[ensemble:plan\]/.test(p) ? "plan" : /\[ensemble:task\]/.test(p) ? "part" : /stopped in the middle/.test(p) ? "more" : /^Write the finished piece|\nWrite the finished piece|사용할 수 없었다[\s\S]*Write the finished/.test(p) || /Write the finished piece this person/.test(p) ? "draft" : /You check work written/.test(p) ? "review" : /You wrote the document below/.test(p) ? "revise" : /You raised points about/.test(p) ? "recheck" : /A person edited a document/.test(p) ? "spot" : "chat");
const docIn = (p) => p.match(/<document>\n([\s\S]*?)\n<\/document>/)?.[1] || DOC;
export const J = (o) => JSON.stringify(o);
export const base = (k, p, model) => ({
  plan: J({ deliverable: "여행 계획", criteria: ["예산이 맞다"], tasks: [{ id: "t1", title: "동선 짜기", who: "", prompt: "하루씩 동선을 적는다", after: [] }, { id: "t2", title: "비용 셈하기", who: "", prompt: "항목별 비용", after: [] }], final: { how: "날짜 순서로" } }),
  part: "해운대, 감천문화마을, 태종대 순서가 이동이 짧다. 숙박은 20만원 안팎, 식비는 15만원 안팎으로 잡는다.\n\n[board]\nwarning: 금액은 예약 전에 확인해야 한다",
  draft: DOC, more: "", chat: `안녕하세요, ${model.split("/").pop()}입니다.`,
  review: J({ findings: /glm/.test(model) ? [{ quote: "두 사람의 총 비용은 30만원이다.", problem: "숙박과 식비를 더하면 35만원이다.", fix: "총 비용을 35만원으로 고친다." }] : [{ quote: "마지막 날은 태종대를 들른 뒤 부산역에서 돌아온다.", problem: "출발 시각이 없다.", fix: "돌아오는 시각을 적는다." }, { quote: "셋째 날 제주로 간다.", problem: "지어낸 문장", fix: "지운다" }] }),
  revise: `ANSWERS\n${[...p.matchAll(/^(\d+)\. "/gm)].map((m) => (p.includes(`${m[1]}. "두 사람의`) ? `${m[1]}: FIX 합계를 표에 맞췄다` : `${m[1]}: KEEP 시각은 표를 산 뒤 정하는 것이 맞다`)).join("\n")}\nDOCUMENT\n${docIn(p).replace("총 비용은 30만원이다", "총 비용은 35만원이다")}`,
  recheck: J({ results: [...p.matchAll(/^(\d+)\. "/gm)].map((m) => ({ n: Number(m[1]), settled: !p.includes(`${m[1]}. "마지막`), why: p.includes(`${m[1]}. "마지막`) ? "시각이 없으면 계획을 쓸 수 없다." : "합계가 맞다." })), findings: [] }),
  spot: J({ findings: [] }),
})[k];
export async function mock(port = 0) {
  const m = { calls: [], rule: null, usage: null, delay: 0 };
  const s = http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)); q.on("end", async () => {
    const o = JSON.parse(b), p = o.messages[0].content, k = kindOf(p), call = { kind: k, model: o.model, prompt: p, max: o.max_tokens }; m.calls.push(call); if (m.delay) await new Promise((x) => setTimeout(x, m.delay));
    const x = (await m.rule?.(call)) ?? base(k, p, o.model), v = typeof x === "string" ? { text: x } : x;
    if (v.error) { r.writeHead(v.status || 400, { "Content-Type": "application/json" }); return r.end(J({ error: v.error })); }
    r.writeHead(200, { "Content-Type": "application/json" }); r.end(J({ choices: [{ message: { content: v.text }, finish_reason: v.cut ? "length" : "stop" }], usage: m.usage || { prompt_tokens: 900, completion_tokens: 400 } }));
  }); }); await new Promise((x) => s.listen(port, "127.0.0.1", x)); m.url = `http://127.0.0.1:${s.address().port}/run`; m.close = () => s.close(); return m;
}
