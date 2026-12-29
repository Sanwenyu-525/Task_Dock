//! 远程控制指针/滚轮 → 协议输入的纯映射（无 DOM、无 React，便于单测锁行为）。
//!
//! 坐标全部归一化到 0..1（相对当前显示画面矩形），手机原生端按真实屏幕像素还原。
//! 输出必须满足桌面端 `validate_input` 与手机端读线程的协议约束：
//! - tap / long：x、y ∈ [0,1]；
//! - long：ms ∈ [400, 2000]；
//! - swipe：pts 2..64 个 [x,y] ∈ [0,1]^2，ms ∈ [20, 2000]。

import type { MobileControlInput } from "../../../lib/contracts/models";

export interface PointerSample {
  /** 归一化坐标 0..1 */
  x: number;
  y: number;
  /** 毫秒时间戳（performance.now() / Date.now() 均可，只用于差值） */
  t: number;
}

/** 指针移动小于该值（相对画面边长）视为点击/长按，而不是滑动。 */
export const TAP_MOVE_THRESHOLD = 0.012;
/** 按住多久算长按（>= 该值且未移动）。 */
export const LONG_PRESS_MIN_MS = 600;
export const LONG_PRESS_MAX_MS = 2_000;
export const SWIPE_MIN_POINTS = 2;
export const SWIPE_MAX_POINTS = 64;
export const SWIPE_MIN_MS = 20;
export const SWIPE_MAX_MS = 2_000;
/** 滚轮单次累计增量小于该值忽略（触控板细碎惯性滚动）。 */
export const WHEEL_MIN_DELTA = 4;

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function round4(value: number): number {
  return Math.round(clamp01(value) * 10_000) / 10_000;
}

/** 把浏览器客户端坐标换算成相对画面矩形的 0..1 坐标；矩形无效返回 null。 */
export function normalizeClientPoint(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
): { x: number; y: number } | null {
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return {
    x: round4((clientX - rect.left) / rect.width),
    y: round4((clientY - rect.top) / rect.height),
  };
}

/** 抽稀到最多 maxPoints 个点，保留首尾与等距采样。 */
function simplifyPath(samples: PointerSample[], maxPoints: number): [number, number][] {
  const points: [number, number][] = [];
  if (samples.length <= maxPoints) {
    for (const sample of samples) points.push([round4(sample.x), round4(sample.y)]);
    return points;
  }
  const lastIndex = samples.length - 1;
  for (let i = 0; i < maxPoints; i += 1) {
    const index = Math.round((i * lastIndex) / (maxPoints - 1));
    const sample = samples[index];
    points.push([round4(sample.x), round4(sample.y)]);
  }
  return points;
}

/**
 * 把一次完整按下—移动—抬起（或取消）的采样序列归类为 tap / long / swipe。
 * 输入不足（空序列）返回 null。
 */
export function classifyPointerGesture(samples: PointerSample[]): MobileControlInput | null {
  if (samples.length === 0) return null;
  const first = samples[0];
  const last = samples[samples.length - 1];
  const startX = round4(first.x);
  const startY = round4(first.y);
  const durationMs = Math.max(0, last.t - first.t);

  let maxDistance = 0;
  for (const sample of samples) {
    const dx = sample.x - first.x;
    const dy = sample.y - first.y;
    const distance = Math.hypot(dx, dy);
    if (distance > maxDistance) maxDistance = distance;
  }

  if (maxDistance < TAP_MOVE_THRESHOLD) {
    if (durationMs >= LONG_PRESS_MIN_MS) {
      return {
        t: "long",
        x: startX,
        y: startY,
        ms: Math.round(clamp(durationMs, LONG_PRESS_MIN_MS, LONG_PRESS_MAX_MS)),
      };
    }
    return { t: "tap", x: startX, y: startY };
  }

  let pts = simplifyPath(samples, SWIPE_MAX_POINTS);
  // 起止坐标四舍五入后可能重合：至少保留两个不同点，否则退化为点击。
  if (pts.length < SWIPE_MIN_POINTS || (pts[0][0] === pts[1][0] && pts[0][1] === pts[1][1])) {
    return { t: "tap", x: startX, y: startY };
  }
  if (pts.length > SWIPE_MAX_POINTS) pts = pts.slice(0, SWIPE_MAX_POINTS);
  return {
    t: "swipe",
    pts,
    ms: Math.round(clamp(Math.max(durationMs, SWIPE_MIN_MS), SWIPE_MIN_MS, SWIPE_MAX_MS)),
  };
}

/**
 * 鼠标滚轮 → 垂直滑动（手指方向）：
 * - deltaY > 0（向下滚，看下面内容）→ 手指从下往上滑（起点 y 大、终点 y 小）；
 * - deltaY < 0（向上滚）→ 手指从上往下滑。
 * 幅度限制在画面中线附近的 0.08..0.6 区间，避免一滚就滑出屏幕。
 */
export function wheelToSwipe(deltaY: number): MobileControlInput | null {
  if (!Number.isFinite(deltaY) || Math.abs(deltaY) < WHEEL_MIN_DELTA) return null;
  const sign = deltaY > 0 ? 1 : -1;
  const magnitude = Math.abs(deltaY);
  const distance = clamp((magnitude / 800) * 0.5, 0.08, 0.6);
  const startY = clamp(0.5 + (distance / 2) * sign, 0.05, 0.95);
  const endY = clamp(0.5 - (distance / 2) * sign, 0.05, 0.95);
  const ms = Math.round(clamp(140 + magnitude * 0.6, 120, 600));
  return {
    t: "swipe",
    pts: [
      [0.5, round4(startY)],
      [0.5, round4(endY)],
    ],
    ms,
  };
}

/** 已知的受控会话结束原因（用于界面文案键）。 */
export type ControlEndedReason =
  | "stopped"
  | "user_cancelled"
  | "auth_cancelled"
  | "auth_timeout"
  | "auth_failed"
  | "projection_denied"
  | "grant_expired"
  | "request_expired"
  | "idle_timeout"
  | "max_duration"
  | "connection_closed"
  | "device_locked"
  | "blocked_window"
  | "accessibility_unavailable"
  | "injection_failed"
  | "injection_cancelled"
  | "protocol_violation";

/** 已知结束原因原样返回，未知原因返回空串由 UI 兜底展示原文。 */
export function controlEndedReasonKind(error: string | null | undefined): ControlEndedReason | "" {
  switch (error) {
    case "stopped":
    case "user_cancelled":
    case "auth_cancelled":
    case "auth_timeout":
    case "auth_failed":
    case "projection_denied":
    case "grant_expired":
    case "request_expired":
    case "idle_timeout":
    case "max_duration":
    case "connection_closed":
    case "device_locked":
    case "blocked_window":
    case "accessibility_unavailable":
    case "injection_failed":
    case "injection_cancelled":
    case "protocol_violation":
      return error;
    default:
      return "";
  }
}