//! clipboard 域的 IPC 封装：剪贴板历史与快捷动作。
//!
//! 2026-12-13（P0-5）自 `src/lib/bridge.ts` 按域拆出：只搬位置，不导出名与命令，
//! 调用方仍从 `lib/bridge` 导入同一批符号。文件内统一经 `../errors` 的 invokeCommand，
//! 不直连 `@tauri-apps/api/core`。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";
import type { Settings, ClipboardItem, ClipboardOcrReport, ClipboardGroup, ClipboardGroupPage, ClipboardStats, ClipboardMigrationOutcome, ClipboardView, ClipboardFilter, ClipboardSourceOption, CopyReport, DeleteReport, CleanupReport, ClearReport, ClipboardTaskLink, ClipboardProjectLink, PasteTarget, PasteStartReport, PasteJob, ClipboardStatus, ClipboardConsentScopes, ClipboardCryptoStatus, ClipboardPasteEvent, PasteItemState, ClipboardProbe, AgentTargetsSnapshot, ExportPackage, ClipboardExportPreview, ExportPurgeReport, ClipboardGroupItemPosition, ActionFeed, ActionFilter, ClipboardSnapshotLink } from "../contracts/models";
// ── 智能剪贴板（v0.5）──
export const clipboardView = (filter?: ClipboardFilter) =>
  invoke<ClipboardView>("clipboard_view", {
    // Rust 侧 ClipboardFilter.favorite 为非可选 bool（无 serde default），缺字段会被
    // serde 以「missing field favorite」拒绝；在 IPC 边界统一补齐默认值，
    // 调用方只需传自己关心的字段（轻量列表曾因只传 limit 而长期加载失败）。
    filter: {
      kind: filter?.kind ?? null,
      search: filter?.search ?? null,
      favorite: filter?.favorite ?? false,
      groupId: filter?.groupId ?? null,
      taskId: filter?.taskId ?? null,
      // 项目筛选只在生效时出现：默认值不进入 IPC，既有调用形状（含测试断言）保持不变。
      ...(filter?.projectId ? { projectId: filter.projectId } : {}),
      ...(filter?.projectUnlinked ? { projectUnlinked: true } : {}),
      sourceApp: filter?.sourceApp ?? null,
      recentDays: filter?.recentDays ?? null,
      sort: filter?.sort ?? null,
      limit: filter?.limit ?? null,
      offset: filter?.offset ?? null,
    },
  });

export const clipboardSources = (limit = 12) =>
  invoke<ClipboardSourceOption[]>("clipboard_sources", { limit });

export const clipboardItem = (itemId: string) =>
  invoke<ClipboardItem>("clipboard_item", { itemId });

export const clipboardGroup = (groupId: string) =>
  invoke<ClipboardGroup>("clipboard_group", { groupId });

/**
 * 有界读取截图组（`clipboard_group_page`，参数 camelCase）：
 * limit 超过后端 `GROUP_PAGE_MAX_LIMIT=50` 会被截断并在响应 `limit` 回传实际值；
 * `imagesOnly` 为 true 时 SQL 阶段只取图片条目。Lite 封面用 limit 1、组预览用 limit 9。
 * 整组复制仍走 `clipboard_copy_group_rich`（完整数据），不要接到本命令上。
 */
export const clipboardGroupPage = (
  groupId: string,
  opts: { limit: number; offset?: number; imagesOnly?: boolean },
) =>
  invoke<ClipboardGroupPage>("clipboard_group_page", {
    groupId,
    limit: opts.limit,
    offset: opts.offset ?? 0,
    imagesOnly: opts.imagesOnly ?? false,
  });

export const clipboardGroupItemPosition = (groupId: string, itemId: string) =>
  invoke<ClipboardGroupItemPosition>("clipboard_group_item_position", {
    groupId,
    itemId,
  });

export const clipboardStats = () => invoke<ClipboardStats>("clipboard_stats");

/**
 * 加密现有剪贴板历史（正文 + 历史图片）。
 *
 * 后端会先做一次可核对备份（`VACUUM INTO` 快照 + 资产目录拷贝 + 回读计数校验），
 * 校验失败即中止且不写任何密文；结果返回备份路径/哈希与各类计数，供界面如实展示。
 */
export const clipboardEncryptHistoryMigrate = () =>
  invoke<ClipboardMigrationOutcome>("clipboard_encrypt_history_migrate");

export const clipboardThumb = (itemId: string) =>
  invoke<string | null>("clipboard_thumb", { itemId });

/**
 * 工作台大图预览（最长边 640px）。后端按需从原图生成并缓存，失败时回退缩略图。
 * 与 `clipboardThumb` 并存：列表/胶囊继续用 192px 缩略图，只有放大展示的卡片
 * 才请求预览规格，避免所有卡片同时拉高分辨率。
 */
export const clipboardPreview = (itemId: string) =>
  invoke<string | null>("clipboard_preview", { itemId });

export const clipboardImage = (itemId: string) =>
  invoke<string | null>("clipboard_image", { itemId });

/**
 * 图片文字识别：只传已有条目 id，Rust 侧直接读图片缓存，不通过 IPC 传整张图。
 *
 * 同一时刻最多 1 个任务；并发请求返回 `status: "busy"` 而不是排队。
 * `requestId` 用于精准取消（切换条目 / 离开详情），每次请求必须新生成。
 */
export const clipboardOcr = (itemId: string, requestId: string) =>
  invoke<ClipboardOcrReport>("clipboard_ocr", { itemId, requestId });

/** 取消进行中的识别；只匹配同一 requestId，未命中返回 false。 */
export const clipboardOcrCancel = (requestId: string) =>
  invoke<boolean>("clipboard_ocr_cancel", { requestId });

export const clipboardCopyItem = (itemId: string) =>
  invoke<CopyReport>("clipboard_copy_item", { itemId });

/** 通用文本写入：与单项复制共用后端受控写入与自写登记。 */
export const clipboardCopyText = (text: string) =>
  invoke<void>("clipboard_copy_text", { text });

/**
 * 图片另存为：把落盘 PNG 写入用户选择的路径，返回写入字节数。
 *
 * 系统保存对话框只负责选路径（当前 rfd 不设置 `FOS_OVERWRITEPROMPT`），不构成可验证的
 * 覆盖授权。目标已存在时，前端必须先经应用内确认框取得授权，才把 `overwrite=true`
 * 显式传给后端；该值只对本次调用有效，后端不会缓存或复用。
 */
export const clipboardSaveImage = (itemId: string, path: string, overwrite: boolean) =>
  invoke<number>("clipboard_save_image", { itemId, path, overwrite });

/** 用系统默认浏览器打开链接条目（后端校验仅 http/https）。 */
export const clipboardOpenUrl = (itemId: string) =>
  invoke<void>("clipboard_open_url", { itemId });

/** 用系统关联程序打开本地文件/目录（后端校验绝对路径且必须存在）。 */
export const clipboardOpenLocalPath = (path: string) =>
  invoke<void>("clipboard_open_local_path", { path });

/** 在资源管理器中定位文件（explorer /select）。 */
export const clipboardRevealLocalPath = (path: string) =>
  invoke<void>("clipboard_reveal_local_path", { path });

/**
 * 批量查询文件路径状态：ok / missing / inaccessible。
 *
 * 后端在阻塞线程池中批量执行（最多 200 条），同时最多 3 个批量任务；超出以
 * `SERVICE_OVERLOADED` 拒绝（不排队）。后台任务异常结束同样以错误拒绝：调用方必须
 * 按「未知」处理，不得把所有路径视为存在；「繁忙」也不得显示成文件丢失，且不得自动
 * 无限重试（当前调用方仅在重新进入详情时再查一次）。
 */
export const clipboardPathStatus = (paths: string[]) =>
  invoke<string[]>("clipboard_path_status", { paths });

export const clipboardCopyGroupRich = (groupId: string) =>
  invoke<CopyReport>("clipboard_copy_group_rich", { groupId });

export const clipboardCopyGroupFiles = (groupId: string) =>
  invoke<CopyReport>("clipboard_copy_group_files", { groupId });

/** 任意多选批量富文本复制：按选择顺序整合，不创建永久分组。 */
export const clipboardCopyItemsRich = (itemIds: string[]) =>
  invoke<CopyReport>("clipboard_copy_items_rich", { itemIds });

/** 任意多选批量文件复制：文件/图片条目取本地路径，普通文字不转为文件。 */
export const clipboardCopyItemsFiles = (itemIds: string[]) =>
  invoke<CopyReport>("clipboard_copy_items_files", { itemIds });

/**
 * 系统剪贴板当前序列号（只读元数据，不读内容、不打开剪贴板）。
 * 文件工作区 Ctrl+C/X 记录「复制时刻序列号」，粘贴时做最近写入来源判断（FW-FILE-005）。
 */
export const clipboardSequenceNow = () => invoke<number>("clipboard_sequence_now");

/** 系统文件剪贴板读取（用户主动粘贴时调用）：仅 CF_HDROP Files 载荷返回 { sequence, files, effect }。 */
export interface ClipboardFilesForPaste {
  sequence: number;
  files: string[];
  effect?: "copy" | "cut";
}

export const clipboardReadFilesForPaste = () =>
  invoke<ClipboardFilesForPaste | null>("clipboard_read_files_for_paste");

/** 编辑条目标题：非空设为手动标题；空串恢复自动生成。 */
export const clipboardRenameItem = (itemId: string, title: string) =>
  invoke<ClipboardItem>("clipboard_rename_item", { itemId, title });

export const clipboardToggleItem = (itemId: string, flag: "favorite" | "pinned") =>
  invoke<ClipboardItem>("clipboard_toggle_item", { itemId, flag });

export const clipboardToggleGroup = (groupId: string, flag: "favorite" | "pinned") =>
  invoke<ClipboardGroup>("clipboard_toggle_group", { groupId, flag });

export const clipboardCloseGroup = (groupId: string) =>
  invoke<ClipboardGroup>("clipboard_close_group", { groupId });

export const clipboardDeleteItems = (ids: string[]) =>
  invoke<DeleteReport>("clipboard_delete_items", { ids });

export const clipboardDeleteGroup = (groupId: string, alsoDeleteItems: boolean) =>
  invoke<DeleteReport>("clipboard_delete_group", { groupId, alsoDeleteItems });

/** 清空全部剪贴板历史（含收藏/置顶），不影响系统剪贴板与外部文件。 */
export const clipboardClearHistory = () =>
  invoke<ClearReport>("clipboard_clear_history");

export const clipboardCreateGroup = (name: string, itemIds: string[]) =>
  invoke<ClipboardGroup>("clipboard_create_group", { name, itemIds });

export const clipboardRenameGroup = (groupId: string, name: string) =>
  invoke<ClipboardGroup>("clipboard_rename_group", { groupId, name });

export const clipboardAddToGroup = (groupId: string, itemIds: string[]) =>
  invoke<ClipboardGroup>("clipboard_add_to_group", { groupId, itemIds });

export const clipboardRemoveGroupItem = (groupId: string, itemId: string) =>
  invoke<ClipboardGroup>("clipboard_remove_group_item", { groupId, itemId });

export const clipboardMoveGroupItem = (groupId: string, itemId: string, newIndex: number) =>
  invoke<ClipboardGroup>("clipboard_move_group_item", { groupId, itemId, newIndex });

export const clipboardSplitGroup = (groupId: string, itemIds: string[], name: string) =>
  invoke<ClipboardGroup>("clipboard_split_group", { groupId, itemIds, name });

export const clipboardMergeGroups = (groupIds: string[], name: string) =>
  invoke<ClipboardGroup>("clipboard_merge_groups", { groupIds, name });

export const clipboardLinkTask = (taskId: string, targetType: "item" | "group", targetId: string) =>
  invoke<ClipboardTaskLink>("clipboard_link_task", { taskId, targetType, targetId });

export const clipboardUnlinkTask = (linkId: string) =>
  invoke<void>("clipboard_unlink_task", { linkId });

export const clipboardTaskLinks = (taskId: string) =>
  invoke<ClipboardTaskLink[]>("clipboard_task_links", { taskId });

/** 把条目/分组关联到项目根；重复关联幂等，返回首次建立的关系。 */
export const clipboardLinkProject = (
  projectId: string,
  targetType: "item" | "group",
  targetId: string,
) => invoke<ClipboardProjectLink>("clipboard_link_project", { projectId, targetType, targetId });

export const clipboardUnlinkProject = (
  projectId: string,
  targetType: "item" | "group",
  targetId: string,
) => invoke<void>("clipboard_unlink_project", { projectId, targetType, targetId });

export const clipboardProjectLinks = (targetType: "item" | "group", targetId: string) =>
  invoke<ClipboardProjectLink[]>("clipboard_project_links", { targetType, targetId });

export const clipboardVisibleTargets = () =>
  invoke<PasteTarget[]>("clipboard_visible_targets");

/**
 * 目标窗口的真实应用图标（PNG data URL；无图标返回 null）。
 * 后端按当前窗口身份重新解析 exe 路径并提取，前端不能传任意路径。
 */
export const clipboardTargetIcon = (hwnd: number, expectedPid?: number) =>
  invoke<string | null>("clipboard_target_icon", { hwnd, expectedPid });

export const clipboardForegroundTarget = () =>
  invoke<PasteTarget | null>("clipboard_foreground_target");

/** `expectedPid` 是选中窗口时记录的进程号；HWND 复用时会拒绝操作。 */
export const clipboardPastePrecheck = (hwnd: number, expectedPid?: number) =>
  invoke<PasteTarget>("clipboard_paste_precheck", { hwnd, expectedPid });

export const clipboardPasteGroup = (
  groupId: string,
  targetHwnd: number,
  expectedPid?: number,
  itemIds?: string[],
) => invoke<PasteStartReport>("clipboard_paste_group", { groupId, targetHwnd, expectedPid, itemIds });

/** 任意多选逐项粘贴：不依赖永久分组，按传入顺序逐条写入并发送。 */
export const clipboardPasteItems = (targetHwnd: number, expectedPid: number | undefined, itemIds: string[]) =>
  invoke<PasteStartReport>("clipboard_paste_items", { targetHwnd, expectedPid, itemIds });

export const clipboardPasteCancel = (jobId: string) =>
  invoke<void>("clipboard_paste_cancel", { jobId });

export const clipboardPasteResume = (jobId: string, targetHwnd: number, expectedPid?: number) =>
  invoke<PasteStartReport>("clipboard_paste_resume", { jobId, targetHwnd, expectedPid });

/** 跳转到目标窗口：只激活并核实前台，不写剪贴板、不发送按键。失败抛出具体原因。 */
export const clipboardFocusTarget = (hwnd: number, expectedPid?: number) =>
  invoke<PasteTarget>("clipboard_focus_target", { hwnd, expectedPid });

export const clipboardPasteJob = (jobId: string) =>
  invoke<PasteJob>("clipboard_paste_job", { jobId });

export const clipboardPasteItemStates = (jobId: string) =>
  invoke<PasteItemState[]>("clipboard_paste_item_states", { jobId });

export const clipboardPasteActive = () =>
  invoke<string | null>("clipboard_paste_active");

/**
 * 最近一个可以继续的粘贴任务（暂停 / 进程中断且仍有剩余条目）。
 * `clipboardPasteActive` 只反映内存里正在跑的任务，页面切走或应用重启后就查不到了。
 */
export const clipboardPasteResumableJob = () =>
  invoke<PasteJob | null>("clipboard_paste_resumable_job");

/**
 * 全部可继续的粘贴任务（按 started_at 倒序，可按分组过滤）。
 * 与单任务版本并存：旧任务不会被更新的新任务静默覆盖，UI 可让用户显式选择恢复哪一个。
 */
export const clipboardPasteResumableJobs = (groupId?: string | null) =>
  invoke<PasteJob[]>("clipboard_paste_resumable_jobs", { groupId: groupId ?? null });

/**
 * 显式处置不确定项：`received` = 确认目标已收到，`resend` = 确认没收到并要求重发。
 * 只允许用户触发；不确定项不会自动回到待处理队列，否则会造成重复粘贴。
 */
export const clipboardPasteResolveUncertain = (
  jobId: string,
  itemId: string,
  action: "received" | "resend",
) => invoke<void>("clipboard_paste_resolve_uncertain", { jobId, itemId, action });

export const clipboardCleanup = () => invoke<CleanupReport>("clipboard_cleanup");

export const clipboardStatus = () => invoke<ClipboardStatus>("clipboard_status");

/** 隐私授权决策：grant / decline / revoke / defer；返回最新后端状态（含 consent）。 */
export const clipboardConsentDecide = (
  action: "grant" | "decline" | "revoke" | "defer",
  scopes?: ClipboardConsentScopes,
  enable?: boolean,
) => invoke<ClipboardStatus>("clipboard_consent_decide", { action, scopes, enable });

/** 加密状态（只读）：信封是否存在/可用、恢复材料是否已生成。 */
export const clipboardCryptoStatus = () =>
  invoke<ClipboardCryptoStatus>("clipboard_crypto_status");

/** 首次开启加密前的显式自检（创建信封 + 往返校验）；失败不得开启加密。 */
export const clipboardCryptoSelfCheck = () =>
  invoke<ClipboardCryptoStatus>("clipboard_crypto_self_check");

/** 确认「仅本机 DPAPI 保护、换机不可恢复」的风险（只记录确认时间）。 */
export const clipboardCryptoAckNoRecovery = () =>
  invoke<ClipboardCryptoStatus>("clipboard_crypto_ack_no_recovery");

/** 用户显式修复损坏的剪贴板配置；resume=true 时同时恢复自动记录。 */
export const clipboardRepairConfig = (resume: boolean) =>
  invoke<Settings>("clipboard_repair_config", { resume });

export const clipboardAgentTargets = (refresh = false) =>
  invoke<AgentTargetsSnapshot>("clipboard_agent_targets", { refresh });

export const clipboardExportForAgent = (
  targetType: "item" | "group",
  targetId: string,
  taskId: string | null,
  confirmationToken: string,
) =>
  invoke<ExportPackage>("clipboard_export_for_agent", {
    targetType,
    targetId,
    taskId,
    confirmationToken,
  });

/** 导出前只读预估；返回的 token 单次有效，必须经用户确认后才可交给导出命令。 */
export const clipboardExportPreview = (
  targetType: "item" | "group",
  targetId: string,
  taskId?: string | null,
) =>
  invoke<ClipboardExportPreview>("clipboard_export_preview", {
    targetType,
    targetId,
    taskId: taskId ?? null,
  });

/** 手动清理过期导出目录；默认保留 7 天，只删 `clipboard-exports/<uuid>/` 子目录。 */
export const clipboardPurgeAgentExports = (olderThanDays = 7) =>
  invoke<ExportPurgeReport>("clipboard_purge_agent_exports", {
    olderThanDays,
  });

/** 只读探测当前剪贴板可读性与格式，不返回正文。 */
export const clipboardProbe = () => invoke<ClipboardProbe>("clipboard_probe");

export const actionsFeed = (filter?: ActionFilter) =>
  invoke<ActionFeed>("actions_feed", { filter });

/** ID 为 ActionItem.id（`run:` / `notification:`），不再使用原始事件 ID。 */
export const actionsAck = (ids: string[]) => invoke<number>("actions_ack", { eventIds: ids });

export const actionsUnack = (ids: string[]) =>
  invoke<number>("actions_unack", { eventIds: ids });

export const actionsOpenSession = (sourceId: string, sessionId: string) =>
  invoke<import("../navigation").NavigationResult>("actions_open_session", { sourceId, sessionId });

export const clipboardLinkSnapshot = (
  snapshotId: string,
  targetType: "item" | "group",
  targetId: string,
) => invoke<ClipboardSnapshotLink>("clipboard_link_snapshot", { snapshotId, targetType, targetId });

export const clipboardUnlinkSnapshot = (linkId: string) =>
  invoke<void>("clipboard_unlink_snapshot", { linkId });

export const clipboardSnapshotLinks = (snapshotId: string) =>
  invoke<ClipboardSnapshotLink[]>("clipboard_snapshot_links", { snapshotId });

export const onClipboardChanged = (
  cb: (payload: { kind: string; created?: boolean; grouped?: boolean }) => void,
): Promise<UnlistenFn> =>
  listen<{ kind: string; created?: boolean; grouped?: boolean }>("clipboard-changed", (e) =>
    cb(e.payload),
  );

export const onClipboardPaste = (cb: (payload: ClipboardPasteEvent) => void): Promise<UnlistenFn> =>
  listen<ClipboardPasteEvent>("clipboard-paste", (e) => cb(e.payload));
