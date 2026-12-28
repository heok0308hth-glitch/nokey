// 대화를 노선도로 바꾼다. 부름 = 본선에서 갈라짐, 답 = 되돌아옴, 한도 인계 = 같은 자리에서 다른 색으로 환승.
// 선의 모양은 서버의 요청 상태에서만 나온다. 가져가기 전은 점선, 가져간 뒤는 실선이다.
import type { Agent, Msg, Task } from "./store";

export type Seg = { x: number; kind: "through" | "out" | "in" | "swap-in" | "swap-out"; from?: number; line: number; dash: boolean };
export type Cell = { dot: number; line: number; segs: Seg[]; swap?: number };
export const X0 = 13, STEP = 15, Y = 21;
export const laneX = (k: number) => X0 + STEP * (k + 1);

export function rail(msgs: Msg[], tasks: Task[], agent: (id: string) => Agent | undefined): { cells: Cell[]; lanes: number; live: Map<string, number> } {
  const at = new Map(msgs.map((m, i) => [m.id, i])), n = msgs.length, cells: Cell[] = msgs.map((m) => ({ dot: X0, line: -1, segs: [] })), live = new Map<string, number>();
  const kids = new Map(tasks.filter((t) => t.from_task).map((t) => [t.from_task!, t]));
  const swapRow = (child: Task, parent?: Task) => { let best = -1; msgs.forEach((m, i) => { if (m.kind === "handoff" && m.reply_to === child.message_id && m.created <= child.created + 50 && (best < 0 || m.created > msgs[best].created) && (!parent || m.meta?.to === agent(child.agent_id)?.handle)) best = i; }); return best; };
  type L = { t: Task; a: number; b: number; end: "done" | "swap" | "open"; swapStart: boolean };
  const list: L[] = [];
  for (const t of tasks) {
    if (t.status === "cancelled" || !agent(t.agent_id)) continue;
    const parent = t.from_task ? tasks.find((x) => x.id === t.from_task) : undefined, sw = t.from_task ? swapRow(t, parent) : -1;
    const a = t.from_task ? sw : at.get(t.message_id) ?? -1; let b = n, end: L["end"] = "open";
    if (t.status === "done") { const r = t.reply_id ? at.get(t.reply_id) : undefined; if (r === undefined) continue; b = r; end = "done"; }
    if (t.status === "handed") { const k = kids.get(t.id), r = k ? swapRow(k, t) : -1; if (r < 0) continue; b = r; end = "swap"; }
    if (b > a) list.push({ t, a, b, end, swapStart: !!t.from_task && sw >= 0 });
  }
  list.sort((p, q) => p.a - q.a || Number(q.swapStart) - Number(p.swapStart) || p.t.created - q.t.created);
  const free: number[] = [], lane = new Map<string, number>(); let lanes = 0;
  for (const l of list) {
    let k = l.swapStart && lane.has(l.t.from_task!) ? lane.get(l.t.from_task!)! : -1;
    if (k < 0) { k = 0; while (free[k] !== undefined && free[k] >= l.a && !(free[k] === l.a && l.a < 0)) k++; }
    free[k] = l.b; lane.set(l.t.id, k); lanes = Math.max(lanes, k + 1);
    const x = laneX(Math.min(k, 4)), line = agent(l.t.agent_id)!.line;
    for (let i = Math.max(0, l.a); i <= Math.min(l.b, n - 1); i++) {
      const c = cells[i], dash = l.t.status === "queued" || l.t.status === "blocked" || ["failed", "limited"].includes(l.t.status);
      if (i === l.a) { if (l.swapStart) { c.swap = line; c.dot = x; c.segs.push({ x, kind: "swap-out", line, dash }); } else c.segs.push({ x, kind: "out", line, dash }); }
      else if (i === l.b && l.end === "done") { c.dot = x; c.line = line; c.segs.push({ x, kind: "in", line, dash: false }); }
      else if (i === l.b && l.end === "swap") { c.dot = x; c.line = line; c.segs.push({ x, kind: "swap-in", line, dash: false }); }
      else c.segs.push({ x, kind: "through", line, dash });
    }
    if (l.end === "open") live.set(l.t.id, k);
  }
  msgs.forEach((m, i) => { const c = cells[i]; for (const s of c.segs) if (s.kind === "out") s.from = c.dot; });
  return { cells, lanes: Math.min(lanes, 5), live };
}
