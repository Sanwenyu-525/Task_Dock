//! 接管原生桌面图标后，桌面层页面的只读桌面文件数据源。
//! 仅接管生效时读取；离开桌面前台后不轮询，回到桌面或手动刷新时重读。

import { useCallback, useEffect, useState } from "react";
import { desktopLayerDesktopFiles, type DesktopFiles } from "../lib/bridge/desktopLayer";
import { errorMessage } from "../lib/errors";

export interface DesktopLayerIconsData {
  files: DesktopFiles | null;
  loading: boolean;
  error: string | null;
  reload: () => void;
}

export function useDesktopLayerIcons(active: boolean): DesktopLayerIconsData {
  const [files, setFiles] = useState<DesktopFiles | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    setLoading(true);
    setError(null);
    void desktopLayerDesktopFiles().then(
      (next) => {
        if (!alive) return;
        setFiles(next);
        setLoading(false);
      },
      (cause) => {
        if (!alive) return;
        setError(errorMessage(cause));
        setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
  }, [active, nonce]);

  return { files, loading, error, reload };
}