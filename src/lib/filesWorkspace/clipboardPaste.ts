//! 剪贴板文件粘贴共享内核：系统剪贴板（CF_HDROP Files）读取/归一，以及
//! 「内部剪贴板 vs 系统剪贴板」来源判定。
//!
//! 完整页（`usePanelPasteOps.resolvePasteSource`）与胶囊目录视图
//! （`browse/usePasteFilesShortcut`）共用本模块，不在两侧各写一套读取与优先级判断：
//! - 系统侧只在用户主动粘贴键时读取（无事件、无轮询）；非文件载荷（纯文本/图片）/
//!   空/读取异常都返回 null；
//! - 完整页内部剪贴板优先，除非系统序列号已变且当前为文件载荷（FW-FILE-005）。

import { clipboardReadFilesForPaste } from "../bridge";
import { getFwClipboard, setFwClipboard } from "./interactions";
import { remainingSourcesAfterTransfer } from "./transfer";
import { normalizePath } from "./pathUtils";
import type { TransferJobReceipt } from "./transferFlow";

export interface SystemClipboardFiles {
  sequence: number;
  files: string[];
}

/** 粘贴来源：系统文件剪贴板（恒复制）或完整页内部剪贴板（复制/剪切）。 */
export type ClipboardPasteSource =
  | { kind: "system"; sequence: number; files: string[] }
  | {
      kind: "internal";
      paths: string[];
      mode: "copy" | "cut";
      sourcePaneId?: string;
      sysSeqAtSet?: number;
    };

/** 归一系统剪贴板文件列表：去首尾空白、丢弃空项、按 Windows 口径去重并保序。 */
export function normalizeClipboardFiles(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of files) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

/**
 * 读取系统剪贴板中的文件/目录列表（仅 CF_HDROP Files 载荷）。
 * 非文件（纯文本/图片等）→ null；IPC 异常向上抛出，由调用方决定是否内联提示。
 */
export async function readSystemClipboardFiles(): Promise<SystemClipboardFiles | null> {
  const sys = await clipboardReadFilesForPaste();
  if (!sys) return null;
  const files = normalizeClipboardFiles(sys.files);
  if (!files.length) return null;
  return { sequence: sys.sequence, files };
}

/**
 * 判定本次粘贴的来源（完整页口径）：
 * - 系统序列号未变（或未知/系统读不到）→ 内部剪贴板优先；
 * - 系统序列号已变且当前为 CF_HDROP → 系统新内容优先；
 * - 两者都没有 → null（无可粘贴来源）。
 * 系统读取异常按「系统读不到」处理，不影响内部剪贴板粘贴。
 */
export async function resolveClipboardPasteSource(): Promise<ClipboardPasteSource | null> {
  const clip = getFwClipboard();
  let sys: SystemClipboardFiles | null = null;
  try {
    sys = await readSystemClipboardFiles();
  } catch {
    sys = null;
  }
  const systemWins =
    sys !== null &&
    (!clip?.paths.length ||
      (clip.sysSeqAtSet !== undefined && sys.sequence !== clip.sysSeqAtSet));
  if (sys && systemWins) {
    return { kind: "system", sequence: sys.sequence, files: sys.files };
  }
  if (clip?.paths.length) {
    return {
      kind: "internal",
      paths: clip.paths,
      mode: clip.mode,
      sourcePaneId: clip.sourcePaneId,
      sysSeqAtSet: clip.sysSeqAtSet,
    };
  }
  return null;
}
/** 仅内部剪切批次占用：同一 paths 引用的所有粘贴入口共享。普通 copy、系统剪贴板不受限。
 * 未确认/部分落盘的批次保留载荷并禁止直接重复移动；用户核对文件后可明确重新剪切。 */
export interface CutPasteLease {
  canProceed: () => boolean;
  begin: () => boolean;
  abandon: () => void;
  settle: (receipt: TransferJobReceipt) => void;
}
type CutClip = Extract<ClipboardPasteSource, { kind: "internal" }>;
type CutState =
  | { kind: "pending"; lease: CutPasteLease }
  | { kind: "submitted"; lease: CutPasteLease }
  | { kind: "unknown" };
const cutPastes = new WeakMap<string[], CutState>();

export function claimCutPaste(
  clip: CutClip,
  validateContext: () => boolean,
): { kind: "claimed"; lease: CutPasteLease } | { kind: "busy" | "unknown" | "stale" } {
  const sameClip = () => getFwClipboard()?.mode === "cut" && getFwClipboard()?.paths === clip.paths;
  if (clip.mode !== "cut" || !sameClip() || !validateContext()) return { kind: "stale" };
  const current = cutPastes.get(clip.paths);
  // 切换上下文前的只读预检/对话框已失效，可放弃；已提交/未知任务绝不因此释放。
  if (current?.kind === "pending" && !current.lease.canProceed()) current.lease.abandon();
  const existing = cutPastes.get(clip.paths);
  if (existing) return { kind: existing.kind === "unknown" ? "unknown" : "busy" };
  const owns = (kind: "pending" | "submitted") => {
    const state = cutPastes.get(clip.paths);
    return state?.kind === kind && state.lease === lease;
  };
  const lease: CutPasteLease = {
    canProceed: () => owns("pending") && sameClip() && validateContext(),
    begin: () => {
      if (!lease.canProceed()) { lease.abandon(); return false; }
      cutPastes.set(clip.paths, { kind: "submitted", lease });
      return true;
    },
    abandon: () => {
      if (owns("pending")) cutPastes.delete(clip.paths);
    },
    settle: (receipt) => {
      if (!owns("submitted")) return;
      // 旧回执永远不能覆盖用户后来复制/剪切的载荷。
      if (!sameClip() || receipt.kind === "not-started") {
        cutPastes.delete(clip.paths);
        return;
      }
      if (receipt.kind !== "terminal" || !receipt.report || receipt.job.kind !== "move" ||
          !["completed", "partial", "failed", "cancelled"].includes(receipt.job.status)) {
        cutPastes.set(clip.paths, { kind: "unknown" });
        return;
      }
      const { job, report } = receipt;
      const requested = new Set(clip.paths.map(path => normalizePath(path).toLowerCase()));
      const seen = new Set<string>();
      const statusCounts = { ok: 0, failed: 0, skipped: 0, partial: 0 };
      const validEntries = report.entries.every(entry => {
        const key = normalizePath(entry.source).toLowerCase();
        if (!requested.has(key) || seen.has(key) || !(entry.status in statusCounts)) return false;
        seen.add(key);
        statusCounts[entry.status] += 1;
        return true;
      });
      // 缺逐项依据或不一致的回执不能用于清理或重放剪切板。
      if (!validEntries || statusCounts.ok !== report.ok || statusCounts.failed !== report.failed ||
          statusCounts.skipped !== report.skipped || statusCounts.partial !== report.partial ||
          job.ok !== report.ok || job.failed !== report.failed || job.partial !== report.partial ||
          job.skipped !== report.skipped || job.done !== report.attempted ||
          report.entries.length !== report.attempted) {
        cutPastes.set(clip.paths, { kind: "unknown" });
        return;
      }
      const pending = remainingSourcesAfterTransfer(report, clip.paths);
      const ambiguous = report.partial > 0 || (job.status !== "cancelled" && job.done < job.total) ||
        report.entries.some((entry) =>
        entry.status === "partial" || entry.code === "FS_OP_UNVERIFIED");
      // 仅明确成功的条目从同一载荷移除。部分落盘的剩余项必须核对，不能直接粘贴重放。
      cutPastes.delete(clip.paths);
      if (pending.length === clip.paths.length) {
        if (ambiguous) cutPastes.set(clip.paths, { kind: "unknown" });
        return;
      }
      setFwClipboard(pending.length
        ? { mode: "cut", paths: pending, sourcePaneId: clip.sourcePaneId,
            sysSeqAtSet: getFwClipboard()?.sysSeqAtSet ?? clip.sysSeqAtSet }
        : null);
      const remainder = getFwClipboard();
      if (ambiguous && remainder?.mode === "cut" && remainder.paths.length === pending.length &&
          remainder.paths.every((path, index) => path === pending[index])) {
        cutPastes.set(remainder.paths, { kind: "unknown" });
      }
    },
  };
  cutPastes.set(clip.paths, { kind: "pending", lease });
  return { kind: "claimed", lease };
}
