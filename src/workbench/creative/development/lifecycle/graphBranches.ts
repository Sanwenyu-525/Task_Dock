import { lifecycleRefKey, type EntityRef, type WorkItem } from "../../../../lib/developmentLifecycle";
import type { LifecycleTraceEdge } from "../../../../lib/developmentLifecycleTrace";

/** 只投影服务端已授权、已加载的局部图；分支状态不生成业务关系或突破读取上限。 */
export function graphBranches(center: EntityRef | null, loadedNodes: readonly WorkItem[], loadedEdges: readonly LifecycleTraceEdge[],
  expanded: ReadonlySet<string>, all: boolean, dataDepth: number) {
  const uniqueNodes = new Map(loadedNodes.map((node) => [lifecycleRefKey(node.ref), node]));
  const uniqueEdges = [...new Map(loadedEdges.map((edge) => [edge.id, edge])).values()];
  const centerKey = center ? lifecycleRefKey(center) : "";
  const firstHop = new Set<string>();
  if (dataDepth === 1) {
    // 一跳结果以服务端投影为准，边上限不足时也不隐藏已返回的邻接对象。
    for (const key of uniqueNodes.keys()) if (key !== centerKey) firstHop.add(key);
  }
  for (const edge of uniqueEdges) {
    if (edge.origin === "derived_path") continue;
    const from = lifecycleRefKey(edge.from); const to = lifecycleRefKey(edge.to);
    if (from === centerKey && to !== centerKey) firstHop.add(to);
    if (to === centerKey && from !== centerKey) firstHop.add(from);
  }
  const visible = new Set([centerKey, ...firstHop]);
  if (all) for (const key of uniqueNodes.keys()) visible.add(key);
  else for (const edge of uniqueEdges) {
    if (edge.origin === "derived_path") continue;
    const from = lifecycleRefKey(edge.from); const to = lifecycleRefKey(edge.to);
    if (firstHop.has(from) && expanded.has(from)) visible.add(to);
    if (firstHop.has(to) && expanded.has(to)) visible.add(from);
  }
  const nodes = [...uniqueNodes].filter(([key]) => visible.has(key)).map(([, node]) => node);
  const edges = uniqueEdges.filter((edge) => visible.has(lifecycleRefKey(edge.from)) && visible.has(lifecycleRefKey(edge.to))
    && uniqueNodes.has(lifecycleRefKey(edge.from)) && uniqueNodes.has(lifecycleRefKey(edge.to))
    && (edge.origin !== "derived_path" || edge.via.every((ref) => visible.has(lifecycleRefKey(ref)))));
  return { nodes, edges, branches: [...uniqueNodes].filter(([key]) => firstHop.has(key)).map(([, node]) => node), loaded: uniqueNodes.size };
}
