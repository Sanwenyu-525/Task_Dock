//! 壳层应用数据：拉取 `desktop_shell_apps` 并订阅 `desktop-shell://apps-changed` 刷新。

import { useCallback, useEffect, useRef, useState } from "react";
import {
  onDesktopShellAppsChanged,
  type DesktopShellApps,
} from "../lib/bridge";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { observeShellPinOrders, readShellApps } from "./pinOrderState";

export interface ShellDataState {
  data: DesktopShellApps | null;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** 仅返回本次请求实际被接纳的快照；失败、过期或卸载返回 null。 */
  refreshSnapshot: () => Promise<DesktopShellApps | null>;
}

export function useShellData(): ShellDataState {
  const [data, setData] = useState<DesktopShellApps | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const active = useRef(false);
  const refreshEpoch = useRef(0);
  const refreshSnapshot = useCallback(async (): Promise<DesktopShellApps | null> => {
    if (!active.current) return null;
    const epoch = ++refreshEpoch.current;
    const isCurrent = () => active.current && epoch === refreshEpoch.current;
    try {
      const { data: next, id } = await readShellApps();
      if (isCurrent()) {
        observeShellPinOrders(next, id);
        setData(next);
        setError(null);
        return next;
      }
      return null;
    } catch (cause) {
      if (isCurrent()) setError(String(cause));
      return null;
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);
  const refresh = useCallback(async () => { await refreshSnapshot(); }, [refreshSnapshot]);

  useEffect(() => {
    active.current = true;
    let alive = true;
    let received = false;
    let unlisten: UnlistenFn | undefined;
    // 先建立监听，再读应用清单；广播和手动回读均使用同实例的请求序号。
    void onDesktopShellAppsChanged(() => {
      if (!alive) return;
      received = true;
      void refresh();
    }).then((fn) => {
      if (!alive) {
        fn();
        return;
      }
      unlisten = fn;
      if (!received) void refresh();
    }).catch(() => {
      // 监听不可用时仍可读取一次应用清单，不让首屏永久处于 loading。
      if (alive && !received) void refresh();
    });
    return () => {
      alive = false;
      active.current = false;
      refreshEpoch.current++;
      unlisten?.();
    };
  }, [refresh]);

  return { data, loading, error, refresh, refreshSnapshot };
}
