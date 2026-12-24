//! 液态高光跟随指针：对齐原型 output/taskbar-beautify.html 的 `.island` 指针光斑。
//! 指针在浮岛内移动时把相对胶囊的百分比坐标写入 `--gx` / `--gy`，
//! 驱动 `--ds-glass-streak` 第一层 radial-gradient 的镜面光斑。
//! 指针离开后不瞬间清空变量（那会让高光从指针位置瞬移到默认的 22%/0%，整条胶囊闪一下），
//! 而是用 rAF 在 240ms 内缓动回默认位置后再移除变量。

import { useEffect, type RefObject } from "react";

const REST_X = 22;
const REST_Y = 0;
const LEAVE_MS = 240;

function clampPercent(value: number): number {
  return Math.max(0, Math.min(100, value));
}

function easeOutCubic(t: number): number {
  const inv = 1 - t;
  return 1 - inv * inv * inv;
}

/**
 * @param targetRef 浮岛胶囊元素（.ds-island）；挂载后在其上监听 pointermove / pointerleave。
 */
export function useGlassSpotlight(targetRef: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = targetRef.current;
    if (!el) return;
    let raf = 0;
    let fromX = REST_X;
    let fromY = REST_Y;
    let startTime = 0;

    const apply = (x: number, y: number) => {
      el.style.setProperty("--gx", `${x.toFixed(1)}%`);
      el.style.setProperty("--gy", `${y.toFixed(1)}%`);
    };
    const cancelAnim = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    };
    const reset = () => {
      cancelAnim();
      el.style.removeProperty("--gx");
      el.style.removeProperty("--gy");
    };

    const reducedMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    const onMove = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      cancelAnim();
      const x = clampPercent(((event.clientX - rect.left) / rect.width) * 100);
      const y = clampPercent(((event.clientY - rect.top) / rect.height) * 100);
      fromX = x;
      fromY = y;
      apply(x, y);
    };

    const onLeave = () => {
      cancelAnim();
      if (reducedMotion || typeof requestAnimationFrame !== "function") {
        reset();
        return;
      }
      startTime = performance.now();
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - startTime) / LEAVE_MS));
        const k = easeOutCubic(t);
        apply(fromX + (REST_X - fromX) * k, fromY + (REST_Y - fromY) * k);
        if (t < 1) {
          raf = requestAnimationFrame(step);
          return;
        }
        raf = 0;
        reset();
      };
      raf = requestAnimationFrame(step);
    };

    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    return () => {
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      reset();
    };
  }, [targetRef]);
}