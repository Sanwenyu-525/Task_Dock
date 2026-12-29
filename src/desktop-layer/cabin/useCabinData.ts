//! 桌面舱数据加载：全部读现有模块（桌面文件只读枚举、桌面壳层 agenda、暂存架、系统状态）。
//!
//! 所有请求只在舱打开时发起；系统状态按 2.5 秒采样，舱关闭即停（ADR-0048「轻」）。

import { useCallback, useEffect, useState } from "react";
import { shelfList } from "../../lib/bridge/shelf";
import {
  desktopLayerAgenda,
  desktopLayerMetrics,
  type CabinMetrics,
  type DesktopFiles,
  type CabinAgenda,
} from "../../lib/bridge/desktopLayer";
import type { ShelfPage } from "../../lib/contracts/models";
import { useDesktopFilesSnapshot, type ApplyDesktopFiles } from "../useDesktopFilesSnapshot";
import { monthKey } from "./cabinModel";

const METRICS_INTERVAL_MS = 2500;

export interface CabinData {
  files: DesktopFiles | null;
  filesError: string | null;
  filesReadSignal?: number | string;
  agenda: CabinAgenda | null;
  shelf: ShelfPage | null;
  metrics: CabinMetrics | null;
  reloadAgenda: () => void;
  /** 重新拉取桌面文件（保留 filesError 语义）。 */
  reloadFiles: () => void;
  /** 直接用操作接口返回的 DesktopFiles 替换当前视图。 */
  applyFiles: ApplyDesktopFiles;
  /** 重新拉取暂存托盘最近条目（暂存 / 移出后更新总数与列表）。 */
  reloadShelf: () => void;
}

export function useCabinData(open: boolean, intentSignal = ""): CabinData {
  const [agenda, setAgenda] = useState<CabinAgenda | null>(null);
  const [shelf, setShelf] = useState<ShelfPage | null>(null);
  const [metrics, setMetrics] = useState<CabinMetrics | null>(null);
  const [agendaNonce, setAgendaNonce] = useState(0);
  const [shelfNonce, setShelfNonce] = useState(0);

  const desktop = useDesktopFilesSnapshot(open, intentSignal + ":" + shelfNonce);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void shelfList({ sort: "recent", limit: 12 }).then(
      (next) => {
        if (alive) setShelf(next);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [open, shelfNonce]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    void desktopLayerAgenda(monthKey(new Date())).then(
      (next) => {
        if (alive) setAgenda(next);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [open, agendaNonce]);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    const sample = () => {
      if (document.visibilityState !== "visible") return;
      void desktopLayerMetrics().then(
        (next) => {
          if (alive) setMetrics(next);
        },
        () => {},
      );
    };
    sample();
    const timer = window.setInterval(sample, METRICS_INTERVAL_MS);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [open]);

  const reloadAgenda = useCallback(() => setAgendaNonce((value) => value + 1), []);
  const reloadShelf = useCallback(() => setShelfNonce((value) => value + 1), []);

  return { files: desktop.files, filesError: desktop.error, filesReadSignal: desktop.readSignal, agenda, shelf, metrics, reloadAgenda, reloadShelf,
    reloadFiles: desktop.reload, applyFiles: desktop.applyFiles };
}