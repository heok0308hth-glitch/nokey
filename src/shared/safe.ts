// URL은 http/https만. 서버 저장 전과 화면 출력 직전 양쪽에서 같은 함수를 쓴다.
export function safeUrl(u: unknown): string {
  const s = String(u ?? "").trim();
  if (!s || s.length > 2048 || /[\u0000-\u001f\s]/.test(s)) return "";
  try {
    const p = new URL(s);
    if (p.protocol !== "https:" && p.protocol !== "http:") return "";
    if (p.username || p.password) return "";
    return p.href;
  } catch { return ""; }
}

const PRIVATE_V4 = /^(0|10|127)\.|^169\.254\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^(22[4-9]|2[3-5]\d)\./;

// 서버가 대신 요청을 보내는 주소(웹훅). 내부망으로 향하는 주소를 거른다.
export function safeOutbound(u: unknown, allowLocal = false): { url: string; error?: string } {
  const s = safeUrl(u);
  if (!s) return { url: "", error: "invalid_url" };
  const p = new URL(s);
  const host = p.hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (allowLocal && (host === "127.0.0.1" || host === "localhost")) return { url: s };
  if (p.protocol !== "https:") return { url: "", error: "https_required" };
  if (p.port && !["443", "8443"].includes(p.port)) return { url: "", error: "port_blocked" };
  if (host.includes(":")) return { url: "", error: "ip_blocked" };
  if (/^\d+(\.\d+){3}$/.test(host)) return PRIVATE_V4.test(host) ? { url: "", error: "private_address" } : { url: s };
  if (!host.includes(".") || /(^|\.)(localhost|local|internal|intranet|lan|home|corp|test|invalid|onion|arpa)$/.test(host)) return { url: "", error: "private_address" };
  if (/(^|\.)(nip\.io|sslip\.io|xip\.io|localtest\.me|lvh\.me)$/.test(host)) return { url: "", error: "private_address" };
  return { url: s };
}

export const HANDLE_RE = /^[a-z0-9가-힣][a-z0-9_\-가-힣]{0,31}$/;
export function toHandle(v: unknown): string {
  return String(v ?? "").trim().replace(/^@+/, "").toLowerCase().replace(/\s+/g, "-").replace(/[^a-z0-9_\-가-힣]/g, "").replace(/^[-_]+/, "").slice(0, 32);
}
// 이메일(a@b.c)과 주소 속 @는 멘션이 아니다.
export const MENTION_RE = /(^|[^A-Za-z0-9._%+\-/@])@([a-z0-9가-힣][a-z0-9_\-가-힣]{0,31})/gi;
export function mentions(body: string): string[] {
  const out = new Set<string>();
  const plain = body.replace(/```[\s\S]*?(```|$)/g, " ").replace(/`[^`\n]*`/g, " ");
  for (const m of plain.matchAll(MENTION_RE)) out.add(m[2].toLowerCase());
  return [...out];
}

// "@민수가", "@민수에게"처럼 조사가 붙어도 실제 참여자 이름을 찾아낸다.
export function resolveMention(raw: string, known: Set<string>): string | null {
  if (known.has(raw)) return raw;
  for (let n = raw.length - 1; n >= 1; n--) {
    const head = raw.slice(0, n), tail = raw.slice(n);
    if (known.has(head) && /^[가-힣]{1,4}$/.test(tail)) return head;
  }
  return null;
}
