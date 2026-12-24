//! 左侧分区胶囊与暂存胶囊的真实计数数据源。
//!
//! 仅在桌面层可见且桌面前台时读取；不在前台 / 隐身时不请求、不启定时器。
//! 舱开合、隐身或可见性变化后按事件刷新一次（复用 `useDesktopLayer` 的事件流），
//! 本身不做轮询。

import { useCallback, useEffect, useState } from "react";
import { shelfList } from "../lib/bridge/shelf";
import { desktopLayerDesktopFiles } from "../lib/bridge/desktopLayer";
import { zoneCounts, type LayerZone } from "./layerModel";

export interface LayerRailData {
  /** 各分区真实文件数。 */
  counts: Record<LayerZone, number>;
  /** 暂存架真实总数。 */
  shelfTotal: number;
  /** 手动触发一次重读（舱开合 / 隐身变化后的事件刷新走依赖项，不走这里）。 */
  reload: () => void;
}

const ZERO_COUNTS: Record<LayerZone, number> = { dev: 0, docs: 0, apps: 0, inbox: 0 };

/**
 * @param active 是否可见且在前台；false 时完全不发请求。
 * @param refreshSignal 舱开合 / 隐身 / 可见性变化的信号，变化后重读一次。
 */
export function useLayerRail(active: boolean, refreshSignal: string): LayerRailData {
  const [counts, setCounts] = useState<Record<LayerZone, number>>(ZERO_COUNTS);
  const [shelfTotal, setShelfTotal] = useState(0);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void desktopLayerDesktopFiles()
      .then((next) => {
        if (alive) setCounts(zoneCounts(next.items));
      })
      .catch(() => {});
    void shelfList({ limit: 100 })
      .then((next) => {
        if (alive) setShelfTotal(next.total);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, nonce, refreshSignal]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);

  return { counts, shelfTotal, reload };
}
