//! 左侧分区胶囊与暂存胶囊的真实计数数据源。
//!
//! 仅在桌面层可见且桌面前台时读取；不在前台 / 隐身时不请求、不启定时器。
//! 舱开合、隐身或可见性变化后按事件刷新一次（复用 `useDesktopLayer` 的事件流），
//! 本身不做轮询。

import { useCallback, useEffect, useState } from "react";
import { shelfList } from "../lib/bridge/shelf";
import { useDesktopFilesSnapshot } from "./useDesktopFilesSnapshot";
import { partitionCatalog } from "./partitionCatalog";
import type { DesktopPartitionId } from "../lib/bridge/desktopLayer";

export interface LayerRailData {
  /** 各分区真实文件数。 */
  counts: Partial<Record<DesktopPartitionId, number>>;
  catalog: ReturnType<typeof partitionCatalog>;
  /** 暂存架真实总数。 */
  shelfTotal: number;
  /** 手动触发一次重读（舱开合 / 隐身变化后的事件刷新走依赖项，不走这里）。 */
  reload: () => void;
}



/**
 * @param active 是否可见且在前台；false 时完全不发请求。
 * @param refreshSignal 舱开合 / 隐身 / 可见性变化的信号，变化后重读一次。
 */
export function useLayerRail(active: boolean, refreshSignal: string): LayerRailData {
  const desktop = useDesktopFilesSnapshot(active, refreshSignal);
  const catalog = partitionCatalog(desktop.files);
  const counts: Partial<Record<DesktopPartitionId, number>> = {};
  for (const entry of catalog.entries) counts[entry.key] = 0;
  for (const item of desktop.files?.items ?? []) if (counts[item.zone] !== undefined) counts[item.zone]! += 1;
  const [shelfTotal, setShelfTotal] = useState(0);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void shelfList({ limit: 100 })
      .then((next) => {
        if (alive) setShelfTotal(next.total);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, nonce, refreshSignal]);

  const reload = useCallback(() => { desktop.reload(); setNonce((value) => value + 1); }, [desktop.reload]);

  return { counts, catalog, shelfTotal, reload };
}
