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
async function isUsableBackdrop(dataUrl: string): Promise<boolean> {
  if (typeof Image === "undefined" || typeof document === "undefined") return true;
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = 24;
        canvas.height = 12;
        const ctx = canvas.getContext("2d");
        if (!ctx) {
          resolve(true);
          return;
        }
        ctx.drawImage(img, 0, 0, 24, 12);
        const pixels = ctx.getImageData(0, 0, 24, 12).data;
        let nearBlack = 0;
        for (let index = 0; index < pixels.length; index += 4) {
          if (pixels[index] + pixels[index + 1] + pixels[index + 2] < 12) nearBlack += 1;
        }
        resolve(nearBlack / (24 * 12) < 0.5);
      } catch {
        resolve(true);
      }
    };
    img.onerror = () => resolve(false);
    img.src = dataUrl;
  });
}

/** 读取该岛屿对应的壁纸快照（Rust 在壳层启用时抓取）；无快照或快照无效返回 null（退回渐变背景）。 */
export function useShellBackdrop(kind: BackdropKind): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempts = [0, 450, 1400];
    const load = (index: number) => {
      void desktopShellBackdrop(kind)
        .then(async (value) => {
          if (!alive) return;
          if (typeof value === "string" && value.length > 0) {
            if (await isUsableBackdrop(value)) {
              if (alive) setUrl(value);
              return;
            }
          }
          // 启用事务中“窗口创建”早于“抓取壁纸快照”：首次为空时短暂重试，避免错过快照。
          if (index + 1 < attempts.length) {
            timer = setTimeout(() => load(index + 1), attempts[index + 1]);
          }
        })
        .catch(() => {});
    };
    load(0);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [kind]);
  return url;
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