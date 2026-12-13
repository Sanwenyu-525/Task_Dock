//! 回收站视图的纯数据口径：分页常量、删除时间占位、同步结论分级、任务进度文案、排序项。
//!
//! 全部无副作用、不依赖 React 状态，便于单测直接断言（见 RecycleWorkspaceView.test.tsx）。

import type { FileJobSnapshot, RecycleSyncSummary } from "../../lib/bridge";
import { formatModified } from "../../lib/filesWorkspace/fileMeta";
import type { useLocale } from "../../hooks/useLocale";
import type { MessageKey } from "../../i18n/messages";

export const ROW_H = 30;
export const PAGE_SIZE = 400;
export const MAX_CACHED_PAGES = 6;

/** 孤儿 `$R` 没有可解析的删除时间，用占位符而不是 1970 年伪装成真实数据。 */
export function formatDeleted(ms: number): string {
  return ms > 0 ? formatModified(ms) : "—";
}

export interface SyncDoneMessage {
  key: MessageKey;
  params: Record<string, string | number>;
  kind: "success" | "warning" | "error" | "info";
}

/**
 * `recycle:sync-done` 摘要 → 用户可见结论。
 *
 * 四种结果必须分开（旧实现无论成败都弹「同步完成」）：
 * - 取消：本轮没扫完，统计可能仍陈旧；
 * - 全部失败：索引没有任何有效更新，列表仍是旧数据；
 * - 部分失败：成功的卷已更新，失败卷保留旧数据 —— 必须点名卷与错误码，
 *   否则用户会把「部分」当成「全部」；
 * - 全部成功。
 */
export function syncDoneMessage(
  summary: Pick<RecycleSyncSummary, "cancelled" | "volumes" | "error">,
): SyncDoneMessage {
  const total = summary.volumes.length;
  if (summary.cancelled) {
    return { key: "fw.recycle.syncCancelled", params: { count: total }, kind: "info" };
  }
  const failed = summary.volumes.filter((volume) => volume.state !== "ok");
  // 只点名前 3 个卷，避免 toast 被几十个卷名撑爆；总数单独给文案使用。
  const detail = failed
    .slice(0, 3)
    .map((volume) => `${volume.volume}（${volume.errorCode ?? volume.state}）`)
    .join("、");
  if (total > 0 && failed.length === total) {
    return {
      key: "fw.recycle.syncFailed",
      params: { detail: detail || (summary.error ?? ""), total: failed.length },
      kind: "error",
    };
  }
  if (failed.length > 0) {
    return {
      key: "fw.recycle.syncPartial",
      params: { detail, total: failed.length },
      kind: "warning",
    };
  }
  return { key: "fw.recycle.syncDone", params: { count: total }, kind: "success" };
}

export function jobProgressLabel(job: FileJobSnapshot, t: ReturnType<typeof useLocale>["t"]): string {
  const { done, total, ok, failed, skipped } = job;
  const remaining = Math.max(0, total - done);
  switch (job.status) {
    case "pending":
      return t("fw.recycle.jobQueued");
    case "paused":
      return t("fw.queue.paused");
    case "running":
      return t("fw.recycle.jobRunning", { done, total, ok, failed });
    case "cancelling":
      return t("fw.recycle.jobCancelling", { ok, failed, remaining });
    case "cancelled":
      return t("fw.recycle.jobCancelledResult", { ok, failed, remaining });
    case "partial":
      return t("fw.recycle.jobFinishedPartial", { ok, failed, skipped });
    case "failed":
      return t("fw.recycle.jobFailedResult", { ok, failed });
    case "completed":
      return t("fw.recycle.jobFinished", { ok, failed, skipped });
  }
}

export type SortKey = "deleted" | "size" | "name" | "path" | "volume";
export type KindKey = "all" | "file" | "folder";

/** 永久删除的实际语义：完整删除 / 只移出索引（异常项）/ 两者混合。 */
export type PurgeScope = "full" | "indexOnly" | "mixed";

export const SORT_OPTIONS: Array<{ value: SortKey; zh: string; en: string }> = [
  { value: "deleted", zh: "删除时间", en: "Deleted" },
  { value: "size", zh: "大小", en: "Size" },
  { value: "name", zh: "文件名", en: "Name" },
  { value: "path", zh: "原始路径", en: "Path" },
  { value: "volume", zh: "磁盘", en: "Volume" },
];
