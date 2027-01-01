// AI 하나가 바로 쓴 글과, 여럿이 지적하고 고친 글을 같은 부탁으로 견준다. 실제 서버에서 무료 몫을 쓴다(부탁 하나에 약 250 Neurons).
// run: node tools/compare.mjs https://<주소>      답은 compare-<시각>.md에 남는다. 어느 쪽이 나은지는 사람이 가린 채 읽고 정한다.
import { writeFileSync } from "node:fs";
const base = (process.argv[2] || "").replace(/\/$/, ""); if (!/^https?:/.test(base)) { console.error("주소를 적어 주세요: node tools/compare.mjs https://…"); process.exit(1); }
const asks = ["둘이 가는 부산 2박 3일 계획을 예산 35만원에 맞춰 표까지 짜줘", "중학생이 이해할 수 있게 금리가 오르면 생기는 일을 설명해줘", "동아리 축제 부스 기획서를 예산 20만원, 인원 6명 기준으로 써줘"]; let cookie = "";
const api = async (m, p, b) => { const r = await fetch(base + "/v1" + p, { method: m, headers: { Origin: base, "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: b && JSON.stringify(b) }); for (const c of r.headers.getSetCookie()) if (c.startsWith("nk=")) cookie = c.split(";")[0]; const j = await r.json(); if (!r.ok) throw new Error(j.error?.code || r.status); return j; };
const out = ["# 혼자 쓴 글과 함께 쓴 글"], key = [];
for (const goal of asks) {
  const r = (await api("POST", "/rooms", { goal, lang: "ko" })).room.id, id = (await api("POST", `/rooms/${r}/works`, { goal, mode: "quick" })).work.id; let w; const t = Date.now();
  do { await new Promise((x) => setTimeout(x, 3000)); w = (await api("GET", `/rooms/${r}/works/${id}`)).work; } while (w.status === "doing" && Date.now() - t < 6e5);
  if (w.status !== "done") { out.push(`\n## ${goal}\n\n끝내지 못함: ${w.reason}`); console.log(goal, w.status, w.reason); continue; }
  const last = (await api("GET", `/rooms/${r}/docs/${w.doc_id}`)).markdown, flip = Math.random() < 0.5, n = (s) => w.findings.filter((f) => f.state === s).length; out.push(`\n## ${goal}\n\n### 가\n\n${flip ? last : w.first}\n\n### 나\n\n${flip ? w.first : last}`);
  key.push(`- ${goal}: 함께 쓴 글은 ${flip ? "가" : "나"}. 지적 ${w.findings.length}, 고침 ${n("fixed")}, 이유를 대고 유지 ${n("kept")}, 갈림 ${n("split")}, ${Math.round((Date.now() - t) / 1000)}초`); console.log(key.at(-1));
}
const f = `compare-${Date.now()}.md`; writeFileSync(f, out.join("\n") + "\n\n---\n\n# 답 (다 읽고 나서)\n\n" + key.join("\n") + "\n"); console.log("저장:", f);
