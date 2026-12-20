//! 开始菜单全量已安装应用索引：异步拉取 `desktop_shell_installed_apps`；
//! 后端复用 app_discovery 的进程内扫描缓存，前端只在打开开始菜单时拉取一次。

import { useCallback, useEffect, useState } from "react";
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

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await desktopShellInstalledApps();
      setApps(next);
      setError(null);
    } catch (cause) {
      // 索引失败不阻塞已固定 / 最近使用 / 应用库目标；在「全部应用」视图如实提示。
      setError(String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return { apps, loading, error, refresh };
}