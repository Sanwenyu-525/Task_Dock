//! 元素尺寸测量 hook：用 ResizeObserver + rAF 报告元素真实布局尺寸（向上取整）。
//! 供 Dock 的胶囊 / 弹层 / 溢出菜单 / 右键菜单测量复用，避免每个区域各写一份相同的 effect。

import { useEffect, useState, type RefObject } from "react";

export interface ElementSize {
  w: number;
  h: number;
}

/**
 * 观察元素尺寸；元素为 null 时按 resetWhenEmpty 归零（弹层关闭后清理旧尺寸）。
 * deps 为触发重新绑定的外部依赖（内容变化导致元素尺寸变化时重新测量）。
 */
export function useElementSize(
  ref: RefObject<HTMLElement | null>,
  deps: unknown[],
  options: { resetWhenEmpty?: boolean } = {},
): ElementSize {
  const resetWhenEmpty = options.resetWhenEmpty === true;
  const [size, setSize] = useState<ElementSize>({ w: 0, h: 0 });

  useEffect(() => {
    const el = ref.current;
    if (!el) {
      if (resetWhenEmpty) {
        setSize((prev) => (prev.w === 0 && prev.h === 0 ? prev : { w: 0, h: 0 }));
      }
      return;
    }
    let raf = 0;
    const report = () => {
      const rect = el.getBoundingClientRect();
      const w = Math.ceil(rect.width);
      const h = Math.ceil(rect.height);
      if (w <= 0 || h <= 0) return;
      setSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => {
        cancelAnimationFrame(raf);
        raf = requestAnimationFrame(report);
      });
      observer.observe(el);
    }
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ref, resetWhenEmpty, ...deps]);

  return size;
}