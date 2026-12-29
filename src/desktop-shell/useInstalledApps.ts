//! 开始菜单全量已安装应用索引：异步拉取 `desktop_shell_installed_apps`；
//! 后端复用 app_discovery 的进程内扫描缓存，前端只在打开开始菜单时拉取一次。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { desktopShellInstalledApps, type DesktopShellApp } from "../lib/bridge";

export interface InstalledAppsState {
  apps: DesktopShellApp[];
  loading: boolean;
  error: string | null;
  refresh: () => Promise<void>;
}

export function useInstalledApps(): InstalledAppsState {
  const [apps, setApps] = useState<DesktopShellApp[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const active = useRef(false);
  const requestEpoch = useRef(0);

  const refresh = useCallback(async () => {
    if (!active.current) return;
    const epoch = ++requestEpoch.current;
    const isCurrent = () => active.current && requestEpoch.current === epoch;
    setLoading(true);
    try {
      const next = await desktopShellInstalledApps();
      if (!isCurrent()) return;
      if (!Array.isArray(next)) throw new Error("Invalid installed app index");
      setApps(next);
      setError(null);
    } catch (cause) {
      // 仅最新请求可报告错误；保留最后确认的应用清单，不用空数组冒充成功。
      if (isCurrent()) setError(String(cause) || "Installed app index read failed");
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      requestEpoch.current++;
    };
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { apps, loading, error, refresh };
}