// 书架接力目标的一次性跨屏传递。
// 不修改 nav.ts / App.tsx：书架在 push 前写入，Reader/Editor 获得 projectId+chapterId
// 后消费并定位；消费后立即清除，避免返回后再次进入时重复高亮。
//
// R14：目标同时绑定决策时的来源 signal 与读/写模式。换配对/来源中止后旧目标
// 不可被新来源同 ID 章节消费；读入口与写入口不互相抢目标。signal 只放内存，
// 不落库、不当作网络权限。

export interface PendingHandoffTarget {
  projectId: string;
  chapterId: string;
  paragraphIndex: number;
  mode: "read" | "edit";
  source: "computer" | "local";
}

type PendingHandoffEntry = {
  target: PendingHandoffTarget;
  signal: AbortSignal;
};

const pendingTargets = new Map<string, PendingHandoffEntry>();

function keyOf(projectId: string, chapterId: string): string {
  return `${projectId}\u0000${chapterId}`;
}

/** 写入当前书架选择的接力目标；同一项目/章节重复选择时覆盖旧目标。 */
export function setPendingHandoffTarget(target: PendingHandoffTarget, signal: AbortSignal): void {
  if (!target?.projectId || !target.chapterId) return;
  // 已中止的来源不能写入可被后续消费的目标。
  if (!signal || signal.aborted) return;
  pendingTargets.set(keyOf(target.projectId, target.chapterId), { target: { ...target }, signal });
}

/** 仅查看目标，不清除（供提示条/滚动定位判断）；已中止或来源不同的目标不算有效。 */
export function peekPendingHandoffTarget(
  projectId: string,
  chapterId: string,
  signal?: AbortSignal,
): PendingHandoffTarget | null {
  const entry = pendingTargets.get(keyOf(projectId, chapterId));
  if (!entry || entry.signal.aborted) return null;
  if (signal && entry.signal !== signal) return null;
  return { ...entry.target };
}

/**
 * 消费匹配的接力目标；章节不匹配、来源已失效/不一致或读/写模式不匹配时返回 null。
 * 失效来源的旧目标顺手清除；模式不匹配时保留目标，避免读入口或写入口互相抢目标。
 */
export function consumePendingHandoffTarget(
  projectId: string,
  chapterId: string,
  signal: AbortSignal,
  mode: PendingHandoffTarget["mode"],
): PendingHandoffTarget | null {
  const key = keyOf(projectId, chapterId);
  const entry = pendingTargets.get(key);
  if (!entry) return null;
  if (entry.signal.aborted) {
    pendingTargets.delete(key);
    return null;
  }
  // A late caller from the previous source must not delete the newly
  // installed target that happens to reuse the same project/chapter IDs.
  if (!signal || signal.aborted || entry.signal !== signal || entry.target.mode !== mode) return null;
  pendingTargets.delete(key);
  return { ...entry.target };
}

/** 测试或重置场景使用；业务流程不应主动清空未消费目标。 */
export function clearPendingHandoffTargets(): void {
  pendingTargets.clear();
}