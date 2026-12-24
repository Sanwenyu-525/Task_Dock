//! 行内操作条动作元数据：胶囊文件面板与完整页共用同一份顺序、文案键与图标定义。
//!
//! 文案键与 `src/locales/zh-CN/capsule-shell.ts` 逐字一致：
//! - 标签：复制路径 / 复制目录名（目录）/ 复制文件名（文件）/ 重命名 / 在终端中打开 / 属性；
//! - 复制成功提示：已复制路径 / 已复制目录名 / 已复制文件名。
//! 失败提示由执行器（`useBrowseActions`）统一走 `capsule.files.copyFailed`。
//!
//! `rename` 属写入类动作，由 `BrowseCapabilities.allowWrite` 门控：
//! - `READ_ONLY_BROWSE`：不出现，操作条保持 4 个只读动作；
//! - `CAPSULE_BROWSE` / `FULL_BROWSE`：出现「重命名」。

import {
  Copy,
  FileText,
  Folder,
  Info,
  Pencil,
  SquareTerminal,
  type LucideIcon,
} from "lucide-react";
import type { MessageKey } from "../../../i18n";
import type { BrowseCapabilities } from "./capabilities";
import { browseActionsFor } from "./capabilities";

/** 行操作条可展示的动作 ID（只读动作 + 受 allowWrite 门控的重命名）。 */
export type BrowseEntryActionId =
  | "copyPath"
  | "copyName"
  | "rename"
  | "terminal"
  | "properties";

/** 行操作条动作顺序，两侧渲染保持一致；写入类动作由能力开关过滤。 */
export const BROWSE_ENTRY_ACTION_ORDER: readonly BrowseEntryActionId[] = [
  "copyPath",
  "copyName",
  "rename",
  "terminal",
  "properties",
];

export interface BrowseEntryActionMeta {
  id: BrowseEntryActionId;
  /** 标签文案键（目录/文件按对象本身称呼「复制目录名」/「复制文件名」）。 */
  labelKey: MessageKey;
  /** 复制成功提示键；非复制动作无此字段。 */
  copiedKey?: MessageKey;
  icon: LucideIcon;
}

/** 取单个动作的元数据；`isDir` 决定复制名称动作的标签、成功键与图标。 */
export function browseEntryActionMeta(
  id: BrowseEntryActionId,
  isDir: boolean,
): BrowseEntryActionMeta {
  switch (id) {
    case "copyPath":
      return {
        id,
        labelKey: "capsule.files.copyPath",
        copiedKey: "capsule.files.copied",
        icon: Copy,
      };
    case "copyName":
      return {
        id,
        labelKey: isDir ? "capsule.files.copyDirName" : "capsule.files.copyName",
        copiedKey: isDir ? "capsule.files.copiedDirName" : "capsule.files.copiedName",
        icon: isDir ? Folder : FileText,
      };
    case "rename":
      return { id, labelKey: "capsule.files.rename", icon: Pencil };
    case "terminal":
      return { id, labelKey: "capsule.files.openTerminal", icon: SquareTerminal };
    case "properties":
      return { id, labelKey: "capsule.files.properties", icon: Info };
  }
}

/** 按能力集合过滤后，返回当前行可展示的动作元数据（保持 `BROWSE_ENTRY_ACTION_ORDER` 顺序）。 */
export function entryActionsForRow(
  caps: BrowseCapabilities,
  isDir: boolean,
): BrowseEntryActionMeta[] {
  return browseActionsFor(BROWSE_ENTRY_ACTION_ORDER, caps).map((id) =>
    browseEntryActionMeta(id, isDir),
  );
}
