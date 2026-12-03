//! 固定行高虚拟列表：浏览列表、树形目录和分组视图共用。
//!
//! 只渲染可见区 + 上下缓冲；离开可视区域即卸载行内容，避免一次挂载数百个
//! 业务组件卡片/预览。小列表仍走普通渲染，避免无谓的滚动容器。

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";

export default function VirtualRows<T>({
  items,
  rowHeight,
  renderRow,
  label,
  className,
  maxHeight,
  threshold = 30,
  initialScrollTop = 0,
  onScrollTopChange,
}: {
  items: T[];
  rowHeight: number;
  renderRow: (item: T, index: number) => ReactNode;
  label: string;
  className?: string;
  maxHeight?: number;
  threshold?: number;
  initialScrollTop?: number;
  onScrollTopChange?: (top: number) => void;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const scrollCallbackRef = useRef(onScrollTopChange);
  scrollCallbackRef.current = onScrollTopChange;
  const [viewport, setViewport] = useState({ height: maxHeight ?? 520, top: initialScrollTop });

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (initialScrollTop > 0 && Math.abs(el.scrollTop - initialScrollTop) > 1) {
      el.scrollTop = initialScrollTop;
    }
    const update = () =>
      setViewport((prev) => ({
        ...prev,
        height: el.clientHeight || maxHeight || 520,
        top: el.scrollTop,
      }));
    const onScroll = () => {
      setViewport((prev) => ({ ...prev, top: el.scrollTop }));
      scrollCallbackRef.current?.(el.scrollTop);
    };
    update();
    if (typeof ResizeObserver === "undefined") {
      el.addEventListener("scroll", onScroll, { passive: true });
      return () => el.removeEventListener("scroll", onScroll);
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, [initialScrollTop, maxHeight]);

  if (items.length <= threshold) {
    return (
      <div className={`cl-virtual-rows ${className ?? ""}`} role="list" aria-label={label}>
        {items.map((item, index) => (
          <Fragment key={index}>{renderRow(item, index)}</Fragment>
        ))}
      </div>
    );
  }

  const start = Math.max(0, Math.floor(viewport.top / rowHeight) - 3);
  const visibleCount = Math.ceil(viewport.height / rowHeight) + 6;
  const end = Math.min(items.length, start + visibleCount);

  return (
    <div
      ref={hostRef}
      className={`cl-virtual-rows is-virtual ${className ?? ""}`}
      role="list"
      aria-label={label}
      style={maxHeight ? { maxHeight, height: maxHeight } : undefined}
    >
      <div className="cl-virtual-rows-inner" style={{ height: `${items.length * rowHeight}px` }}>
        {items.slice(start, end).map((item, index) => {
          const absolute = start + index;
          return (
            <div
              key={absolute}
              className="cl-virtual-row-item"
              style={{ top: `${absolute * rowHeight}px`, height: `${rowHeight}px` }}
            >
              {renderRow(item, absolute)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
