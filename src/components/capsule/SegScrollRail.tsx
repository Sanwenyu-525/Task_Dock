//! 横向溢出分段的细滚动条（任务 8 段筛选 / 全局搜索 13 分类共用）。
//!
//! 胶囊里的横向可滚行按契约隐藏原生滚动条（`styles-capsule-selection.test.ts`
//! 的 scrollbar-width:none），窄面板下「后面还有分段」只能靠两侧渐隐去猜，
//! 看似被截断却没有滚动条。这里在分段盒（32px）下方既有的 8px 底距里画一条
//! 4px 轨道 + 滑块：
//! - 纯展示层，不占布局高度、不改 `.cap-seg` 的 32px 控件高度；
//! - 滑块宽度 = 可视宽 / 内容宽，位置 = scrollLeft / 最大可滚量；
//! - 可按住滑块拖动、点轨道把滑块中心跳过去（标准横向滚动条手势）；
//! - 没有横向溢出时整条隐藏（`data-visible="false"` 且不可点）；
//! - 滚轮横滚仍由 `useHorizontalWheelScroll` 负责，两者互不依赖。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";

/** 滑块最小宽度：内容再长也留一个可抓的药丸。 */
export const SEG_RAIL_MIN_THUMB_PX = 24;

export interface SegScrollRailMetrics {
  thumbWidth: number;
  thumbLeft: number;
}

/**
 * 纯函数：按滚动几何算滑块像素位置与宽度；无横向溢出返回 null。
 * `trackWidth` 是轨道可视宽度（`.cap-seg-rail` 的 clientWidth）。
 */
export function computeSegScrollRail(
  scrollLeft: number,
  scrollWidth: number,
  clientWidth: number,
  trackWidth: number,
): SegScrollRailMetrics | null {
  const max = scrollWidth - clientWidth;
  if (!(max > 1) || !(clientWidth > 0) || !(trackWidth > 0) || !(scrollWidth > 0)) return null;
  const thumbWidth = Math.max(
    SEG_RAIL_MIN_THUMB_PX,
    Math.min(trackWidth, Math.round((trackWidth * clientWidth) / scrollWidth)),
  );
  const progress = Math.min(1, Math.max(0, scrollLeft / max));
  const thumbLeft = Math.round((trackWidth - thumbWidth) * progress);
  return { thumbWidth, thumbLeft };
}

interface DragState {
  pointerId: number;
  railLeft: number;
  grabOffset: number;
  trackWidth: number;
  thumbWidth: number;
}

/**
 * 分段条的细滚动条。挂在分段滚动容器（`.cap-seg--scroll`）的同级：
 * 父级 `.cap-task-seg-wrap` / `.cap-gs-cats` 已是 `position: relative` 定位上下文。
 */
export function SegScrollRail({
  scrollerRef,
  layoutKey,
}: {
  scrollerRef: RefObject<HTMLDivElement | null>;
  /** 分段文案 / 计数 / 选中项签名：变化后重新量 scrollWidth。 */
  layoutKey: string;
}) {
  const railRef = useRef<HTMLDivElement | null>(null);
  const thumbRef = useRef<HTMLSpanElement | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const sync = useCallback(() => {
    const scroller = scrollerRef.current;
    const rail = railRef.current;
    const thumb = thumbRef.current;
    if (!scroller || !rail || !thumb) return;
    const metrics = computeSegScrollRail(
      scroller.scrollLeft,
      scroller.scrollWidth,
      scroller.clientWidth,
      rail.clientWidth,
    );
    if (!metrics) {
      rail.dataset.visible = "false";
      return;
    }
    rail.dataset.visible = "true";
    thumb.style.width = `${metrics.thumbWidth}px`;
    thumb.style.transform = `translateX(${metrics.thumbLeft}px)`;
  }, [scrollerRef]);

  useLayoutEffect(() => {
    sync();
  }, [sync, layoutKey]);

  useEffect(() => {
    const scroller = scrollerRef.current;
    const rail = railRef.current;
    if (!scroller) return;
    sync();
    scroller.addEventListener("scroll", sync, { passive: true });
    window.addEventListener("resize", sync);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(sync);
    observer?.observe(scroller);
    if (rail) observer?.observe(rail);
    return () => {
      scroller.removeEventListener("scroll", sync);
      window.removeEventListener("resize", sync);
      observer?.disconnect();
    };
  }, [sync, scrollerRef]);

  const applyThumbLeft = (left: number, drag: DragState) => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    const span = drag.trackWidth - drag.thumbWidth;
    const max = scroller.scrollWidth - scroller.clientWidth;
    if (span <= 0 || max <= 0) return;
    const progress = Math.min(1, Math.max(0, left / span));
    scroller.scrollLeft = progress * max;
    sync();
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const scroller = scrollerRef.current;
    const rail = railRef.current;
    if (!scroller || !rail || rail.dataset.visible !== "true") return;
    const trackWidth = rail.clientWidth;
    const metrics = computeSegScrollRail(
      scroller.scrollLeft,
      scroller.scrollWidth,
      scroller.clientWidth,
      trackWidth,
    );
    if (!metrics) return;
    event.preventDefault();
    const railLeft = rail.getBoundingClientRect().left;
    const pointerX = event.clientX - railLeft;
    const onThumb =
      pointerX >= metrics.thumbLeft && pointerX <= metrics.thumbLeft + metrics.thumbWidth;
    const grabOffset = onThumb ? pointerX - metrics.thumbLeft : metrics.thumbWidth / 2;
    const drag: DragState = {
      pointerId: event.pointerId,
      railLeft,
      grabOffset,
      trackWidth,
      thumbWidth: metrics.thumbWidth,
    };
    dragRef.current = drag;
    if (!onThumb) applyThumbLeft(pointerX - grabOffset, drag);
    if (typeof rail.setPointerCapture === "function") {
      try {
        rail.setPointerCapture(event.pointerId);
      } catch {
        // 捕获失败不影响拖动：pointermove/up 仍会冒泡到本元素
      }
    }
    rail.classList.add("is-dragging");
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    applyThumbLeft(event.clientX - drag.railLeft - drag.grabOffset, drag);
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    dragRef.current = null;
    const rail = railRef.current;
    if (!rail) return;
    if (
      typeof rail.releasePointerCapture === "function" &&
      typeof rail.hasPointerCapture === "function" &&
      rail.hasPointerCapture(event.pointerId)
    ) {
      try {
        rail.releasePointerCapture(event.pointerId);
      } catch {
        // 已释放（捕获丢失）时忽略
      }
    }
    rail.classList.remove("is-dragging");
  };

  return (
    <div
      ref={railRef}
      className="cap-seg-rail"
      data-visible="false"
      aria-hidden="true"
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
    >
      <span ref={thumbRef} className="cap-seg-rail-thumb" />
    </div>
  );
}