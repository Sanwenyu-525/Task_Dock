// UI labels for the progress persistence contract. A local queue is not a
// delivery receipt; none of these outcomes prove the desktop has received it.
import type { NovelProgressReportOutcome } from "../db/novelProgress";
import { isAppError } from "./errors";

export function novelProgressOutcomeLabel(outcome: NovelProgressReportOutcome, mode: "edit" | "read"): string {
  const position = mode === "edit" ? "编辑位置" : "阅读位置";
  if (outcome.local === "preserved-newer" || outcome.delivery === "protected-newer") {
    return `较新的${position}已保留`;
  }
  if (outcome.local === "held") return `旧来源${position}已保留在本机`;
  if (outcome.delivery === "queued") return `手机${position}已入本机发送队列，待同步`;
  if (outcome.delivery === "protected-scope") return `手机${position}保存在本机，未授权回传当前电脑`;
  return `手机${position}保存在本机`;
}

export function novelProgressFailureLabel(error: unknown): string {
  return isAppError(error) && error.code === "novel_progress_queue_failed"
    ? "本机接力位置已保留，发送未提交"
    : "接力位置更新未确认";
}
