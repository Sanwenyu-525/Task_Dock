//! 从 ClipboardWorkspace.useActions 拆出：复制结果的统一反馈文案。
//!
//! 纯函数：按后端真实报数区分「完全成功 / 部分成功」，拼装模式、字节数与警告项；
//! 不读写 store、不发起 IPC。单条、分组与批量复制共用同一份反馈口径。

import type { CopyReport } from "../../lib/bridge";
import { formatBytes } from "../../lib/clipboardUi";

export type CopyReportToast = (
  message: string,
  opts: { kind: "warning" | "error" | "success" | "info" },
) => void;

/** 复制成功后的 toast：统计/降级项未完成时显示「部分成功」，不冒充完全成功。 */
export function reportCopy(r: CopyReport, showToast: CopyReportToast) {
  const warn = r.warnings.length > 0 ? `；${r.warnings.join("；")}` : "";
  // 剪贴板写入成功但统计/降级项/图片未全部复制时显示「部分成功」，不冒充完全成功；
  // outcome 是后端最终判定，缺省时按 warnings 兼容推断（旧后端无该字段）。
  const partial =
    r.outcome === "partial" ||
    r.warnings.length > 0 ||
    r.stats_recorded === false ||
    (r.image_failed ?? 0) > 0 ||
    (r.degraded_formats?.length ?? 0) > 0;
  showToast(
    `${partial ? "已复制（部分成功）" : "已复制"} ${r.item_count} 项（${r.mode.toUpperCase()}，${formatBytes(r.bytes)}）${warn}`,
    { kind: partial ? "info" : "success" },
  );
}
