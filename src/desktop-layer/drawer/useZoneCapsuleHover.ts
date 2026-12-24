//! 分区/暂存胶囊悬停 170ms 出快速抽屉的交互状态机（纯前端，不依赖 Tauri，可单测）。
//!
//! 规则：进入胶囊后等待 `delayMs` 才请求后端显示抽屉；在等待期间离开立即取消；
//! 从一个胶囊直接滑到另一个胶囊时先收起旧抽屉再重新计时；禁用（隐身 / 舱打开 / 专注 /
//! 接管图标）时清理计时器并收起；离开胶囊、点击胶囊或卸载时收起。

import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEventHandler } from "react";
import { DRAWER_HOVER_DELAY_MS, type DrawerZone } from "./drawerModel";

interface HoverOptions {
  enabled: boolean;
  delayMs?: number;
  onShow: (zone: DrawerZone) => void;
  onHide: () => void;
}

export interface ZoneCapsuleHover {
  /** 正在等待 170ms 计时的胶囊（用于胶囊底部进度细线）；未计时或已弹出时为 null。 */
  armingZone: DrawerZone | null;
  enter: (zone: DrawerZone) => void;
  leave: (zone?: DrawerZone) => void;
  cancel: () => void;
  handlers: (zone: DrawerZone) => {
    onPointerEnter: PointerEventHandler<HTMLElement>;
    onPointerLeave: PointerEventHandler<HTMLElement>;
    onPointerCancel: PointerEventHandler<HTMLElement>;
  };
}

export function useZoneCapsuleHover({
  enabled,
  delayMs = DRAWER_HOVER_DELAY_MS,
  onShow,
  onHide,
}: HoverOptions): ZoneCapsuleHover {
  const enabledRef = useRef(enabled);
  const delayRef = useRef(delayMs);
  const onShowRef = useRef(onShow);
  const onHideRef = useRef(onHide);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownRef = useRef<DrawerZone | null>(null);
  const [armingZone, setArmingZone] = useState<DrawerZone | null>(null);

  enabledRef.current = enabled;
  delayRef.current = delayMs;
  onShowRef.current = onShow;
  onHideRef.current = onHide;

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const hideShown = useCallback(() => {
    if (shownRef.current === null) return;
    shownRef.current = null;
    onHideRef.current();
  }, []);

  const enter = useCallback(
    (zone: DrawerZone) => {
      if (!enabledRef.current) return;
      if (shownRef.current === zone) return;
      clearTimer();
      if (shownRef.current !== null) hideShown();
      setArmingZone(zone);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setArmingZone(null);
        if (!enabledRef.current) return;
        shownRef.current = zone;
        onShowRef.current(zone);
      }, Math.max(0, delayRef.current));
    },
    [clearTimer, hideShown],
  );

  const leave = useCallback(
    (zone?: DrawerZone) => {
      clearTimer();
      setArmingZone(null);
      if (shownRef.current === null) return;
      if (zone !== undefined && shownRef.current !== zone) return;
      hideShown();
    },
    [clearTimer, hideShown],
  );

  const cancel = useCallback(() => {
    clearTimer();
    setArmingZone(null);
    hideShown();
  }, [clearTimer, hideShown]);

  useEffect(() => {
    if (enabled) return;
    cancel();
  }, [enabled, cancel]);

  useEffect(() => {
    return () => {
      clearTimer();
      if (shownRef.current !== null) {
        shownRef.current = null;
        onHideRef.current();
      }
    };
  }, [clearTimer]);

  const handlers = useCallback(
    (zone: DrawerZone) => ({
      onPointerEnter: () => enter(zone),
      onPointerLeave: () => leave(zone),
      onPointerCancel: () => leave(zone),
    }),
    [enter, leave],
  );

  return { armingZone, enter, leave, cancel, handlers };
}