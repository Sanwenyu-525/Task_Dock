//! 面板传输/拖拽的共享依赖契约：只放类型，不含运行代码。
//! 三个 hook（transfer / pasteOps / dragExport）都以 PanelTransferDeps 为基础，
//! 再由后两者追加前者的产物，避免参数表重复定义。

import type { Dispatch, SetStateAction } from "react";
import type { FsOpReport, OperationPreview } from "../../../lib/bridge";
import type { FwDropZone } from "../../../lib/filesWorkspace/interactions";
import type { CutPasteLease } from "../../../lib/filesWorkspace/clipboardPaste";
import type { PreviewSelectionSnapshot } from "../../../lib/filesWorkspace/previewSelection";
import type {
  TransferConflict,
  TransferEffect,
  TransferTarget,
} from "../../../lib/filesWorkspace/transfer";

export type RequestTransfer = (
  paths: string[],
  targetDir: string,
  effect: TransferEffect,
  after?: (report: FsOpReport | null) => void,
  validateContext?: () => boolean,
  cutLease?: CutPasteLease,
) => Promise<FsOpReport | null>;

export interface TransferPickerState {
  effect: TransferEffect;
  paths: string[];
  sourcePaneId: string;
  epoch: number;
}

export interface ConflictPendingState {
  effect: TransferEffect;
  paths: string[];
  targetDir: string;
  conflicts: TransferConflict[];
  after?: (report: FsOpReport | null) => void;
  validateContext?: () => boolean;
  cutLease?: CutPasteLease;
}

export interface PreviewPendingState {
  preview: OperationPreview;
  paths: string[];
  targetDir: string;
  effect: TransferEffect;
  after?: (report: FsOpReport | null) => void;
  validateContext?: () => boolean;
  cutLease?: CutPasteLease;
}

export interface SelectAllProgressState {
  path: string;
  loaded: number;
  pages: number;
  cancelling: boolean;
}

export interface PanelTransferDeps {
  pageActive: boolean;
  hydrated: boolean;
  paneTargets: TransferTarget[];
  setDropHint: (zone: FwDropZone | null) => void;
  hoverZoneRef: { current: FwDropZone | null };
  nativeDragOut: { current: boolean };
  setTransferPicker: (value: TransferPickerState | null) => void;
  setConflictPending: (value: ConflictPendingState | null) => void;
  setPreviewPending: (value: PreviewPendingState | null) => void;
  /** 批量预演进行中：阻止再发起新的传输。 */
  previewPending: PreviewPendingState | null;
  lastTransferTargetRef: { current: string | null };
  previewSelectionRef: { current: PreviewSelectionSnapshot | null };
  unboundTransferStarts: { current: number };
  refreshTransferNotices: Dispatch<SetStateAction<number>>;
  activeTransferNotices: { current: Set<string> };
  recentTransferNotices: { current: Set<string> };
}

/** 粘贴来源解析：内部剪贴板优先，系统剪贴板仅在用户主动粘贴时读取。 */
export interface PanelPasteOpsDeps extends PanelTransferDeps {
  requestTransfer: RequestTransfer;
  confirmPreview: () => void;
  fileActionContextEpoch: { current: number };
  dropPaneEpochs: { current: Map<string, number> };
}

/** 拖出系统 / 回收站投递：整批撤销记录共享同一批代际令牌。 */
export interface PanelDragExportDeps extends PanelTransferDeps {
  requestTransfer: RequestTransfer;
  fileActionContextEpoch: { current: number };
  dropScopeEpoch: { current: number };
  dropPaneEpochs: { current: Map<string, number> };
  nextDropPaneEpoch: { current: number };
}
