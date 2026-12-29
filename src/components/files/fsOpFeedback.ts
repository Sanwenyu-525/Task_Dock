//! 文件操作结果的**统一**用户反馈（文件工作区面板与单个分栏共用）。
//!
//! 为什么需要统一：同一份 `FsOpReport` 曾经在 `FilesWorkspacePanel` 与
//! `FilePane` 各写一套 Toast 文案，判定条件只用 `failed > 0`，因此
//! 「1 项失败 + 3 项成功」会被当成完全成功提示，也不显示失败原因与下一步。
//!
//! 这里只做「业务结果 → 一句人话」的映射：
//! - 只要 `failed + partial > 0` 就不提示「全部成功」；
//! - 失败原因取稳定错误码分类（权限 / 占用 / 同名冲突…），不展示路径；
//! - 明确指向「设置 · 诊断与日志」，因为权威事件由 Rust 按同一 operation_id 写入。

import type { FileJobSnapshot, FsOpReport } from "../../lib/bridge";
import type { MessageKey } from "../../i18n";
import { confirmedSucceededPaths, refreshFileJobs, reportFromJob } from "../../lib/filesWorkspace/fileJobs";
import { normalizeError } from "../../lib/errors";
import {
  reasonKeyForCategory,
  summarizeOpReport,
  type FsOpSummary,
  type ReasonSuffix,
} from "../../lib/filesWorkspace/opReport";

export type FsOpEffect = "copy" | "move" | "deleteRecycle" | "deletePermanent";

// 必须与 `useLocale()` 的 `t` 双向兼容（`MessageKey` 是 zh-CN 的键字面量联合）：
// 只写 `key: string` 会在 strictFunctionTypes 下拒绝接收 `t`；把 vars 放宽到
// `MessageParams` 又会让测试桩（Record<string, string|number>）反而不兼容。
type Translator = (key: MessageKey, vars?: Record<string, string | number>) => string;
type ShowToast = (message: string, options?: { kind?: "success" | "error" | "warning" | "info" }) => void;

/** 成功提示的 i18n 键（未完整成功时不用）。 */
const OK_KEY: Record<FsOpEffect, MessageKey> = {
  copy: "fw.report.copyOk",
  move: "fw.report.moveOk",
  deleteRecycle: "fw.report.deleteOk",
  deletePermanent: "fw.report.deletePermanent",
};

/** 未完整成功时的标题键。 */
const FAIL_KEY: Record<FsOpEffect, MessageKey> = {
  copy: "fw.report.partialCopy",
  move: "fw.report.partialMove",
  deleteRecycle: "fw.report.partialDelete",
  deletePermanent: "fw.report.partialDelete",
};

/** 分类后缀 → 完整 i18n 键（编译期校验每个键都真实存在）。 */
const REASON_KEY: Record<ReasonSuffix, MessageKey> = {
  not_found: "fw.reason.not_found",
  permission: "fw.reason.permission",
  io: "fw.reason.io",
  conflict: "fw.reason.conflict",
  validation: "fw.reason.validation",
  unsupported: "fw.reason.unsupported",
  cancelled: "fw.reason.cancelled",
  unknown: "fw.reason.unknown",
};

/**
 * 展示一次文件操作的结果。
 *
 * 返回 `true` 表示「全部成功」，调用方不要再自行提示，避免两套文案。
 */
export function showFsOpOutcome(args: {
  effect: FsOpEffect;
  report: FsOpReport;
  t: Translator;
  showToast: ShowToast;
}): boolean {
  const { effect, report, t, showToast } = args;
  const summary = summarizeOpReport(report);
  if (summary.ok === 0 && summary.unsuccessful === 0 && summary.skipped === 0) {
    showToast(t("fw.report.noConfirmedResult"), { kind: "warning" });
    return false;
  }
  if (summary.unsuccessful === 0) {
    if (summary.skipped > 0) {
      showToast(t("fw.report.withSkipped", { count: summary.ok, skipped: summary.skipped }), { kind: "info" });
      return false;
    }
    showToast(t(OK_KEY[effect], { count: summary.ok }), { kind: "success" });
    return true;
  }
  showToast(
    t(FAIL_KEY[effect], {
      ok: summary.ok,
      failed: summary.failed,
      partial: summary.partial,
      skipped: summary.skipped,
      reason: t(REASON_KEY[reasonKeyForCategory(summary.category)]),
    }),
    { kind: "warning" },
  );
  return false;
}

/** 供测试与诊断面板复用：把报告压成一行摘要（不含路径）。 */
export function describeOpSummary(summary: FsOpSummary): string {
  return `ok=${summary.ok} failed=${summary.failed} partial=${summary.partial} skipped=${summary.skipped} code=${summary.dominantCode ?? "-"}`;
}

export type FileJobReceiptPhase = "before" | "start" | "finish" | "settled";

/** 提交/终态回执丢失不是物理操作失败。只对真实受影响目录和已存在的队列做只读对账，绝不重发。
 * 只有 start 的明确结构化前置拒绝能证明未接受操作；finish 的 NOT_FOUND 也不证明没有副作用。
 * before/settled 的本地异常保留原错误，不把已知终态或未发出操作伪称未知。 */
export function showFileJobReceiptIssue(args: {
  phase: FileJobReceiptPhase;
  cause?: unknown;
  refresh: () => void;
  t: Translator;
  showToast: ShowToast;
}): boolean {
  const { phase, cause, refresh, t, showToast } = args;
  const err = cause === undefined ? undefined : normalizeError(cause);
  const rejectedBeforeEnqueue = phase === "start" && err && !err.legacy &&
    ["VALIDATION_ERROR", "PERMISSION_DENIED", "PERMISSION_REQUIRED", "NOT_FOUND",
      "CONFLICT", "UNSUPPORTED"].includes(err.code);
  if (phase === "before" || phase === "settled" || rejectedBeforeEnqueue) {
    showToast(err?.message ?? normalizeError(cause).message, { kind: "error" });
    return false;
  }
  // 队列不按名称/路径匹配任务，也不以查无记录推断未执行。
  void refreshFileJobs().catch(() => {});
  try { refresh(); } catch { /* 只读对账失败仍不能断定物理结果。 */ }
  showToast(err
    ? t("fw.queue.outcomeUnconfirmedReason", { reason: err.message })
    : t("fw.queue.outcomeUnconfirmed"), { kind: "warning" });
  return true;
}

export type FileJobOutcome = "ok" | "partial" | "cancelled" | "lost" | "unknown";

/**
 * 展示一次**后端任务**（`fsops`）的业务结果。
 *
 * 与 `showFsOpOutcome` 的区别：
 * - 任务可能被取消（如实说明「已执行部分不可撤销」）；
 * - 任务可能超出历史上限/应用重启后不可追踪（返回 `lost`，绝不当成功）；
 * - 成功/失败计数来自服务端快照，不从条目标签反推。
 */
export function showFileJobOutcome(args: {
  effect: FsOpEffect;
  job: FileJobSnapshot | null;
  t: Translator;
  showToast: ShowToast;
}): FileJobOutcome {
  const { effect, job, t, showToast } = args;
  if (!job) {
    showToast(t("fw.queue.jobLost"), { kind: "warning" });
    return "lost";
  }
  if (job.status === "cancelled" || job.status === "cancelling") {
    const remaining = Math.max(0, job.total - job.done);
    showToast(t("fw.queue.cancelledResult", { ok: job.ok, remaining }), {
      kind: "warning",
    });
    return "cancelled";
  }
  const ok = showFsOpOutcome({ effect, report: reportFromJob(job), t, showToast });
  return ok ? "ok" : "partial";
}

/**
 * 删除入口的统一收尾：业务反馈 + 可安全清理的路径一次算出。
 *
 * 三个入口（右键菜单、键盘 Delete/Shift+Delete、拖拽垃圾桶）都必须调用这里，
 * 不允许各自按「任务结束」清空选择：
 * - 只有报告明确 `status=ok` 的源路径进入 `succeeded`；
 * - 报告读取失败 / 任务丢失 / 取消未执行项 / 失败 / 跳过 / 部分完成都保留；
 * - 任务状态与报告冲突时宁可保留选择，也不假定成功。
 */
export function showDeleteJobOutcome(args: {
  effect: Extract<FsOpEffect, "deleteRecycle" | "deletePermanent">;
  job: FileJobSnapshot | null;
  report: FsOpReport | null;
  requestedPaths: readonly string[];
  t: Translator;
  showToast: ShowToast;
}): { outcome: FileJobOutcome; succeeded: string[] } {
  const { effect, job, report, requestedPaths, t, showToast } = args;
  const succeeded = confirmedSucceededPaths(report, requestedPaths);
  if (!job) {
    return { outcome: showFileJobOutcome({ effect, job, t, showToast }), succeeded: [] };
  }
  if (!report) {
    if (job.status === "cancelled" || job.status === "cancelling") {
      return { outcome: showFileJobOutcome({ effect, job, t, showToast }), succeeded: [] };
    }
    // 本轮状态计数可能完整，但逐项报告不可读：不能据此清空任何选择。
    showToast(
      t("fw.queue.reportUnavailable", {
        ok: job.ok,
        failed: job.failed,
        skipped: job.skipped,
        remaining: Math.max(0, job.total - job.done),
      }),
      { kind: "warning" },
    );
    return { outcome: "unknown", succeeded: [] };
  }
  return { outcome: showFileJobOutcome({ effect, job, t, showToast }), succeeded };
}
