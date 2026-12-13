//! 分区排序纯函数：上移/下移、拖到目标位置、完整集合校验。
//!
//! 所有函数不读写数据库：UI 只负责算出下一份顺序，提交失败时用权威数据恢复。
//! 业务模块通过 `GroupOrderPolicy` 传入「固定首位」规则（暂存架默认分区），
//! 公共层不认识 `shelf-default`。

import type { GroupOrderPolicy } from "../lib/contracts/models/grouping";

export type GroupOrderErrorCode =
  | "not-found"
  | "out-of-range"
  | "fixed-first"
  | "duplicate-id"
  | "unknown-id"
  | "missing-id"
  | "empty";

export interface GroupOrderError {
  code: GroupOrderErrorCode;
  message: string;
}

export interface GroupOrderResult<T> {
  /** 成功时是新的数组；失败时为 null。 */
  next: T[] | null;
  error: GroupOrderError | null;
}

function fail<T>(code: GroupOrderErrorCode, message: string): GroupOrderResult<T> {
  return { next: null, error: { code, message } };
}

function effectiveIndex<T extends { id: string }>(
  groups: T[],
  id: string,
  policy: GroupOrderPolicy,
): number {
  const index = groups.findIndex((group) => group.id === id);
  if (policy.kind === "fixed-first" && groups[0]?.id === policy.id) {
    // 固定分区在首位时不允许落在它前面：把目标位置夹到 1。
    return index === 0 ? 1 : index;
  }
  return index;
}

/** 把 `id` 移动 `delta` 个位置（-1 上移，+1 下移）。 */
export function moveGroupByOffset<T extends { id: string }>(
  groups: T[],
  id: string,
  delta: number,
  policy: GroupOrderPolicy,
): GroupOrderResult<T> {
  const index = groups.findIndex((group) => group.id === id);
  if (index < 0) return fail("not-found", "分区不存在，请刷新后重试");
  const target = index + delta;
  if (target < 0 || target >= groups.length) {
    return fail("out-of-range", "已经到边界，无法继续移动");
  }
  const next = [...groups];
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item);
  if (policy.kind === "fixed-first" && next[0]?.id !== policy.id) {
    return fail("fixed-first", "固定分区必须保持在第一位");
  }
  return { next, error: null };
}

/** 把 `sourceId` 拖到 `targetId` 当前所在的位置。 */
export function reorderGroupBefore<T extends { id: string }>(
  groups: T[],
  sourceId: string,
  targetId: string,
  policy: GroupOrderPolicy,
): GroupOrderResult<T> {
  if (sourceId === targetId) return { next: [...groups], error: null };
  const from = groups.findIndex((group) => group.id === sourceId);
  const to = groups.findIndex((group) => group.id === targetId);
  if (from < 0 || to < 0) return fail("not-found", "分区不存在，请刷新后重试");
  const next = [...groups];
  const [item] = next.splice(from, 1);
  const insertAt = effectiveIndex(next, targetId, policy);
  next.splice(insertAt < 0 ? to : insertAt, 0, item);
  if (policy.kind === "fixed-first" && next[0]?.id !== policy.id) {
    return fail("fixed-first", "固定分区必须保持在第一位");
  }
  return { next, error: null };
}

/** 校验完整排序列表：非空、无重复、不遗漏、不含未知 id、满足首位策略。 */
export function validateGroupOrder(
  existingIds: string[],
  orderedIds: string[],
  policy: GroupOrderPolicy,
): GroupOrderError | null {
  if (orderedIds.length === 0) return { code: "empty", message: "排序列表不能为空" };
  if (new Set(orderedIds).size !== orderedIds.length) {
    return { code: "duplicate-id", message: "排序列表含重复分区" };
  }
  if (policy.kind === "fixed-first" && orderedIds[0] !== policy.id) {
    return { code: "fixed-first", message: "固定分区必须保持在第一位" };
  }
  if (existingIds.length !== orderedIds.length) {
    return { code: "missing-id", message: "分区列表已变化，请重新加载" };
  }
  const existing = new Set(existingIds);
  if (orderedIds.some((id) => !existing.has(id))) {
    return { code: "unknown-id", message: "排序列表含未知分区，请重新加载" };
  }
  return null;
}

/** 按给定 id 顺序重排数组；顺序不完整时原样返回（调用方应先校验）。 */
export function applyGroupOrder<T extends { id: string }>(
  groups: T[],
  orderedIds: string[],
): T[] {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ordered = orderedIds
    .map((id) => byId.get(id))
    .filter((group): group is T => Boolean(group));
  return ordered.length === groups.length ? ordered : groups;
}

/** 默认策略：任意顺序（浏览器自定义分区）。 */
export const ANY_GROUP_ORDER: GroupOrderPolicy = { kind: "any" };

/** 生成固定首位策略。 */
export function fixedFirst(id: string): GroupOrderPolicy {
  return { kind: "fixed-first", id };
}
