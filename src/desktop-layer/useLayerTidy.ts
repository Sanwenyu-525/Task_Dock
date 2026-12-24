//! 桌面层默认态「一键整理」：点击顶部整理钮先读取桌面文件计算预览，确认后只写分区归类
//! override（不移动磁盘文件），并给出 10 秒内可撤销的 Toast；失败如实提示。
//!
//! 逻辑全部复用 `iconSurfaceModel` 的纯函数与既有 `desktop_layer_*` 命令，
//! 隐身 / 开舱 / 专注场景 / 离开桌面时清空确认面板与 Toast。

import { useCallback, useEffect, useRef, useState } from "react";
import type { MessageKey, MessageParams } from "../i18n";
import { desktopLayerDesktopFiles, desktopLayerZoneOverridesReplace } from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";
import { applyTidyPreview, buildTidyPreview, type TidyPreviewState } from "./iconSurfaceModel";

const TIDY_UNDO_MS = 10_000;

export interface LayerTidyToast {
  text: string;
  actionLabel?: string;
  onAction?: () => void;
}

interface PendingTidy {
  preview: TidyPreviewState;
  previous: Record<string, string>;
}

export interface LayerTidyController {
  /** 待确认的整理预览；非 null 时显示确认面板。 */
  pending: TidyPreviewState | null;
  busy: boolean;
  toast: LayerTidyToast | null;
  /** 读取当前桌面文件并打开确认面板；没有待整理项时只提示。 */
  request: () => Promise<void>;
  cancel: () => void;
  confirm: () => Promise<void>;
  dismissToast: () => void;
}

interface Options {
  enabled: boolean;
  /** 归类写入 / 撤销成功后回读左侧分区计数。 */
  onFilesChanged: () => void;
  t: (key: MessageKey, params?: MessageParams) => string;
}

export function useLayerTidy({ enabled, onFilesChanged, t }: Options): LayerTidyController {
  const [pending, setPending] = useState<PendingTidy | null>(null);
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<LayerTidyToast | null>(null);
  const timerRef = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const clearTimer = () => {
    if (timerRef.current != null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  };

  const showToast = useCallback((next: LayerTidyToast) => {
    clearTimer();
    setToast(next);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setToast(null);
    }, TIDY_UNDO_MS);
  }, []);

  const dismissToast = useCallback(() => {
    clearTimer();
    setToast(null);
  }, []);

  // 离开可见态（隐身 / 开舱 / 专注场景 / 离开桌面）时收起确认面板与 Toast，避免恢复后残留。
  useEffect(() => {
    if (enabled) return;
    setPending(null);
    clearTimer();
    setToast(null);
  }, [enabled]);

  useEffect(() => () => clearTimer(), []);

  async function restoreOverrides(previous: Record<string, string>) {
    try {
      await desktopLayerZoneOverridesReplace(previous);
      onFilesChanged();
      showToast({ text: t("desktopLayer.search.tidyUndone") });
    } catch (cause) {
      showToast({ text: t("desktopLayer.search.tidyFailed", { reason: errorMessage(cause) }) });
    }
  }

  async function request() {
    if (busy) return;
    setBusy(true);
    try {
      const files = await desktopLayerDesktopFiles();
      if (!enabledRef.current) return;
      const preview = buildTidyPreview(files);
      if (!preview || preview.entries.length === 0) {
        showToast({ text: t("desktopLayer.search.tidyEmpty") });
        return;
      }
      setPending({ preview, previous: files.zone_overrides ?? {} });
    } catch (cause) {
      showToast({ text: t("desktopLayer.search.tidyFailed", { reason: errorMessage(cause) }) });
    } finally {
      setBusy(false);
    }
  }

  const cancel = useCallback(() => setPending(null), []);

  async function confirm() {
    if (!pending || busy) return;
    setBusy(true);
    try {
      const { preview, previous } = pending;
      const next = applyTidyPreview(previous, preview);
      await desktopLayerZoneOverridesReplace(next);
      onFilesChanged();
      setPending(null);
      showToast({
        text: t("desktopLayer.search.tidyApplied", { count: preview.entries.length }),
        actionLabel: t("desktopLayer.search.tidyUndo"),
        onAction: () => {
          void restoreOverrides(previous);
        },
      });
    } catch (cause) {
      showToast({ text: t("desktopLayer.search.tidyFailed", { reason: errorMessage(cause) }) });
    } finally {
      setBusy(false);
    }
  }

  return {
    pending: pending?.preview ?? null,
    busy,
    toast,
    request,
    cancel,
    confirm,
    dismissToast,
  };
}
