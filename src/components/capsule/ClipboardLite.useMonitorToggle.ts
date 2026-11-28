//! 从 `ClipboardLite.tsx` 拆出：监听暂停 / 恢复意图与监听六态派生。
//!
//! 暂停意图走既有设置键（与完整页 / 设置页同一意图源）；写库成功后回读真实状态，
//! 不把「监听关闭 / 配置异常」误判为已暂停。hook 不直接操作监听线程。

import { useLifecycleStore } from "../../store/useLifecycleStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocale } from "../../hooks/useLocale";
import { monitorInfoOf } from "./ClipboardLite.compute";

export function useMonitorToggle(monitor: string, loadMonitor: () => Promise<void>) {
  const { t } = useLocale();
  const showToast = useUiStore((s) => s.showToast);
  // 暂停/恢复：意图从既有设置派生（与完整页同口径），运行状态由 store 的六态呈现
  const clipboardPaused = useSettingsStore((s) => s.settings?.clipboard_paused ?? false);
  const clipboardEnabled = useSettingsStore((s) => s.settings?.clipboard_enabled ?? true);
  const pausePending = useLifecycleStore((s) => s.pending.clipboard ?? false);

  /** 暂停/恢复监听：写既有设置键（同一意图源），写库成功后回读真实状态呈现。 */
  const togglePause = async () => {
    if (pausePending) return;
    const next = !clipboardPaused;
    const result = await useLifecycleStore.getState().setPaused("clipboard", next);
    if (result === "failed") {
      const reason = useLifecycleStore.getState().errors.clipboard;
      showToast(t("capsule.clipboard.pauseFailed", { reason: reason ?? t("common.unknown") }), {
        kind: "error",
      });
      return;
    }
    // 写库成功 ≠ 监听线程已收尾/重建：回读 clipboard_status 刷新六态；
    // 回读失败时 monitor 为 unknown，状态行提供「重查」，不伪装成功。
    await loadMonitor();
    if (result === "unconfirmed") {
      showToast(t("capsule.clipboard.pauseUnconfirmed"), { kind: "warning" });
    }
  };

  const monitorInfo = monitorInfoOf(monitor);
  const pauseUnavailable = !clipboardEnabled || monitor === "configError";

  return { clipboardPaused, pausePending, pauseUnavailable, monitorInfo, togglePause };
}
