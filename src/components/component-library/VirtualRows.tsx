//! 固定行高虚拟列表：浏览列表、树形目录和分组视图共用。
//!
//! 只渲染可见区 + 上下缓冲；离开可视区域即卸载行内容，避免一次挂载数百个
//! 业务组件卡片/预览。小列表仍走普通渲染，避免无谓的滚动容器。

import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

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
  keyForItem,
  header,
  role = "list",
  revealRow = -1,
  scrollResetKey,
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
  keyForItem?: (item: T) => string;
  header?: ReactNode;
  role?: "list" | "table";
  revealRow?: number;
  /** 仅值变化时重置，首次挂载仍恢复 initialScrollTop。 */
  scrollResetKey?: number;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const initialTopRef = useRef(initialScrollTop);
  const virtual = items.length > threshold || Boolean(header);
  const scrollCallbackRef = useRef(onScrollTopChange);
  scrollCallbackRef.current = onScrollTopChange;
  const [viewport, setViewport] = useState({ height: maxHeight ?? 520, top: initialScrollTop });
  const lastResetKey = useRef(scrollResetKey);
  useLayoutEffect(() => {
    if (lastResetKey.current === scrollResetKey) return;
    lastResetKey.current = scrollResetKey;
    if (hostRef.current) hostRef.current.scrollTop = 0;
    setViewport((prev) => ({ ...prev, top: 0 }));
  }, [scrollResetKey]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    if (initialTopRef.current > 0 && Math.abs(el.scrollTop - initialTopRef.current) > 1) {
      el.scrollTop = initialTopRef.current;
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
  }, [virtual, maxHeight]);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || revealRow < 0 || !el.clientHeight) return;
    const top = revealRow * rowHeight;
    if (top < el.scrollTop || top + rowHeight > el.scrollTop + el.clientHeight) {
      el.scrollTop = Math.max(0, top - Math.floor(el.clientHeight / 2));
      setViewport({ height: el.clientHeight, top: el.scrollTop });
      scrollCallbackRef.current?.(el.scrollTop);
    }
  }, [revealRow, rowHeight]);

  if (!virtual) {
    return (
      <div className={`cl-virtual-rows ${className ?? ""}`} role="list" aria-label={label}>
        {items.map((item, index) => (
          <Fragment key={keyForItem?.(item) ?? index}>{renderRow(item, index)}</Fragment>
        ))}
      </div>
    );
  }

  const top = Math.min(viewport.top, Math.max(0, items.length * rowHeight - viewport.height + (header ? rowHeight : 0)));
  const start = Math.max(0, Math.floor(top / rowHeight) - 3);
  const visibleCount = Math.ceil(viewport.height / rowHeight) + 6;
  const end = Math.min(items.length, start + visibleCount);

  return (
    <div
      ref={hostRef}
      className={`cl-virtual-rows is-virtual ${className ?? ""}`}
      role={role}
      aria-rowcount={role === "table" ? items.length + 1 : undefined}
      aria-label={label}
      style={maxHeight ? { maxHeight, height: maxHeight } : undefined}
    >
      {header}
      <div role="presentation" className="cl-virtual-rows-inner" style={{ height: `${items.length * rowHeight}px` }}>
        {items.slice(start, end).map((item, index) => {
          const absolute = start + index;
          return (
            <div
              key={keyForItem?.(item) ?? absolute}
              role="presentation"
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
