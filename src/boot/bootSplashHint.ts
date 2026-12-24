//! 主窗（胶囊宿主）启动占位的可见区提示（预 React 阶段读取，2026-12-17）。
//!
//! 停靠展开态下 Win32 区域只保留「轨道 + 面板」，页面容器仍是 544×536（垂直停靠）
//! 或 536×504（水平停靠）。预 React 的 `#boot-splash` 若按整容器居中，会被区域
//! 裁成偏心的半截（旧骨架 + 慢启动卡片被切的实际原因）。
//!
//! React 运行时（`CapsuleDock`）把面板在容器内的 CSS 像素矩形写进 localStorage；
//! `index.html` 的早期内联脚本只做白名单校验并落成 CSS 变量
//! （`data-boot-capsule="panel"` + `--boot-cap-x/y/w/h`），不在预 React 阶段重算几何。
//! 几何复用 `capsuleLayout` 的同一套常量和区域函数，不另抄一份数字。

import { capsuleContainerSize, capsuleRegionsPhysical } from "../lib/capsuleLayout";
import type { SnapEdge } from "../lib/edgeSnap";

export const BOOT_SPLASH_HINT_KEY = "taskdock.boot-capsule";

/** 面板在窗口容器内的 CSS 像素矩形（窗口局部坐标）。 */
export interface BootSplashRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BootSplashHint {
  expanded: boolean;
  edge: SnapEdge;
  panelWidth: number;
  /** 仅 `expanded === true` 时给出：启动位与恢复卡应落入的面板矩形。 */
  rect?: BootSplashRect;
}

const EDGES: readonly SnapEdge[] = ["left", "right", "top", "bottom"];

/**
 * 由当前停靠相位 / 边 / 面板宽度推导提示。
 * 只有停靠展开（`docked-revealed`）且面板矩形可放置时才返回可定位的矩形；
 * 其余相位返回 `expanded: false` 或 `null`（启动位留在容器居中，被轨道区域裁掉，不可见）。
 */
export function bootSplashHintFor(
  phase: string,
  edge: SnapEdge | null,
  panelWidth: number,
): BootSplashHint | null {
  if (!edge || !EDGES.includes(edge)) return null;
  if (phase !== "docked-revealed") return { expanded: false, edge, panelWidth };
  const container = capsuleContainerSize(edge);
  const regions = capsuleRegionsPhysical(container.w, container.h, edge, true, 1, panelWidth);
  if (!regions.panel) return { expanded: false, edge, panelWidth };
  const { x, y, w, h } = regions.panel;
  return { expanded: true, edge, panelWidth, rect: { x, y, w, h } };
}

/** 写入（或清除）提示；localStorage 不可用时静默——只影响预 React 占位的居中。 */
export function writeBootSplashHint(hint: BootSplashHint | null): void {
  try {
    if (!hint || !hint.expanded || !hint.rect) {
      localStorage.removeItem(BOOT_SPLASH_HINT_KEY);
      return;
    }
    localStorage.setItem(BOOT_SPLASH_HINT_KEY, JSON.stringify(hint));
  } catch {
    /* 隐私模式 / 存储配额：忽略 */
  }
}

/** 读取并校验提示（与 index.html 内联脚本同一套数值约束）。 */
export function readBootSplashHint(): BootSplashHint | null {
  try {
    const raw = localStorage.getItem(BOOT_SPLASH_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BootSplashHint> | null;
    if (!parsed || parsed.expanded !== true || !parsed.rect) return null;
    const { x, y, w, h } = parsed.rect;
    if (![x, y, w, h].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0)) return null;
    if (w <= 0 || h <= 0) return null;
    return parsed as BootSplashHint;
  } catch {
    return null;
  }
}