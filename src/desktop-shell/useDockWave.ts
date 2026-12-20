//! Dock 波浪放大（Dock Magnification Wave）：鼠标滑过时推动一个跟随指针的局部凸起，
//! 按升余弦衰减、邻位按缩放积分推开、图标以底部为锚点向上生长。
//! 与原型 output/taskbar-beautify.html 的 Dock 交互保持一致；尊重减少动态效果偏好。

import { useEffect, type RefObject } from "react";

interface WaveItem {
  el: HTMLElement;
  left: number;
  center: number;
  width: number;
}

const RADIUS = 118;
const LIFT = 5;
const MAX_GAIN = 0.46;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function useDockWave(hostRef: RefObject<HTMLElement | null>, itemCount: number, paused = false): void {
  useEffect(() => {
    const host = hostRef.current;
    if (!host || itemCount <= 0 || paused) return;
    if (typeof window === "undefined" || typeof requestAnimationFrame !== "function") return;
    if (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      return;
    }

    const pill = host.closest(".ds-dock-pill") as HTMLElement | null;
    let items: WaveItem[] = [];
    let minFocus = 0;
    let maxFocus = 0;
    let raf = 0;
    let active = false;
    let focus = 0;
    let targetFocus = 0;
    let amp = 0;
    let targetAmp = 0;
    let lastFrame = 0;

    const measure = () => {
      const hostRect = host.getBoundingClientRect();
      items = Array.from(host.querySelectorAll<HTMLElement>(".ds-dock-btn")).map((el) => {
        const rect = el.getBoundingClientRect();
        const left = rect.left - hostRect.left;
        return { el, left, center: left + rect.width / 2, width: rect.width };
      });
      if (items.length > 0) {
        minFocus = items[0].center;
        maxFocus = items[items.length - 1].center;
      }
    };

    const render = () => {
      if (items.length === 0) return;
      const scales = items.map((item) => {
        const u = Math.abs(item.center - focus) / RADIUS;
        const bell = u >= 1 ? 0 : 0.5 * (1 + Math.cos(Math.PI * u));
        return { s: 1 + MAX_GAIN * amp * bell, bell };
      });
      const totalExcess = items.reduce((sum, item, index) => sum + item.width * (scales[index].s - 1), 0);
      let cumulative = 0;
      const baseLeft0 = items[0].left;
      items.forEach((item, index) => {
        const { s, bell } = scales[index];
        const newWidth = item.width * s;
        const targetLeft = baseLeft0 - totalExcess / 2 + (item.left - baseLeft0) + cumulative;
        const tx = targetLeft + newWidth / 2 - item.center;
        const ty = -LIFT * amp * bell;
        item.el.style.transform = `translate3d(${tx.toFixed(2)}px, ${ty.toFixed(2)}px, 0) scale(${s.toFixed(4)})`;
        item.el.style.setProperty("--wave-inv", (1 / s).toFixed(4));
        item.el.style.zIndex = String(6 + Math.round(bell * 8));
        cumulative += newWidth - item.width;
      });
    };

    const reset = () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      active = false;
      amp = 0;
      targetAmp = 0;
      pill?.classList.remove("wave-active");
      for (const item of items) {
        item.el.style.removeProperty("transform");
        item.el.style.removeProperty("z-index");
        item.el.style.removeProperty("--wave-inv");
        item.el.style.removeProperty("will-change");
      }
      items = [];
    };

    const tick = (now: number) => {
      if (!active) return;
      const dt = Math.min(0.05, Math.max(0.008, (now - (lastFrame || now)) / 1000));
      lastFrame = now;
      const focusK = 1 - Math.exp(-dt / 0.045);
      const ampK = 1 - Math.exp(-dt / (targetAmp ? 0.075 : 0.13));
      focus += (targetFocus - focus) * focusK;
      amp += (targetAmp - amp) * ampK;
      if (targetAmp === 0 && amp < 0.004) {
        reset();
        return;
      }
      render();
      raf = requestAnimationFrame(tick);
    };

    const move = (pointerX: number) => {
      if (!active) {
        measure();
        if (items.length === 0) return;
        const start = clamp(pointerX, minFocus, maxFocus);
        focus = start;
        targetFocus = start;
        amp = 0;
        targetAmp = 1;
        active = true;
        lastFrame = 0;
        pill?.classList.add("wave-active");
        raf = requestAnimationFrame(tick);
        return;
      }
      targetFocus = clamp(pointerX, minFocus, maxFocus);
      targetAmp = 1;
    };

    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const hostRect = host.getBoundingClientRect();
      move(event.clientX - hostRect.left);
    };
    const onPointerLeave = () => {
      targetAmp = 0;
    };
    const onResize = () => reset();

    host.addEventListener("pointermove", onPointerMove);
    host.addEventListener("pointerleave", onPointerLeave);
    window.addEventListener("resize", onResize);
    return () => {
      host.removeEventListener("pointermove", onPointerMove);
      host.removeEventListener("pointerleave", onPointerLeave);
      window.removeEventListener("resize", onResize);
      reset();
    };
  }, [hostRef, itemCount, paused]);
}