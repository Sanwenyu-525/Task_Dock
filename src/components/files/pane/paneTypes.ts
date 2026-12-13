//! 文件分栏共享类型、常量与文案映射。
//! 从 FilePane.tsx 抽出（2026-12-13 巨型文件拆分）：只承载类型、常量与纯映射，不持有状态。

import type { ReactNode } from "react";
import type { DirEntry } from "../../../lib/filesWorkspace/dirCache";
import type { FwEventDetailMap } from "../../../lib/filesWorkspace/events";
import type { FolderInvalidReason } from "../../../lib/filesWorkspace/folderPicker";
import type { FwDropZone } from "../../../lib/filesWorkspace/interactions";
import type { InspectorDirectoryOverview } from "../../../lib/filesWorkspace/previewLayout";
import type { PreviewSelectionSnapshot } from "../../../lib/filesWorkspace/previewSelection";
import type { FileMenuSource } from "../fileContextMenu";

export const POLL_INTERVAL_MS = 4000;
export const DRAG_THRESHOLD_PX = 6;

/** 窗格完整目录搜索的 UI 状态：running 时先显示已加载部分的命中与扫描进度。 */
export interface PaneSearchUiState {
  requestKey: string | null;
  status: "idle" | "running" | "completed" | "failed";
  entries: DirEntry[];
  scanned: number;
  hitCount: number;
  truncated: boolean;
  failedDirs: number;
  error: string | null;
}

export const IDLE_PANE_SEARCH: PaneSearchUiState = {
  requestKey: null,
  status: "idle",
  entries: [],
  scanned: 0,
  hitCount: 0,
  truncated: false,
  failedDirs: 0,
  error: null,
};

/** Windows 属性代码 → i18n 键；未知代码原样展示（后端只返回稳定代码）。 */
export const ATTRIBUTE_LABEL_KEYS = {
  readonly: "fw.props.attr.readonly",
  hidden: "fw.props.attr.hidden",
  system: "fw.props.attr.system",
  directory: "fw.props.attr.directory",
  archive: "fw.props.attr.archive",
  reparse: "fw.props.attr.reparse",
  compressed: "fw.props.attr.compressed",
  encrypted: "fw.props.attr.encrypted",
  offline: "fw.props.attr.offline",
  sparse: "fw.props.attr.sparse",
  temporary: "fw.props.attr.temporary",
  normal: "fw.props.attr.normal",
} as const;

export const SELECTION_CATEGORY_LABEL_KEYS = {
  folder: "fw.filter.folder",
  image: "fw.filter.image",
  video: "fw.filter.video",
  audio: "fw.filter.audio",
  text: "fw.props.category.text",
  doc: "fw.filter.doc",
  sheet: "fw.filter.sheet",
  slide: "fw.filter.slide",
  archive: "fw.filter.archive",
  code: "fw.filter.code",
  data: "fw.props.category.data",
  program: "fw.props.category.program",
  link: "fw.props.category.link",
  other: "fw.inspector.kindFile",
} as const;

export interface Props {
  paneId: string;
  active: boolean;
  /** 整页是否可见（路由激活）：轮询只在可见时进行。 */
  pageActive: boolean;
  /** 本窗格解析出的拖拽落点变化（供中心/边缘/文件夹行高亮）。 */
  onHoverZone: (zone: FwDropZone | null) => void;
  dropHint: FwDropZone | null;
  /** 布局编辑模式：只允许区域拖拽（交换位置），暂停文件/标签拖拽。 */
  layoutEditMode: boolean;
  /** 当前项目根目录（空窗格「从当前项目打开」用；无项目时为 null）。 */
  projectRoot?: string | null;
  /** 独立于 global 布局 stateKey 的当前项目身份。 */
  projectId?: string | null;
  /**
   * 活动窗格的选择变化 → 右侧预览检查器。
   * 只上报「选中了什么」，不读文件内容；非活动窗格不回调（避免旧窗格覆盖新选择）。
   */
  onPreviewSelectionChange?: (selection: PreviewSelectionSnapshot) => void;
  /**
   * 目录内嵌检查器插槽：只有**活动窗格**会拿到渲染器（R14.2 起检查器嵌在目录窗格内，
   * 不再是工作区右侧的独立列）；同一时刻仍然只有这一个检查器实例。
   * 入参是窗格主体的实测宽度（px），用于内联宽度钳制；`stacked` 表示窄窗格底部内嵌，
   * 此时不消费持久化像素宽度，也不渲染横向 resizer。
   */
  renderInspector?: (
    availableWidth: number,
    directory?: InspectorDirectoryOverview,
    stacked?: boolean,
  ) => ReactNode;
}

export interface PendingOp {
  kind: "newDir" | "newFile" | "rename" | "delete";
  path?: string;
  /** 删除确认的选区快照：菜单项执行后 menu 关闭、menuSelection 归零，必须在此固化目标。 */
  paths?: string[];
  permanent?: boolean;
  deleteScope?: string;
  deletePreview?: FwEventDetailMap["requestDelete"]["preview"];
  /** 命名事务固定来源；切到其他窗格不改变写入目录。 */
  source?: FileMenuSource;
  projectIdentity?: string;
}

/** 目录校验原因 → 地址栏行内错误。 */
export function mapFolderReason(reason: FolderInvalidReason): AddressError {
  switch (reason) {
    case "notFound":
      return "not-found";
    case "notDir":
      return "not-dir";
    case "denied":
      return "denied";
    case "unreachable":
      return "unreachable";
    case "invalid":
      return "invalid-path";
    case "unreadable":
    case "error":
      return "unreadable";
  }
}

/** 地址栏行内错误：分类器格式原因 + 目录可用性探测结果（R2）。 */
export type AddressError =
  | "unsupported-command"
  | "invalid-path"
  | "device-namespace"
  | "too-long"
  | "not-found"
  | "not-dir"
  | "denied"
  | "unreachable"
  | "unreadable"
  | "open-failed";

/** 校验失败原因 → 行内文案 key（`t()` 需要字面量联合）。 */
export const ADDRESS_ERROR_KEYS = {
  "unsupported-command": "fw.address.error.unsupportedCommand",
  "invalid-path": "fw.address.error.invalidPath",
  "device-namespace": "fw.address.error.deviceNamespace",
  "too-long": "fw.address.error.tooLong",
  "not-found": "fw.address.error.notFound",
  "not-dir": "fw.address.error.notDir",
  denied: "fw.address.error.denied",
  unreachable: "fw.address.error.unreachable",
  unreadable: "fw.address.error.unreadable",
  "open-failed": "fw.address.error.invalidPath",
} as const;
