// 控件提示的锚点声明解析：`data-tip-*` 属性、回退文案与来源解析。
//
// 抽离动机：这些函数只回答「这个元素该显示什么提示、朝哪、隔多远、留多少边」，
// 与浮层的事件编排、定位计算无关。放在一起时，主组件的 effect 逻辑被
// 十几个 read* 函数夹在中间，看不出哪部分是状态机、哪部分是声明解析。

import type { Placement } from "@floating-ui/react";

/** 悬停多久才出现：避免鼠标路过时闪一下。 */
export const SHOW_DELAY = 350;
/** 移出多久才消失：允许鼠标从按钮移到提示条本身。 */
export const HIDE_DELAY = 90;
/** 允许锚点用 `data-tip-placement` 覆盖弹出方向；白名单之外一律按默认向上处理。 */
const TIP_PLACEMENTS = ["top", "bottom", "left", "right"] as const;
export function readPlacement(el: HTMLElement): Placement {
  const raw = el.dataset.tipPlacement?.trim() ?? "";
  return (TIP_PLACEMENTS as readonly string[]).includes(raw) ? (raw as Placement) : "top";
}
/** 气泡与锚点的默认外扩距离。 */
export const DEFAULT_OFFSET = 6;
/** `data-tip-offset` 上限：再远就不像同一个控件的提示了。 */
export const MAX_OFFSET = 64;
/** 允许锚点微调外扩距离（胶囊展开态要把气泡推到面板的可见区域内）。 */
export function readOffset(el: HTMLElement): number {
  const raw = el.dataset.tipOffset?.trim();
  if (!raw) return DEFAULT_OFFSET;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(MAX_OFFSET, Math.max(0, Math.round(n))) : DEFAULT_OFFSET;
}

/** 气泡与窗口边缘的最小留白。 */
export const VIEWPORT_PADDING = 8;
/** `data-tip-padding` 上限：再大就不是为贴边锚点服务了。 */
export const MAX_PADDING = 24;
/**
 * 允许锚点取消留白（胶囊折叠态）：窗口边缘就是翼片边缘，8px 留白会把
 * 本已放得下的紧凑气泡推进轨道，再被 `SetWindowRgn` 切掉内缘。
 */
export function readPadding(el: HTMLElement): number {
  const raw = el.dataset.tipPadding?.trim();
  if (!raw) return VIEWPORT_PADDING;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.min(MAX_PADDING, Math.max(0, Math.round(n))) : VIEWPORT_PADDING;
}
/** 紧凑气泡：字号/内边距更小，保证折叠态气泡横跨翼片厚度也能完整显示。 */
export function readCompact(el: HTMLElement): boolean {
  return el.dataset.tipCompact === "1";
}

/** 「自带可见文案」判定：textContent 含字母或数字即认为文字已说明功能。 */
export const VISIBLE_TEXT = /[\p{L}\p{N}]/u;

/**
 * 纯图标按钮的回退文案（2026-11-07）：应用里大量图标按钮只有 `aria-label`，
 * 视觉上没有任何文字。这里把它们接进同一条提示通道，避免「读屏有名字、
 * 鼠标悬停什么也没有」。只认 button / role=button，输入框与区域标签不参与。
 */
export function fallbackLabel(el: HTMLElement): string | null {
  if (el.tagName !== "BUTTON" && el.getAttribute("role") !== "button") return null;
  // 原生 title 会让浏览器自己画一条提示，再接主题化提示会出双气泡
  if (el.hasAttribute("title")) return null;
  // 有可见文字（字母/数字）就不回退：同名提示只是噪声（✓、× 等符号不算文字）
  if (VISIBLE_TEXT.test(el.textContent ?? "")) return null;
  const label = el.getAttribute("aria-label")?.trim();
  return label ? label : null;
}

export interface TipHit {
  el: HTMLElement;
  text: string;
}

/**
 * 从事件目标向上找提示来源：最近的显式 `data-tip`，或纯图标按钮的 `aria-label`。
 * `data-tip-skip` 表示该子树自带提示机制（极简标签有独立提示窗口），直接放弃，
 * 避免主窗提示与独立提示窗各弹一条。
 */
export function resolveTip(start: EventTarget | null): TipHit | null {
  let el = start instanceof Element ? (start as HTMLElement) : null;
  while (el) {
    if (el.hasAttribute("data-tip-skip")) return null;
    const explicit = el.dataset.tip?.trim();
    if (explicit) return { el, text: explicit };
    const label = fallbackLabel(el);
    if (label) return { el, text: label };
    el = el.parentElement;
  }
  return null;
}


