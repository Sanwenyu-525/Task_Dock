//! 操作队列的文案键与结果语义配色：进行中中性、成功/失败/部分各有类名。

import type { QueueEffect } from "../../lib/filesWorkspace/operationQueue";
import { isFileJobTerminal, type FileJobSnapshot } from "../../lib/bridge";
import type { FileQueueEntry } from "../../lib/filesWorkspace/operationQueue";

export const EFFECT_KEY = {
  copy: "fw.queue.copy",
  move: "fw.queue.move",
  delete: "fw.queue.delete",
  deletePermanent: "fw.queue.deletePermanent",
  rename: "fw.queue.rename",
} as const satisfies Record<QueueEffect, string>;

export const JOB_KIND_KEY = {
  copy: "fw.queue.copy",
  move: "fw.queue.move",
  rename: "fw.queue.rename",
  delete: "fw.queue.delete",
  delete_permanent: "fw.queue.deletePermanent",
  delete_duplicates: "fw.queue.deleteDuplicates",
  restore: "fw.queue.restore",
  purge: "fw.queue.purge",
  empty: "fw.queue.empty",
  compress: "fw.queue.compress",
  extract: "fw.queue.extract",
} as const satisfies Record<FileJobSnapshot["kind"], string>;

/**
 * 任务结果语义配色类（2026-11-29 验收）：进行中=中性、成功=success、失败=error、
 * 跳过/部分=warning；取消结束保持中性。只决定类名，颜色由 CSS 语义 Token 给出。
 */
export function jobTone(job: FileJobSnapshot): string {
  if (!isFileJobTerminal(job)) return " is-running";
  if (job.status === "cancelled") return "";
  if (job.status === "failed" || job.failed > 0) return " has-error";
  if (job.status === "partial" || job.partial > 0 || job.skipped > 0) return " has-warning";
  return " has-success";
}

/** 前端 IPC 批次同语义：running=中性、有失败=error、有跳过/部分=warning、完成=success。 */
export function localEntryTone(entry: FileQueueEntry): string {
  if (entry.status === "running") return " is-running";
  if (entry.failed > 0 || entry.status === "failed") return " has-error";
  if (entry.skipped > 0 || entry.partial > 0) return " has-warning";
  return " has-success";
}
