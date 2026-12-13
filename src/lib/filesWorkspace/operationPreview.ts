//! 文件操作预演：只读调用后端统计条目/字节/冲突/无权限/重复源。
//!
//! 预演不是执行计划的一部分：它不产生文件写入，也不缓存磁盘快照。
//! 用户确认后仍由既有的 fsops 任务执行；预演结果只用于「执行前告知」。

import { fsPreviewOperation, fsStat, type OperationPreview } from "../bridge";

/** 复制/移动达到该数量时默认先预演；小批量保持直接执行，避免拖慢日常操作。 */
export const PREVIEW_COPY_THRESHOLD = 20;
/** 移动更接近破坏性操作，阈值更低。 */
export const PREVIEW_MOVE_THRESHOLD = 10;

export function shouldPreviewTransfer(count: number, effect: "copy" | "move"): boolean {
  return count >= (effect === "move" ? PREVIEW_MOVE_THRESHOLD : PREVIEW_COPY_THRESHOLD);
}

/**
 * 是否必须先跑递归预演。顶层路径数量只用于快速放行小批量；**只要有一个目录**
 * 就必须交给 Rust `preview_transfer` 递归扫描；探测结果缺项或无法确认源存在时也走预演。
 */
export async function needsRecursivePreview(
  paths: readonly string[],
  effect: "copy" | "move",
): Promise<boolean> {
  if (shouldPreviewTransfer(paths.length, effect)) return true;
  if (paths.length === 0) return false;
  const stats = await fsStat([...paths]);
  return stats.length !== paths.length || stats.some((stat) => !stat.exists || stat.kind === "dir");
}

/**
 * 递归预演完成后是否必须弹出确认门禁。
 * 预演不完整（深度/条目/字节预算、无权限、错误）时一律要求确认；完整时按
 * 递归条目总数与移动/复制阈值判定，避免「1 个顶层目录 = 小操作」的误判。
 */
export function previewRequiresConfirmation(
  preview: OperationPreview,
  effect: "copy" | "move",
): boolean {
  if (!preview.complete || preview.inaccessible.length > 0) return true;
  return shouldPreviewTransfer(preview.items, effect);
}

export async function previewFileOperation(input: {
  paths: string[];
  targetDir: string;
  effect: "copy" | "move";
}): Promise<OperationPreview> {
  return fsPreviewOperation(input.paths, input.targetDir, input.effect);
}
