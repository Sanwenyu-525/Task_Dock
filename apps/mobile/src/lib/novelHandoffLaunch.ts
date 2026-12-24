// 书架接力目标的一次性跨屏传递。
// 不修改 nav.ts / App.tsx：书架在 push 前写入，Reader/Editor 获得 projectId+chapterId
// 后消费并定位；消费后立即清除，避免返回后再次进入时重复高亮。

export interface PendingHandoffTarget {
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  mode: "read" | "edit";
  source: "computer" | "local";
}

const pendingTargets = new Map<string, PendingHandoffTarget>();

function keyOf(projectId: string, chapterId: string): string {
  return `${projectId}\u0000${chapterId}`;
}

/** 写入当前书架选择的接力目标；同一项目/章节重复选择时覆盖旧目标。 */
export function setPendingHandoffTarget(target: PendingHandoffTarget): void {
  if (!target?.projectId || !target.chapterId) return;
  pendingTargets.set(keyOf(target.projectId, target.chapterId), { ...target });
}

/** 仅查看目标，不清除（供提示条/滚动定位判断）。 */
export function peekPendingHandoffTarget(
  projectId: string,
  chapterId: string,
): PendingHandoffTarget | null {
  return pendingTargets.get(keyOf(projectId, chapterId)) ?? null;
}

/** 消费匹配的接力目标；章节不匹配或已消费时返回 null，且不清除其他章节的目标。 */
export function consumePendingHandoffTarget(
  projectId: string,
  chapterId: string,
): PendingHandoffTarget | null {
  const key = keyOf(projectId, chapterId);
  const target = pendingTargets.get(key);
  if (!target) return null;
  pendingTargets.delete(key);
  return { ...target };
}

/** 测试或重置场景使用；业务流程不应主动清空未消费目标。 */
export function clearPendingHandoffTargets(): void {
  pendingTargets.clear();
}
