//! 正文保存诊断：集中维护脱敏边界，不持有编辑器状态。
import { logEvent } from "../lib/diagnostics";
import { traceWorkbenchClose } from "../lib/closeTrace";

/**
 * 诊断用的脱敏章节标识：只保留前 8 位，足以串联同一章的保存链路，
 * 但不含正文、项目名或文件路径。
 */
function traceChapterId(id: string | null): string | null {
  if (!id) return null;
  return id.length <= 8 ? id : id.slice(0, 8);
}

export function elapsedMs(startedAt: number): number {
  try {
    return Math.max(0, Math.round(performance.now() - startedAt));
  } catch {
    return 0;
  }
}

/**
 * 正文保存链路诊断：诊断中心（结构化可检索）+ 终端（与 Rust 关闭日志同一时间线）。
 *
 * 隐私边界：只记录章节短 ID、脏稿/在途/归档等状态与耗时，**绝不记录正文**。
 * 这条链路只用于回答「关闭时到底卡在哪个 await」。
 */
export function manuscriptTrace(
  event: string,
  fields: {
    chapterId?: string | null;
    dirty?: boolean;
    inflight?: boolean;
    archived?: boolean;
    durationMs?: number;
    result?: string;
  },
): void {
  const metadata: Record<string, string | number | boolean> = {
    chapter: traceChapterId(fields.chapterId ?? null) ?? "none",
    dirty: fields.dirty ?? false,
    inflight: fields.inflight ?? false,
    archived: fields.archived ?? false,
  };
  if (fields.result) metadata.result = fields.result;
  logEvent({
    level: event.endsWith("_FAILED") ? "WARN" : "INFO",
    module: "workbench",
    action: "manuscript-save",
    event: event.toLowerCase().replace(/_/g, "-"),
    duration_ms: fields.durationMs,
    metadata,
  });
  traceWorkbenchClose(event, {
    module: "manuscript",
    detail: `chapter=${traceChapterId(fields.chapterId ?? null) ?? "none"}`,
    durationMs: fields.durationMs,
    result: fields.result ?? null,
  });
}
