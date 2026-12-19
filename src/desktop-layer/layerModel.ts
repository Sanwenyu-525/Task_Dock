//! 桌面层的纯函数：时钟节奏、时间格式、工作区留白、场景清单与专注倒计时推算。
//! 不依赖 DOM 与 Tauri，可单测。

import type { LocaleCode } from "../i18n";
import type { DesktopLayerScene } from "../lib/bridge/desktopLayer";

const MS_PER_MINUTE = 60_000;

/** 距下一个分钟边界的毫秒数；下限 50ms，避免恰好落在边界上时排入 0 延时。 */
export function msUntilNextMinute(now: number): number {
  const passed = ((now % MS_PER_MINUTE) + MS_PER_MINUTE) % MS_PER_MINUTE;
  return Math.max(50, MS_PER_MINUTE - passed);
}

export interface ClockLabel {
  time: string;
  date: string;
}

export function formatClock(now: number, locale: LocaleCode): ClockLabel {
  const date = new Date(now);
  return {
    time: new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit" }).format(date),
    date: new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", weekday: "short" }).format(date),
  };
}

export interface Insets {
  right: number;
  bottom: number;
  /** 顶边留白（工作区顶部可能扣除其他任务栏/停靠区）。 */
  top: number;
}

/**
 * 主屏工作区（物理像素）换算成窗口内的右、下、顶留白（CSS px）：
 * 桌面层铺满整个主屏，但任务栏盖住的那一条看不见，胶囊要让开它。
 * 读不到工作区时留白为 0。
 */
export function workAreaInsets(
  workArea: [number, number, number, number] | null | undefined,
  viewport: { width: number; height: number; dpr: number },
): Insets {
  if (!workArea || viewport.width <= 0 || viewport.height <= 0 || !(viewport.dpr > 0)) {
    return { right: 0, bottom: 0, top: 0 };
  }
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
  return {
    right: clamp(viewport.width - workArea[2] / viewport.dpr, viewport.width),
    bottom: clamp(viewport.height - workArea[3] / viewport.dpr, viewport.height),
    top: clamp(workArea[1] / viewport.dpr, viewport.height),
  };
}

/** 场景顺序（与后端 Scene 枚举一致）；专注场景会收起搜索入口与拉手。 */
export const LAYER_SCENES: readonly DesktopLayerScene[] = [
  "daily",
  "coding",
  "writing",
  "focus",
];

/** 专注剩余毫秒（展示级推算）：只有 focusing/break 才递减，下限 0。 */
export function remainingMs(
  active: { state: string; remaining_ms: number } | null,
  snapshotAt: number,
  now: number,
): number | null {
  if (!active) return null;
  const running = active.state === "focusing" || active.state === "break";
  if (!running) return Math.max(0, active.remaining_ms);
  return Math.max(0, active.remaining_ms - Math.max(0, now - snapshotAt));
}

/** mm:ss；超过 1 小时显示 h:mm:ss。 */
export function formatRemaining(ms: number | null): string {
  if (ms == null) return "--:--";
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}