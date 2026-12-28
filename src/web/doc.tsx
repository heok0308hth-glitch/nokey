import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import * as Y from "yjs";
import { BLOCK_TYPES, fromMarkdown, insert, move, order, readBlock, readBlocks, root, setText, toMarkdown, type Block, type BlockType } from "../shared/blocks";
import { safeUrl } from "../shared/safe";
import { ago, t } from "./i18n";
import { BlockView, hasMarkup } from "./md";
import { api, copy, run, toast, useSub, type Doc, type DocLive, type RoomStore } from "./store";
import { confirmBox, Icon, IconBtn, Sheet } from "./ui";

export function Docs({ s, cur, setCur }: { s: RoomStore; cur: string | null; setCur: (id: string) => void }) {
  const d = s.docs.find((x) => x.id === cur) || s.docs[0], [hist, setHist] = useState(false), [menu, setMenu] = useState(false), edit = s.canEdit();
  const add = () => run(async () => { const r = await api("POST", s.path("/docs"), { title: t("untitled") }); if (!s.docs.some((x) => x.id === r.doc.id)) s.docs.push(r.doc); setCur(r.doc.id); s.bump(); });
  if (!d) return <section class="docs"><div class="empty">{edit && <button type="button" class="btn pri" onClick={add}>{t("newDoc")}</button>}</div></section>;
  const live = s.doc(d.id);
  return <section class="docs" aria-label={t("doc")}>
    <div class="d-bar"><nav class="tabs2" aria-label={t("doc")}>{s.docs.map((x) => <button type="button" aria-current={x.id === d.id} class={x.id === d.id ? "on" : ""} onClick={() => setCur(x.id)}>{x.title}</button>)}{edit && <button type="button" class="mk" aria-label={t("newDoc")} title={t("newDoc")} onClick={add}><Icon n="plus" s={18} /></button>}</nav>
      <span class="rel"><IconBtn n="more" label={t("settings")} onClick={() => setMenu(!menu)} />{menu && <><div class="veil" onClick={() => setMenu(false)} /><div class="menu" role="menu"><button role="menuitem" onClick={() => { setMenu(false); setHist(true); }}>{t("versions")}</button><button role="menuitem" onClick={() => { setMenu(false); void copy(`# ${d.title}\n\n${toMarkdown(readBlocks(live.y))}`); }}>{t("mdCopy")}</button>{edit && <button role="menuitem" class="bad" onClick={async () => { setMenu(false); if (await confirmBox(t("archiveQ", { t: d.title }), t("archive"))) void run(() => api("PATCH", s.path("/docs/" + d.id), { archived: true })); }}>{t("archive")}</button>}</div></>}</span></div>
    <Editor key={d.id} s={s} d={d} live={live} edit={edit} />
    {hist && <History s={s} d={d} onClose={() => setHist(false)} />}
  </section>;
}

function Editor({ s, d, live, edit }: { s: RoomStore; d: Doc; live: DocLive; edit: boolean }) {
  useSub(live); const y = live.y, list = order(y), [cur, setCur] = useState<string | null>(null), focus = useRef<{ id: string; at: number } | null>(null), box = useRef<HTMLDivElement>(null), [title, setTitle] = useState(d.title), typing = useRef(false);
  useEffect(() => { if (!typing.current) setTitle(d.title); }, [d.title]);
  useEffect(() => { s.raw({ t: "at", doc: cur ? d.id : "", block: cur || "" }); }, [cur]); useEffect(() => () => { s.raw({ t: "at", doc: "", block: "" }); }, []);
  useLayoutEffect(() => { const f = focus.current; if (!f) return; const e = box.current?.querySelector<HTMLTextAreaElement>(`[data-b="${f.id}"] textarea, [data-b="${f.id}"] input`); if (e) { focus.current = null; e.focus(); const p = f.at < 0 ? e.value.length : f.at; e.setSelectionRange(p, p); } });
  const go = (id: string, at = -1) => { focus.current = { id, at }; setCur(id); live.bump(); };
  const tx = (f: () => void) => y.transact(f, "local"), txt = (id: string) => root(y).get(id)!.get("text") as Y.Text;
  const addAfter = (id: string | null, b: Partial<Block>) => { let n = ""; tx(() => { n = insert(y, b, id); }); go(n, 0); return n; };
  const remove = (id: string) => { const i = list.findIndex(([x]) => x === id), p = list[i - 1] || list[i + 1]; tx(() => { root(y).delete(id); if (!order(y).length) insert(y, { type: "p", text: "" }); }); const l = p || order(y)[0]; if (l) go(l[0]); };
  const setType = (id: string, type: BlockType) => { tx(() => { const m = root(y).get(id)!; m.set("type", type); if (type === "table" && !(m.get("rows") instanceof Y.Array)) m.set("rows", Y.Array.from([["", ""], ["", ""]].map((r) => Y.Array.from(r)))); }); go(id); };
  const others = new Map([...s.at.entries()].filter(([u, v]) => u !== s.me.uid && v.doc === d.id).map(([, v]) => [v.block, v.name])); let n = 0;
  const known = (h: string) => s.byHandle(h)?.line ?? null, c = cur && root(y).get(cur) ? cur : null;
  return <><div class="d-scroll"><article class="page" ref={box}>
    <input class="d-title" value={title} readOnly={!edit} aria-label={t("title")} onFocus={() => (typing.current = true)} onInput={(e) => setTitle(e.currentTarget.value)} onBlur={() => { typing.current = false; const v = title.trim(); if (v && v !== d.title) void run(() => api("PATCH", s.path("/docs/" + d.id), { title: v })); else setTitle(d.title); }} onKeyDown={(e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); e.currentTarget.blur(); if (list[0]) go(list[0][0], 0); } }} />
    <div class="d-meta">{edit ? <select value={d.status} aria-label={t("settings")} onChange={(e) => run(() => api("PATCH", s.path("/docs/" + d.id), { status: e.currentTarget.value }))}>{["draft", "review", "approved"].map((x) => <option value={x}>{t("ds_" + x)}</option>)}</select> : <span>{t("ds_" + d.status)}</span>}<span>v{d.version}</span><span>{t(live.status === "saved" ? "docSaved" : live.status === "saving" ? "docSync" : "docOff")}</span></div>
    {!live.ready && <p class="lead">{t("loading")}</p>}
    {live.ready && list.map(([id, m], i) => { const b = readBlock(id, m); n = b.type === "number" ? n + 1 : 0; return <BlockEdit key={id} b={b} n={n} m={m} edit={edit} on={cur === id} who={others.get(id)} known={known} onFocus={() => setCur(id)}
      onText={(v) => tx(() => setText(txt(id), v))} tx={tx} setType={(x) => setType(id, x)}
      onSplit={(a, z) => { tx(() => setText(txt(id), a)); const keep: BlockType[] = ["bullet", "number", "todo"]; if (keep.includes(b.type) && !a && !z) setType(id, "p"); else addAfter(id, { type: keep.includes(b.type) ? b.type : "p", text: z }); }}
      onBack={() => { if (b.type !== "p") return setType(id, "p"); const p = list[i - 1]; if (!p) return; const pt = p[1].get("type"); if (["divider", "table", "link"].includes(pt)) { if (!b.text) remove(id); return; } const at = txt(p[0]).length; tx(() => { txt(p[0]).insert(at, b.text); root(y).delete(id); }); go(p[0], at); }}
      onArrow={(k) => { const o = list[i + k]; if (o) go(o[0], k < 0 ? -1 : 0); return !!o; }}
      onPaste={(md) => { const bs = fromMarkdown(md); let a = id; tx(() => { for (const x of bs) a = insert(y, x, a); if (!b.text) root(y).delete(id); }); go(a); }} />; })}
    {live.ready && edit && <button type="button" class="tail" aria-label={t("insertB")} onClick={() => { const l = list.at(-1); if (l && l[1].get("type") === "p" && !txt(l[0]).length) go(l[0]); else addAfter(l?.[0] || null, { type: "p", text: "" }); }} />}
  </article></div>
    {edit && live.ready && <div class="d-tools" role="toolbar" onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("select")) e.preventDefault(); }}>
      <select value={c ? root(y).get(c)!.get("type") : "p"} disabled={!c} aria-label={t("insertB")} onChange={(e) => c && setType(c, e.currentTarget.value as BlockType)}>{BLOCK_TYPES.map((x) => <option value={x}>{t("b_" + x)}</option>)}</select>
      <IconBtn n="plus" label={t("insertB")} onClick={() => addAfter(c || list.at(-1)?.[0] || null, { type: "p", text: "" })} /><IconBtn n="up" label={t("up")} disabled={!c} onClick={() => { tx(() => move(y, c!, -1)); go(c!); }} /><IconBtn n="down" label={t("down")} disabled={!c} onClick={() => { tx(() => move(y, c!, 1)); go(c!); }} /><IconBtn n="trash" label={t("delBlock")} disabled={!c} onClick={() => remove(c!)} /><span class="gap" /><IconBtn n="undo" label={t("undo")} disabled={!live.undo.undoStack.length} onClick={() => { live.undo.undo(); live.bump(); }} /><IconBtn n="redo" label={t("redo")} disabled={!live.undo.redoStack.length} onClick={() => { live.undo.redo(); live.bump(); }} />
    </div>}</>;
}

type BP = { b: Block; n: number; m: Y.Map<any>; edit: boolean; on: boolean; who?: string; known: (h: string) => number | null; onFocus: () => void; onText: (v: string) => void; tx: (f: () => void) => void; setType: (t: BlockType) => void; onSplit: (a: string, z: string) => void; onBack: () => void; onArrow: (k: 1 | -1) => boolean; onPaste: (md: string) => void };
function BlockEdit(p: BP) {
  const { b, edit, on } = p, ta = useRef<HTMLTextAreaElement>(null), ime = useRef(false), [slash, setSlash] = useState<string | null>(null), [pick, setPick] = useState(0);
  const isText = !["divider", "table", "link"].includes(b.type), raw = edit && isText && (on || !hasMarkup(b.text));
  // 다른 사람이 같은 칸을 고쳐도 커서가 밀리지 않도록, 바뀐 앞부분만큼만 옮긴다. 한글 조합 중에는 손대지 않는다.
  useLayoutEffect(() => { const e = ta.current; if (!e) return; if (!ime.current && e.value !== b.text) { const o = e.value, a = e.selectionStart, z = e.selectionEnd; let k = 0; while (k < o.length && k < b.text.length && o[k] === b.text[k]) k++; const sh = (x: number) => (x <= k ? x : Math.max(k, x + b.text.length - o.length)); e.value = b.text; if (document.activeElement === e) e.setSelectionRange(sh(a), sh(z)); } e.style.height = "0"; e.style.height = e.scrollHeight + "px"; });
  useEffect(() => { const e = ta.current; if (!e) return; const o = new ResizeObserver(() => { e.style.height = "0"; e.style.height = e.scrollHeight + "px"; }); o.observe(e.parentElement!); return () => o.disconnect(); }, [raw]);
  const wrap = (c: any) => <div class={`bl b-${b.type}${on ? " on" : ""}${b.done ? " done" : ""}`} data-b={b.id}>{p.who && <span class="here">{p.who}</span>}{c}</div>;
  if (b.type === "divider") return wrap(<div tabIndex={edit ? 0 : -1} role="separator" onFocus={p.onFocus} onKeyDown={(e) => { if (e.key === "Backspace" || e.key === "Delete") { e.preventDefault(); p.setType("p"); } }}><hr /></div>);
  if (b.type === "table") return wrap(<Table {...p} />);
  if (b.type === "link") return wrap(edit ? <div class="lk"><input class="in" value={b.text} placeholder={t("title")} aria-label={t("title")} onFocus={p.onFocus} onInput={(e) => p.onText(e.currentTarget.value)} /><input class="in" type="url" inputMode="url" defaultValue={b.url} placeholder={t("linkPh")} aria-label={t("linkPh")} onFocus={p.onFocus} onChange={(e) => { const v = e.currentTarget.value.trim(), u = safeUrl(v); if (v && !u) { toast(t("badLink")); e.currentTarget.value = b.url || ""; return; } p.tx(() => p.m.set("url", u)); }} />{b.url && <a href={b.url} target="_blank" rel="noopener noreferrer">{new URL(b.url).host}</a>}</div> : <BlockView b={b} />);
  const lead = b.type === "bullet" ? <i>•</i> : b.type === "number" ? <i>{p.n}.</i> : b.type === "todo" ? <button type="button" class="ck" role="checkbox" aria-checked={!!b.done} aria-label={b.text || t("b_todo")} disabled={!edit} onClick={() => p.tx(() => p.m.set("done", !b.done))}>{b.done && <Icon n="check" s={14} />}</button> : null;
  if (!raw) return wrap(<>{lead}<div class="view" onClick={(e) => { if (edit && !(e.target as HTMLElement).closest("a,button")) { p.onFocus(); requestAnimationFrame(() => ta.current?.focus()); } }}>{b.type === "code" || !["bullet", "number", "todo"].includes(b.type) ? <BlockView b={b} n={p.n} known={p.known} /> : <BlockView b={{ ...b, type: "p" }} known={p.known} />}</div></>);
  const opts = slash === null ? [] : BLOCK_TYPES.filter((x) => t("b_" + x).toLowerCase().includes(slash) || x.startsWith(slash));
  const choose = (x: BlockType) => { p.onText(b.text.replace(/\/[^\s/]*$/, "")); setSlash(null); p.setType(x); };
  return wrap(<>{lead}<textarea ref={ta} rows={1} defaultValue={b.text} spellcheck={b.type !== "code"} placeholder={on ? t("blockPh") : ""} aria-label={t("b_" + b.type)} onFocus={p.onFocus} onBlur={() => setTimeout(() => setSlash(null), 150)}
    onCompositionStart={() => (ime.current = true)} onCompositionEnd={(e) => { ime.current = false; p.onText(e.currentTarget.value); }}
    onInput={(e) => {
      const el = e.currentTarget, v = el.value; el.style.height = "0"; el.style.height = el.scrollHeight + "px"; if (ime.current) return;
      const sc = b.type === "p" && v.match(/^(#{1,3}|[-*]|1\.|\[ ?\]|>|```|---)\s$/); if (sc || (b.type === "p" && v === "---")) { const k = (sc ? sc[1] : v), ty: BlockType = k === "#" ? "h1" : k === "##" ? "h2" : k === "###" ? "h3" : k === "1." ? "number" : k[0] === "[" ? "todo" : k === ">" ? "quote" : k === "```" ? "code" : k === "---" ? "divider" : "bullet"; p.onText(""); el.value = ""; p.setType(ty); return; }
      p.onText(v); const m = v.slice(0, el.selectionStart).match(/(?:^|\s)\/([^\s/]*)$/); setSlash(m && b.type !== "code" ? m[1].toLowerCase() : null); setPick(0);
    }}
    onPaste={(e) => { const v = e.clipboardData?.getData("text/plain") || ""; if (b.type !== "code" && v.includes("\n") && fromMarkdown(v).length > 1) { e.preventDefault(); p.onPaste(v); } }}
    onKeyDown={(e) => {
      if (e.isComposing) return; const el = e.currentTarget, a = el.selectionStart, z = el.selectionEnd;
      if (opts.length) { if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setPick((pick + (e.key === "ArrowDown" ? 1 : opts.length - 1)) % opts.length); return; } if (e.key === "Enter") { e.preventDefault(); choose(opts[pick]); return; } if (e.key === "Escape") { setSlash(null); return; } }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") return;
      if (e.key === "Enter" && !e.shiftKey && b.type !== "code") { e.preventDefault(); p.onSplit(el.value.slice(0, a), el.value.slice(z)); }
      else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); p.onSplit(el.value, ""); }
      else if (e.key === "Backspace" && a === 0 && z === 0) { e.preventDefault(); p.onBack(); }
      else if (e.key === "ArrowUp" && !el.value.slice(0, a).includes("\n") && a === z && a === 0) { if (p.onArrow(-1)) e.preventDefault(); }
      else if (e.key === "ArrowDown" && a === z && a === el.value.length) { if (p.onArrow(1)) e.preventDefault(); }
      else if (e.key === "Tab" && b.type === "code") { e.preventDefault(); el.setRangeText("  ", a, z, "end"); p.onText(el.value); }
    }} />
    {opts.length > 0 && <div class="pop slash" role="listbox">{opts.map((x, i) => <button type="button" role="option" aria-selected={i === pick} class={i === pick ? "on" : ""} onMouseDown={(e) => { e.preventDefault(); choose(x); }}>{t("b_" + x)}</button>)}</div>}</>);
}
function Table({ b, m, edit, tx, onFocus }: BP) {
  const rows = b.rows || [], arr = () => m.get("rows") as Y.Array<Y.Array<string>>;
  return <div onFocusIn={onFocus}><div class="tw"><table><tbody>{rows.map((r, i) => <tr>{r.map((c, j) => { const C = i ? "td" : "th"; return <C>{edit ? <textarea rows={1} value={c} aria-label={`${i + 1}, ${j + 1}`} onInput={(e) => { const v = e.currentTarget.value.slice(0, 2000); tx(() => { const row = arr().get(i); row.delete(j, 1); row.insert(j, [v]); }); }} /> : c}</C>; })}</tr>)}</tbody></table></div>{edit && <div class="row"><button type="button" class="btn sm ghost" onClick={() => tx(() => arr().push([Y.Array.from(rows[0]?.map(() => "") || [""])]))}>{t("addRow")}</button><button type="button" class="btn sm ghost" onClick={() => tx(() => arr().forEach((r) => r.push([""])))}>{t("addCol")}</button></div>}</div>;
}

function History({ s, d, onClose }: { s: RoomStore; d: Doc; onClose: () => void }) {
  const [list, setList] = useState<any[] | null>(null), [v, setV] = useState<any>(null); const open = (id: string) => run(async () => setV(await api("GET", s.path(`/docs/${d.id}/revisions/${id}`))));
  useEffect(() => { void run(async () => { const r = await api("GET", s.path(`/docs/${d.id}/revisions`)); setList(r.revisions); if (r.revisions[0]) void open(r.revisions[0].id); }); }, []);
  const diff = useMemo(() => { if (!v) return []; const key = (b: Block) => b.type + "|" + b.text + "|" + (b.done ? 1 : 0) + JSON.stringify(b.rows || "") + (b.url || ""), old: Block[] = v.previous, now: Block[] = v.revision.blocks, om = new Map(old.map((b) => [b.id, b])), nm = new Map(now.map((b) => [b.id, b])), out: { k: string; b: Block; was?: Block }[] = []; for (const b of now) { const o = om.get(b.id); out.push(!o ? { k: "add", b } : key(o) !== key(b) ? { k: "chg", b, was: o } : { k: "", b }); } for (const b of old) if (!nm.has(b.id)) { const i = old.indexOf(b), at = i > 0 ? out.findIndex((x) => x.b.id === old[i - 1].id) + 1 : 0; out.splice(at, 0, { k: "del", b }); } return out; }, [v]);
  return <Sheet title={t("versions")} onClose={onClose} wide><div class="hist"><ol>{(list || []).map((r) => <li><button type="button" class={v?.revision.id === r.id ? "on" : ""} onClick={() => open(r.id)}><b>v{r.version}</b><span>{s.members.find((m) => m.handle === r.by)?.name || s.byHandle(r.by)?.name || r.by}</span><time>{ago(r.at)}</time></button></li>)}</ol>
    <div class="h-view">{v && <>{v.revision.version === 1 && <p class="sub">{t("diffNone")}</p>}<div class="md">{diff.map((x) => <div class={"df " + x.k}>{x.was && x.was.text !== x.b.text && <div class="was"><BlockView b={x.was} n={1} /></div>}<BlockView b={x.b} n={1} /></div>)}</div>{s.canEdit() && list && v.revision.id !== list[0].id && <button type="button" class="btn pri" onClick={() => run(async () => { await api("POST", s.path(`/docs/${d.id}/restore`), { revision: v.revision.id }); toast(t("restored")); onClose(); })}>{t("restore")}</button>}</>}</div></div></Sheet>;
}
