//! 外部资料视图共享的状态文案与格式化。
//!
//! 状态与后端 `parse_status` 一一对应；未知新状态由后端先行拒绝，不在前端兜底猜语义。

import type { NovelImportConflict, NovelImportMode, NovelSourceParseStatus, NovelSourceRoot, NovelSourceScanRun } from "../../../lib/bridge";
import { formatBytes as formatByteSize } from "../../../lib/format";

export const ROOT_STATUS_LABEL: Record<NovelSourceRoot["status"], string> = {
  unbound: "待绑定", disabled: "已停用", ready: "可扫描", missing: "目录缺失", permission_denied: "无读取权限",
};

export function sourceFolderLabel(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "\\\\").replace(/^\\\\\?\\(?=[a-z]:\\)/i, "");
}

/** 目录比较键：去掉 Windows verbatim 前缀、统一斜杠与大小写，仅用于判断是否同一目录。 */
export function folderKey(path: string | null | undefined): string {
  if (!path) return "";
  const value = sourceFolderLabel(path.trim()).replace(/\//g, "\\");
  if (!value) return "";
  return (value.length > 3 ? value.replace(/\\+$/, "") : value).toLowerCase();
}

/** 判断来源目录是否就是小说工作空间绑定的工作目录（项目设置里的工作目录）。 */
export function isWorkspaceFolder(
  path: string | null | undefined,
  workspaceRootPath: string | null | undefined,
): boolean {
  const key = folderKey(workspaceRootPath);
  return Boolean(key) && folderKey(path) === key;
}

export const STATUS_LABEL: Record<NovelSourceParseStatus, string> = {
  pending: "待解析",
  parsed: "已解析",
  duplicate: "重复内容",
  too_large: "超过 5 MiB",
  unreadable: "编码/读取失败",
  missing: "文件缺失",
  unsupported: "不支持",
};

export const STATUS_TONE: Record<NovelSourceParseStatus, string> = {
  pending: "muted",
  parsed: "ok",
  duplicate: "warn",
  too_large: "warn",
  unreadable: "error",
  missing: "error",
  unsupported: "warn",
};

export function canChooseSourceFile(status: NovelSourceParseStatus, mode: NovelImportMode): boolean {
  return status === "pending" || status === "parsed" || (mode === "chapter_files" && status === "duplicate");
}

/** 资料来源体积：沿用二进制单位（KiB 一位、MiB 两位）。 */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  return formatByteSize(bytes, { binary: true, digits: [0, 1, 2, 2], maxUnitIndex: 2 });
}

export function formatWhen(value: string | null): string {
  if (!value) return "尚未扫描";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function scanLabel(scan: NovelSourceScanRun | null): string {
  if (!scan) return "尚未扫描";
  if (scan.status === "running" || scan.status === "queued") {
    return `扫描中：${scan.filesSeen} 个文件`;
  }
  if (scan.status === "succeeded") {
    return `完成：新增 ${scan.filesNew}，变更 ${scan.filesChanged}，重复 ${scan.filesDuplicate}`;
  }
  if (scan.status === "partial") {
    return `部分完成：${scan.filesSeen} 个文件，预算已到上限`;
  }
  if (scan.status === "cancelled") return "已取消";
  return `失败：${scan.errorMessage ?? scan.errorCode ?? "未知原因"}`;
}

/** Conflict confirmation belongs to the exact observed record, including both
 * three-way merge baselines. A changed source or identity invalidates consent. */
export function sameImportConflictSnapshot(a: NovelImportConflict, b: NovelImportConflict): boolean {
  return a.projectId === b.projectId && a.id === b.id && a.chapterId === b.chapterId &&
    a.provenanceId === b.provenanceId && a.relativePath === b.relativePath && a.sectionKey === b.sectionKey &&
    a.kind === b.kind && a.status === b.status && a.detectedAt === b.detectedAt &&
    a.sourceHash === b.sourceHash && a.localHash === b.localHash &&
    a.baseSourceHash === b.baseSourceHash && a.baseLocalHash === b.baseLocalHash;
}

/** Missing/moved source and retired chapter records are notifications, not a verified replacement body. */
export function canAdoptSourceConflict(conflict: NovelImportConflict): boolean {
  return conflict.kind === "source_changed_local_changed" && conflict.status === "open" &&
    Boolean(conflict.chapterId && conflict.sourceHash && conflict.localHash);
}
