//! shelfDrag 域的 IPC 封装：拖拽投放与会话桥。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { ShelfStorageMode, ShelfItem, ShelfDropReport } from "../contracts/models";
export const SHELF_COLLECTED_EVENT = "taskdock://shelf-collected";

/** 原生拖入桥状态：false 表示只能用 Tauri 内置的「本地路径」拖入。 */
export const dragBridgeStatus = () =>
  invoke<{
    active: boolean;
    /** 成功接管的窗口数：1 表示可能仍有 WebView 子窗口走 wry 的路径处理器。 */
    windows: number;
    /** 注册失败的窗口数：非 0 表示部分接管，这些窗口收不到富内容。 */
    failedWindows: number;
    maxItems: number;
    maxTextBytes: number;
    maxImageBytes: number;
  }>("drag_bridge_status");

/**
 * 提交一次拖入会话到最近暂存。
 *
 * **只传 `operationId`**：后端从暂存区取内容，前端无法借这条命令指定任意路径。
 * 文本/HTML/图片/虚拟文件都由后端自己落库，前端不参与搬运，避免截断与丢失。
 */
export const dragPayloadCommitShelf = (
  operationId: string,
  storageMode: ShelfStorageMode,
  groupId?: string | null,
) =>
  invoke<{
    operationId: string;
    kind: string;
    added: ShelfItem[];
    failed: { path: string; reason: string; code?: string; category?: string }[];
    failures: {
      code: string;
      scope: string;
      format?: string;
      reason: string;
    }[];
    skipped: number;
  }>("drag_payload_commit_shelf", {
    operationId,
    storageMode,
    groupId: groupId ?? null,
  });

/** 提交一次拖入会话到目录目标卡片（仅本地文件/虚拟文件/图片可投递）。 */
export const dragPayloadCommitDirectory = (
  operationId: string,
  targetId: string,
  batchId?: string | null,
) =>
  invoke<ShelfDropReport>("drag_payload_commit_directory", {
    operationId,
    targetId,
    batchId: batchId ?? null,
  });

/**
 * 提交一次拖入会话到暂存架「文件夹条目」指向的真实目录。
 * 仅本地文件/虚拟文件/图片可投递；链接与文本由后端明确拒绝（不隐式生成文件）。
 */
export const dragPayloadCommitFolder = (
  operationId: string,
  folderPath: string,
  batchId?: string | null,
) =>
  invoke<ShelfDropReport>("drag_payload_commit_folder", {
    operationId,
    folderPath,
    batchId: batchId ?? null,
  });

/** 放弃一次拖入会话：释放暂存副本（未命中落点/用户取消/消费者已卸载）。 */
export const dragPayloadDiscard = (operationId: string) =>
  invoke<boolean>("drag_payload_discard", { operationId });

/** 前端补记一条拖入异常（只接受枚举化的码与短标签）。 */
export const dragReportClientIssue = (code: string, stage: string) =>
  invoke<void>("drag_report_client_issue", { code, stage });
