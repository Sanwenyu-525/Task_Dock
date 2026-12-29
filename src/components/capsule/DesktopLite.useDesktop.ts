//! 胶囊 · 桌面面板的视图状态：桌面壳层（任务栏）与桌面层的状态回读、启停、
//! 快捷动作。
//!
//! 真实性约束：
//! - 运行态一律来自后端 `desktop_shell_status` / `desktop_layer_status` 实时回读，
//!   设置期望值只作未加载前的占位，绝不把「期望开启」说成「正在运行」；
//! - 任务栏和桌面层开关直接调用原启停接口；
//! - 失败时保留后端回读到的 `last_error` 并在底栏 flash 真实原因，不伪造成功。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  desktopLayerSetEnabled,
  desktopLayerSetHidden,
  desktopLayerStatus,
  desktopShellRestoreNative,
  desktopShellSetEnabled,
  desktopShellStatus,
  onDesktopLayerHidden,
  onDesktopShellNativePreview,
  onSettingsChanged,
  type DesktopLayerStatus,
  type DesktopShellStatus,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { reportError } from "../../lib/errorReport";
import { persistSettingsActiveSection } from "../../lib/settingsCategories";
import { requestSettingsSectionReveal } from "../../lib/settingsSections";
import { useLocale } from "../../hooks/useLocale";
import { useSettingsStore } from "../../store/useSettingsStore";
import { openWorkbenchPageWithToast } from "./actions";

export interface DesktopPanel {
  shellStatus: DesktopShellStatus | null;
  layerStatus: DesktopLayerStatus | null;
  shellLoadError: string | null;
  layerLoadError: string | null;
  shellBusy: boolean;
  layerBusy: boolean;
  notice: string | null;
  refresh: () => void;
  requestToggleShell: (next: boolean) => void;
  requestToggleLayer: (next: boolean) => void;
  restoreNative: () => Promise<void>;
  toggleWinKey: (next: boolean) => Promise<void>;
  toggleLayerHidden: (next: boolean) => Promise<void>;
  openFull: () => void;
}

/** 底栏 flash 停留时长（毫秒）：与手机互传等胶囊面板保持同一节奏。 */
const NOTICE_MS = 3200;

export function useDesktopPanel(): DesktopPanel {
  const { t } = useLocale();
  const [shellStatus, setShellStatus] = useState<DesktopShellStatus | null>(null);
  const [layerStatus, setLayerStatus] = useState<DesktopLayerStatus | null>(null);
  const [shellLoadError, setShellLoadError] = useState<string | null>(null);
  const [layerLoadError, setLayerLoadError] = useState<string | null>(null);
  const [shellBusy, setShellBusy] = useState(false);
  const shellBusyRef = useRef(false);
  const [layerBusy, setLayerBusy] = useState(false);
  const layerBusyRef = useRef(false);
  const layerReadSequence = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const noticeTimerRef = useRef<number | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = null;
      }
    };
  }, []);

  const flash = useCallback((message: string) => {
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    setNotice(message);
    noticeTimerRef.current = window.setTimeout(() => {
      noticeTimerRef.current = null;
      if (mountedRef.current) setNotice(null);
    }, NOTICE_MS);
  }, []);

  const refreshShell = useCallback(async () => {
    try {
      const next = await desktopShellStatus();
      if (!mountedRef.current) return;
      setShellStatus(next);
      setShellLoadError(null);
    } catch (error) {
      reportError(error, { operation: "desktop_shell_status" });
      if (mountedRef.current) setShellLoadError(errorMessage(error));
    }
  }, []);

  const refreshLayer = useCallback(async (recovering = false) => {
    if (layerBusyRef.current && !recovering) return;
    const sequence = ++layerReadSequence.current;
    try {
      const next = await desktopLayerStatus();
      if (!mountedRef.current || sequence !== layerReadSequence.current) return;
      setLayerStatus(next);
      setLayerLoadError(null);
    } catch (error) {
      reportError(error, { operation: "desktop_layer_status" });
      if (mountedRef.current && sequence === layerReadSequence.current) {
        setLayerLoadError(errorMessage(error));
      }
    }
  }, []);

  const refresh = useCallback(() => {
    void refreshShell();
    void refreshLayer();
  }, [refreshShell, refreshLayer]);

  // 打开面板时各回读一次真实运行态（不订阅轮询）。
  useEffect(() => {
    void refreshShell();
    void refreshLayer();
  }, [refreshShell, refreshLayer]);

  // 其他入口（工作台设置页、Dock 切回原生任务栏、壳层设置变更）改动后同步回读。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onSettingsChanged((payload) => {
      if (
        payload.keys.some(
          (key) => key === "desktop_shell_enabled" || key === "desktop_shell_win_key",
        )
      ) {
        void refreshShell();
      }
      if (payload.keys.some((key) => key === "desktop_layer_enabled")) {
        void refreshLayer();
      }
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refreshShell, refreshLayer]);

  // 桌面层窗口隐身/恢复：只同步 hidden 字段，避免每次开关都额外打一次状态 IPC。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onDesktopLayerHidden((hidden) => {
      if (!mountedRef.current) return;
      setLayerStatus((prev) => (prev ? { ...prev, hidden } : prev));
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  // 壳层托盘临时预览原生任务栏时同步状态提示；不改变启停开关的真实值。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void onDesktopShellNativePreview(({ active }) => {
      if (!mountedRef.current) return;
      setShellStatus((prev) => (prev ? { ...prev, native_preview: active } : prev));
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch(() => {});
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  /** 启停后刷新设置快照；失败不回滚已生效的运行态，也不把错误抛给调用方。 */
  const reloadSettings = useCallback(async () => {
    try {
      await useSettingsStore.getState().load();
    } catch {
      // 设置快照刷新失败：运行态已经由 status 回读，下次写入或重开面板会再对齐。
    }
  }, []);

  const applyShellEnabled = useCallback(
    async (enabled: boolean) => {
      if (shellBusyRef.current) return;
      shellBusyRef.current = true;
      setShellBusy(true);
      try {
        const next = await desktopShellSetEnabled(enabled);
        if (mountedRef.current) setShellStatus(next);
        await reloadSettings();
      } catch (error) {
        reportError(error, {
          operation: enabled
            ? t("capsule.desktop.enableShell")
            : t("capsule.desktop.restoreNative"),
        });
        flash(t("capsule.desktop.actionFailed", { error: errorMessage(error) }));
        await refreshShell();
      } finally {
        shellBusyRef.current = false;
        if (mountedRef.current) setShellBusy(false);
      }
    },
    [flash, refreshShell, reloadSettings, t],
  );

  const applyLayerEnabled = useCallback(
    async (enabled: boolean) => {
      if (layerBusyRef.current) return;
      layerBusyRef.current = true;
      ++layerReadSequence.current;
      setLayerBusy(true);
      try {
        const next = await desktopLayerSetEnabled(enabled);
        if (mountedRef.current) {
          setLayerStatus(next);
          setLayerLoadError(null);
        }
        await reloadSettings();
      } catch (error) {
        reportError(error, {
          operation: t("capsule.desktop.layerTitle"),
        });
        flash(t("capsule.desktop.actionFailed", { error: errorMessage(error) }));
        await refreshLayer(true);
      } finally {
        layerBusyRef.current = false;
        if (mountedRef.current) setLayerBusy(false);
      }
    },
    [flash, refreshLayer, reloadSettings, t],
  );

  const requestToggleShell = useCallback(
    (next: boolean) => {
      if (shellBusy || shellBusyRef.current || !(shellStatus?.supported ?? true)) return;
      void applyShellEnabled(next);
    },
    [applyShellEnabled, shellBusy, shellStatus],
  );

  const requestToggleLayer = useCallback(
    (next: boolean) => {
      if (layerBusy || layerBusyRef.current || !(layerStatus?.supported ?? true)) return;
      void applyLayerEnabled(next);
    },
    [applyLayerEnabled, layerBusy, layerStatus],
  );

  const restoreNative = useCallback(async () => {
    if (shellBusyRef.current) return;
    shellBusyRef.current = true;
    setShellBusy(true);
    try {
      const next = await desktopShellRestoreNative();
      if (mountedRef.current) setShellStatus(next);
      await reloadSettings();
    } catch (error) {
      reportError(error, { operation: t("capsule.desktop.restoreNative") });
      flash(t("capsule.desktop.actionFailed", { error: errorMessage(error) }));
      await refreshShell();
    } finally {
      shellBusyRef.current = false;
      if (mountedRef.current) setShellBusy(false);
    }
  }, [flash, refreshShell, reloadSettings, t]);

  const toggleWinKey = useCallback(
    async (next: boolean) => {
      if (shellBusyRef.current) return;
      shellBusyRef.current = true;
      setShellBusy(true);
      try {
        await useSettingsStore.getState().update({ desktop_shell_win_key: next });
        await refreshShell();
      } catch (error) {
        reportError(error, { operation: t("capsule.desktop.winKey") });
        flash(t("capsule.desktop.actionFailed", { error: errorMessage(error) }));
      } finally {
        shellBusyRef.current = false;
        if (mountedRef.current) setShellBusy(false);
      }
    },
    [flash, refreshShell, t],
  );

  const toggleLayerHidden = useCallback(
    async (next: boolean) => {
      if (layerBusyRef.current) return;
      layerBusyRef.current = true;
      ++layerReadSequence.current;
      setLayerBusy(true);
      try {
        const nextStatus = await desktopLayerSetHidden(next);
        if (mountedRef.current) {
          setLayerStatus(nextStatus);
          setLayerLoadError(null);
        }
      } catch (error) {
        reportError(error, {
          operation: next ? t("capsule.desktop.hideLayer") : t("capsule.desktop.showLayer"),
        });
        flash(t("capsule.desktop.actionFailed", { error: errorMessage(error) }));
        await refreshLayer(true);
      } finally {
        layerBusyRef.current = false;
        if (mountedRef.current) setLayerBusy(false);
      }
    },
    [flash, refreshLayer, t],
  );

  const openFull = useCallback(() => {
    // 工作台设置页已挂载时由窗口内事件立即切到「窗口与快捷键」；未挂载时
    // 持久化活跃分区 + sessionStorage 意图兜底（与全局搜索打开设置分区同口径）。
    persistSettingsActiveSection("window-hotkeys");
    requestSettingsSectionReveal("window-hotkeys");
    void openWorkbenchPageWithToast("settings");
  }, []);

  return {
    shellStatus,
    layerStatus,
    shellLoadError,
    layerLoadError,
    shellBusy,
    layerBusy,
    notice,
    refresh,
    requestToggleShell,
    requestToggleLayer,
    restoreNative,
    toggleWinKey,
    toggleLayerHidden,
    openFull,
  };
}