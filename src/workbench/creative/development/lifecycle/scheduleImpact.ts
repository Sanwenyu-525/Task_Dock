import type { ScheduleNode } from "../../../../lib/developmentLifecycleDelivery";

export const DAY = 86_400_000;
export function instant(value: string | null): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/i.test(value)) return null;
  const date = new Date(value.slice(0, 10));
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value.slice(0, 10)) return null;
  const result = Date.parse(value);
  return Number.isFinite(result) ? result : null;
}

interface Estimate {
  finish: number | null;
  uncertain: boolean;
  driver: string | null;
}

export function scheduleImpact(nodes: ScheduleNode[], focus: string, days: number, now: number) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  if (!byId.has(focus) || byId.size !== nodes.length) throw new Error("工作项已变化，请刷新路线图。");
  const children = new Map(nodes.map(n => [n.id, [] as string[]]));
  const degree = new Map(nodes.map(n => [n.id, n.predecessors.length]));
  for (const node of nodes) for (const id of node.predecessors) {
    if (!byId.has(id)) throw new Error("前置关系不完整，请刷新路线图。");
    children.get(id)!.push(node.id);
  }
  const order = nodes.filter(n => !n.predecessors.length);
  for (const node of order) for (const id of children.get(node.id)!) {
    const left = degree.get(id)! - 1;
    degree.set(id, left);
    if (!left) order.push(byId.get(id)!);
  }
  if (order.length !== nodes.length) throw new Error("存在循环依赖，无法推算。请先修复前置关系。");

  // 同一后继只取最晚的前置完成时间，保留原工期，先消耗排期余量。
  function forecast(extra: number) {
    const result = new Map<string, Estimate>();
    for (const n of order) {
      const start = instant(n.startAt);
      const due = instant(n.dueAt);
      const done = n.status === "completed";
      let uncertain = !!n.missing || due === null || (!!n.startAt && start === null)
        || (start !== null && due !== null && start > due);
      let driver: string | null = null;
      let latest = -Infinity;
      for (const id of n.predecessors) {
        if (byId.get(id)!.status === "completed") continue;
        const prior = result.get(id)!;
        uncertain ||= prior.uncertain || start === null;
        if (prior.finish !== null && prior.finish > latest) {
          latest = prior.finish;
          driver = id;
        }
      }
      if (done) { result.set(n.id, { finish: due, uncertain: false, driver: null }); continue; }
      const duration = start !== null && due !== null ? Math.max(0, due - start) : 0;
      const floor = n.status === null ? -Infinity : now;
      const planned = Math.max(due ?? -Infinity, floor, start ?? -Infinity);
      const earliest = Math.max(planned, latest + duration);
      const finish = due === null ? null : earliest + (n.id === focus ? extra : 0);
      result.set(n.id, { finish, uncertain, driver: latest + duration > planned ? driver : null });
    }
    return result;
  }
  const base = forecast(0);
  const projected = forecast(days * DAY);
  function row(id: string) {
    const node = byId.get(id)!;
    const current = base.get(id)!;
    const next = projected.get(id)!;
    const due = instant(node.dueAt);
    return { node, ...next, due, baseline: current.finish,
      late: due === null || next.finish === null ? null : Math.max(0, next.finish - due),
      extra: current.finish === null || next.finish === null ? null : next.finish - current.finish };
  }
  function walk(up: boolean) {
    const queue = [focus];
    const parents = new Map<string, string>();
    for (const id of queue) {
      const node = byId.get(id)!;
      if (node.status === "completed") continue;
      for (const next of up ? node.predecessors : children.get(id)!) {
        if (parents.has(next) || next === focus || byId.get(next)!.status === "completed") continue;
        parents.set(next, id);
        queue.push(next);
      }
    }
    return queue.slice(1).map(id => ({
      ...row(id),
      path: () => {
        const path = [id];
        let current = id;
        while (parents.has(current)) { current = parents.get(current)!; path.push(current); }
        return (up ? path : path.reverse()).map(k => byId.get(k)!);
      },
    }));
  }
  return { focus: row(focus), upstream: walk(true), downstream: walk(false), byId };
}
