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

// IANA 특수 주소(IANA IPv4/IPv6 Special-Purpose Address Registries) 중 공개 인터넷에서 라우팅되지 않는 대역.
// 웹훅 대상(SSRF) 검사에 쓴다: 사설·루프백·링크로컬·CGNAT·문서용·벤치마크·멀티캐스트·예약 주소는 모두 막는다.
export function isBlockedV4(ip: string): boolean {
  const m = String(ip || "").trim().match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return true;
  const o = m.slice(1).map(Number);
  if (o.some((n) => n > 255)) return true;
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8 · 10.0.0.0/8 · 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24 · 192.0.2.0/24
  if (a === 192 && b === 88 && c === 99) return true; // 192.88.99.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 224.0.0.0/4 멀티캐스트 · 240.0.0.0/4 예약 · 255.255.255.255
  return false;
}

// IPv6 문자 그대로(또는 DNS 응답 AAAA). 사설/링크로컬/ULA/멀티캐스트/문서/NAT64/미지정/루프백은 막는다.
export function isBlockedV6(ip: string): boolean {
  const s = String(ip || "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!s || !s.includes(":")) return true;
  const mapped = s.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return isBlockedV4(mapped[1]);
  if (s === "::" || s === "::1") return true;
  const parts = s.split(":").filter(Boolean);
  const h1 = parseInt(parts[0] || "0", 16), h2 = parseInt(parts[1] || "0", 16);
  if (!Number.isFinite(h1)) return true;
  if ((h1 & 0xfe00) === 0xfc00) return true; // fc00::/7 (ULA)
  if ((h1 & 0xffc0) === 0xfe80) return true; // fe80::/10 (링크 로컬)
  if ((h1 & 0xffc0) === 0xfec0) return true; // fec0::/10 (옛 사이트 로컬)
  if ((h1 & 0xff00) === 0xff00) return true; // ff00::/8 (멀티캐스트)
  if (h1 === 0) return true; // ::/96 (IPv4 호환 등)
  if (h1 === 0x2001 && h2 === 0x0db8) return true; // 2001:db8::/32 (문서)
  if (h1 === 0x0064 && h2 === 0xff9b) return true; // 64:ff9b::/96 (NAT64)
  if (h1 === 0x2002) return true; // 6to4
  return false;
}
export function isBlockedIp(ip: string): boolean {
  const s = String(ip || "").trim();
  return s.includes(":") ? isBlockedV6(s) : isBlockedV4(s);
}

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
  if (/^\d+(\.\d+){3}$/.test(host)) return isBlockedV4(host) ? { url: "", error: "private_address" } : { url: s };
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
