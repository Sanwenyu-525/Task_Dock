//! 壳层应用数据：拉取 `desktop_shell_apps` 并订阅 `desktop-shell://apps-changed` 刷新。

import { useCallback, useEffect, useState } from "react";
import {
  desktopShellApps,
  onDesktopShellAppsChanged,
  type DesktopShellApps,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";

export interface ShellDataState {
  data: DesktopShellApps | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useShellData(): ShellDataState {
  const [data, setData] = useState<DesktopShellApps | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopShellApps();
      setData(next);
      setError(null);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    void refresh();
    void onDesktopShellAppsChanged(() => {
      void refresh();
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, [refresh]);

  return { data, loading, error, refresh };
}