//! 图片灯箱的纯计算常量与函数：缩放边界、单档步进、平移钳制。
//! 从 ImageLightbox.tsx 拆出；不依赖 React、不发起 IPC、不含组件状态。

import { clamp } from "../../lib/bytes";

/** 绝对缩放边界：下限允许缩到很小看全貌，上限 16 倍足够看清细节。 */
export const MIN_SCALE = 0.05;
/** 绝对缩放上限（16 倍）。 */
export const MAX_SCALE = 16;
/** 单档缩放步进（工具栏按钮）。 */
export const STEP = 1.25;

/** 平移视图：缩放倍率 + 相对舞台中心的平移。 */
export interface View {
  /** 缩放倍率（1 = 实际尺寸） */
  s: number;
  /** 相对舞台中心的平移（transform-origin: center） */
  x: number;
  y: number;
}

/** 钳制：实现集中在 `lib/bytes.ts`（含 `max < min` 保护），此处保留原导出名。 */
export { clamp };

/**
 * 平移钳制：图片任一维度大于可用空间时，平移限制在「边缘不超过舞台边缘」；
 * 小于可用空间时居中（拖不出空隙）。保证图片永远不会被完全拖出可视区域。
 */
export function clampPan(v: View, nw: number, nh: number, availW: number, availH: number): View {
  const maxX = Math.max(0, (nw * v.s - availW) / 2);
  const maxY = Math.max(0, (nh * v.s - availH) / 2);
  return { ...v, x: clamp(v.x, -maxX, maxX), y: clamp(v.y, -maxY, maxY) };
}
