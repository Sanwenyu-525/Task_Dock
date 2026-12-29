//! 桌面层（Desktop Layer）IPC 封装：设置页、桌面层窗口与桌面舱窗口共用。
//!
//! 业务调用统一经 `../errors` 的 invokeCommand；事件走 `@tauri-apps/api/event`。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WorkbenchNavTarget } from "../contracts/models";
import { focusFinish, focusSnapshot, focusStart } from "./focus";
import { invokeCommand as invoke } from "../errors";

export type DesktopLayerScene = "daily" | "coding" | "writing" | "focus";

/** Process-local native open intent persisted in status until the next transition. */
export interface DesktopLayerCabinIntent {
  revision: string;
  open: boolean;
  focus_search: boolean;
  zone: string | null;
  panel: "note" | "shelf" | null;
}

/** Recovery capabilities, not inferred from generic errors. Tokens contain no paths. */
export type DesktopIconsRecovery =
  | { kind: "v2_pending" }
  | { kind: "legacy_blocked" }
  | { kind: "legacy_ready"; fingerprint: string };

/** 与 Rust `desktop_layer::DesktopLayerStatus` 对齐。 */
export interface DesktopLayerStatus {
  supported: boolean;
  /** 运行态：窗口已创建并成功挂到桌面壁纸层。 */
  enabled: boolean;
  /** 设置期望值（下次启动按此恢复）。 */
  desired: boolean;
  /** 隐身：隐藏胶囊，只留恢复拉手。 */
  hidden: boolean;
  /** 桌面是否在前台；不在前台时页面停止动画与定时器。 */
  desktop_foreground: boolean;
  watcher_active: boolean;
  /** 主屏工作区（物理像素，`[left, top, right, bottom]`）；读不到时为 null。 */
  work_area: [number, number, number, number] | null;
  /** 当前场景（仅运行态，不持久化）。 */
  scene: DesktopLayerScene;
  /** 桌面舱当前是否打开。 */
  cabin_open: boolean;
  /** Older installed runtimes may not provide the revisioned intent. */
  cabin_intent?: DesktopLayerCabinIntent;
  /** 运行态：原生桌面图标视图是否已由桌面层接管。 */
  take_over_icons: boolean;
  /** 最近一次接管/恢复桌面图标的错误（成功时为 null）。 */
  icons_last_error: string | null;
  icons_recovery?: DesktopIconsRecovery | null;
  last_error: string | null;
}

export const desktopLayerStatus = () => invoke<DesktopLayerStatus>("desktop_layer_status");

export const desktopLayerSetEnabled = (enabled: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_enabled", { enabled });

export const desktopLayerSetHidden = (hidden: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_hidden", { hidden });

export const desktopLayerSetTakeOverIcons = (enabled: boolean, legacyAcknowledgement?: string) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_take_over_icons", legacyAcknowledgement === undefined
    ? { enabled } : { enabled, legacyAcknowledgement });

export const desktopLayerSetScene = (scene: DesktopLayerScene) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_scene", { scene });

/** 开舱定位目标：`zone` 定位分区；`panel` 直达面板（便签由模块 D 消费）。 */
export interface DesktopLayerCabinTarget {
  zone?: string | null;
  panel?: "note" | "shelf" | null;
}

export const desktopLayerOpenCabin = (
  focusSearch = false,
  target?: DesktopLayerCabinTarget,
) =>
  invoke<DesktopLayerStatus>("desktop_layer_open_cabin", {
    focusSearch,
    zone: target?.zone ?? null,
    panel: target?.panel ?? null,
  });

export const desktopLayerCloseCabin = (expectedIntentRevision?: string) =>
  expectedIntentRevision === undefined
    ? invoke<DesktopLayerStatus>("desktop_layer_close_cabin")
    : invoke<DesktopLayerStatus>("desktop_layer_close_cabin", { expectedIntentRevision });

/** 桌面前台 / 离开桌面。由后台事件驱动，不做轮询。 */
export const onDesktopLayerVisibility = (
  cb: (desktopForeground: boolean) => void,
): Promise<UnlistenFn> =>
  listen<{ desktop_foreground?: boolean }>("desktop-layer://visibility", (event) => {
    cb(Boolean(event.payload?.desktop_foreground));
  });

/** 桌面层相关设置键（总开关 / 图标接管）变化：让桌面层窗口重新回读运行态。 */
export const onDesktopLayerSettingsChanged = (cb: () => void): Promise<UnlistenFn> =>
  listen<{ keys?: string[] }>("settings-changed", (event) => {
    const keys = event.payload?.keys ?? [];
    if (
      keys.some(
        (key) => key === "desktop_layer_take_over_icons" || key === "desktop_layer_enabled",
      )
    ) {
      cb();
    }
  });

/** 隐身状态变化（另一个窗口切换时同步）。 */
export const onDesktopLayerHidden = (cb: (hidden: boolean) => void): Promise<UnlistenFn> =>
  listen<{ hidden?: boolean }>("desktop-layer://hidden", (event) => {
    cb(Boolean(event.payload?.hidden));
  });

export const onDesktopLayerScene = (cb: (scene: DesktopLayerScene) => void): Promise<UnlistenFn> =>
  listen<{ scene?: DesktopLayerScene }>("desktop-layer://scene", (event) => {
    if (event.payload?.scene) cb(event.payload.scene);
  });

export interface DesktopLayerCabinEvent {
  revision?: string;
  open: boolean;
  reason?: string;
  focusSearch: boolean;
  /** 打开后定位的分区；无则 null。 */
  zone: string | null;
  /** 直达面板；无则 null。 */
  panel: "note" | "shelf" | null;
}

export const onDesktopLayerCabin = (
  cb: (event: DesktopLayerCabinEvent) => void,
): Promise<UnlistenFn> =>
  listen<{
    revision?: string;
    open?: boolean;
    reason?: string;
    focus_search?: boolean;
    zone?: string | null;
    panel?: "note" | "shelf" | null;
  }>("desktop-layer://cabin", (event) => {
    cb({
      revision: event.payload?.revision,
      open: Boolean(event.payload?.open),
      reason: event.payload?.reason,
      focusSearch: Boolean(event.payload?.focus_search),
      zone: event.payload?.zone ?? null,
      panel: event.payload?.panel ?? null,
    });
  });

// ── 桌面舱数据（全部读现有模块）────────────────────────────────

export type DesktopBuiltinZone = "dev" | "docs" | "apps" | "inbox";
export type DesktopPartitionId = DesktopBuiltinZone | `custom-${string}`;
export interface DesktopPartition {
  id: DesktopPartitionId;
  kind: "builtin" | "custom";
  label_key: string | null;
  name: string | null;
  visible_scenes: DesktopLayerScene[];
}
export type DesktopPartitionOperation =
  | { type: "create"; name: string }
  | { type: "rename"; id: DesktopPartitionId; name: string }
  | { type: "delete"; id: DesktopPartitionId };
export interface DesktopPartitionReceipt {
  files: DesktopFiles;
  created_id: DesktopPartitionId | null;
  affected_assignment_count: number;
  changed: boolean;
}

export interface DesktopFileItem {
  id: string;
  name: string;
  path: string;
  is_dir: boolean;
  ext: string;
  size: number;
  modified_ms: number;
  /** 自动归类（不受手动 override 影响）。 */
  auto_zone?: DesktopBuiltinZone;
  zone: DesktopPartitionId;
}

export type DesktopSortBy = "name" | "type" | "date";
export type DesktopIconSize = "small" | "medium" | "large";

export interface DesktopViewPrefs {
  /** 分区内自动排列（暂时不启用手动拖拽排序）。 */
  auto_arrange: boolean;
  /** 统一固定网格单元；关闭后使用紧凑自适应行高。 */
  snap_to_grid: boolean;
  /** 自动排列时的排序方式（按名称 / 类型 / 修改日期）。 */
  sort_by: DesktopSortBy;
  /** 排序方向覆盖：缺省沿用 Windows 默认（名称/类型升序、日期最新优先）。 */
  sort_desc?: boolean | null;
  /** 桌面图标尺寸档位。 */
  icon_size: DesktopIconSize;
  /** 是否显示桌面图标（关闭后仅隐藏图标视图，不触碰磁盘文件）。 */
  show_icons: boolean;
}

/** 新后端每个布局键独立 CAS；null 表示该键无法安全写入，不是 legacy。 */
export type DesktopLayoutKey = "zone_overrides" | "item_order" | "view_prefs";
export type DesktopLayoutRevisions = Record<DesktopLayoutKey, string | null>;
export type DesktopOrderIntent = "reorder" | "restore" | "reset";

export interface DesktopFiles {
  /** Absent on legacy binaries; explicit malformed/unknown schema is not legacy. */
  partition_catalog?: DesktopPartition[];
  zone_schema_version?: 1 | 2 | null;
  supports_partition_mutation?: boolean;
  /** 仅旧二进制没有该对象；新二进制允许单键不可写。 */
  layout_revisions?: DesktopLayoutRevisions;
  listing_complete?: boolean;
  listing_truncated?: boolean;
  listing_read_errors?: number;
  items: DesktopFileItem[];
  user_desktop: string | null;
  public_desktop: string | null;
  /** 手动归类：规范化小写路径 → 分区；只影响视图不移动文件。 */
  zone_overrides?: Record<string, string>;
  /** 手动排序：规范化小写路径，按视图顺序；只影响视图不移动文件。 */
  item_order?: string[];
  /** 视图偏好：自动排列 / 网格对齐。 */
  view_prefs?: DesktopViewPrefs;
}

export const desktopLayerDesktopFiles = () =>
  invoke<DesktopFiles>("desktop_layer_desktop_files");

export const desktopLayerZoneOverridesReplace = (overrides: Record<string, string>, expectedRevision?: string, contractVersion?: 2) =>
  invoke<DesktopFiles>("desktop_layer_zone_overrides_replace", {
    overrides, ...(expectedRevision === undefined ? {} : { expectedRevision }),
    ...(contractVersion === undefined ? {} : { contractVersion }),
  });

export const desktopLayerPartitionMutate = (expectedRevision: string, operation: DesktopPartitionOperation) =>
  invoke<DesktopPartitionReceipt>("desktop_layer_partition_mutate", { expectedRevision, operation });

export const desktopLayerItemOrderReplace = (order: string[], expectedRevision?: string, intent?: DesktopOrderIntent,
  contractVersion?: 2, expectedZoneRevision?: string) =>
  invoke<DesktopFiles>("desktop_layer_item_order_replace", {
    order, ...(expectedRevision === undefined ? {} : { expectedRevision, ...(intent ? { intent } : {}) }),
    ...(contractVersion === undefined ? {} : { contractVersion }),
    ...(expectedZoneRevision === undefined ? {} : { expectedZoneRevision }),
  });

export const desktopLayerViewPrefsSet = (prefs: DesktopViewPrefs, expectedRevision?: string) =>
  invoke<DesktopFiles>("desktop_layer_view_prefs_set", {
    prefs, ...(expectedRevision === undefined ? {} : { expectedRevision }),
  });

/** 既有设置事件仅通知具体布局键失效；不把事件当作写指令或新数据。 */
export const onDesktopLayerLayoutChanged = (cb: (keys: DesktopLayoutKey[]) => void): Promise<UnlistenFn> =>
  listen<{ keys?: string[] }>("settings-changed", (event) => {
    const keys: DesktopLayoutKey[] = (["zone_overrides", "item_order", "view_prefs"] as const)
      .filter((key) => event.payload?.keys?.includes("desktop_layer_" + key));
    if (keys.length) cb(keys);
  });

/** 保活桌面目录监听（返回成功监听根目录数）；失败由调用方静默降级。 */
export const desktopLayerTouchDesktopWatch = () =>
  invoke<number>("desktop_layer_touch_desktop_watch");

/** 读取图标的 Windows Shell 叠标 PNG data URL map（key 为规范化小写路径）。 */
export const desktopLayerShellBadges = (paths: string[], force = false) =>
  invoke<Record<string, string>>("desktop_layer_shell_badges", { paths, force });

// ── 原生 Windows Shell 右键菜单（IContextMenu，含第三方扩展项）──────────

export interface DesktopShellMenuItem {
  id: number | null;
  label: string;
  disabled: boolean;
  children?: DesktopShellMenuItem[];
}

export interface DesktopShellMenuListing {
  session: string;
  items: DesktopShellMenuItem[];
}

export const desktopLayerShellMenuPrepare = (paths: string[]) =>
  invoke<DesktopShellMenuListing>("desktop_layer_shell_menu_prepare", { paths });

export const desktopLayerShellMenuInvoke = (session: string, id: number) =>
  invoke<void>("desktop_layer_shell_menu_invoke", { session, id });

export const desktopLayerShellMenuDismiss = (session: string) =>
  invoke<void>("desktop_layer_shell_menu_dismiss", { session });

// ── 重命名临时窗口与桌面文件剪贴板 ─────────────────────────────

export interface DesktopPromptInitial {
  request_id: string;
  name: string;
  is_dir: boolean;
}

export interface DesktopPromptResult {
  request_id: string;
  path: string;
  target: string;
}

export const desktopLayerPromptOpen = (path: string) =>
  invoke<DesktopPromptInitial>("desktop_layer_prompt_open", { path });

export const desktopLayerPromptState = () =>
  invoke<DesktopPromptInitial | null>("desktop_layer_prompt_state");

export const desktopLayerPromptSubmit = (requestId: string, newName: string) =>
  invoke<string>("desktop_layer_prompt_submit", { requestId, newName });

export const desktopLayerPromptCancel = (requestId: string) =>
  invoke<void>("desktop_layer_prompt_cancel", { requestId });

export const onDesktopLayerPromptResult = (
  cb: (result: DesktopPromptResult) => void,
): Promise<UnlistenFn> =>
  listen<DesktopPromptResult>("desktop-layer://prompt-result", (event) => cb(event.payload));

export type DesktopClipboardWriteResult =
  | { status: "written"; copied: number; requested: number }
  | { status: "tooMany"; limit: number }
  | {
      status:
        | "empty"
        | "invalidPath"
        | "unavailablePath"
        | "protectedPath"
        | "changed"
        | "busy"
        | "timeout"
        | "unsupported"
        | "writeFailed";
    };

export const desktopLayerClipboardWrite = (paths: string[], cut: boolean) =>
  invoke<DesktopClipboardWriteResult>("desktop_layer_clipboard_write", { paths, cut });

export interface DesktopClipboardImageInfo {
  width: number;
  height: number;
}

export type DesktopClipboardImagePaste =
  | { status: "saved"; path: string; name: string; width: number; height: number }
  | { status: "notImage" | "empty" | "busy" };

/** 只读探测剪贴板是否有图片；文件剪贴板、空或占用返回 null。 */
export const desktopLayerClipboardImageInfo = () =>
  invoke<DesktopClipboardImageInfo | null>("desktop_layer_clipboard_image_info");

/** 把剪贴板图片保存为桌面上的新 PNG（不覆盖已有文件）。 */
export const desktopLayerClipboardPasteImage = () =>
  invoke<DesktopClipboardImagePaste>("desktop_layer_clipboard_paste_image");

export interface CabinMetrics {
  cpu_percent: number | null;
  memory_percent: number;
  memory_used_bytes: number;
  memory_total_bytes: number;
  disk_percent: number | null;
  disk_label: string | null;
  disk_used_bytes: number;
  disk_total_bytes: number;
}

export const desktopLayerMetrics = () => invoke<CabinMetrics>("desktop_layer_metrics");

export interface CabinAgendaTask {
  id: string;
  title: string;
  due_at: string;
  status: string;
  priority: number;
  category: string;
}

export interface CabinAgenda {
  month: string;
  tasks: CabinAgendaTask[];
}

export const desktopLayerAgenda = (month?: string) =>
  invoke<CabinAgenda>("desktop_layer_agenda", { month: month ?? null });

export const desktopLayerOpenInWorkbench = (
  target: WorkbenchNavTarget,
  requestId: number,
) =>
  invoke<{ request_id: number; created: boolean }>("desktop_layer_open_in_workbench", {
    target,
    requestId,
  });

// ── 专注会话（复用既有 focus_* 命令，不新建状态）────────────────

export const desktopLayerFocusSnapshot = focusSnapshot;
export const desktopLayerFocusStart = () => focusStart(null);
export const desktopLayerFocusFinish = focusFinish;

// ── 桌面便签（舱内速记面板，仅桌面舱窗口可读写）────────────────

export interface DesktopNoteSnapshot {
  text: string;
  /** RFC 3339；无保存记录时为空串。 */
  updated_at: string;
}

export const desktopLayerNoteGet = () =>
  invoke<DesktopNoteSnapshot>("desktop_layer_note_get");

export const desktopLayerNoteSet = (text: string) =>
  invoke<DesktopNoteSnapshot>("desktop_layer_note_set", { text });