//! 当前打开的面板：订阅 `desktop-shell://panel` 并在挂载时对齐状态快照。

import { useEffect, useState } from "react";
import {
  desktopShellStatus,
  onDesktopShellPanel,
  type DesktopShellPanelName,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { newerPanelTransition, panelTransitionSeq } from "./panelSession";

export function useActivePanel(): DesktopShellPanelName | null {
  const [panel, setPanel] = useState<DesktopShellPanelName | null>(null);
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    let eventSeen = false;
    let lastTransition: string | null = null;
    const syncInitial = () => {
      if (!alive || eventSeen) return;
      void desktopShellStatus()
        .then((status) => {
          const seq = panelTransitionSeq(status.panel_transition_seq);
          if (!alive || (eventSeen && seq === null) || !newerPanelTransition(lastTransition, seq)) return;
          lastTransition = seq;
          setPanel((status.active_panel as DesktopShellPanelName | null) ?? null);
        })
        .catch(() => {});
    };
    // 先安装监听再读取快照；迟到的初始快照不能覆盖更近的真实面板开合事件。
    void onDesktopShellPanel((payload) => {
      if (!alive) return;
      const seq = panelTransitionSeq(payload.transitionSeq);
      if (!newerPanelTransition(lastTransition, seq)) return;
      lastTransition = seq;
      eventSeen = true;
      setPanel(payload.open ? payload.panel : null);
    }).then((fn) => {
      if (alive) {
        unlisten = fn;
        syncInitial();
      } else fn();
    }).catch(syncInitial);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
  return panel;
}