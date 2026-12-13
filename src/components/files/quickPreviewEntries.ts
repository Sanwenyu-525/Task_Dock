//! 快速预览的请求契约与条目匹配：在目录快照里认出目标文件、按类型取快捷键文案。

import type { MessageKey } from "../../i18n";
import type { FsEntry } from "../../lib/bridge";
import { joinPath, samePath } from "../../lib/filesWorkspace/pathUtils";
import type { PreviewKind } from "./preview/previewKind";

export interface PreviewRequest {
  /**
   * 请求身份：由面板在用户每次发起预览时生成。
   * 关闭后重新打开同一文件、或同版本重开，都必须得到新的 id——否则会复用上一次的浏览位置。
   */
  requestId: string;
  paneId: string;
  path: string;
  dir: string;
  entries: FsEntry[];
}

/** 目录窗格派发的事件载荷：请求身份由唯一容器（面板）生成，窗格不自行编造。 */
export type PreviewRequestDetail = Omit<PreviewRequest, "requestId">;

/**
 * 目标不在快照中时的单文件条目（只用于展示当前文件，不冒充目录列表）。
 */
export function entryFromPath(path: string): FsEntry {
  const name = path.split(/[\\/]/).pop() || path;
  const dot = name.lastIndexOf(".");
  return {
    name,
    kind: "file",
    ext: dot > 0 ? name.slice(dot + 1).toLowerCase() : "",
    size: null,
    modifiedMs: null,
    hidden: false,
    category: "",
  };
}

/**
 * 请求目标是否命中某个条目：正常按完整路径比较（Windows 大小写/分隔符不敏感）。
 * 兼容旧契约/测试里「只给文件名」的请求：仅当目标本身不含目录分隔符时按名称匹配；
 * 完整路径不会退化成同名跨目录匹配。
 */
export function isTargetEntry(dir: string, entry: FsEntry, targetPath: string): boolean {
  if (samePath(joinPath(dir, entry.name), targetPath)) return true;
  const nameOnly = !targetPath.includes("\\") && !targetPath.includes("/");
  return nameOnly && samePath(entry.name, targetPath);
}

/** 底部快捷键提示按**当前类型**取文案：只列已实现的键，不展示未来能力。 */
export const SHORTCUT_KEY: Record<PreviewKind, MessageKey | null> = {
  pdf: "fw.preview.shortcut.pdf",
  image: "fw.preview.shortcut.image",
  video: null,
  audio: null,
  text: "fw.preview.shortcut.text",
  office: null,
  unsupported: null,
} as const;
