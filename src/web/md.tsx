// 마크다운을 HTML 문자열이 아니라 화면 요소로 바로 만든다. innerHTML을 쓰지 않으므로 본문이 코드로 실행될 길이 없다.
import type { ComponentChildren, JSX } from "preact";
import { safeUrl } from "../shared/safe";
import { fromMarkdown, type Block } from "../shared/blocks";
import { useState } from "preact/hooks";
import { copy } from "./store";
import { t } from "./i18n";

const INLINE = /(`[^`\n]+`)|(\*\*[^\n]+?\*\*)|(~~[^\n]+?~~)|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"'`]+)|((?:^|(?<=[^A-Za-z0-9._%+\-/@]))@[a-z0-9가-힣][a-z0-9_\-가-힣]{0,31})|(?<![\w*])\*([^*\s][^*\n]*?)\*(?![\w*])/gi;
export const hasMarkup = (s: string) => { INLINE.lastIndex = 0; const y = INLINE.test(s); INLINE.lastIndex = 0; return y; };
export function inline(s: string, known?: (h: string) => number | null): ComponentChildren[] {
  const out: ComponentChildren[] = []; let i = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index! > i) out.push(s.slice(i, m.index)); i = m.index! + m[0].length;
    if (m[1]) out.push(<code>{m[1].slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong>{inline(m[2].slice(2, -2), known)}</strong>);
    else if (m[3]) out.push(<s>{m[3].slice(2, -2)}</s>);
    else if (m[4]) out.push(<A href={m[5]}>{m[4]}</A>);
    else if (m[6]) { let u = m[6], tail = ""; while (/[.,;:!?'"\]}]$/.test(u) || (u.endsWith(")") && (u.match(/\(/g) || []).length < (u.match(/\)/g) || []).length)) { tail = u.slice(-1) + tail; u = u.slice(0, -1); } out.push(<A href={u}>{u.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "").slice(0, 60)}</A>, tail); }
    else if (m[7]) { let h = m[7].slice(1).toLowerCase(), raw = m[7].slice(1), l = known?.(h) ?? null; for (let n = h.length - 1; l === null && known && n > 0 && /[가-힣]/.test(h[n]); n--) { l = known(h.slice(0, n)); if (l !== null) raw = raw.slice(0, n); } out.push(l !== null ? <span class={"at l" + (l < 0 ? "u" : l % 8)}>@{raw}</span> : "@" + raw, m[7].slice(1 + raw.length)); }
    else if (m[8]) out.push(<em>{m[8]}</em>);
  }
  if (i < s.length) out.push(s.slice(i)); return out;
}
export function A({ href, children }: { href: string; children: ComponentChildren }) { const u = safeUrl(href); return u ? <a href={u} target="_blank" rel="noopener noreferrer">{children}</a> : <>{children}</>; }
export function Code({ text, lang }: { text: string; lang?: string }) { const [ok, set] = useState(false); return <div class="code"><div class="code-h"><span>{lang || ""}</span><button type="button" onClick={async () => { if (await copy(text, true)) { set(true); setTimeout(() => set(false), 1200); } }}>{ok ? t("copied") : t("copy")}</button></div><pre><code>{text}</code></pre></div>; }

export function BlockView({ b, n, known }: { b: Partial<Block>; n?: number; known?: (h: string) => number | null }): JSX.Element {
  const x = inline(b.text || "", known);
  switch (b.type) {
    case "h1": return <h2 class="h1">{x}</h2>; case "h2": return <h3 class="h2">{x}</h3>; case "h3": return <h4 class="h3">{x}</h4>;
    case "bullet": return <div class="li"><i>•</i><div>{x}</div></div>; case "number": return <div class="li"><i>{n}.</i><div>{x}</div></div>;
    case "todo": return <div class={"li" + (b.done ? " done" : "")}><i>{b.done ? "☑" : "☐"}</i><div>{x}</div></div>;
    case "quote": return <blockquote>{x}</blockquote>; case "callout": return <div class="callout">{x}</div>;
    case "code": return <Code text={b.text || ""} lang={b.lang} />; case "divider": return <hr />;
    case "link": return <p><A href={b.url || ""}>{b.text || b.url}</A></p>;
    case "table": return <div class="tw"><table><thead><tr>{(b.rows?.[0] || []).map((c) => <th>{inline(c, known)}</th>)}</tr></thead><tbody>{(b.rows || []).slice(1).map((r) => <tr>{r.map((c) => <td>{inline(c, known)}</td>)}</tr>)}</tbody></table></div>;
    default: return <p>{x}</p>;
  }
}
export function Markdown({ text, known }: { text: string; known?: (h: string) => number | null }) { let n = 0; return <div class="md">{fromMarkdown(text).map((b) => { n = b.type === "number" ? n + 1 : 0; return <BlockView b={b} n={n} known={known} />; })}</div>; }
