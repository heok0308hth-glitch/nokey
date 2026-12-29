// 한도 판정 단위 시험 (PR-2). detectLimit: 한도 안내문·에러 구조만 LIMIT_CONFIDENCE 이상,
// 한도 낱말을 스친 정상 답은 0.7 미만, 600자 초과는 null. run: node tests/limit.mjs
import { build } from "esbuild";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { check, report, section } from "./lib.mjs";

const dir = mkdtempSync(join(tmpdir(), "nk-limit-"));
const out = join(dir, "uac.mjs");
await build({ entryPoints: ["src/shared/uac.ts"], bundle: true, format: "esm", outfile: out });
const { detectLimit, LIMIT_CONFIDENCE, normalizeLimit, FREE_MONTHLY_HANDOFF_LIMIT } = await import(pathToFileURL(out).href);
const now = 1_800_000_000_000;
const cls = (t) => { const l = detectLimit(t, now); return !l ? "none" : l.confidence >= LIMIT_CONFIDENCE ? "limit" : "mention"; };

section("한도 판정 임계값");
check("LIMIT_CONFIDENCE = 0.7 (route() 의 승인 요청 경계와 같다)", LIMIT_CONFIDENCE === 0.7, LIMIT_CONFIDENCE);
check("FREE_MONTHLY_HANDOFF_LIMIT = 20", FREE_MONTHLY_HANDOFF_LIMIT === 20, FREE_MONTHLY_HANDOFF_LIMIT);
check("빈 문자열·없는 입력 → null", detectLimit("", now) === null && detectLimit(undefined, now) === null);
check("600자 초과 글은 한도가 아니다", detectLimit("The API returns 429 when the rate limit reached. ".repeat(20), now) === null);

section("양성: 한도 안내문과 에러 구조 (>= 0.7)");
const pos = [
  ["You've reached your usage limit. Try again in 2 hours.", 0.95, 120],
  ["You've reached your limit. Your limit resets at 5pm.", 0.85, null],
  ["You have reached our limit of messages per 24 hours. Please try again later.", 0.85, null],
  ["Your limit resets at 5 PM.", 0.85, null],
  ["Your usage limit has been reached.", 0.85, null],
  ["Usage limit reached. Try again in 3 hours.", 0.95, 180],
  ["Message limit reached", 0.85, null],
  ["Rate limit exceeded", 0.85, null],
  ["Too many requests. Please try again in 30 seconds.", 0.95, 0.5],
  ["You are out of free messages. Try again tomorrow.", 0.85, null],
  ["You've reached your limit for now. Try again later.", 0.85, null],
  ["You've reached your message limit. You can upgrade to Pro to continue.", 0.85, null],
  ["사용 한도에 도달했습니다. 2시간 후 다시 시도하세요.", 0.95, 120],
  ["메시지 한도를 모두 사용했습니다. 3시간 후에 다시 시도하세요.", 0.95, 180],
  ["한도에 도달했습니다. 잠시 후 다시 시도해 주세요.", 0.85, null],
  ["현재 사용 한도에 도달했습니다.", 0.85, null],
  ['{"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your rate limit"}}', 0.9, null],
  ['{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","type":"insufficient_quota","code":"insufficient_quota"}}', 0.9, null],
  ['{"error":{"code":429,"message":"Quota exceeded for quota metric","status":"RESOURCE_EXHAUSTED"}}', 0.9, null],
  ["429 Too Many Requests", 0.9, null],
  ["Error 429: Too many requests", 0.9, null],
  ["HTTP 429 Too Many Requests — retry later", 0.9, null],
];
for (const [t, conf, min] of pos) {
  const l = detectLimit(t, now);
  const retryOk = min === null ? l && l.estimated === true : l && l.estimated === false && Math.abs(l.retry_at - now - min * 60e3) < 1000;
  check(`한도: ${t.slice(0, 58)}`, l && l.confidence === conf && l.confidence >= LIMIT_CONFIDENCE && retryOk, l && JSON.stringify({ c: l.confidence, est: l.estimated, in: Math.round((l.retry_at - now) / 6e4) }));
}

section("음성: 한도를 설명·언급하는 정상 답 (0.7 미만)");
const neg = [
  "Return 429 too many requests and a Retry-After header.",
  "429 에러는 서버가 요청을 너무 많이 받았을 때 돌려주는 응답입니다. 한도에 도달하면 Retry-After 헤더를 함께 보냅니다.",
  "한도에 도달하면 429 오류가 발생합니다. 이때 Retry-After 헤더를 확인하세요.",
  "한도에 도달했을 때 사용하는 함수는 reportLimit 입니다.",
  "한도에 도달했습니다. 이제 어떻게 해야 할까요? 설명해 주세요.",
  "한도를 초과하면 오류가 납니다.",
  "When you've reached your usage limit, the API returns 429 too many requests.",
  "Your limit resets when the billing cycle rolls over.",
  "To report a usage limit, call POST /v1/agent/limit with a reason.",
  "A rate limit reached error means the client sent too many requests.",
  "If you've reached your limit, wait and try again later.",
  "The message limit reached path triggers a limit reached banner in the UI.",
  "Claude's usage limit resets every 5 hours in this region.",
  "We should explain what a usage limit is to the user before continuing.",
  "The API returns 429 when the rate limit reached. ".repeat(6).trim(),
  "The API returns 429 when the rate limit reached. ".repeat(10).trim(),
];
for (const t of neg) {
  const c = cls(t), l = detectLimit(t, now);
  check(`정상 답: ${t.slice(0, 58)} (${t.length}자)`, c === "mention" && l && l.confidence < LIMIT_CONFIDENCE, { c, conf: l && l.confidence, len: t.length });
}
check("241~600자 대역의 언급 답은 0.55가 아니라 0.4 (하한 0.8 제거)", (() => { const l = detectLimit(neg[14], now); return l && l.confidence === 0.4; })());
check("낱말이 아예 없는 429 설명은 null (한도 낱말 규칙에 안 걸림)", cls("You can send a 429 response with a Retry-After header.") === "none");

section("경계: 240자와 241자");
const notice = "You've reached your usage limit. Try again in 2 hours. ";
const n240 = notice.padEnd(240, " ").slice(0, 240).trimEnd();
const n241 = "You've reached your usage limit. " + "x".repeat(241 - "You've reached your usage limit. ".length);
check("240자 안내문 → 한도", cls(n240) === "limit", n240.length);
check("241자(끝에 군더더기) → 한도 아님 (0.4)", cls(n241) === "mention", n241.length);
check("normalizeLimit 기본 확신도는 1 (신고 신호)", normalizeLimit({ signal: "reported", reason: "quota" }, now).confidence === 1);

const o = report("한도 판정");
process.exit(o.fail ? 1 : 0);
