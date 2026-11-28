//! 从 ClipboardGroupDetail 拆出：成员行离场/重排相关的 ref 与布局副作用
//! （离场定时器卸载清理、FLIP 位移补偿动画）。只做布局测量与动画调度，
//! 不发起 IPC、不做业务动作分发。

import { useEffect, useLayoutEffect, useRef } from "react";
import { REORDER_MS, prefersReducedMotion } from "../../lib/motion";
import type { ExitRow } from "./ClipboardGroupDetail.compute";

export function useRowExitLayout(exitRows: ExitRow[], showGrid: boolean, rowOrder: string) {
  const rowListRef = useRef<HTMLUListElement>(null);
  const rowEls = useRef(new Map<string, HTMLLIElement>());
  const topsRef = useRef<Map<string, { x: number; y: number }>>(new Map());
  const rowTimers = useRef<number[]>([]);

  useEffect(
    () => () => {
      rowTimers.current.forEach((t) => window.clearTimeout(t));
      rowTimers.current = [];
    },
    [],
  );

  /**
   * 上移/下移的轻量 FLIP：只在这几行之间做一次位移补偿动画。
   *
   * 不引动画库、不常驻监听：读一次各行的位置、用 Web Animations API 播完即走。
   * 减少动态模式下不做位移；行数过多时跳过（逐行读布局会让长列表掉帧）；
   * 列表布局离场开始/结束都跳过——收拢动画已在表达「下方行上移」，再叠 FLIP
   * 会让这些行先跳回去再滑一遍。网格布局离场不收缩高度，只在移除那一帧补一次
   * x/y 位移，避免补位瞬间跳动。离场进行中永远优先于重排。
   */
  const prevExitCountRef = useRef(0);
  useEffect(() => {
    prevExitCountRef.current = exitRows.length;
  }, [exitRows.length]);
  const prevGridRef = useRef(showGrid);
  useLayoutEffect(() => {
    const el = rowListRef.current;
    if (!el) {
      topsRef.current = new Map();
      return;
    }
    const list = Array.from(el.querySelectorAll<HTMLElement>("[data-clip-row]"));
    const grid = showGrid;
    const gridChanged = prevGridRef.current !== grid;
    prevGridRef.current = grid;
    const base = el.getBoundingClientRect();
    const positions = new Map<string, { x: number; y: number }>();
    for (const r of list) {
      const rect = r.getBoundingClientRect();
      positions.set(r.dataset.clipRow ?? "", { x: rect.left - base.left, y: rect.top - base.top });
    }
    const prev = topsRef.current;
    const prevExiting = prevExitCountRef.current;
    topsRef.current = positions;
    if (prefersReducedMotion() || list.length > 60 || gridChanged) return;
    // 离场优先于重排：离场进行中一律不叠 FLIP
    if (exitRows.length > 0) return;
    // 列表布局：收拢动画已经表达「下方上移」，结束那帧再 FLIP 会先闪回原位再滑一遍
    if (!grid && prevExiting > 0) return;
    // 网格布局：离场只淡出轻缩、不收拢高度，补位发生在移除后的这一帧，用一次位移补偿
    for (const r of list) {
      const id = r.dataset.clipRow ?? "";
      const before = prev.get(id);
      const now = positions.get(id);
      if (!before || !now || typeof r.animate !== "function") continue;
      const dx = before.x - now.x;
      const dy = before.y - now.y;
      if (dx === 0 && dy === 0) continue;
      r.animate(
        [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration: REORDER_MS, easing: "ease" },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rowOrder, showGrid]);

  return { rowListRef, rowEls, rowTimers };
}
