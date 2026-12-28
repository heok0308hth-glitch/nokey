#!/usr/bin/env node
// 옛 DUET 릴레이의 문서 1개와 그 방의 대화를 파일로 내려받는다. 새 방의 '파일 가져오기'에 넣으면 된다.
// 사용: DUET_TOKEN=<옛 토큰> node tools/duet-export.mjs <옛 릴레이 주소> <문서 id> > duet-bundle.json
const [relay, doc] = process.argv.slice(2), token = process.env.DUET_TOKEN;
if (!relay || !doc || !token) { console.error("DUET_TOKEN=... node tools/duet-export.mjs <relay> <doc_id> > duet-bundle.json"); process.exit(1); }
const r = await fetch(`${relay.replace(/\/+$/, "")}/v1/docs/${encodeURIComponent(doc)}?include_room=true`, { headers: { Authorization: "Bearer " + token } });
if (!r.ok) { console.error("HTTP " + r.status, (await r.text()).slice(0, 300)); process.exit(1); }
const j = await r.json(); process.stdout.write(JSON.stringify({ duet: "duet-bundle/v1", exported_at: new Date().toISOString(), docs: [j.doc], messages: j.messages, ledger: j.ledger }, null, 2) + "\n");
