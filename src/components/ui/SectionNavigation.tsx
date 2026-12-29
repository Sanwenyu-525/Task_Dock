//! 模块 / 页面级导航（<nav> + aria-current="page"）。
//!
//! 与 SectionTabs 的分工见 docs/ui-themes/15-section-navigation.md §2：
//! 这里切的是「去哪个模块」，内容区不是 tabpanel，因此不用 roving tabindex——
//! Tab 键逐项停靠；方向键 / Home / End 只移动焦点，激活由 Enter/Space 走原生
//! button click（沿用工作空间既有 moveNavFocus 契约，避免方向键误触切换门禁）。

import { useCallback, useEffect } from "react";
import type { ComponentType } from "react";
import {
  isNavKeyForOrientation,
  nextNavIndex,
  type SectionNavOrientation,
} from "./sectionNavKeyboard";
import { useTabStrip } from "./useTabStrip";
import { revealWithinScroller } from "../../lib/revealInScroller";
import "./section-navigation.css";

export interface SectionNavItem<T extends string = string> {
  id: T;
  label: string;
  icon?: ComponentType<{ size?: number; strokeWidth?: number; className?: string }>;
  /**
   * 主题化提示文案（走全局 `TooltipLayer`）。
   *
   * 只在「名称视觉隐藏」时传（如工作空间图标轨）：展开态名称已完整显示，
   * 再弹同文案提示只是噪声；无障碍名称始终来自可访问文字，不依赖它。
   */
  tip?: string;
  disabled?: boolean;
  /**
   * 分组容器是否展开（仅分组导航传）。传 `undefined` 表示该节点不是分组，
   * 不输出 `aria-expanded`，避免给普通模块页制造可折叠语义。
   */
  expanded?: boolean;
}

export interface SectionNavigationProps<T extends string = string> {
  items: readonly SectionNavItem<T>[];
  activeId: T;
  onSelect: (id: T) => void;
  "aria-label": string;
  /**
   * 激活项的表达方式：
   * - `page`（默认）：当前页面，`aria-current="page"` + 选中指示；
   * - `group`：当前分组只是「包含当前页面」的容器，不声明 current、
   *   不使用叶子选中底，交给二级导航表达唯一选中页。
   */
  activeRole?: "page" | "group";
  size?: "md" | "sm";
  /**
   * 轨道方向，默认 `horizontal`；所有既有调用方不传即保持原横向行为。
   * `vertical` 用于沉浸模式的专属侧栏：纵向排列、`↑/↓` 移焦点、`←/→` 不劫持。
   */
  orientation?: SectionNavOrientation;
  /** Let a plain vertical mouse wheel pan this horizontal module rail. */
  wheelScroll?: boolean;
  className?: string;
  /** 供分组按钮 `aria-controls` 指向二级导航。 */
  id?: string;
}

export default function SectionNavigation<T extends string = string>({
  items,
  activeId,
  onSelect,
  size = "md",
  orientation = "horizontal",
  wheelScroll = false,
  activeRole = "page",
  className,
  id,
  "aria-label": ariaLabel,
}: SectionNavigationProps<T>) {
  const horizontal = orientation === "horizontal";
  const activeIndex = items.findIndex((item) => item.id === activeId);
  const { stripRef: navRef, pillProps } = useTabStrip<HTMLElement>(activeId, {
    variant: "underline",
    activeSelector: '[aria-current="page"]',
    enabled: horizontal && activeRole === "page",
  });

  // 横向只滚动最近的轨道；纵向保留侧栏当前项的就近定位。
  useEffect(() => {
    const active = navRef.current?.querySelector<HTMLElement>(
      '.section-nav-item.is-active, .section-nav-item.is-group-active',
    );
    if (horizontal) revealWithinScroller(navRef.current, active);
    else active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  // 无论横向还是纵向，父级刷新若只重建同一批入口且选中位置不变，
  // 不应把用户刚刚浏览到的其他位置拽回当前页。真实路由或顺序变化仍就近定位。
  }, [activeId, activeIndex, activeRole, horizontal, navRef]);

  useEffect(() => {
    const nav = navRef.current;
    if (!horizontal || !wheelScroll || !nav) return;
    const onWheel = (event: WheelEvent) => {
      // Preserve native horizontal gestures, Shift+wheel, and Ctrl+wheel zoom.
      if (event.defaultPrevented || event.ctrlKey || event.shiftKey ||
          !Number.isFinite(event.deltaY) || Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      if (nav.scrollWidth <= nav.clientWidth + 1) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? nav.clientWidth : 1;
      const max = nav.scrollWidth - nav.clientWidth;
      const before = nav.scrollLeft;
      const rtl = getComputedStyle(nav).direction === "rtl";
      const target = Math.max(rtl ? -max : 0, Math.min(rtl ? 0 : max, before + event.deltaY * unit * (rtl ? -1 : 1)));
      if (target === before) return;
      nav.scrollLeft = target;
      if (event.cancelable && nav.scrollLeft !== before) event.preventDefault();
    };
    nav.addEventListener("wheel", onWheel, { passive: false });
    return () => nav.removeEventListener("wheel", onWheel);
  }, [horizontal, navRef, wheelScroll]);

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (!isNavKeyForOrientation(event.key, orientation)) return;
      // 单一事实源 = DOM 列表（沿用工作空间旧 moveNavFocus 契约）：
      // 方向键/Home/End 只移动焦点，激活交给 Enter/Space 原生 click。
      const navItems = Array.from(
        event.currentTarget.querySelectorAll<HTMLButtonElement>(
          '[data-nav-item="true"]:not(:disabled)',
        ),
      );
      if (navItems.length === 0) return;
      const current = navItems.indexOf(document.activeElement as HTMLButtonElement);
      const next = nextNavIndex(event.key, current, navItems.length);
      if (next < 0) return;
      event.preventDefault();
      navItems[next]?.focus();
    },
    [orientation],
  );

  return (
    <nav
      ref={navRef}
      id={id}
      aria-label={ariaLabel}
      data-size={size}
      data-orientation={orientation}
      className={`section-nav${horizontal ? " ui-horizontal-tabs" : ""}${className ? ` ${className}` : ""}`}
      onKeyDown={onKeyDown}
    >
      {horizontal && activeRole === "page" ? <span {...pillProps} /> : null}
      {items.map((item) => {
        const Icon = item.icon;
        const active = item.id === activeId;
        const pageActive = active && activeRole === "page";
        const groupActive = active && activeRole === "group";
        return (
          <button
            key={item.id}
            type="button"
            data-nav-item="true"
            aria-current={pageActive ? "page" : undefined}
            aria-expanded={item.expanded === undefined ? undefined : item.expanded}
            data-active-group={groupActive ? "true" : undefined}
            data-tip={item.tip}
            disabled={item.disabled}
            className={`section-nav-item${pageActive ? " is-active" : ""}${
              groupActive ? " is-group-active" : ""
            }`}
            onClick={() => onSelect(item.id)}
          >
            <span className={`section-nav-label${horizontal ? " ui-horizontal-tab-label" : ""}`}>
              {Icon ? (
                <Icon
                  size={size === "sm" ? 13 : 14}
                  strokeWidth={1.8}
                  className="section-nav-icon"
                  aria-hidden="true"
                />
              ) : null}
              <span className="section-nav-text">{item.label}</span>
            </span>
          </button>
        );
      })}
    </nav>
  );
}
