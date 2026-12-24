//! 桌面舱窗口运行态：开合事件、场景同步与关闭入口。

import { useEffect, useState } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  desktopLayerCloseCabin,
  desktopLayerSetScene,
  desktopLayerStatus,
  onDesktopLayerCabin,
  onDesktopLayerHidden,
  onDesktopLayerScene,
  type DesktopLayerScene,
} from "../../lib/bridge/desktopLayer";
import type { CabinZone } from "./cabinModel";

/** 打开事件可携带的目标分区；与 `cabinModel` 分区枚举一致。 */
const ZONE_KEYS: CabinZone[] = ["dev", "docs", "apps", "inbox"];

function parseZone(value: string | null | undefined): CabinZone | null {
  return ZONE_KEYS.find((zone) => zone === value) ?? null;
}

export interface CabinRuntime {
  ready: boolean;
  open: boolean;
  scene: DesktopLayerScene;
  /** 每次「带聚焦搜索」打开时递增，供搜索框自动聚焦。 */
  focusSearchNonce: number;
  /** 打开事件携带的目标分区；模块 A 消费以定位初始分区。 */
  openZone: CabinZone | null;
  /** 每次带 `panel: "note"` 打开时递增，供便签面板展开。 */
  noteNonce: number;
  /** 每次带 `panel: "shelf"` 打开时递增，供暂存托盘展开。 */
  shelfNonce: number;
  changeScene: (scene: DesktopLayerScene) => Promise<boolean>;
  close: () => Promise<void>;
}

export function useCabinRuntime(): CabinRuntime {
  const [ready, setReady] = useState(false);
  const [open, setOpen] = useState(false);
  const [scene, setScene] = useState<DesktopLayerScene>("daily");
  const [focusSearchNonce, setFocusSearchNonce] = useState(0);
  const [openZone, setOpenZone] = useState<CabinZone | null>(null);
  const [noteNonce, setNoteNonce] = useState(0);
  const [shelfNonce, setShelfNonce] = useState(0);

  useEffect(() => {
    let alive = true;
    const unlisteners: UnlistenFn[] = [];
    const track = (promise: Promise<UnlistenFn>) => {
      void promise.then(
        (off) => {
          if (alive) unlisteners.push(off);
          else off();
        },
        () => {},
      );
    };
    desktopLayerStatus().then(
      (status) => {
        if (!alive) return;
        setReady(true);
        setOpen(status.cabin_open);
        setScene(status.scene);
      },
      () => {
        if (alive) setReady(true);
      },
    );
    track(onDesktopLayerScene((next) => setScene(next)));
    track(
      onDesktopLayerCabin((event) => {
        setOpen(event.open);
        if (event.open && event.focusSearch) setFocusSearchNonce((value) => value + 1);
        if (event.open && event.panel === "note") setNoteNonce((value) => value + 1);
        if (event.open && event.panel === "shelf") setShelfNonce((value) => value + 1);
        setOpenZone(event.open ? parseZone(event.zone) : null);
      }),
    );
    track(
      onDesktopLayerHidden((hidden) => {
        if (hidden) setOpen(false);
      }),
    );
    return () => {
      alive = false;
      unlisteners.forEach((off) => off());
    };
  }, []);

  async function changeScene(next: DesktopLayerScene): Promise<boolean> {
    try {
      const status = await desktopLayerSetScene(next);
      setScene(status.scene);
      return true;
    } catch {
      return false;
    }
  }

  async function close(): Promise<void> {
    try {
      await desktopLayerCloseCabin();
    } catch {
      // 窗口可能已被失焦收起；本地状态跟着收起即可，不把已关闭当错误提示。
    }
    setOpen(false);
  }

  return { ready, open, scene, focusSearchNonce, openZone, noteNonce, shelfNonce, changeScene, close };
}