//! 受控画面覆盖层：在投屏图像上精确覆盖一层指针事件面，把点击 / 长按 / 滑动 /
//! 滚轮翻译成 `mobileControlSend` 的归一化输入。
//!
//! 只有受控会话处于 `active` 且当前画面属于受控模式时才挂载事件面；只读投屏
//! 不拦截任何指针、不发送输入。图像仍走 <img> 的 contain 布局，覆盖层与图像
//! 同尺寸（外层 inline-flex 包裹），因此坐标换算与用户看到的画面一一对应。

import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from "react";

import type { MobileControlInput } from "../../../lib/contracts/models";
import {
  classifyPointerGesture,
  normalizeClientPoint,
  wheelToSwipe,
  type PointerSample,
} from "./controlMapping";

export interface MobileControlSurfaceProps {
  src: string;
  alt: string;
  /** 覆盖层无障碍名称（由调用方按当前语言传入）。 */
  overlayLabel: string;
  /** 是否允许发送输入；false 时只是普通画面，不挂事件面。 */
  enabled: boolean;
  onSend: (input: MobileControlInput) => void | Promise<unknown>;
}

interface ActiveGesture {
  pointerId: number;
  samples: PointerSample[];
}

const MAX_RAW_SAMPLES = 256;
/** 鼠标滚轮一档（100 左右）直接发；触控板细碎滚动累计到该值再发。 */
const WHEEL_IMMEDIATE_FLUSH = 40;

function eventTime(event: { timeStamp?: number }): number {
  if (typeof event.timeStamp === "number" && Number.isFinite(event.timeStamp) && event.timeStamp > 0) {
    return event.timeStamp;
  }
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function MobileControlSurface({ src, alt, overlayLabel, enabled, onSend }: MobileControlSurfaceProps) {
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const gestureRef = useRef<ActiveGesture | null>(null);
  const enabledRef = useRef(enabled);
  const onSendRef = useRef(onSend);
  enabledRef.current = enabled;
  onSendRef.current = onSend;

  useEffect(() => {
    const element = overlayRef.current;
    if (!enabled || !element) {
      gestureRef.current = null;
      return;
    }
    let accumulated = 0;
    let timer: number | null = null;

    const flush = () => {
      if (timer != null) {
        window.clearTimeout(timer);
        timer = null;
      }
      const delta = accumulated;
      accumulated = 0;
      if (!enabledRef.current) return;
      const input = wheelToSwipe(delta);
      if (input) void onSendRef.current(input);
    };

    const handleWheel = (event: WheelEvent) => {
      if (!enabledRef.current) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      accumulated += event.deltaY * unit;
      if (Math.abs(accumulated) >= WHEEL_IMMEDIATE_FLUSH) {
        flush();
        return;
      }
      if (timer == null) {
        timer = window.setTimeout(flush, 90);
      }
    };

    element.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      element.removeEventListener("wheel", handleWheel);
      if (timer != null) window.clearTimeout(timer);
      gestureRef.current = null;
    };
  }, [enabled]);

  const pointFromEvent = (event: ReactPointerEvent<HTMLDivElement>): PointerSample | null => {
    const rect = event.currentTarget.getBoundingClientRect();
    const point = normalizeClientPoint(event.clientX, event.clientY, rect);
    if (!point) return null;
    return { ...point, t: eventTime(event.nativeEvent) };
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!enabledRef.current) return;
    if (event.pointerType === "mouse" && event.button !== 0) return;
    const first = pointFromEvent(event);
    if (!first) return;
    event.preventDefault();
    const pointerId = event.pointerId ?? 1;
    try {
      event.currentTarget.setPointerCapture?.(pointerId);
    } catch {
      // jsdom / 旧 WebView 不支持指针捕获时忽略，不影响窗口内手势。
    }
    gestureRef.current = { pointerId, samples: [first] };
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== (event.pointerId ?? 1)) return;
    const sample = pointFromEvent(event);
    if (!sample) return;
    const last = gesture.samples[gesture.samples.length - 1];
    const movedEnough = Math.hypot(sample.x - last.x, sample.y - last.y) >= 0.002;
    const elapsedEnough = sample.t - last.t >= 24;
    if (!movedEnough && !elapsedEnough) return;
    if (gesture.samples.length >= MAX_RAW_SAMPLES) {
      gesture.samples[gesture.samples.length - 1] = sample;
    } else {
      gesture.samples.push(sample);
    }
  };

  const finishGesture = (event: ReactPointerEvent<HTMLDivElement>, send: boolean) => {
    const gesture = gestureRef.current;
    if (!gesture || gesture.pointerId !== (event.pointerId ?? 1)) return;
    gestureRef.current = null;
    try {
      event.currentTarget.releasePointerCapture?.(gesture.pointerId);
    } catch {
      // 同上：忽略不支持捕获的环境。
    }
    if (!send || !enabledRef.current) return;
    const sample = pointFromEvent(event);
    if (sample) gesture.samples.push(sample);
    const input = classifyPointerGesture(gesture.samples);
    if (input) void onSendRef.current(input);
  };

  return (
    <div className="mobile-control-surface">
      <img src={src} alt={alt} draggable={false} onDragStart={(event) => event.preventDefault()} />
      {enabled ? (
        <div
          ref={overlayRef}
          className="mobile-control-overlay"
          data-testid="mobile-control-overlay"
          role="application"
          aria-label={overlayLabel}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={(event) => finishGesture(event, true)}
          onPointerCancel={(event) => finishGesture(event, false)}
          onContextMenu={(event) => event.preventDefault()}
        />
      ) : null}
    </div>
  );
}