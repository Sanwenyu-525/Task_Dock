//! 桌面层（Desktop Layer）IPC 封装：设置页、桌面层窗口与桌面舱窗口共用。
//!
//! 业务调用统一经 `../errors` 的 invokeCommand；事件走 `@tauri-apps/api/event`。

import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { WorkbenchNavTarget } from "../contracts/models";
import type { FocusSnapshot } from "../../store/useFocusStore";
import { invokeCommand as invoke } from "../errors";

export type DesktopLayerScene = "daily" | "coding" | "writing" | "focus";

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
  /** 运行态：原生桌面图标视图是否已由桌面层接管。 */
  take_over_icons: boolean;
  /** 最近一次接管/恢复桌面图标的错误（成功时为 null）。 */
  icons_last_error: string | null;
  last_error: string | null;
}

export const desktopLayerStatus = () => invoke<DesktopLayerStatus>("desktop_layer_status");

export const desktopLayerSetEnabled = (enabled: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_enabled", { enabled });

export const desktopLayerSetHidden = (hidden: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_hidden", { hidden });

export const desktopLayerSetTakeOverIcons = (enabled: boolean) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_take_over_icons", { enabled });

export const desktopLayerSetScene = (scene: DesktopLayerScene) =>
  invoke<DesktopLayerStatus>("desktop_layer_set_scene", { scene });

export const desktopLayerOpenCabin = (focusSearch = false) =>
  invoke<DesktopLayerStatus>("desktop_layer_open_cabin", { focusSearch });

export const desktopLayerCloseCabin = () =>
  invoke<DesktopLayerStatus>("desktop_layer_close_cabin");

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
  open: boolean;
  reason?: string;
  focusSearch: boolean;
}

export const onDesktopLayerCabin = (
  cb: (event: DesktopLayerCabinEvent) => void,
): Promise<UnlistenFn> =>
  listen<{ open?: boolean; reason?: string; focus_search?: boolean }>(
    "desktop-layer://cabin",
    (event) => {
      cb({
        open: Boolean(event.payload?.open),
        reason: event.payload?.reason,
        focusSearch: Boolean(event.payload?.focus_search),
      });
    },
  );

// ── 桌面舱数据（全部读现有模块）────────────────────────────────

export interface DesktopFileItem {
  id: string;
  name: string;
  path: string;
  is_dir: boolean;
  ext: string;
  size: number;
  modified_ms: number;
  zone: "dev" | "docs" | "apps" | "inbox";
}

export interface DesktopFiles {
  items: DesktopFileItem[];
  user_desktop: string | null;
  public_desktop: string | null;
}

export const desktopLayerDesktopFiles = () =>
  invoke<DesktopFiles>("desktop_layer_desktop_files");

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

export const desktopLayerFocusSnapshot = () =>
  invoke<FocusSnapshot>("focus_snapshot");

export const desktopLayerFocusStart = () =>
  invoke<FocusSnapshot>("focus_start", { taskId: null });

export const desktopLayerFocusFinish = () =>
  invoke<FocusSnapshot>("focus_finish");