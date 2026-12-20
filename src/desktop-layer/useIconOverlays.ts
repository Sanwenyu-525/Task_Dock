//! 桌面图标 Shell 叠标缓存与批量获取：
//! 仅桌面层图标视图使用；按 `路径|modified_ms` 缓存，刷新代次变化时强制重取。
//! 接口失败或无叠标时静默返回空，不影响文件列表与图标展示。

import { useEffect, useRef, useState } from "react";
import { desktopLayerShellBadges, type DesktopFiles } from "../lib/bridge/desktopLayer";
import { overrideKey } from "./iconSurfaceModel";

const cache = new Map<string, string | null>();

/** 测试与显式清理用：清空叠标缓存。 */
export function clearIconOverlayCache() {
  cache.clear();
}

function cacheKey(path: string, modifiedMs: number): string {
  return `${overrideKey(path)}|${modifiedMs}`;
}

function collectOverlays(files: DesktopFiles | null): Record<string, string> {
  const result: Record<string, string> = {};
  for (const item of files?.items ?? []) {
    const value = cache.get(cacheKey(item.path, item.modified_ms));
    if (value) result[overrideKey(item.path)] = value;
  }
  return result;
}

export function useIconOverlays(
  files: DesktopFiles | null,
  refreshKey: number,
): Record<string, string> {
  const [overlays, setOverlays] = useState<Record<string, string>>(() => collectOverlays(files));
  const lastRefreshKey = useRef(refreshKey);
  const items = files?.items ?? [];
  const signature = items.map((item) => `${item.path}|${item.modified_ms}`).join("\n");

  useEffect(() => {
    if (!files || items.length === 0) {
      setOverlays({});
      return;
    }
    let alive = true;
    const currentItems = files.items ?? [];
    const force = lastRefreshKey.current !== refreshKey;
    lastRefreshKey.current = refreshKey;
    const missing = currentItems.filter(
      (item) => force || !cache.has(cacheKey(item.path, item.modified_ms)),
    );
    if (missing.length === 0) {
      setOverlays(collectOverlays(files));
      return;
    }
    const paths = [...new Set(missing.map((item) => item.path))];
    void desktopLayerShellBadges(paths, force)
      .then((map) => {
        const normalized = new Map<string, string>();
        for (const [key, value] of Object.entries(map ?? {})) {
          if (typeof value === "string" && value.length > 0) {
            normalized.set(key, value);
          }
        }
        for (const item of currentItems) {
          const key = overrideKey(item.path);
          cache.set(cacheKey(item.path, item.modified_ms), normalized.get(key) ?? null);
        }
        if (alive) setOverlays(collectOverlays(files));
      })
      .catch(() => {
        if (alive) setOverlays(collectOverlays(files));
      });
    return () => {
      alive = false;
    };
  }, [files, refreshKey, signature]);

  return overlays;
}