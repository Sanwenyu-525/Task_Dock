//! 状态面板的今日待办数据源：复用既有 agenda 查询，按本地自然日筛出今日到期任务。
//!
//! 仅在桌面层可见且桌面前台时读取；面板收起、离开桌面或隐身即不再请求。
//! 勾选成功后由调用方触发 `reload` 重读；不做定时轮询。

import { useCallback, useEffect, useState } from "react";
import {
  desktopLayerAgenda,
  type CabinAgenda,
} from "../lib/bridge/desktopLayer";
import { monthKey, todayAgendaTasks, type TodayAgenda } from "./layerModel";

export interface LayerAgendaData {
  today: TodayAgenda;
  /** 重读一次今日待办（勾选 / 撤销成功后调用）。 */
  reload: () => void;
}

export function useLayerAgenda(active: boolean, refreshSignal: string): LayerAgendaData {
  const [agenda, setAgenda] = useState<CabinAgenda | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    void desktopLayerAgenda(monthKey(new Date()))
      .then((next) => {
        if (alive) setAgenda(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [active, nonce, refreshSignal]);

  const reload = useCallback(() => setNonce((value) => value + 1), []);
  const today = todayAgendaTasks(agenda?.tasks ?? [], new Date());

  return { today, reload };
}
