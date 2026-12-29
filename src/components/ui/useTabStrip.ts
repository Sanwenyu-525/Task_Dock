//! 横向 tab 的滑动指示条（全局动画层，`tab-strip.css` 负责画）。
//!
//! 页面导航在轨道上显式接入公共外观，测量按调用方的选中状态执行。
//! ```tsx
//! const { stripRef, pillProps } = useTabStrip(activeId, { variant: "underline" });
//! <div ref={stripRef} className="ui-horizontal-tabs" role="tablist" aria-label="…">
//!   <span {...pillProps} />
//!   <button role="tab" aria-selected={active}>…</button>
//! </div>
//! ```
//!
//! 设计取舍：
//! - **不假设等宽**：几何靠测量选中项，所以文字长短、图标有无、滚动位置都不会错位；
//! - 下划线变体只量选中项里的 `.ui-horizontal-tab-label` 标签内容，与悬停短横线、
//!   静态选中线共用同一宽度与左右位置；普通变体仍量整项；
//! - 首帧在 `useLayoutEffect` 里同步定位，不会从左上角滑入；后续切换走 CSS 过渡；
//! - 轨道、项或标签内容尺寸变化（容器缩放、计数变化、字体加载完成）用 `ResizeObserver`
//!   重测，避免指示条停在旧宽度；
//! - 没有选中项时摘掉 `data-tab-pill`，指示条不显示；
//! - jsdom 里 `offsetLeft/offsetWidth` 与 `getBoundingClientRect()` 都是 0，测试只断言
//!   属性与变量，不断言真实像素观感。

import { useLayoutEffect, useRef } from "react";
import type { MutableRefObject } from "react";
import "./tab-strip.css";

export type TabStripVariant = "underline" | "raised" | "accent" | "seg";

export interface TabStripOptions {
  /** 横向页签用 `underline`，其余变体为既有指示条外观。 */
  variant?: TabStripVariant;
  /** 选中项选择器；默认标准 `role="tab"` + `aria-selected`。 */
  activeSelector?: string;
  /** 关掉时只移除指示条，不影响轨道本身。 */
  enabled?: boolean;
}

export interface TabStripPillProps {
  className: string;
  "data-variant": TabStripVariant;
  "aria-hidden": true;
}

export interface TabStripHandle<T extends HTMLElement> {
  stripRef: MutableRefObject<T | null>;
  pillProps: TabStripPillProps;
}

const DEFAULT_ACTIVE_SELECTOR = '[role="tab"][aria-selected="true"]';

/**
 * 写几何变量。
 * - x / 宽：下划线变体量标签内容（相对轨道 padding 边，补齐滚动偏移），其余量整项；
 * - y / 高：始终是整项外框，用亚像素矩形测量，保证滑动指示条与静态/悬停短横线
 *   在小数像素高度（字体行高、内边距）下也完全重合。
 */
function applyGeometry(strip: HTMLElement, active: HTMLElement, variant: TabStripVariant): void {
  const stripRect = strip.getBoundingClientRect();
  const label = variant === "underline"
    ? active.querySelector<HTMLElement>(".ui-horizontal-tab-label")
    : null;
  const labelRect = label?.getBoundingClientRect();
  if (label && labelRect && labelRect.width > 0) {
    const x = labelRect.left - stripRect.left - strip.clientLeft + strip.scrollLeft;
    strip.style.setProperty("--ui-tab-pill-x", `${x}px`);
    strip.style.setProperty("--ui-tab-pill-w", `${labelRect.width}px`);
  } else {
    strip.style.setProperty("--ui-tab-pill-x", `${active.offsetLeft}px`);
    strip.style.setProperty("--ui-tab-pill-w", `${active.offsetWidth}px`);
  }
  const activeRect = active.getBoundingClientRect();
  if (activeRect.height > 0) {
    const y = activeRect.top - stripRect.top - strip.clientTop + strip.scrollTop;
    strip.style.setProperty("--ui-tab-pill-y", `${y}px`);
    strip.style.setProperty("--ui-tab-pill-h", `${activeRect.height}px`);
  } else {
    // jsdom 没有布局：退回 offsetTop/offsetHeight（与旧行为一致）。
    strip.style.setProperty("--ui-tab-pill-y", `${active.offsetTop}px`);
    strip.style.setProperty("--ui-tab-pill-h", `${active.offsetHeight}px`);
  }
  strip.setAttribute("data-tab-pill", "ready");
}

export function useTabStrip<T extends HTMLElement = HTMLDivElement>(
  activeKey: string | number,
  {
    variant = "accent",
    activeSelector = DEFAULT_ACTIVE_SELECTOR,
    enabled = true,
  }: TabStripOptions = {},
): TabStripHandle<T> {
  const stripRef = useRef<T | null>(null);
  const lastPosition = useRef<{ strip: T; item: HTMLElement } | null>(null);

  useLayoutEffect(() => {
    const strip = stripRef.current;
    if (!strip) return;
    const clearGeometry = () => {
      lastPosition.current = null;
      strip.removeAttribute("data-tab-pill");
      strip.removeAttribute("data-tab-motion");
    };
    if (!enabled) {
      clearGeometry();
      return;
    }

    let frame: number | null = null;
    let disposed = false;

    const run = () => {
      frame = null;
      const active = strip.querySelector<HTMLElement>(activeSelector);
      if (!active) {
        clearGeometry();
        return;
      }
      // The first visible position must not animate from the unmeasured 0×0 box.
      const previous = lastPosition.current;
      if (previous?.strip !== strip) strip.removeAttribute("data-tab-motion");
      else if (previous.item !== active) strip.setAttribute("data-tab-motion", "slide");
      lastPosition.current = { strip, item: active };
      applyGeometry(strip, active, variant);
    };

    // 首帧同步：避免挂载后可见的「从 0 滑到目标」。
    run();

    const schedule = () => {
      if (disposed || frame !== null) return;
      if (typeof requestAnimationFrame === "function") {
        frame = requestAnimationFrame(run);
      } else {
        frame = window.setTimeout(run, 0) as unknown as number;
      }
    };

    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    const observeItems = () => {
      if (!observer) return;
      observer.disconnect();
      observer.observe(strip);
      Array.from(strip.children).forEach((item) => {
        if (!item.classList.contains("ui-tab-pill")) observer.observe(item);
      });
      strip.querySelectorAll<HTMLElement>(".ui-horizontal-tab-label").forEach((label) => {
        observer.observe(label);
      });
    };
    observeItems();

    // 标签增删或重排时，轨道与当前项的宽度可能都没变，仍需重新测量左边距。
    const mutations = new MutationObserver(() => {
      observeItems();
      schedule();
    });
    mutations.observe(strip, { childList: true });

    // WebView 首次加载字体时会重排一次，宽度可能变；字体就绪后补测一遍。
    const fonts = (document as Document & { fonts?: FontFaceSet }).fonts;
    fonts?.ready.then(schedule).catch(() => {});

    return () => {
      disposed = true;
      if (frame !== null) {
        if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
        else window.clearTimeout(frame);
      }
      observer?.disconnect();
      mutations.disconnect();
    };
  }, [activeKey, activeSelector, enabled, variant]);

  return {
    stripRef,
    pillProps: {
      className: "ui-tab-pill",
      "data-variant": variant,
      "aria-hidden": true,
    },
  };
}
