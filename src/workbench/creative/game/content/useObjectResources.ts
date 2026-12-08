import { useCallback, useEffect, useState } from "react";
import type { WorkspaceItem } from "../../../../lib/bridge";
import { errorMessage } from "../../../../lib/errors";
import { gameAssetList, workspaceItemList } from "../ipc";
import type { GameAsset } from "../types";

/** 首次进入需要事项和资源的视图后才读取；缓存归属于按对象挂载的工作台。 */
export function useObjectResources(projectId: string, enabled: boolean) {
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [assets, setAssets] = useState<GameAsset[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState<string | null>(null);
  const [token, setToken] = useState(0);
  const refresh = useCallback(() => setToken((n) => n + 1), []);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    Promise.all([workspaceItemList(projectId), gameAssetList(projectId)])
      .then(([itemRes, assetRes]) => {
        if (!cancelled) {
          setItems(itemRes.items);
          setAssets(assetRes.assets);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (!cancelled) setError(errorMessage(cause));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, enabled, token]);
  return {
    items,
    assets,
    loading: enabled && (loading || (!loaded && !error)),
    error,
    refresh,
  };
}

export type ObjectResources = ReturnType<typeof useObjectResources>;
