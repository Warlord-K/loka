import type { CanvasDoc, CanvasEdge, CanvasItem, CanvasOp } from "./reports";

export type CanvasStep = { before: CanvasDoc; after: CanvasDoc };

export const UNDO_LIMIT = 50;

function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

function changedFields(from: CanvasItem, to: CanvasItem): (Partial<CanvasItem> & { id: string }) | null {
  const patch: Record<string, unknown> = {};
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]);
  for (const key of keys) {
    if (key === "id" || key === "kind") continue;
    const want = (to as unknown as Record<string, unknown>)[key];
    const have = (from as unknown as Record<string, unknown>)[key];
    if (same(want, have)) continue;
    if (want === undefined) {
      if (typeof have === "boolean") patch[key] = false;
      continue;
    }
    patch[key] = want;
  }
  return Object.keys(patch).length ? { id: to.id, ...patch } : null;
}

function edgeKey(edge: CanvasEdge): string {
  return `${edge.from}>${edge.to}`;
}

export function stepOps(current: CanvasDoc, from: CanvasDoc, to: CanvasDoc): CanvasOp[] {
  const fromItems = new Map(from.items.map((item) => [item.id, item]));
  const toItems = new Map(to.items.map((item) => [item.id, item]));
  const nowItems = new Map(current.items.map((item) => [item.id, item]));
  const add = to.items.filter((item) => !fromItems.has(item.id) && !nowItems.has(item.id));
  const remove = from.items.filter((item) => !toItems.has(item.id) && nowItems.has(item.id)).map((item) => item.id);
  const update = to.items.flatMap((item) => {
    const was = fromItems.get(item.id);
    const now = nowItems.get(item.id);
    if (!was || !now || same(was, item)) return [];
    const patch = changedFields(now, item);
    return patch ? [patch] : [];
  });
  const fromEdges = new Map(from.edges.map((edge) => [edgeKey(edge), edge]));
  const toEdges = new Map(to.edges.map((edge) => [edgeKey(edge), edge]));
  const nowEdges = new Map(current.edges.map((edge) => [edgeKey(edge), edge]));
  const alive = new Set([...current.items.map((item) => item.id), ...add.map((item) => item.id)]);
  remove.forEach((id) => alive.delete(id));
  const connect = to.edges
    .filter((edge) => (!fromEdges.has(edgeKey(edge)) || fromEdges.get(edgeKey(edge))!.label !== edge.label) && alive.has(edge.from) && alive.has(edge.to))
    .filter((edge) => !same(nowEdges.get(edgeKey(edge)), edge))
    .map((edge) => (nowEdges.has(edgeKey(edge)) ? { from: edge.from, to: edge.to, ...(edge.label ? { label: edge.label } : {}) } : edge));
  const disconnect = from.edges.filter((edge) => !toEdges.has(edgeKey(edge)) && nowEdges.has(edgeKey(edge))).map((edge) => nowEdges.get(edgeKey(edge))!.id);
  const ops: CanvasOp[] = [];
  if (add.length) ops.push({ op: "add", items: add });
  if (update.length) ops.push({ op: "update", items: update });
  if (disconnect.length) ops.push({ op: "disconnect", ids: disconnect });
  if (connect.length) ops.push({ op: "connect", edges: connect });
  if (remove.length) ops.push({ op: "remove", ids: remove });
  return ops;
}

export function pushStep(stack: CanvasStep[], step: CanvasStep): CanvasStep[] {
  if (same(step.before, step.after)) return stack;
  return [...stack, step].slice(-UNDO_LIMIT);
}
