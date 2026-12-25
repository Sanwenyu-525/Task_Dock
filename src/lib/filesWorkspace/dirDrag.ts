//! 胶囊文件首页「内部目录拖拽」协议（顶部 chips / 分区卡片 → 分区 / 未分区 chips）。
//!
//! 只负责自定义 MIME 常量与 dataTransfer 读写，不承载落库逻辑：
//! 所有移动仍走 `services/filesWorkspace/homeDirs.ts` 的唯一写入口 `moveDirToSection`。
//! 用自定义 MIME（`application/x-taskdock-dir`）区分外部文件拖入（`Files` 类型），
//! 让 HTML5 内部拖拽与 `lib/fileDrop` 外部 OAT/原生拖入互不认领。

export const DIR_DRAG_MIME = "application/x-taskdock-dir";

type DragDataSource = Pick<DataTransfer, "types" | "getData">;
type DragDataSink = Pick<DataTransfer, "setData" | "effectAllowed">;

/** dataTransfer 是否携带内部目录类型（外部文件拖入只有 Files/Uri 等，不会命中）。 */
export function hasDirDragType(dataTransfer: DragDataSource | null | undefined): boolean {
  if (!dataTransfer) return false;
  try {
    const types = Array.from(dataTransfer.types ?? []);
    return types.includes(DIR_DRAG_MIME);
  } catch {
    return false;
  }
}

/** 写入内部目录路径（拖拽源 dragstart 调用）。 */
export function setDirDragData(dataTransfer: DragDataSink, path: string): void {
  const value = path.trim();
  if (!value) return;
  try {
    dataTransfer.effectAllowed = "move";
    dataTransfer.setData(DIR_DRAG_MIME, value);
  } catch {
    // 个别环境不支持自定义 MIME：不阻断拖拽（调用方仍保留本地 draggingPath 状态）。
  }
}

/** 读取内部目录路径；不是内部目录拖拽或无路径时返回 null。 */
export function getDirDragPath(
  dataTransfer: DragDataSource | null | undefined,
): string | null {
  if (!hasDirDragType(dataTransfer)) return null;
  try {
    const raw = dataTransfer?.getData(DIR_DRAG_MIME) ?? "";
    const path = raw.trim();
    return path.length > 0 ? path : null;
  } catch {
    return null;
  }
}