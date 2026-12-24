//! 桌面壳层外观设置（玻璃 / 圆角 / 波浪）桥接：读写与广播事件。
//! 从 desktopShell.ts 拆出，desktopShell.ts 以 export * 保持导出路径不变。

import { invokeCommand as invoke } from "../errors";
import { listen } from "@tauri-apps/api/event";
import type { UnlistenFn } from "@tauri-apps/api/event";

/** 与 Rust `desktop_shell::appearance::ShellAppearance` 对齐。 */
export interface ShellAppearance {
  version: number;
  clarity: number;
  blur: number;
  radius: number;
  wave_enabled: boolean;
  wave_gain: number;
  dock_position: "center" | "left" | "right";
}

export const desktopShellAppearanceGet = () =>
  invoke<ShellAppearance>("desktop_shell_appearance_get");

export const desktopShellSetAppearance = (appearance: ShellAppearance) =>
  invoke<ShellAppearance>("desktop_shell_set_appearance", { appearance });

/** 外观设置变更（玻璃 / 圆角 / 波浪）：广播给所有壳层窗口与设置页实时同步。 */
export const onDesktopShellAppearance = (
  cb: (payload: ShellAppearance) => void,
): Promise<UnlistenFn> =>
  listen<ShellAppearance>("desktop-shell://appearance", (event) => {
    cb(event.payload ?? ({} as ShellAppearance));
  });