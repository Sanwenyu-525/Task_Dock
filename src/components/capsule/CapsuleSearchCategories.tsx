//! 胶囊面板 · 全局搜索的分类分段条：13 个分类横向滚动 + 渐隐收边 + 鼠标滚轮横滚。
//!
//! 从 `CapsuleSearchLite` 拆出（父组件行数守卫）。滚轮纵向 → scrollLeft、
//! 两侧渐隐 `data-fade-*`、渐隐带边距的选中项滚动与任务 8 段同一套行为；
//! 指针点选 chip 时通过 `onChange(next, true)` 告知父组件把焦点还给搜索输入框
//! （键盘在分段条上 ←→ 切换不抢焦点）。

import { useCallback, useEffect, useRef, useState } from "react";
import { Segmented, type SegOption } from "./PanelKit";
import { attachHorizontalWheelScroll } from "./useHorizontalWheelScroll";
import type { GlobalSearchCategoryFilter } from "../../lib/globalSearchBridge";

interface CapsuleSearchCategoriesProps {
  value: GlobalSearchCategoryFilter;
  label: string;
  options: readonly SegOption<GlobalSearchCategoryFilter>[];
  /** `byPointer`：本次切换是否来自鼠标/指针点击 chip（决定是否把焦点还给输入框）。 */
  onChange: (next: GlobalSearchCategoryFilter, byPointer: boolean) => void;
}

export default function CapsuleSearchCategories({
  value,
  label,
  options,
  onChange,
}: CapsuleSearchCategoriesProps) {
  const catsRef = useRef<HTMLDivElement | null>(null);
  /** 分类 chip 是否由指针点中：是则切完分类把焦点还给输入框，键盘切换不抢焦点。 */
  const pointerPickRef = useRef(false);
  /** 分类分段横向滚动的渐隐收边状态（与任务分段同一套 data-fade-* 约定）。 */
  const [catEdges, setCatEdges] = useState({ left: false, right: false });

  const syncCatEdges = useCallback(() => {
    const scroller = catsRef.current?.querySelector<HTMLElement>(".cap-seg--scroll");
    if (!scroller) return;
    const max = scroller.scrollWidth - scroller.clientWidth;
    const left = scroller.scrollLeft > 1;
    const right = max > 1 && scroller.scrollLeft < max - 1;
    setCatEdges((cur) => (cur.left === left && cur.right === right ? cur : { left, right }));
  }, []);

  // 13 个分类在 280–480 面板里都放不进一行：横向滚动 + 两侧渐隐收边，
  // 桌面鼠标滚轮纵向滚动按像素转成 scrollLeft（与任务 8 段同一份行为），
  // 否则用户把滚轮停在分类条上滑不到后面的「组件库 / 笔记 / 生活 / 知识」。
  useEffect(() => {
    const scroller = catsRef.current?.querySelector<HTMLElement>(".cap-seg--scroll");
    if (!scroller) return;
    syncCatEdges();
    scroller.addEventListener("scroll", syncCatEdges, { passive: true });
    const detachWheel = attachHorizontalWheelScroll(scroller);
    window.addEventListener("resize", syncCatEdges);
    const observer =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncCatEdges);
    observer?.observe(scroller);
    return () => {
      detachWheel();
      scroller.removeEventListener("scroll", syncCatEdges);
      window.removeEventListener("resize", syncCatEdges);
      observer?.disconnect();
    };
  }, [syncCatEdges]);

  // 切分类后把选中的 chip 滚进可见范围：两侧留出渐隐带（26px）+ 4px，
  // 不让选中药丸压在渐隐区里被吃掉半截；已经舒适可见就不动滚动位置。
  useEffect(() => {
    const scroller = catsRef.current?.querySelector<HTMLElement>(".cap-seg--scroll");
    const active = scroller?.querySelector<HTMLElement>('.cap-seg-btn[aria-selected="true"]');
    if (!scroller || !active) return;
    const edge = 30;
    const view = scroller.getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    let delta = 0;
    if (rect.left < view.left + edge) delta = rect.left - view.left - edge;
    else if (rect.right > view.right - edge) delta = rect.right - view.right + edge;
    if (delta === 0) return;
    const max = Math.max(0, scroller.scrollWidth - scroller.clientWidth);
    const target = Math.min(max, Math.max(0, scroller.scrollLeft + delta));
    if (target === scroller.scrollLeft) return;
    const reduce =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (typeof scroller.scrollBy === "function") {
      scroller.scrollBy({ left: target - scroller.scrollLeft, behavior: reduce ? "auto" : "smooth" });
    } else if (typeof active.scrollIntoView === "function") {
      active.scrollIntoView({ inline: "nearest", block: "nearest" });
    }
  }, [value]);

  return (
    <div
      ref={catsRef}
      className="cap-gs-cats"
      data-fade-left={catEdges.left ? "true" : undefined}
      data-fade-right={catEdges.right ? "true" : undefined}
      /* 记录分类 chip 是否由指针点中：click 冒泡到 Segmented 的 onChange 时据此决定
         是否把焦点还给输入框（键盘 ←→ 切换不抢焦点）；下一拍复位，避免残留。 */
      onClickCapture={(e) => {
        pointerPickRef.current = Boolean(
          (e.target as HTMLElement | null)?.closest(".cap-seg-btn"),
        );
        window.setTimeout(() => {
          pointerPickRef.current = false;
        }, 0);
      }}
    >
      <Segmented
        label={label}
        options={options}
        value={value}
        onChange={(next) => {
          const byPointer = pointerPickRef.current;
          pointerPickRef.current = false;
          onChange(next, byPointer);
        }}
        className="cap-seg--scroll"
      />
    </div>
  );
}