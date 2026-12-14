//! shelf 域的 IPC 封装：收集与暂存（含拖拽投放）。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import type { ClipboardOcrReport, ShelfKind, ShelfStorageMode, ShelfItem, ShelfGroup, ShelfPage, ShelfStats, ShelfAddReport, ShelfPasteReport, ShelfDeleteReport, ShelfTrashDeleteReport, ShelfTrashRestoreReport, ShelfTrashPurgeReport, ShelfRecyclePreview, ShelfRecycleExpectation, ShelfRecycleReport, ShelfCleanupReport, ShelfTaskLink, ShelfUpdatePatch, ShelfSendToStatus, ShelfDragOutResult, ShelfProjectLink, ShelfBatchLinkReport, GroupAssignReport, GroupDeliveryPreview, ShelfGroupCounts, ShelfTagChangeReport, ShelfRecentTag, ShelfDedupReport, ShelfRuleSet, ShelfRulePreview, ShelfRuleApplyReport, ShelfConflictStrategy, ShelfOpReport, ShelfRecentDir, DropTargetOpMode, ShelfDropTarget, ShelfDropTargetPatch, ShelfDropReport } from "../contracts/models";
export const shelfList = (opts?: {
  search?: string;
  kind?: ShelfKind | "all";
  group_id?: string;
  favorite_only?: boolean;
  limit?: number;
  offset?: number;
  /** default = 置顶优先（完整暂存架）；recent = 纯创建时间倒序（胶囊最近暂存） */
  sort?: "default" | "recent";
}) =>
  invoke<ShelfPage>("shelf_list", {
    search: opts?.search ?? null,
    kind: opts?.kind ?? "all",
    groupId: opts?.group_id ?? "all",
    favoriteOnly: opts?.favorite_only ?? false,
    limit: opts?.limit ?? 100,
    offset: opts?.offset ?? 0,
    sort: opts?.sort ?? null,
  });

export const shelfStats = () => invoke<ShelfStats>("shelf_stats");

export const shelfGroups = () => invoke<ShelfGroup[]>("shelf_groups");

export const shelfGroupCreate = (name: string) =>
  invoke<ShelfGroup>("shelf_group_create", { name });

export const shelfGroupRename = (id: string, name: string) =>
  invoke<void>("shelf_group_rename", { id, name });

export const shelfGroupDelete = (id: string) => invoke<void>("shelf_group_delete", { id });

/** 更新分区图标 / 颜色语义键；名称与条目归属不变。 */
export const shelfGroupUpdateAppearance = (
  id: string,
  iconKey: ShelfGroup["icon_key"],
  colorToken: ShelfGroup["color_token"],
) =>
  invoke<void>("shelf_group_update_appearance", {
    id,
    iconKey,
    colorToken,
  });

/** 完整重排分区：ids 必须覆盖当前全部分区且无重复。 */
export const shelfGroupReorder = (ids: string[]) =>
  invoke<void>("shelf_group_reorder", { ids });

/** 批量归组：单事务、最多 200 条；group_id=null 表示移到未分组。文件夹被拒绝并回填原因。 */
export const shelfGroupAssignMany = (ids: string[], groupId: string | null) =>
  invoke<GroupAssignReport>("shelf_group_assign_many", {
    ids,
    groupId,
  });

/** 未分组区域的真实统计；不从全局第一页推算。 */
export const shelfUngroupedStats = () => invoke<ShelfGroupCounts>("shelf_ungrouped_stats");

/**
 * 分区级投递预览：后端按 group_id + target_id 重新解析目标与条目，
 * 返回操作模式、冲突策略与逐项可处理判定；不执行任何文件操作。
 */
export const shelfGroupDeliveryPreview = (groupId: string, targetId: string) =>
  invoke<GroupDeliveryPreview>("shelf_group_delivery_preview", { groupId, targetId });

/**
 * 分区级投递执行：前端只提交分区与目标 id（可选 ids 子集，重试失败项用）。
 * 目标路径、copy/move、冲突策略全部由后端按目标配置决定；`removeAfter` 固定 false。
 */
export const shelfGroupDeliver = (groupId: string, targetId: string, ids?: string[]) =>
  invoke<ShelfOpReport>("shelf_group_deliver", {
    groupId,
    targetId,
    ids: ids && ids.length > 0 ? ids : null,
  });

/**
 * 批量添加文件/文件夹（拖入与文件选择器共用）。
 * reference 不复制原文件；managed 复制到 Task Dock 托管目录（受配额约束）。
 * `traceId` 为可选诊断链路标识（16 位小写 hex）：只用于诊断事件关联，不参与鉴权；
 * 不传时后端行为与旧版完全一致。
 */
export const shelfAddPaths = (
  paths: string[],
  storageMode: ShelfStorageMode,
  sourceKind: "picker" | "drag" | "manual",
  groupId?: string | null,
  traceId?: string | null,
) =>
  invoke<ShelfAddReport>("shelf_add_paths", {
    paths,
    storageMode,
    sourceKind,
    groupId: groupId ?? null,
    traceId: traceId ?? null,
  });

export const shelfAddLink = (url: string, groupId?: string | null) =>
  invoke<ShelfItem>("shelf_add_link", { url, groupId: groupId ?? null });

export const shelfAddText = (text: string, groupId?: string | null) =>
  invoke<ShelfItem>("shelf_add_text", { text, groupId: groupId ?? null });

/** 从剪贴板条目添加：生成独立副本，与剪贴板历史生命周期解耦。 */
export const shelfAddFromClipboard = (
  itemIds: string[],
  storageMode: ShelfStorageMode,
  groupId?: string | null,
) =>
  invoke<ShelfAddReport>("shelf_add_from_clipboard", {
    itemIds,
    storageMode,
    groupId: groupId ?? null,
  });

/**
 * 主动粘贴当前系统剪贴板（不依赖剪贴板历史是否开启）。
 * 只读取、不写回系统剪贴板，不模拟按键、不抢其他应用焦点。
 */
export const shelfPasteCurrent = (
  storageMode: ShelfStorageMode,
  groupId?: string | null,
) =>
  invoke<ShelfPasteReport>("shelf_paste_current", {
    storageMode,
    groupId: groupId ?? null,
  });

export const shelfSendToStatus = () =>
  invoke<ShelfSendToStatus>("shelf_sendto_status");

export const shelfSendToEnable = () =>
  invoke<ShelfSendToStatus>("shelf_sendto_enable");

export const shelfSendToDisable = () =>
  invoke<void>("shelf_sendto_disable");

// ── 通用跨应用拖入（v49）────────────────────────────────────

/** 单条全量读取（含 content）：列表载荷不带大文本。 */
export const shelfGetItem = (id: string) => invoke<ShelfItem>("shelf_get_item", { id });

export const shelfUpdate = (id: string, patch: ShelfUpdatePatch) =>
  invoke<ShelfItem>("shelf_update", { id, patch });

/** 删除条目：托管副本一并删除；引用模式绝不触碰原文件。收藏/置顶/场景引用需显式确认。 */
export const shelfDelete = (ids: string[], includeProtected: boolean) =>
  invoke<ShelfDeleteReport>("shelf_delete", { ids, includeProtected });

/** 软删除到回收站：可撤销；托管副本在保留期内不删除。 */
export const shelfTrashDelete = (ids: string[], includeProtected: boolean) =>
  invoke<ShelfTrashDeleteReport>("shelf_trash_delete", { ids, includeProtected });

export const shelfTrashRestore = (batchId: string) =>
  invoke<ShelfTrashRestoreReport>("shelf_trash_restore", { batchId });

/** 清理回收站：不传 batchId 时只清理已过期批次。 */
export const shelfTrashPurge = (batchId?: string) =>
  invoke<ShelfTrashPurgeReport>("shelf_trash_purge", { batchId: batchId ?? null });

export const shelfTrashCount = () => invoke<number>("shelf_trash_count");

/** 外部文件→回收站：预览只读，不删除任何文件。 */
export const shelfRecyclePreview = (paths: string[]) =>
  invoke<ShelfRecyclePreview>("shelf_recycle_preview", { paths });

/** 外部文件→回收站：逐项复核指纹后调用 Windows 回收站，绝不永久删除。 */
export const shelfRecycleExecute = (
  paths: string[],
  expected: ShelfRecycleExpectation[],
) => invoke<ShelfRecycleReport>("shelf_recycle_execute", { paths, expected });

export const shelfClear = (includeProtected: boolean) =>
  invoke<ShelfDeleteReport>("shelf_clear", { includeProtected });

/** 过期清理：dryRun=true 只返回预览（候选数/释放字节/受保护跳过）。 */
export const shelfCleanup = (dryRun: boolean, includeProtected: boolean) =>
  invoke<ShelfCleanupReport>("shelf_cleanup", { dryRun, includeProtected });

export const shelfCheckExists = (ids: string[]) =>
  invoke<{ id: string; exists_state: string }[]>("shelf_check_exists", { ids });

export const shelfOpenItem = (id: string) => invoke<void>("shelf_open_item", { id });

export const shelfRevealItem = (id: string) => invoke<void>("shelf_reveal_item", { id });

export const shelfReadText = (id: string) =>
  invoke<{ content: string; truncated: boolean }>("shelf_read_text", { id });

/** full=false 读缩略图；full=true 读原图（≤40MB）。引用失效返回 null。 */
export const shelfReadImage = (id: string, full: boolean) =>
  invoke<string | null>("shelf_read_image", { id, full });

/** 复制路径（文本）/ 复制文件（CF_HDROP，资源管理器可直接粘贴）——拖出的键盘/回退通道。 */
export const shelfCopyPaths = (ids: string[]) => invoke<number>("shelf_copy_paths", { ids });

export const shelfCopyFiles = (ids: string[]) => invoke<number>("shelf_copy_files", { ids });

/**
 * 从暂存架卡片发起 Windows 原生拖出（OLE DoDragDrop）。
 * 必须在 pointerdown 后、左键仍按下时调用；路径由后端按 id 解析，前端不传路径。
 */
export const shelfDragOut = (ids: string[]) =>
  invoke<ShelfDragOutResult>("shelf_drag_out", { ids });

export const shelfTaskLinks = (itemId: string) =>
  invoke<ShelfTaskLink[]>("shelf_task_links", { itemId });

export const shelfLinkTask = (itemId: string, taskId: string) =>
  invoke<void>("shelf_link_task", { itemId, taskId });

export const shelfProjectLinks = (itemId: string) =>
  invoke<ShelfProjectLink[]>("shelf_project_links", { itemId });

export const shelfLinkProject = (itemId: string, projectId: string) =>
  invoke<void>("shelf_link_project", { itemId, projectId });

export const shelfUnlinkProject = (itemId: string, projectId: string) =>
  invoke<void>("shelf_unlink_project", { itemId, projectId });

export const shelfBatchLink = (
  ids: string[],
  target: "project" | "task",
  targetId: string,
) => invoke<ShelfBatchLinkReport>("shelf_batch_link", { ids, target, targetId });

export const shelfItemTags = (itemId: string) =>
  invoke<string[]>("shelf_item_tags", { itemId });

export const shelfTagItems = (
  ids: string[],
  tags: string[],
  mode: "add" | "remove",
) => invoke<ShelfTagChangeReport>("shelf_tag_items", { ids, tags, mode });

export const shelfRecentTags = (limit?: number) =>
  invoke<ShelfRecentTag[]>("shelf_recent_tags", { limit: limit ?? null });

export const shelfDuplicateScan = (ids?: string[]) =>
  invoke<ShelfDedupReport>("shelf_duplicate_scan", { ids: ids && ids.length > 0 ? ids : null });

/** 预览草稿规则（不落库）；rules 省略时读已保存设置。 */
export const shelfRulesPreview = (rules?: ShelfRuleSet | null) =>
  invoke<ShelfRulePreview>("shelf_rules_preview", { rules: rules ?? null });

/** 应用已保存且启用的规则；只做加标签/归组。 */
export const shelfRulesApply = (ids?: string[]) =>
  invoke<ShelfRuleApplyReport>("shelf_rules_apply", {
    ids: ids && ids.length > 0 ? ids : null,
  });

export const shelfPasteScreenshot = (groupId?: string | null) =>
  invoke<ShelfPasteReport>("shelf_paste_screenshot", { groupId: groupId ?? null });

/** 暂存架图片 OCR：复用剪贴板本地 OCR 引擎，不自动上传、不改动原图。 */
export const shelfOcrItem = (id: string, requestId: string) =>
  invoke<ClipboardOcrReport>("shelf_ocr_item", { id, requestId });

export const shelfOcrCancel = (requestId: string) =>
  invoke<boolean>("shelf_ocr_cancel", { requestId });

/**
 * 移动原文件/文件夹到目标目录。
 * - 默认不覆盖同名：skip=跳过，rename=`名称 (1).ext`；
 * - managed / link / text 由后端明确拒绝；
 * - removeAfter=true 只移除成功处理的暂存记录，不删除已移动的目标文件。
 * - `traceId` 可选诊断链路标识，只用于诊断关联，不参与鉴权；不传行为不变。
 */
export const shelfMoveItems = (
  ids: string[],
  targetDir: string,
  conflictStrategy: ShelfConflictStrategy = "skip",
  removeAfter = false,
  traceId?: string | null,
) =>
  invoke<ShelfOpReport>("shelf_move_items", {
    ids,
    targetDir,
    conflictStrategy,
    removeAfter,
    traceId: traceId ?? null,
  });

/** 复制到目录（托管条目为导出副本），源文件始终保留。`traceId` 语义同 `shelfMoveItems`。 */
export const shelfCopyTo = (
  ids: string[],
  targetDir: string,
  conflictStrategy: ShelfConflictStrategy = "skip",
  removeAfter = false,
  traceId?: string | null,
) =>
  invoke<ShelfOpReport>("shelf_copy_to", {
    ids,
    targetDir,
    conflictStrategy,
    removeAfter,
    traceId: traceId ?? null,
  });

/** 失效引用条目重新指向外部文件/文件夹；托管条目拒绝。 */
export const shelfRelocateItem = (id: string, path: string) =>
  invoke<ShelfItem>("shelf_relocate_item", { id, path });

/** 最近目标目录（最多 8 个，按固定 + 最近成功使用排序）。 */
export const shelfRecentDirs = () => invoke<ShelfRecentDir[]>("shelf_recent_dirs");

export const shelfRecentDirPin = (path: string, pinned: boolean) =>
  invoke<void>("shelf_recent_dir_pin", { path, pinned });

export const shelfRecentDirRemove = (path: string) =>
  invoke<void>("shelf_recent_dir_remove", { path });

/** 投递目标列表（每次读取都会探测目录可用性，不做后台轮询）。 */
export const shelfDropTargets = () => invoke<ShelfDropTarget[]>("shelf_drop_targets_list");

export const shelfDropTargetCreate = (input: {
  name?: string;
  path: string;
  showInCapsule?: boolean;
  opMode?: DropTargetOpMode;
  conflict?: ShelfConflictStrategy;
}) =>
  invoke<ShelfDropTarget>("shelf_drop_target_create", {
    name: input.name ?? null,
    path: input.path,
    showInCapsule: input.showInCapsule ?? null,
    opMode: input.opMode ?? null,
    conflict: input.conflict ?? null,
  });

export const shelfDropTargetUpdate = (id: string, patch: ShelfDropTargetPatch) =>
  invoke<ShelfDropTarget>("shelf_drop_target_update", { id, patch });

/** 只删除配置行；真实目录与其内容不受影响。 */
export const shelfDropTargetDelete = (id: string) =>
  invoke<void>("shelf_drop_target_delete", { id });

export const shelfDropTargetMove = (id: string, direction: "up" | "down") =>
  invoke<ShelfDropTarget[]>("shelf_drop_target_move", { id, direction });

export const shelfDropTargetOpen = (id: string) =>
  invoke<void>("shelf_drop_target_open", { id });

/**
 * 把拖入的路径直接投递到目标目录。
 * - 目标按 id 由后端解析，前端不传目录字符串；
 * - 单条失败不影响其他条目，结果逐条返回；
 * - `batchId` 只用于操作日志归属（崩溃恢复区分批次）。
 */
export const shelfDropToDirectory = (
  targetId: string,
  paths: string[],
  batchId: string,
) =>
  invoke<ShelfDropReport>("shelf_drop_to_directory", {
    targetId,
    paths,
    batchId,
  });

/**
 * 把拖入的「图片链接」保存进暂存架文件夹条目指向的真实目录。
 *
 * 只用于用户显式把网页图片拖到文件夹卡片：浏览器常常只给 HTML/URL
 * （CDN 地址可能没有扩展名），没有本地文件可复制；后端下载后按实际字节
 * 决定扩展名，并复用投递语义（复制 + 同名自动重命名）。
 *
 * `folderPath` 为空时是「加入暂存架根」分支，可选的 `groupId` 指定逻辑分区
 * （"none" = 显式未分组）；物理目录分支不传 groupId，目录语义不受分区影响。
 */
export const shelfDownloadImageToFolder = (
  folderPath: string,
  url: string,
  groupId?: string,
) =>
  invoke<ShelfDropReport>("shelf_download_image_to_folder", {
    folderPath,
    url,
    ...(groupId ? { groupId } : {}),
  });

/**
 * 把「明确指向文件的网页链接」（`…/report.pdf`、`…/pkg.zip`）下载到真实目录。
 *
 * 只用于用户显式把文件链接拖到文件夹卡片 / 文件窗格；后端会再校验一次
 * 文件后缀清单与响应类型（返回网页则明确失败），落盘仍复用投递语义
 * （复制 + 同名自动重命名）。
 */
export const shelfDownloadFileToFolder = (folderPath: string, url: string) =>
  invoke<ShelfDropReport>("shelf_download_file_to_folder", { folderPath, url });

/**
 * 把拖入的路径放进暂存架「文件夹条目」指向的真实目录。
 * - 目标由用户拖到的那张卡片决定，这里只传目录字符串；
 * - 语义固定为复制 + 同名自动重命名：只增副本，不搬走源文件、不覆盖已有文件；
 * - 与目录目标卡片共用同一套后端实现（冲突处理、占用校验与投递日志）。
 */
export const shelfDropPathsToFolder = (
  folderPath: string,
  paths: string[],
  batchId?: string | null,
) =>
  invoke<ShelfDropReport>("shelf_drop_paths_to_folder", {
    folderPath,
    paths,
    batchId: batchId ?? null,
  });

export const shelfRecentDirsClear = () => invoke<void>("shelf_recent_dirs_clear");

export const shelfUnlinkTask = (itemId: string, taskId: string) =>
  invoke<void>("shelf_unlink_task", { itemId, taskId });

/** 暂存架条目类型 → 中文名。 */
export const SHELF_KIND_LABELS: Record<ShelfKind, string> = {
  file: "文件",
  folder: "文件夹",
  image: "图片",
  link: "链接",
  text: "文本",
};
