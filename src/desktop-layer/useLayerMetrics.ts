//! 状态面板的系统状态采样：CPU / 内存 / 系统盘占用。
//!
//! 只在面板展开且桌面前台时按 2.5 秒间隔采样；面板收起、离开桌面或隐身即停。
//! 复用 `desktop_layer_metrics`，不新增采样逻辑。

import { useEffect, useState } from "react";
import {
  desktopLayerMetrics,
  type CabinMetrics,
} from "../lib/bridge/desktopLayer";

const METRICS_INTERVAL_MS = 2_500;

export function useLayerMetrics(enabled: boolean): CabinMetrics | null {
  const [metrics, setMetrics] = useState<CabinMetrics | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const sample = () => {
      void desktopLayerMetrics()
        .then((next) => {
          if (alive) setMetrics(next);
        })
        .catch(() => {});
    };
    sample();
    const timer = window.setInterval(sample, METRICS_INTERVAL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [enabled]);

  return metrics;
}
