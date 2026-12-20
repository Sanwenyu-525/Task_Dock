//! 当前打开的面板：订阅 `desktop-shell://panel` 并在挂载时对齐状态快照。

import { useEffect, useState } from "react";
import {
  desktopShellStatus,
  onDesktopShellPanel,
  type DesktopShellPanelName,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";

export function useActivePanel(): DesktopShellPanelName | null {
  const [panel, setPanel] = useState<DesktopShellPanelName | null>(null);
  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void desktopShellStatus()
      .then((status) => {
        if (alive) setPanel((status.active_panel as DesktopShellPanelName | null) ?? null);
      })
      .catch(() => {});
    void onDesktopShellPanel((payload) => {
      setPanel(payload.open ? payload.panel : null);
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
  return panel;
}