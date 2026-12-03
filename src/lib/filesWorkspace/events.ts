//! `taskdock-fw-*` 跨组件事件契约（2026-12-01 专项）。
//!
//! 这些事件是文件工作区内部的**窗口级总线**：窗格（FilePane）与面板
//!（FilesWorkspacePanel）通过它们解耦，不直接互相 import 组件。
//! 以前事件名与 detail 形状分散在各处字符串字面量里，改一处容易漏另一处；
//! 本模块是唯一契约来源：事件名常量 + detail 类型。
//!
//! 约束：
//! - 事件只承载「用户意图 + 最小上下文」，不承载文件内容或后端任务状态；
//! - 文件操作的权威状态仍归后端 `fsops` JobRegistry / `fileJobs.ts`；
//! - 新增事件必须同时在这里登记名字与 detail，禁止再写裸字符串。

import type { FsEntry } from "../bridge";
import type { TransferEffect } from "./transfer";

export const FW_EVENT = {
  /** 打开文件夹选择器；detail = paneId。 */
  openFolder: "taskdock-fw-open-folder",
  /** 切到回收站数据源（无 detail）。 */
  openRecycle: "taskdock-fw-open-recycle",
  /** 请求跨窗格复制/移动；面板统一选择目标并执行。 */
  requestTransfer: "taskdock-fw-request-transfer",
  /** 直接粘贴到指定目录（空白右键/粘贴按钮）。 */
  transferTo: "taskdock-fw-transfer-to",
  /** 打开批量重命名对话框。 */
  batchRename: "taskdock-fw-batch-rename",
  /** 打开文件夹对比对话框。 */
  compare: "taskdock-fw-compare",
  /** 打开快速预览（携带当前可见条目，供方向键切换）。 */
  preview: "taskdock-fw-preview",
  /** 面板请求窗格补全可见条目后发起预览；detail = { paneId, path }。 */
  previewRequest: "taskdock-fw-preview-request",
  /** 发送到工作篮/暂存架；detail = { paths, mode }。 */
  deliver: "taskdock-fw-deliver",
  /** 请求重命名当前单选；detail = { paneId, path }。 */
  rename: "taskdock-fw-rename",
  /** 请求新建文件夹；detail = paneId。 */
  newFolder: "taskdock-fw-new-folder",
  /** 请求聚焦路径编辑；detail = paneId。 */
  focusPath: "taskdock-fw-focus-path",
} as const;

export interface FwPreviewDetail {
  paneId: string;
  path: string;
  dir: string;
  entries: FsEntry[];
}

export interface FwEventDetailMap {
  openFolder: string;
  openRecycle: undefined;
  requestTransfer: {
    effect?: TransferEffect;
    paths: string[];
    sourcePaneId: string;
  };
  transferTo: { targetDir: string };
  batchRename: { paneId: string; paths: string[] };
  compare: { paneId: string; paths: string[] };
  preview: FwPreviewDetail;
  previewRequest: { paneId: string; path: string };
  deliver: { paths: string[]; mode: string };
  rename: { paneId: string; path: string };
  newFolder: string;
  focusPath: string;
}
