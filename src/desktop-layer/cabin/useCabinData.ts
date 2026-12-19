//! 桌面舱数据加载：全部读现有模块（桌面文件只读枚举、桌面壳层 agenda、暂存架、系统状态）。
//!
//! 所有请求只在舱打开时发起；系统状态按 2.5 秒采样，舱关闭即停（ADR-0048「轻」）。

import { useCallback, useEffect, useState } from "react";
import { shelfList } from "../../lib/bridge/shelf";
import {
  desktopLayerAgenda,
  desktopLayerDesktopFiles,
  desktopLayerMetrics,
  type CabinMetrics,
  type DesktopFiles,
  type CabinAgenda,
} from "../../lib/bridge/desktopLayer";
import type { ShelfPage } from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { monthKey } from "./cabinModel";

const METRICS_INTERVAL_MS = 2500;

export interface CabinData {
  files: DesktopFiles | null;
  filesError: string | null;
  agenda: CabinAgenda | null;
  shelf: ShelfPage | null;
  metrics: CabinMetrics | null;
  reloadAgenda: () => void;
}

export function useCabinData(open: boolean): CabinData {
  const [files, setFiles] = useState<DesktopFiles | null>(null);
  const [filesError, setFilesError] = useState<string | null>(null);
  const [agenda, setAgenda] = useState<CabinAgenda | null>(null);
  const [shelf, setShelf] = useState<ShelfPage | null>(null);
  const [metrics, setMetrics] = useState<CabinMetrics | null>(null);
  const [agendaNonce, setAgendaNonce] = useState(0);

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setFilesError(null);
    void desktopLayerDesktopFiles().then(
      (next) => {
        if (alive) setFiles(next);
      },
      (cause) => {
        if (alive) setFilesError(errorMessage(cause));
      },
    );
    void shelfList({ sort: "recent", limit: 12 }).then(
      (next) => {
        if (alive) setShelf(next);
      },
      () => {},
    );
    return () => {
      alive = false;
    };
  }, [open]);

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

  return { files, filesError, agenda, shelf, metrics, reloadAgenda };
}