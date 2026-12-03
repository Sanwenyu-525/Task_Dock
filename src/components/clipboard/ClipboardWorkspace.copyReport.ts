//! 从 ClipboardWorkspace.useActions 拆出：复制结果的统一反馈文案。
//!
//! 纯函数：按后端真实报数区分「完全成功 / 部分成功」，拼装模式、字节数、警告与提示；
//! 不读写 store、不发起 IPC。单条、分组与批量复制共用同一份反馈口径。

import type { CopyReport } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";

export type CopyReportToast = (
  message: string,
  opts: { kind: "warning" | "error" | "success" | "info" },
) => void;

export interface CopyReportStatus {
  /** 是否按部分成功展示。 */
  partial: boolean;
  /** 真失败/降级/缺失/统计失败的简要原因（warnings 连接）。 */
  detail: string;
  /** 兼容性提醒/操作建议（notices 连接）。 */
  notice: string;
  /** 完整反馈文案。 */
  message: string;
  kind: "info" | "success";
}

/**
 * 复制报告的单一判定入口（完整工作区与分组详情共用）：
 * - 新版后端有 `outcome` 时以它为准；
 * - 旧后端缺 `outcome` 才按 warnings/stats/image_failed/degraded 兼容推断；
 * - 防御后端误标：`warnings` 非空、`stats_recorded=false`、`image_failed>0`、
 *   `degraded_formats` 非空时，即使 `outcome=complete` 也不得显示完全成功；
 * - `complete` 可以同时带 notices，notices 只是兼容性提醒，不改变成功判定，也不得转成 warnings。
 *
 * 新版 `warnings` 只承载真失败、内容缺失、格式降级与统计失败；任一非空即部分成功。
 */
export function copyReportStatus(r: CopyReport): CopyReportStatus {
  const warnings = r.warnings ?? [];
  const notices = r.notices ?? [];
  const degraded = r.degraded_formats ?? [];
  const imageFailed = r.image_failed ?? 0;
  const statsOk = r.stats_recorded !== false;
  // 真实失败/缺失/降级/统计失败信号；旧后端缺省字段按正常兼容。
  const hasFailure =
    warnings.length > 0 || !statsOk || imageFailed > 0 || degraded.length > 0;
  const outcomePartial = r.outcome ? r.outcome !== "complete" : hasFailure;
  const partial = outcomePartial || hasFailure;
  const detail = warnings.join("；");
  const notice = notices.length > 0 ? `提示：${notices.join("；")}` : "";
  const tail = [detail, notice].filter(Boolean).join("；");
  const message = `${partial ? "已复制（部分成功）" : "已复制"} ${r.item_count} 项（${r.mode.toUpperCase()}，${formatBytes(r.bytes)}）${tail ? `；${tail}` : ""}`;
  return { partial, detail, notice, message, kind: partial ? "info" : "success" };
}

/** 复制成功后的 toast：统计/降级项未完成时显示「部分成功」，不冒充完全成功。 */
export function reportCopy(r: CopyReport, showToast: CopyReportToast) {
  const status = copyReportStatus(r);
  showToast(status.message, { kind: status.kind });
}
