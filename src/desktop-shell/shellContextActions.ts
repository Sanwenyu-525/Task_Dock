//! 任务栏 / 托盘右键菜单动作执行：只调用真实系统动作、浮层面板与快速设置意图。

import {
  desktopShellOpenPanel,
  desktopShellRestoreNative,
  desktopShellSetAutoHide,
  desktopShellSetNativePreview,
  desktopShellSystemAction,
} from "../lib/bridge";
import { reportError } from "../lib/errorReport";
import { setQuickPanelIntent } from "./quickPanelIntent";
import type { ShellContextCommand } from "./shellContextModel";

export interface ShellContextRuntime {
  /** 系统资源菜单「刷新占用」：由壳层窗口传入现有轮询 refresh，不新建通道。 */
  refreshMetrics?: () => Promise<unknown>;
}

export async function runShellContextCommand(
  command: ShellContextCommand,
  runtime: ShellContextRuntime = {},
): Promise<void> {
  switch (command.type) {
    case "system":
      await desktopShellSystemAction(command.action);
      return;
    case "panel":
      await desktopShellOpenPanel(command.panel);
      return;
    case "quick":
      if (command.intent) setQuickPanelIntent(command.intent);
      await desktopShellOpenPanel("quick");
      return;
    case "refresh_metrics":
      await runtime.refreshMetrics?.();
      return;
    case "native_preview":
      await desktopShellSetNativePreview(command.preview);
      return;
    case "restore_native":
      await desktopShellRestoreNative();
      return;
    case "autohide":
      try {
        await desktopShellSetAutoHide(!command.enabled);
      } catch (error) {
        reportError(error, { operation: "desktop_shell_set_auto_hide" });
      }
      return;
  }
}