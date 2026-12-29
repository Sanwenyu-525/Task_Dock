//! 壳层共用 hooks：壁纸快照、系统指标轮询与岛屿尺寸上报。

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { UnlistenFn } from "@tauri-apps/api/event";
import {
  desktopShellBackdrop,
  desktopShellMetrics,
  desktopShellSetIslandMetrics,
  onDesktopShellNotificationsChanged,
  type BackdropKind,
  type DesktopShellMetrics,
} from "../lib/bridge";

/**
 * 校验壳层壁纸快照是否可用：抓取时若前台窗口遮住桌面（或任务栏刚隐藏尚未重绘），
 * 快照会变成大块纯黑/空白，继续铺进胶囊会把液态玻璃洗成灰底；此时回退渐变玻璃。
 */
export interface ShellBackdropSample { url: string; widthPx: number; heightPx: number }

async function inspectBackdrop(dataUrl: string): Promise<ShellBackdropSample | null> {
  if (typeof Image === "undefined" || typeof document === "undefined") return { url: dataUrl, widthPx: 0, heightPx: 0 };
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const sample = { url: dataUrl, widthPx: img.naturalWidth, heightPx: img.naturalHeight };
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 24;
        canvas.height = 12;
        const ctx = canvas.getContext("2d");
        if (!ctx) { resolve(sample); return; }
        ctx.drawImage(img, 0, 0, 24, 12);
        const pixels = ctx.getImageData(0, 0, 24, 12).data;
        let nearBlack = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] + pixels[index + 1] + pixels[index + 2] < 12) nearBlack += 1;
        }
        resolve(nearBlack / (24 * 12) < 0.5 ? sample : null);
      } catch { resolve(sample); }
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

/** 同一读图链保留真实PNG原始像素；Dock再核当前DPR。旧岛屿仍可只用URL。 */
export function useShellBackdropSample(kind: BackdropKind, refreshKey = ""): ShellBackdropSample | null {
  const [sample, setSample] = useState<ShellBackdropSample | null>(null);
  const [screenEpoch, setScreenEpoch] = useState(0);
  useEffect(() => {
    if (kind !== "dock") return;
    const signature = () => `${window.screen.width}:${window.screen.height}:${window.devicePixelRatio}`;
    let previous = signature();
    const onResize = () => {
      const next = signature();
      if (next === previous) return;
      previous = next;
      setSample(null);
      setScreenEpoch((old) => old + 1);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [kind]);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempts = [0, 450, 1400];
    const load = (index: number) => {
      void desktopShellBackdrop(kind)
        .then(async (value) => {
          if (!alive) return;
          const decoded = typeof value === "string" && value.length > 0 ? await inspectBackdrop(value) : null;
          if (!alive) return;
          if (decoded) { setSample(decoded); return; }
          // 当前回读不能证明旧截图仍成立：Dock不能继续用旧样本扩大或绘制。
          if (kind === "dock") setSample(null);
          if (index + 1 < attempts.length) timer = setTimeout(() => load(index + 1), attempts[index + 1]);
        })
        .catch(() => { if (alive && kind === "dock") setSample(null); });
    };
    load(0);
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [kind, refreshKey, screenEpoch]);
  return sample;
}

/** 兼容原天气/托盘 URL 接口；Dock使用原始尺寸回执。 */
export function useShellBackdrop(kind: BackdropKind): string | null {
  return useShellBackdropSample(kind)?.url ?? null;
}

export interface ShellMetricsState {
  metrics: DesktopShellMetrics | null;
  error: string | null;
  refresh: () => Promise<DesktopShellMetrics | null>;
}

/** 轮询系统指标（默认 5 秒；窗口不在前台时暂停）。 */
export function useShellMetrics(pollMs = 5000): ShellMetricsState {
  const [metrics, setMetrics] = useState<DesktopShellMetrics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mounted = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const next = await desktopShellMetrics();
      if (mounted.current) {
        setMetrics(next);
        setError(null);
      }
      return next;
    } catch (cause) {
      if (mounted.current) setError(String(cause));
      return null;
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    let alive = true;
    let unlisten: UnlistenFn | undefined;
    // 托盘铃铛红点实时反映系统通知 + Task Dock 未读总数，不必等下一轮 5 秒轮询。
    void onDesktopShellNotificationsChanged(({ unread }) => {
      if (!mounted.current) return;
      setMetrics((previous) =>
        previous ? { ...previous, unread_notifications: unread } : previous,
      );
    }).then((fn) => {
      if (alive) unlisten = fn;
      else fn();
    }).catch(() => {});
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, Math.max(1000, pollMs));
    return () => {
      alive = false;
      mounted.current = false;
      window.clearInterval(timer);
      unlisten?.();
    };
  }, [pollMs, refresh]);

  return { metrics, error, refresh };
}

/**
 * 岛屿窗口尺寸上报：观察胶囊元素真实尺寸并通知 Rust 重排窗口（尺寸变化 >0.5px 才上报）。
 */
export function useIslandMetrics(ref: RefObject<HTMLElement | null>, deps: unknown[] = []): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    let last = { w: 0, h: 0 };
    const report = () => {
      const rect = el.getBoundingClientRect();
      const width = Math.ceil(rect.width);
      const height = Math.ceil(rect.height);
      if (width <= 0 || height <= 0) return;
      if (Math.abs(width - last.w) < 0.5 && Math.abs(height - last.h) < 0.5) return;
      last = { w: width, h: height };
      void desktopShellSetIslandMetrics(width, height).catch(() => {});
    };
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(report);
    });
    observer.observe(el);
    report();
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}