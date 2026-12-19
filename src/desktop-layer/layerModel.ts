//! 桌面层的纯函数：时钟节奏、时间格式、工作区留白。不依赖 DOM 与 Tauri，可单测。

import type { LocaleCode } from "../i18n";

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
}

/**
 * 主屏工作区（物理像素）换算成窗口内的右、下留白（CSS px）：
 * 桌面层铺满整个主屏，但任务栏盖住的那一条看不见，胶囊要让开它。
 * 读不到工作区时留白为 0。
 */
export function workAreaInsets(
  workArea: [number, number, number, number] | null | undefined,
  viewport: { width: number; height: number; dpr: number },
): Insets {
  if (!workArea || viewport.width <= 0 || viewport.height <= 0 || !(viewport.dpr > 0)) {
    return { right: 0, bottom: 0 };
  }
  const clamp = (value: number, max: number) => Math.min(Math.max(value, 0), max);
  return {
    right: clamp(viewport.width - workArea[2] / viewport.dpr, viewport.width),
    bottom: clamp(viewport.height - workArea[3] / viewport.dpr, viewport.height),
  };
}
