//! 图片灯箱的缩放 / 平移 / 舞台交互 Hook：适应窗口、指针中心缩放、拖拽平移、
//! 舞台尺寸跟随、双击切换、遮罩点击判定。
//! 从 ImageLightbox.tsx 拆出；只维护视图几何状态与舞台原生事件监听，
//! 不发起 IPC、不处理分组切换与另存为。

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import {
  clamp,
  clampPan,
  MAX_SCALE,
  MIN_SCALE,
  STEP,
  type View,
} from "./ImageLightbox.math";

export interface LightboxNaturalSize {
  w: number;
  h: number;
}

export interface UseZoomPanResult {
  stageRef: RefObject<HTMLDivElement | null>;
  imgRef: RefObject<HTMLImageElement | null>;
  natural: LightboxNaturalSize | null;
  view: View;
  isFit: boolean;
  /** 清掉上一张的缩放/平移并恢复「适应窗口」态。 */
  resetPreview: () => void;
  fitAll: (nw: number, nh: number) => void;
  zoomStep: (dir: 1 | -1) => void;
  setActualCenter: () => void;
  onImgLoad: () => void;
  onStageClick: (e: React.MouseEvent) => void;
  onDoubleClick: (e: React.MouseEvent) => void;
}

export function useZoomPan(onClose: () => void): UseZoomPanResult {
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const [natural, setNatural] = useState<LightboxNaturalSize | null>(null);
  const [view, setView] = useState<View>({ s: 1, x: 0, y: 0 });
  const [isFit, setIsFit] = useState(true);
  const viewRef = useRef(view);
  viewRef.current = view;
  /** 本次指针按下是否发生过真实位移：拖拽结束浏览器仍会补一次 click，不能当成「点遮罩关闭」。 */
  const movedRef = useRef(false);
  /**
   * 本次手势按下时的 target。
   *
   * 拖拽用了 setPointerCapture，指针捕获会把后续 click 的 target 重定向到捕获元素（舞台），
   * 于是「点在图片上」的 click 也会以舞台为 target —— 只看 e.target 会把点图片误判成点遮罩。
   * 因此以 pointerdown 的落点为准；没有 pointerdown（键盘/程序化 click）时才退回 e.target。
   */
  const pressTargetRef = useRef<EventTarget | null>(null);

  /** 清掉上一张的缩放/平移并恢复「适应窗口」态。 */
  const resetPreview = useCallback(() => {
    setNatural(null);
    setView({ s: 1, x: 0, y: 0 });
    setIsFit(true);
    movedRef.current = false;
    pressTargetRef.current = null;
  }, []);

  /** 当前可用空间（舞台内容区减去左右/上下内边距，多图模式给箭头留出空间）。 */
  const avail = useCallback(() => {
    const el = stageRef.current;
    if (!el) return { w: 0, h: 0, padX: 0, padY: 0 };
    const cs = getComputedStyle(el);
    const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
    const padY = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
    return {
      w: Math.max(1, el.clientWidth - padX),
      h: Math.max(1, el.clientHeight - padY),
      padX: parseFloat(cs.paddingLeft) || 0,
      padY: parseFloat(cs.paddingTop) || 0,
    };
  }, []);

  const fitScale = useCallback(
    (nw: number, nh: number) => {
      const { w, h } = avail();
      if (nw <= 0 || nh <= 0) return 1;
      // 不上采样：小图按实际尺寸展示，大图缩到完整可见
      return Math.min(w / nw, h / nh, 1);
    },
    [avail],
  );

  /** 以舞台坐标 p 为不动点缩放到 ns。 */
  const zoomAt = useCallback(
    (px: number, py: number, ns: number, nw: number, nh: number) => {
      const { w, h, padX, padY } = avail();
      setView((v) => {
        const s2 = clamp(ns, MIN_SCALE, MAX_SCALE);
        const cx = px - w / 2 - padX;
        const cy = py - h / 2 - padY;
        const k = s2 / v.s;
        return clampPan({ s: s2, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k }, nw, nh, w, h);
      });
      setIsFit(false);
    },
    [avail],
  );

  const fitAll = useCallback(
    (nw: number, nh: number) => {
      const s = fitScale(nw, nh);
      setView({ s, x: 0, y: 0 });
      setIsFit(true);
    },
    [fitScale],
  );

  // 图片解码完成：记录原始尺寸并进入适应窗口
  const onImgLoad = () => {
    const img = imgRef.current;
    if (!img || !img.naturalWidth) return;
    const size = { w: img.naturalWidth, h: img.naturalHeight };
    setNatural(size);
    fitAll(size.w, size.h);
  };

  // 舞台尺寸变化：适应态重算适应比例；缩放态钳制平移防止图片跑丢
  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el || !natural) return;
    const ro = new ResizeObserver(() => {
      if (isFit) {
        fitAll(natural.w, natural.h);
      } else {
        const { w, h } = avail();
        setView((v) => clampPan(v, natural.w, natural.h, w, h));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [natural, isFit, fitAll, avail]);

  // 滚轮缩放：React 根节点对 wheel 是 passive 监听，preventDefault 必须自己挂原生事件
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !natural) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
      if (dy === 0) return;
      const rect = el.getBoundingClientRect();
      const factor = Math.exp(-dy * 0.0015);
      const v = viewRef.current;
      zoomAt(e.clientX - rect.left, e.clientY - rect.top, v.s * factor, natural.w, natural.h);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [natural, zoomAt]);

  // 拖拽平移：Pointer Events + capture，兼容触摸板/触摸屏
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !natural) return;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let startX = 0;
    let startY = 0;
    const down = (e: PointerEvent) => {
      if (e.button !== 0) return;
      // 切换箭头不参与拖拽：记录落点即可，避免把点按钮误判成「点遮罩关闭」
      if ((e.target as HTMLElement | null)?.closest?.("[data-clip-lightbox-nav]")) {
        movedRef.current = false;
        pressTargetRef.current = e.target;
        return;
      }
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      startX = e.clientX;
      startY = e.clientY;
      movedRef.current = false;
      pressTargetRef.current = e.target;
      el.setPointerCapture(e.pointerId);
      el.classList.add("dragging");
    };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      // 4px 以内视为点击抖动：不认定为拖拽，否则点遮罩关闭会被误吞
      if (Math.abs(e.clientX - startX) + Math.abs(e.clientY - startY) > 4) movedRef.current = true;
      const { w, h } = avail();
      setView((v) => clampPan({ ...v, x: v.x + dx, y: v.y + dy }, natural.w, natural.h, w, h));
      setIsFit(false);
    };
    const up = (e: PointerEvent) => {
      dragging = false;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
      el.classList.remove("dragging");
    };
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    return () => {
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
    };
  }, [natural, avail]);

  const zoomStep = (dir: 1 | -1) => {
    if (!natural) return;
    const el = stageRef.current;
    const rect = el?.getBoundingClientRect();
    const cx = rect ? rect.width / 2 : 0;
    const cy = rect ? rect.height / 2 : 0;
    zoomAt(cx, cy, view.s * (dir > 0 ? STEP : 1 / STEP), natural.w, natural.h);
  };

  const toggleActual = (px: number, py: number) => {
    if (!natural) return;
    if (isFit) {
      zoomAt(px, py, 1, natural.w, natural.h);
    } else {
      fitAll(natural.w, natural.h);
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    const el = stageRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    toggleActual(e.clientX - rect.left, e.clientY - rect.top);
  };

  /**
   * 点击遮罩关闭：只有「按下」与「抬起后那次 click」都落在舞台空白处才算遮罩。
   * 图片本体、加载中/缺失提示、工具栏与缩放控件都不是舞台；拖拽平移结束时浏览器补发的
   * 那一次 click 也不算（movedRef）。指针捕获会把 click 的 target 改成舞台，
   * 所以起手位置以 pointerdown 的 target 为准。
   */
  const onStageClick = (e: React.MouseEvent) => {
    if (movedRef.current) return;
    const pressTarget = pressTargetRef.current;
    pressTargetRef.current = null;
    const onBackdrop = pressTarget
      ? pressTarget === stageRef.current
      : e.target === stageRef.current;
    if (onBackdrop) onClose();
  };

  /** 「实际尺寸」按钮：总是切到 100%（fit↔1 的往复切换由双击承担）。 */
  const setActualCenter = () => {
    if (!natural) return;
    const el = stageRef.current;
    const rect = el?.getBoundingClientRect();
    zoomAt(rect ? rect.width / 2 : 0, rect ? rect.height / 2 : 0, 1, natural.w, natural.h);
  };

  return {
    stageRef,
    imgRef,
    natural,
    view,
    isFit,
    resetPreview,
    fitAll,
    zoomStep,
    setActualCenter,
    onImgLoad,
    onStageClick,
    onDoubleClick,
  };
}
