// 문서 = Y.Map("blocks")[id] → Y.Map{type,pos,text(Y.Text),…}. 순서는 pos 문자열이 정한다.
// 배열 이동(삭제+삽입)과 달리, 한 사람이 옮기는 동안 다른 사람이 고친 글자가 사라지지 않는다.
import * as Y from "yjs";
import { safeUrl } from "./safe";

export const BLOCK_TYPES = ["h1", "h2", "h3", "p", "bullet", "number", "todo", "quote", "callout", "code", "table", "link", "divider"] as const;
export type BlockType = (typeof BLOCK_TYPES)[number];
export type Block = { id: string; type: BlockType; text: string; done?: boolean; lang?: string; url?: string; rows?: string[][]; src?: string };
export type Op =
  | { op: "append"; type?: BlockType; text?: string; after?: string; url?: string; lang?: string; rows?: string[][]; src?: string; done?: boolean }
  | { op: "update"; id: string; text?: string; type?: BlockType; done?: boolean; url?: string }
  | { op: "delete"; id: string }
  | { op: "markdown"; text: string; after?: string; first?: boolean };

const ABC = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
export function between(a: string | null, b: string | null): string {
  let out = "", i = 0, lo = a || "", hi = b;
  for (;;) {
    const x = i < lo.length ? ABC.indexOf(lo[i]) : 0;
    const y = hi !== null && hi !== undefined && i < hi.length ? ABC.indexOf(hi[i]) : ABC.length;
    if (y - x > 1) return out + ABC[(x + y) >> 1] + ABC[1 + Math.floor(Math.random() * 60)];
    out += ABC[x];
    if (y > x) hi = null;
    i++;
  }
}
export const newBlockId = () => "b_" + Array.from(crypto.getRandomValues(new Uint8Array(6)), (n) => n.toString(16).padStart(2, "0")).join("");

export const root = (d: Y.Doc) => d.getMap<Y.Map<any>>("blocks");
export function order(d: Y.Doc): [string, Y.Map<any>][] {
  return [...root(d).entries()].filter(([, m]) => m instanceof Y.Map).sort((a, b) => {
    const p = String(a[1].get("pos")), q = String(b[1].get("pos"));
    return p < q ? -1 : p > q ? 1 : a[0] < b[0] ? -1 : 1;
  });
}
const T = (v: any): BlockType => ((BLOCK_TYPES as readonly string[]).includes(v) ? v : "p");
function cleanRows(v: any): string[][] {
  const rows = (Array.isArray(v) ? v : []).slice(0, 200).map((r: any) => (Array.isArray(r) ? r : []).slice(0, 20).map((c: any) => String(c ?? "").slice(0, 2000)));
  const w = Math.max(1, ...rows.map((r) => r.length));
  return (rows.length ? rows : [["", ""], ["", ""]]).map((r) => [...r, ...Array(Math.max(0, w - r.length)).fill("")]);
}
export function readBlock(id: string, m: Y.Map<any>): Block {
  const t = m.get("text"), type = T(m.get("type"));
  const b: Block = { id, type, text: t instanceof Y.Text ? t.toString() : String(t ?? "") };
  if (type === "todo") b.done = !!m.get("done");
  if (type === "code") b.lang = String(m.get("lang") || "").slice(0, 24);
  if (type === "link") b.url = safeUrl(m.get("url"));
  if (type === "table") { const r = m.get("rows"); b.rows = r instanceof Y.Array ? r.toArray().map((x: any) => (x instanceof Y.Array ? x.toArray().map(String) : [])) : []; }
  if (m.get("src")) b.src = String(m.get("src"));
  return b;
}
export const readBlocks = (d: Y.Doc): Block[] => order(d).map(([id, m]) => readBlock(id, m));

export function insert(d: Y.Doc, b: Partial<Block>, after?: string | null, atStart = false): string {
  const list = order(d);
  const i = after ? list.findIndex(([id]) => id === after) : atStart ? -1 : list.length - 1;
  const at = after && i < 0 ? list.length - 1 : i;
  const lo = at >= 0 ? String(list[at][1].get("pos")) : null, hi = at + 1 < list.length ? String(list[at + 1][1].get("pos")) : null;
  const id = b.id && !root(d).has(b.id) && /^[A-Za-z0-9_\-]{1,64}$/.test(b.id) ? b.id : newBlockId();
  const m = new Y.Map<any>();
  const type = T(b.type);
  m.set("type", type); m.set("pos", between(lo, hi !== null && lo !== null && hi <= lo ? null : hi));
  m.set("text", new Y.Text(String(b.text ?? "").slice(0, 50000)));
  if (type === "todo") m.set("done", !!b.done);
  if (type === "code") m.set("lang", String(b.lang || "").slice(0, 24));
  if (type === "link") m.set("url", safeUrl(b.url));
  if (type === "table") m.set("rows", Y.Array.from(cleanRows(b.rows).map((r) => Y.Array.from(r))));
  if (b.src) m.set("src", String(b.src).slice(0, 64));
  root(d).set(id, m);
  return id;
}
export function setText(t: Y.Text, next: string) {
  const cur = t.toString();
  if (cur === next) return;
  let s = 0;
  while (s < cur.length && s < next.length && cur[s] === next[s]) s++;
  let e = 0;
  while (e < cur.length - s && e < next.length - s && cur[cur.length - 1 - e] === next[next.length - 1 - e]) e++;
  if (cur.length - s - e) t.delete(s, cur.length - s - e);
  if (next.length - s - e) t.insert(s, next.slice(s, next.length - e));
}
export function move(d: Y.Doc, id: string, dir: -1 | 1) {
  const l = order(d), i = l.findIndex(([x]) => x === id), j = i + dir;
  if (i < 0 || j < 0 || j >= l.length) return;
  const pos = (k: number) => (l[k] ? String(l[k][1].get("pos")) : null);
  l[i][1].set("pos", dir < 0 ? between(pos(j - 1), pos(j)) : between(pos(j), pos(j + 1)));
}
export function applyOps(d: Y.Doc, ops: Op[]): { ok: boolean; error?: string; touched: string[] } {
  const touched: string[] = [];
  for (const o of ops as any[]) {
    if (o?.op === "append") { if (o.type && T(o.type) !== o.type) return { ok: false, error: "invalid_block_type", touched }; touched.push(insert(d, o, o.after)); }
    else if (o?.op === "markdown") { let a = o.after, top = !!o.first; for (const b of fromMarkdown(String(o.text || ""))) { a = insert(d, b, a, top); top = false; touched.push(a); } }
    else if (o?.op === "update") {
      const m = root(d).get(String(o.id)); if (!m) return { ok: false, error: "block_not_found", touched };
      if (o.type) m.set("type", T(o.type));
      if (typeof o.text === "string") { const t = m.get("text"); if (t instanceof Y.Text) setText(t, o.text.slice(0, 50000)); }
      if (typeof o.done === "boolean") m.set("done", o.done);
      if (o.url !== undefined) m.set("url", safeUrl(o.url));
      touched.push(String(o.id));
    } else if (o?.op === "delete") { if (!root(d).has(String(o.id))) return { ok: false, error: "block_not_found", touched }; root(d).delete(String(o.id)); touched.push(String(o.id)); }
    else return { ok: false, error: "invalid_op", touched };
  }
  return { ok: true, touched };
}

export function toMarkdown(blocks: Block[]): string {
  let n = 0; const out: string[] = [];
  blocks.forEach((b, i) => {
    n = b.type === "number" ? n + 1 : 0;
    const t = b.text, p = blocks[i - 1];
    const list = ["bullet", "number", "todo"];
    if (i && !(p && list.includes(p.type) && list.includes(b.type))) out.push("");
    switch (b.type) {
      case "h1": out.push("# " + t); break; case "h2": out.push("## " + t); break; case "h3": out.push("### " + t); break;
      case "bullet": out.push("- " + t); break; case "number": out.push(`${n}. ` + t); break;
      case "todo": out.push(`- [${b.done ? "x" : " "}] ` + t); break;
      case "quote": out.push(t.split("\n").map((l) => "> " + l).join("\n")); break;
      case "callout": out.push(("[!NOTE]\n" + t).split("\n").map((l) => "> " + l).join("\n")); break;
      case "code": out.push("```" + (b.lang || "") + "\n" + t + "\n```"); break;
      case "link": out.push(`[${t || b.url}](${b.url})`); break;
      case "divider": out.push("---"); break;
      case "table": {
        const r = b.rows || []; const c = (s: string) => s.replace(/\|/g, "\\|").replace(/\n/g, " ");
        if (r.length) out.push(["| " + r[0].map(c).join(" | ") + " |", "|" + r[0].map(() => " --- ").join("|") + "|", ...r.slice(1).map((x) => "| " + x.map(c).join(" | ") + " |")].join("\n"));
        break;
      }
      default: out.push(t);
    }
  });
  return out.join("\n");
}

export function fromMarkdown(md: string): Partial<Block>[] {
  const L = String(md).replace(/\r\n?/g, "\n").split("\n"), out: Partial<Block>[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) out.push({ type: "p", text: para.join("\n") }); para = []; };
  for (let i = 0; i < L.length; i++) {
    const l = L[i]; let m: RegExpMatchArray | null;
    if ((m = l.match(/^\s*```(.*)$/))) { flush(); const c: string[] = []; while (++i < L.length && !/^\s*```\s*$/.test(L[i])) c.push(L[i]); out.push({ type: "code", lang: m[1].trim(), text: c.join("\n") }); }
    else if (!l.trim()) flush();
    else if ((m = l.match(/^(#{1,6})\s+(.*)$/))) { flush(); out.push({ type: (["h1", "h2", "h3"] as const)[Math.min(m[1].length, 3) - 1], text: m[2] }); }
    else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) { flush(); out.push({ type: "divider", text: "" }); }
    else if ((m = l.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/))) { flush(); out.push({ type: "todo", done: m[1] !== " ", text: m[2] }); }
    else if ((m = l.match(/^\s*[-*•]\s+(.*)$/))) { flush(); out.push({ type: "bullet", text: m[1] }); }
    else if ((m = l.match(/^\s*\d+[.)]\s+(.*)$/))) { flush(); out.push({ type: "number", text: m[1] }); }
    else if (/^\s*>/.test(l)) { flush(); const q = [l]; while (i + 1 < L.length && /^\s*>/.test(L[i + 1])) q.push(L[++i]); const t = q.map((x) => x.replace(/^\s*>\s?/, "")); const note = /^\[!\w+\]/.test(t[0]); out.push({ type: note ? "callout" : "quote", text: (note ? t.slice(1) : t).join("\n") }); }
    else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|[\s:|-]+\|\s*$/.test(L[i + 1] || "")) {
      flush(); const cells = (s: string) => s.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
      const rows = [cells(l)]; i++; while (i + 1 < L.length && /^\s*\|.*\|\s*$/.test(L[i + 1])) rows.push(cells(L[++i])); out.push({ type: "table", text: "", rows });
    } else if ((m = l.match(/^\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\s*$/))) { flush(); out.push({ type: "link", text: m[1], url: m[2] }); }
    else para.push(l);
  }
  flush();
  return out;
}

// 옛 DUET 문서 블록을 새 형식으로 옮긴다.
export function fromLegacy(blocks: any[]): Partial<Block>[] {
  const out: Partial<Block>[] = [];
  for (const b of Array.isArray(blocks) ? blocks.slice(0, 2000) : []) {
    const text = String(b?.text ?? "");
    if (b?.type === "h2") out.push({ type: "h2", text });
    else if (b?.type === "callout") out.push({ type: "callout", text: (b.kind ? `[${b.kind}] ` : "") + text });
    else if (b?.type === "checklist") for (const it of b.items || []) out.push({ type: "todo", text: String(it?.text ?? ""), done: !!it?.done });
    else if (b?.type === "table") out.push({ type: "table", text: "", rows: b.rows });
    else if (b?.type === "link") out.push({ type: "link", text: String(b.memo || b.url || ""), url: b.url });
    else if ((BLOCK_TYPES as readonly string[]).includes(b?.type)) out.push({ ...b, id: undefined });
    else if (text) out.push({ type: "p", text });
  }
  return out;
}
