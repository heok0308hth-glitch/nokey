import { useMemo, useState } from "preact/hooks";
import { clock, lang, t, why } from "./i18n";
import { api, copy, run, toast, type Agent, type RoomStore } from "./store";
import { confirmBox, Copyable, Field, Icon, IconBtn, Seg, Sheet, Station, status } from "./ui";

// 키를 넣으면 바로 그 회사에 확인하고 고를 수 있는 모델을 보여 준다.
function KeyFields({ s, man, f, setF }: { s: RoomStore; man: any; f: any; setF: (x: any) => void }) {
  const r = man?.routes.find((x: any) => x.via === "api"), [list, setList] = useState<string[] | null>(null), [busy, setBusy] = useState(false), ask = async () => { setBusy(true); const x = await run(() => api("POST", s.path("/models"), { manifest_id: man.id, base_url: f.base_url, api_key: f.api_key })); setBusy(false); if (x) { setList(x.models); setF({ ...f, model: x.models[0] || "" }); } };
  return <>{r && !r.api.base && <Field label={t("apiBase")}><input class="in" type="url" inputMode="url" value={f.base_url || ""} placeholder="https://…/v1" onInput={(e) => setF({ ...f, base_url: e.currentTarget.value })} /></Field>}
    <Field label={t("apiKey")} note={t("apiKeyNote")}><input class="in" type="password" autocomplete="off" spellcheck={false} value={f.api_key || ""} onInput={(e) => { setF({ ...f, api_key: e.currentTarget.value.trim(), model: "" }); setList(null); }} /></Field>
    {r?.api.keys && <p class="sub"><a href={r.api.keys} target="_blank" rel="noopener noreferrer">{t("getKey", { n: man.name })}</a></p>}
    {!list ? <button type="button" class="btn" disabled={busy || !f.api_key || (r && !r.api.base && !f.base_url)} onClick={ask}>{t(busy ? "checkingKey" : "findModels")}</button> : list.length ? <Field label={t("model")}><select value={f.model} onChange={(e) => setF({ ...f, model: e.currentTarget.value })}>{list.map((x) => <option value={x}>{x}</option>)}</select></Field> : <Field label={t("model")}><input class="in" value={f.model || ""} onInput={(e) => setF({ ...f, model: e.currentTarget.value })} /></Field>}</>;
}

export function AddAgent({ s, cfg, catalog, onClose }: { s: RoomStore; cfg: any; catalog: any[]; onClose: () => void }) {
  const [q, setQ] = useState(""), [m, setM] = useState<any>(null), [via, setVia] = useState(""), [f, setF] = useState<any>({}), [busy, setBusy] = useState(false), [made, setMade] = useState<any>(null);
  const can = (c: any) => c.routes.filter((r: any) => r.via !== "api" || cfg.api_keys), hits = useMemo(() => { const k = q.trim().toLowerCase().replace(/\s/g, ""); return !k ? catalog : catalog.filter((c) => [c.name, c.id, c.handle, ...c.search].some((x: string) => x.toLowerCase().replace(/\s/g, "").includes(k))).concat(catalog.filter((c) => c.id === "other")).filter((c, i, a) => a.indexOf(c) === i); }, [q, catalog]).filter((c) => can(c).length);
  if (made) return <Connect s={s} agent={made.agent} connect={made.connect} man={m} onClose={onClose} />;
  if (!m) return <Sheet title={t("addT")} onClose={onClose}><div class="find"><Icon n="search" s={18} /><input class="in" value={q} placeholder={t("searchAi")} aria-label={t("searchAi")} onInput={(e) => setQ(e.currentTarget.value)} /></div>{!q && s.agents.some((a) => a.via === "free") && <p class="sub">{t("addLede")}</p>}
    <ul class="cat">{hits.map((c) => <li><button type="button" onClick={() => { setM(c); setVia(can(c)[0].via); setF({ name: c.id === "other" ? q.trim() || c.name : c.name, handle: c.handle, role: "", docs: "suggest", freedom: "balanced" }); }}><span class="cat-n"><b>{c.name}</b>{c.always_on && <em>{t("always")}</em>}</span><span class="cat-r">{t("v_" + can(c)[0].via)}</span></button></li>)}</ul></Sheet>;
  const set = (k: string) => (e: any) => setF({ ...f, [k]: e.currentTarget.value });
  const add = async () => { setBusy(true); const r = await run(() => api("POST", s.path("/agents"), { ...f, via, manifest_id: m.id, provider: m.provider })); setBusy(false); if (!r) return; if (!s.agents.some((a) => a.id === r.agent.id)) s.agents.push(r.agent); s.bump(); if (via === "api") { onClose(); toast(t("connected")); } else if (via === "manual") { onClose(); dispatchEvent(new CustomEvent("nk:mention", { detail: r.agent.handle })); } else setMade(r); };
  return <Sheet title={m.name} onClose={onClose}>
    <button type="button" class="txt back" onClick={() => setM(null)}><Icon n="back" s={16} />{t("back")}</button>
    <fieldset class="ways"><legend>{t("how")}</legend>{can(m).map((r: any) => <label class={r.via === via ? "on" : ""}><input type="radio" name="via" checked={r.via === via} onChange={() => setVia(r.via)} /><span><b>{t("v_" + r.via)}</b><small>{r.note[lang]}</small>{r.status === "experimental" && <small class="exp">{t("unproven")}</small>}</span></label>)}</fieldset>
    {m.id === "other" && <Field label={t("title").replace(/방 |Room /, "")}><input class="in" value={f.name} onInput={set("name")} /></Field>}
    {via === "api" && <KeyFields s={s} man={m} f={f} setF={setF} />}
    {via === "webhook" && <Field label={t("hookUrl")}><input class="in" type="url" inputMode="url" value={f.webhook_url || ""} onInput={set("webhook_url")} placeholder="https://" /></Field>}
    <Field label={t("role")}><input class="in" value={f.role} onInput={set("role")} placeholder={t("rolePh")} maxLength={80} /></Field>
    <details><summary>{t("more2")}</summary><Field label={t("handle")}><input class="in" value={f.handle} onInput={set("handle")} autocapitalize="none" /></Field>
      <div class="field"><span>{t("docsAccess")}</span><Seg label={t("docsAccess")} value={f.docs} onChange={(v) => setF({ ...f, docs: v })} options={[["read", t("d_read")], ["suggest", t("d_suggest")], ["write", t("d_write")]]} /></div>
      <div class="field"><span>{t("freedom")}</span><Seg label={t("freedom")} value={f.freedom} onChange={(v) => setF({ ...f, freedom: v })} options={[["ask", t("f_ask")], ["balanced", t("f_balanced")], ["free", t("f_free")]]} /></div></details>
    <div class="row end"><button type="button" class="btn pri" disabled={busy || (via === "webhook" && !f.webhook_url) || (via === "api" && (!f.api_key || !f.model))} onClick={add}>{t("add")}</button></div>
  </Sheet>;
}

export function Connect({ s, agent, connect, man, onClose }: { s: RoomStore; agent: Agent; connect: any; man: any; onClose: () => void }) {
  const a = s.agent(agent.id) || agent, up = a.via === "runner" ? a.online : a.status !== "invited", route = man?.routes.find((r: any) => r.via === a.via), steps: string[] = route?.setup?.[lang] || [], c = (v: string) => void copy(v);
  const kind = a.manifest_id === "ollama" ? "--ollama <model>" : a.manifest_id === "lm-studio" ? "--openai http://localhost:1234/v1 --model <model>" : a.manifest_id === "command" ? '--exec "<command>"' : "--openai <https://…/v1> --model <model> --key-env API_KEY";
  const cmd = `curl -fsSLo nokey.mjs ${connect.runner} && node nokey.mjs ${connect.api} ${connect.token} ${kind}`;
  return <Sheet title={t("connT", { n: a.name })} onClose={onClose}>
    {a.via === "mcp" && <><Copyable label={t("addr")} value={connect.mcp_url} onCopy={c} note={t("addrNote", { n: a.name })} /></>}
    {a.via === "rest" && <><Copyable label={t("apiDoc")} value={connect.openapi} onCopy={c} /><Copyable label={t("token")} value={connect.token} onCopy={c} note={t("addrNote", { n: a.name })} /></>}
    {a.via === "runner" && <Copyable label={t("runCmd")} value={cmd} onCopy={c} note={t("addrNote", { n: a.name })} />}
    {a.via === "webhook" && <><p class="lead">{t("hookNote", { h: a.handle })}</p><Copyable label={t("secret")} value={connect.webhook_secret} onCopy={c} note="X-Nokey-Signature: t=…,v1=HMAC-SHA256(secret, t + '.' + body)" /></>}
    {steps.length > 0 && <ol class="steps">{steps.map((x) => <li>{x}</li>)}</ol>}
    {a.via !== "webhook" && <p class={"wait" + (up ? " ok" : "")} role="status"><i />{t(up ? "connected" : "waiting")}</p>}
    <div class="row end"><button type="button" class={"btn" + (up || a.via === "webhook" ? " pri" : "")} onClick={onClose}>{t(up || a.via === "webhook" ? "done" : "doneLater")}</button></div>
  </Sheet>;
}

function KeyEdit({ s, a, man }: { s: RoomStore; a: Agent; man: any }) {
  const [f, setF] = useState<any>({}), [on, set] = useState(false); if (!on) return <p class="sub">{t("model")}: {a.model} <button type="button" class="txt" onClick={() => set(true)}>{t("changeKey")}</button></p>;
  return <><KeyFields s={s} man={man} f={f} setF={setF} /><div class="row"><button type="button" class="btn sm pri" disabled={!f.api_key || !f.model} onClick={() => run(async () => { await api("POST", s.path(`/agents/${a.id}/key`), f); set(false); setF({}); toast(t("saved")); })}>{t("save")}</button><button type="button" class="btn sm ghost" onClick={() => set(false)}>{t("cancel")}</button></div></>;
}

export function AgentList({ s, cfg, catalog, onAdd }: { s: RoomStore; cfg: any; catalog: any[]; onAdd: () => void }) {
  const [busy, setBusy] = useState(""), test = async (a: Agent) => { setBusy(a.id); const r = await run(() => api("POST", s.path(`/agents/${a.id}/check`), {})); setBusy(""); if (r) toast(r.ok ? t(r.code === "seen" ? "pingSeen" : "pingOk", { n: a.name, s: (r.ms / 1000).toFixed(1) }) : t("pingBad", { n: a.name, r: why(r.code) })); };
  const [open, setOpen] = useState<string | null>(null), [conn, setConn] = useState<any>(null), edit = s.canEdit();
  const patch = (id: string, b: any) => run(() => api("PATCH", s.path("/agents/" + id), b)), post = (id: string, p: string, b: any = {}) => run(() => api("POST", s.path(`/agents/${id}/${p}`), b));
  return <section class="sec"><h3>AI</h3>
    <ol class="ags">{s.agents.map((a, i) => { const st = status(a, null), man = catalog.find((c) => c.id === a.manifest_id), o = open === a.id; return <li class={a.enabled ? "" : "dim"}><div class="ag-h"><Station name={a.name} line={a.line} s={32} /><button type="button" class="ag-n" aria-expanded={o} onClick={() => setOpen(o ? null : a.id)}><b>{a.name}</b><span>@{a.handle}{a.role ? ", " + a.role : ""}</span></button><span class={"stat s-" + st}>{t("s_" + st)}{a.retry_at && st === "limited" ? ` ${clock(a.retry_at)}` : ""}</span>{edit && <><IconBtn n="up" label={t("up")} disabled={!i} onClick={() => patch(a.id, { move: -1 })} /><IconBtn n="down" label={t("down")} disabled={i === s.agents.length - 1} onClick={() => patch(a.id, { move: 1 })} /></>}</div>
      {o && <div class="ag-b">{a.last_error && a.status !== "ready" && <p class="sub bad">{why(a.last_error)}</p>}<p class="sub">{t("v_" + a.via)}{a.webhook ? ` ${a.webhook}` : ""}</p>{edit && <>{a.via === "api" && <KeyEdit s={s} a={a} man={man} />}
        <Field label={t("role")}><input class="in" defaultValue={a.role} maxLength={80} onChange={(e) => patch(a.id, { role: e.currentTarget.value })} /></Field>
        <div class="field"><span>{t("docsAccess")}</span><Seg label={t("docsAccess")} value={a.docs} onChange={(v) => patch(a.id, { docs: v })} options={[["read", t("d_read")], ["suggest", t("d_suggest")], ["write", t("d_write")]]} /></div>
        <div class="field"><span>{t("freedom")}</span><Seg label={t("freedom")} value={a.freedom} onChange={(v) => patch(a.id, { freedom: v })} options={[["ask", t("f_ask")], ["balanced", t("f_balanced")], ["free", t("f_free")]]} /></div>
        <div class="row wrap"><button type="button" class="btn sm" onClick={() => patch(a.id, { enabled: !a.enabled })}>{t(a.enabled ? "turnOff" : "turnOn")}</button>{a.via !== "manual" && <button type="button" class="btn sm" disabled={busy === a.id} onClick={() => void test(a)}>{t(busy === a.id ? "pinging" : "ping")}</button>}{a.via === "free" ? null : ["limited", "error"].includes(a.status) ? <button type="button" class="btn sm" onClick={() => post(a.id, "ready")}>{t("markReady")}</button> : <button type="button" class="btn sm" onClick={() => post(a.id, "limit", { reason: "usage limit" })}>{t("markLimit")}</button>}
          {!["manual", "api", "free"].includes(a.via) && <><button type="button" class="btn sm" onClick={() => run(async () => { const r = await api("POST", s.path(`/agents/${a.id}/token`), {}); setConn({ agent: a, connect: r.connect, man }); })}>{t("reconnect")}</button><button type="button" class="btn sm" onClick={() => run(async () => { await api("DELETE", s.path(`/agents/${a.id}/token`)); toast(t("saved")); })}>{t("revoke")}</button></>}
          <button type="button" class="btn sm bad" onClick={async () => { if (await confirmBox(t("removeQ", { n: a.name }), t("remove"))) void run(() => api("DELETE", s.path("/agents/" + a.id))); }}>{t("remove")}</button></div></>}</div>}</li>; })}</ol>
    {s.agents.length > 1 && <p class="sub">{t("orderNote")}</p>}{edit && <div class="row wrap"><button type="button" class="btn" onClick={onAdd}><Icon n="plus" s={18} />{t("addAi")}</button>{cfg.free?.length > 0 && !s.agents.some((a) => a.via === "free") && <button type="button" class="btn" onClick={() => run(async () => { await api("POST", s.path("/free"), {}); await s.load(); })}>{t("addFree")}</button>}</div>}
    {conn && <Connect s={s} {...conn} onClose={() => setConn(null)} />}
  </section>;
}
