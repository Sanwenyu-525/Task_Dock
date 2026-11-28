//! 从 ClipboardWorkspace 拆出：主列表的滚动锚点补偿与轻量重排（FLIP）。
//!
//! 职责：记录首个可见行 id 与偏移；筛选/分组切换回顶，同筛选内结构变化按锚点补偿位移；
//! 置顶/静默刷新带来的顺序变化用一次位移补偿过渡；详情往返恢复原滚动位置。
//! 不引动画库、不常驻 rAF；离场行收拢动画期间不叠加 FLIP。滚动/列表 ref 由父组件持有传入。

import { useLayoutEffect, useRef } from "react";
import { REORDER_MS, prefersReducedMotion } from "../../lib/motion";
import type { ClipboardView } from "../../lib/bridge";
import type { ClipboardDetail } from "./types";

interface ScrollAnchorsOptions {
  section: "items" | "groups";
  view: ClipboardView | null;
  exiting: Record<string, unknown>;
  detail: ClipboardDetail | null;
  listFilterKey: string;
  listRef: React.RefObject<HTMLDivElement | null>;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  restoreListScrollRef: React.MutableRefObject<{ top: number; filterKey: string } | null>;
}

export function useScrollAnchors({
  section,
  view,
  exiting,
  detail,
  listFilterKey,
  listRef,
  scrollRef,
  restoreListScrollRef,
}: ScrollAnchorsOptions) {
  // 主列表轻量重排（FLIP）：置顶/取消置顶、静默刷新带来的顺序变化用一次
  // 位移补偿过渡。不引动画库、不常驻 rAF；只读一次 offsetTop，播完即走。
  // 与删除离场互斥：离场行的高度收拢已经在表达位移，再叠 FLIP 会来回打架。
  const listTopsRef = useRef<Map<string, number>>(new Map());
  const prevExitCountRef = useRef(0);
  const exitCount = Object.keys(exiting).length;
  useLayoutEffect(() => {
    prevExitCountRef.current = exitCount;
  }, [exitCount]);
  const flipSig =
    section +
    "|" +
    (view?.items.map((i) => i.id).join("|") ?? "") +
    "|" +
    (view?.groups.map((g) => g.id).join("|") ?? "");

  /**
   * 滚动锚点：记录滚动后第一个可见行（条目 ID + 相对可视区顶部的偏移）。
   * 只在 scroll 事件里按阈值采样并读一次 rect，没有持续 rAF，也不写样式，
   * 因此不会强制重排；列表结构变化时才用它做一次滚动补偿。
   */
  const scrollAnchorRef = useRef<{ id: string; delta: number } | null>(null);
  const scrollMetaRef = useRef<{ filterKey: string; sig: string } | null>(null);
  function recordScrollAnchor() {
    const body = scrollRef.current;
    if (!body) return;
    const rows = Array.from(body.querySelectorAll<HTMLElement>("[data-clip-id]"));
    const viewportTop = body.getBoundingClientRect().top;
    for (const row of rows) {
      const rect = row.getBoundingClientRect();
      // 第一条与可视区相交的行就是滚动锚点；顶部行被新内容挤下去时据此还原
      if (rect.bottom > viewportTop + 1) {
        scrollAnchorRef.current = { id: row.dataset.clipId ?? "", delta: rect.top - viewportTop };
        return;
      }
    }
    scrollAnchorRef.current = null;
  }

  useLayoutEffect(() => {
    // 详情占用 .clip-body 时没有列表行：只更新归属键，不补偿也不播 FLIP
    if (detail) {
      scrollMetaRef.current = { filterKey: listFilterKey, sig: flipSig };
      return;
    }
    const body = scrollRef.current;
    const el = listRef.current;
    let compensated = false;
    const prevMeta = scrollMetaRef.current;
    scrollMetaRef.current = { filterKey: listFilterKey, sig: flipSig };
    if (body && prevMeta) {
      if (prevMeta.filterKey !== listFilterKey) {
        // 筛选/分组切换允许回顶；旧筛选的滚动状态不得落到新筛选上
        body.scrollTop = 0;
        scrollAnchorRef.current = null;
      } else if (prevMeta.sig !== flipSig) {
        const anchor = scrollAnchorRef.current;
        // 顶部附近不补偿，保证外部新增历史时正常显示最新内容
        if (anchor && body.scrollTop > 8) {
          const rows = body.querySelectorAll<HTMLElement>("[data-clip-id]");
          let row: HTMLElement | null = null;
          for (const r of rows) {
            if (r.dataset.clipId === anchor.id) {
              row = r;
              break;
            }
          }
          if (row) {
            const delta = row.getBoundingClientRect().top - body.getBoundingClientRect().top;
            const shift = delta - anchor.delta;
            if (Math.abs(shift) >= 1) {
              body.scrollTop += shift;
              scrollAnchorRef.current = { id: anchor.id, delta };
              compensated = true;
            }
          }
        }
      }
    }
    if (!el) return;
    const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-clip-id]"));
    const tops = new Map(rows.map((r) => [r.dataset.clipId ?? "", r.offsetTop]));
    const prev = listTopsRef.current;
    const prevExiting = prevExitCountRef.current;
    listTopsRef.current = tops;
    // 首次渲染没有参照位置；离场开始/结束的渲染不做重排（收拢动画已表达位移）
    if (prev.size === 0 || exitCount > 0 || prevExiting > 0) return;
    // 滚动补偿已经表达位移，再叠 FLIP 会双重移动（数据正确性优先于动画）
    if (compensated || prefersReducedMotion() || rows.length > 60) return;
    for (const r of rows) {
      const id = r.dataset.clipId ?? "";
      const before = prev.get(id);
      if (before === undefined) continue;
      const delta = before - (tops.get(id) ?? before);
      if (delta === 0 || typeof r.animate !== "function") continue;
      r.animate(
        [{ transform: `translateY(${delta}px)` }, { transform: "translateY(0)" }],
        { duration: REORDER_MS, easing: "ease" },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flipSig, listFilterKey, detail]);

  /** 从详情返回列表：列表重新挂载后恢复原滚动位置（同一筛选内才恢复）。 */
  useLayoutEffect(() => {
    if (detail) return;
    const body = scrollRef.current;
    const saved = restoreListScrollRef.current;
    restoreListScrollRef.current = null;
    if (!body || !saved) return;
    if (saved.filterKey !== listFilterKey) return;
    body.scrollTop = saved.top;
    recordScrollAnchor();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail]);

  return { recordScrollAnchor };
}
