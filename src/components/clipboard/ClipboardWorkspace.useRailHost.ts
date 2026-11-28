//! 从 ClipboardWorkspace 拆出：右栏宿主的判断与本地宽窗口容器。
//!
//! 职责：判断外壳是否提供详情栏宿主；无宿主时用 ResizeObserver 按页面可用宽度
//! （不按窗口宽度硬编码）决定页面是否自己渲染右栏；持有本地右栏宿主元素引用。
//! 观察器在卸载/依赖变化时 disconnect，不常驻轮询。

import { useEffect, useRef, useState } from "react";

interface UseRailHostOptions {
  isDrawer: boolean;
  detailHost: HTMLElement | null;
}

export function useRailHost({ isDrawer, detailHost }: UseRailHostOptions) {
  const hasRailHost = !!detailHost;
  /** 外壳没有详情栏宿主时（主窗口 Tab / 非工作台路由），页面自己在宽窗口提供右栏。
      用一条 ResizeObserver 判断页面可用宽度，不按窗口宽度硬编码；窄窗仍回退完整详情。 */
  const [localRailWide, setLocalRailWide] = useState(false);
  const [localRailHost, setLocalRailHost] = useState<HTMLElement | null>(null);
  const pageRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = pageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      setLocalRailWide(entry.contentRect.width >= 1180);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isDrawer]);
  /** 页面态：有外壳宿主，或宽窗口下可由页面自己渲染右栏；抽屉始终回退完整详情。 */
  const canPreview = !isDrawer && (hasRailHost || localRailWide);
  const pageDetailHost = hasRailHost ? detailHost : localRailHost;

  return {
    hasRailHost,
    localRailWide,
    localRailHost,
    setLocalRailHost,
    pageRef,
    canPreview,
    pageDetailHost,
  };
}
