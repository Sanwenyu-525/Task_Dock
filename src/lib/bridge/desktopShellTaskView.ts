//! 桌面壳层任务视图桥接：打开 / 收起、窗口列表、激活与关闭窗口。
//! 从 desktopShell.ts 拆出，desktopShell.ts 以 export * 保持导出路径不变。

import { invokeCommand as invoke } from "../errors";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

/** 与 Rust `desktop_shell::taskview::TaskViewWindow` 对齐：任务视图里的一个真实顶层窗口。 */
export interface DesktopShellTaskViewWindow {
  hwnd: number;
  title: string;
  app_name: string;
  exe_path: string | null;
  is_foreground: boolean;
  is_minimized: boolean;
  thumbnail_data_url: string | null;
}

export const desktopShellOpenTaskView = () =>
  invoke<void>("desktop_shell_open_taskview");

export const desktopShellCloseTaskView = () =>
  invoke<void>("desktop_shell_close_taskview");

/** 复用的原生任务视图窗口每次成功打开都会收到通知；首次加载另由组件兜底。 */
export const onDesktopShellTaskviewOpened = (cb: () => void): Promise<UnlistenFn> =>
  listen("desktop-shell://taskview-opened", () => cb());

export const desktopShellTaskviewWindows = () =>
  invoke<DesktopShellTaskViewWindow[]>("desktop_shell_taskview_windows");

export const desktopShellTaskviewActivate = (hwnd: number) =>
  invoke<void>("desktop_shell_taskview_activate", { hwnd });

export const desktopShellTaskviewCloseWindow = (hwnd: number) =>
  invoke<void>("desktop_shell_taskview_close_window", { hwnd });

/** 虚拟桌面动作：仅转发 Windows 系统快捷键（不枚举/伪造桌面数量）。 */
export type DesktopShellVirtualDesktopAction = "prev" | "next" | "new" | "close_current";

export const desktopShellTaskviewDesktopAction = (action: DesktopShellVirtualDesktopAction) =>
  invoke<void>("desktop_shell_taskview_desktop_action", { action });

/** 把任务视图中的指定窗口移动到下一个虚拟桌面（循环）。 */
export const desktopShellTaskviewMoveWindowToNextDesktop = (hwnd: number) =>
  invoke<void>("desktop_shell_taskview_move_window_to_next_desktop", { hwnd });