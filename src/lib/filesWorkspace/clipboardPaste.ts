//! 剪贴板文件粘贴共享内核：系统剪贴板（CF_HDROP Files）读取/归一，以及
//! 「内部剪贴板 vs 系统剪贴板」来源判定。
//!
//! 完整页（`usePanelPasteOps.resolvePasteSource`）与胶囊目录视图
//! （`browse/usePasteFilesShortcut`）共用本模块，不在两侧各写一套读取与优先级判断：
//! - 系统侧只在用户主动粘贴键时读取（无事件、无轮询）；非文件载荷（纯文本/图片）/
//!   空/读取异常都返回 null；
//! - 完整页内部剪贴板优先，除非系统序列号已变且当前为文件载荷（FW-FILE-005）。

import { clipboardReadFilesForPaste } from "../bridge";
import { getFwClipboard } from "./interactions";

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