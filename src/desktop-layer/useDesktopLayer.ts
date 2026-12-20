//! 桌面层运行态：状态、可见性、隐身、场景与开舱的唯一数据源。
//! 全部由后端事件驱动，不做轮询。

import { useEffect, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  desktopLayerStatus,
  onDesktopLayerCabin,
  onDesktopLayerHidden,
  onDesktopLayerScene,
  onDesktopLayerSettingsChanged,
  onDesktopLayerVisibility,
  type DesktopLayerScene,
  type DesktopLayerStatus,
} from "../lib/bridge/desktopLayer";
import { workAreaInsets, type Insets } from "./layerModel";

export interface DesktopLayerView {
  /** 是否已读到后端状态；之前按「桌面前台、未隐身、日常场景」显示。 */
  ready: boolean;
  desktopForeground: boolean;
  hidden: boolean;
  insets: Insets;
  scene: DesktopLayerScene;
  cabinOpen: boolean;
  takeOverIcons: boolean;
  iconsLastError: string | null;
}

const INITIAL: DesktopLayerView = {
  ready: false,
  desktopForeground: true,
  hidden: false,
  insets: { right: 0, bottom: 0, top: 0 },
  scene: "daily",
  cabinOpen: false,
  takeOverIcons: false,
  iconsLastError: null,
};

function readInsets(status: DesktopLayerStatus): Insets {
  return workAreaInsets(status.work_area, {
    width: window.innerWidth,
    height: window.innerHeight,
    dpr: window.devicePixelRatio || 1,
  });
}

export function useDesktopLayer(): DesktopLayerView {
  const [view, setView] = useState<DesktopLayerView>(INITIAL);

  useEffect(() => {
    let alive = true;
    const unlisteners: UnlistenFn[] = [];

    const apply = (status: DesktopLayerStatus) => {
      if (!alive) return;
      setView({
        ready: true,
        desktopForeground: status.desktop_foreground,
        hidden: status.hidden,
        insets: readInsets(status),
        scene: status.scene,
        cabinOpen: status.cabin_open,
        takeOverIcons: Boolean(status.take_over_icons),
        iconsLastError: status.icons_last_error ?? null,
      });
    };
    // 状态读不到也不能白屏：按初始值显示，只是拿不到工作区留白。
    desktopLayerStatus().then(apply, () => {
      if (alive) setView((prev) => ({ ...prev, ready: true }));
    });

    const track = (promise: Promise<UnlistenFn>) => {
      void promise.then(
        (fn) => {
          if (alive) unlisteners.push(fn);
          else fn();
        },
        () => {},
      );
    };
    track(
      onDesktopLayerVisibility(() => {
        // 回到桌面时顺带重读工作区：任务栏自动隐藏、桌面壳启停都会改它。
        void desktopLayerStatus().then(apply, () => {});
      }),
    );
    track(
      onDesktopLayerHidden((hidden) => {
        if (!alive) return;
        setView((prev) => ({ ...prev, hidden, cabinOpen: hidden ? false : prev.cabinOpen }));
      }),
    );
    track(
      onDesktopLayerScene((scene) => {
        if (!alive) return;
        setView((prev) => ({ ...prev, scene }));
      }),
    );
    track(
      onDesktopLayerCabin((event) => {
        if (!alive) return;
        setView((prev) => ({ ...prev, cabinOpen: event.open }));
      }),
    );
    track(
      onDesktopLayerSettingsChanged(() => {
        void desktopLayerStatus().then(apply, () => {});
      }),
    );

    const onResize = () => void desktopLayerStatus().then(apply, () => {});
    window.addEventListener("resize", onResize);

    return () => {
      alive = false;
      unlisteners.forEach((fn) => fn());
      window.removeEventListener("resize", onResize);
    };
  }, []);

  return view;
}