//! 控件提示条的定位核心（纯函数，不读 DOM、不依赖 React，可直接单测）。
//!
//! 从 TooltipLayer.tsx 拆分而来：提示层的事件编排、状态机与渲染留在原处，
//! 这里只回答「气泡应该落在哪」。边界语义见 computeTooltipPosition 的注释：
//! 无裁剪容器时按整窗视口收敛（主方向放不下返回 null 交给 Popover flip）；
//! 锚点位于裁剪容器内（胶囊面板）时按「容器内容盒 ∩ 窗口矩形」收敛，
//! 请求方向放不下自动换向，两侧都放不下时贴空间更大的一侧，绝不越界。

import type { Placement } from "@floating-ui/react";
import { clamp, resolvePopupAlignment } from "./positioning";
import { DEFAULT_OFFSET, MAX_OFFSET, VIEWPORT_PADDING } from "./tooltipReading";

export interface TipRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TipViewport {
  width: number;
  height: number;
}

/**
 * 裁剪容器矩形：锚点位于胶囊面板内时，提示气泡的可用区收窄为该面板内容盒
 * （再与窗口矩形取交集）。胶囊窗口由 Win32 `SetWindowRgn` 裁剪，落在区域外的
 * 像素不会被绘制；整窗视口收敛会把气泡推进被裁掉的部分，于是出现贴边截断。
 */
export interface TipRegion {
  left: number;
  top: number;
  width: number;
  height: number;
}

const EPSILON = 0.5;

/** 裁剪容器与窗口矩形取交集：容器局部落在 Win32 区域之外时，可用区同步收窄。 */
function intersectRegion(container: TipRegion, viewport: TipViewport): TipRegion {
  const left = Math.max(0, Math.min(container.left, viewport.width));
  const top = Math.max(0, Math.min(container.top, viewport.height));
  const right = Math.max(left, Math.min(container.left + container.width, viewport.width));
  const bottom = Math.max(top, Math.min(container.top + container.height, viewport.height));
  return { left, top, width: right - left, height: bottom - top };
}

type TipSide = "top" | "bottom" | "left" | "right";

interface TipCandidate {
  side: TipSide;
  left: number;
  top: number;
  /** 主方向净空间（已扣 padding 与 offset），用于换向与两侧都放不下时选边。 */
  mainSpace: number;
}

/** 给定方向算出气泡候选坐标与主方向净空间；不做边界收敛（收敛在后面统一做）。 */
function candidateFor(
  side: TipSide,
  anchor: TipRect,
  tip: TipRect,
  dist: number,
  region: TipRegion,
  padding: number,
): TipCandidate {
  if (side === "top") {
    return {
      side,
      left: anchor.left + anchor.width / 2 - tip.width / 2,
      top: anchor.top - dist - tip.height,
      mainSpace: anchor.top - region.top - padding - dist,
    };
  }
  if (side === "bottom") {
    return {
      side,
      left: anchor.left + anchor.width / 2 - tip.width / 2,
      top: anchor.top + anchor.height + dist,
      mainSpace: region.top + region.height - (anchor.top + anchor.height) - padding - dist,
    };
  }
  if (side === "left") {
    return {
      side,
      left: anchor.left - dist - tip.width,
      top: anchor.top + anchor.height / 2 - tip.height / 2,
      mainSpace: anchor.left - region.left - padding - dist,
    };
  }
  return {
    side,
    left: anchor.left + anchor.width + dist,
    top: anchor.top + anchor.height / 2 - tip.height / 2,
    mainSpace: region.left + region.width - (anchor.left + anchor.width) - padding - dist,
  };
}

/** 主方向是否放得下（主方向净空间 ≥ 气泡主尺寸）。 */
function candidateFits(candidate: TipCandidate, tip: TipRect, verticalSide: boolean): boolean {
  const mainSize = verticalSide ? tip.height : tip.width;
  return candidate.mainSpace >= mainSize - EPSILON;
}

/** 横跨轴以锚点居中，再收敛进可用区域（与整窗路径复用同一套对齐核心）。 */
function alignCross(
  candidate: TipCandidate,
  anchor: TipRect,
  tip: TipRect,
  region: TipRegion,
  padding: number,
  verticalSide: boolean,
): { left: number; top: number } {
  if (verticalSide) {
    const aligned = resolvePopupAlignment({
      anchorLeft: anchor.left - region.left,
      anchorWidth: anchor.width,
      popupWidth: tip.width,
      viewportWidth: region.width,
      alignment: "center",
      padding,
    });
    return { left: region.left + aligned.left, top: candidate.top };
  }
  const aligned = resolvePopupAlignment({
    anchorLeft: anchor.top - region.top,
    anchorWidth: anchor.height,
    popupWidth: tip.height,
    viewportWidth: region.height,
    alignment: "center",
    padding,
  });
  return { left: candidate.left, top: region.top + aligned.left };
}

/** 主方向坐标压进可用区域：两侧都放不下时允许压住锚点，但绝不越出区域。 */
function clampMain(
  candidate: TipCandidate,
  tip: TipRect,
  region: TipRegion,
  padding: number,
  verticalSide: boolean,
): { left: number; top: number } {
  if (verticalSide) {
    const min = region.top + padding;
    const max = Math.max(min, region.top + region.height - tip.height - padding);
    return { left: candidate.left, top: clamp(candidate.top, min, max) };
  }
  const min = region.left + padding;
  const max = Math.max(min, region.left + region.width - tip.width - padding);
  return { left: clamp(candidate.left, min, max), top: candidate.top };
}

/**
 * 提示条定位（纯函数）：
 * 1. **先居中**：top/bottom 以锚点水平中心对齐（`left + width/2 - tipWidth/2`），
 *    left/right 以锚点垂直中心对齐（`top + height/2 - tipHeight/2`）；
 *    与图标左/上对齐是错误做法，会表现为整条气泡明显偏右/偏下。
 * 2. `offset` 只改「气泡与锚点的主方向距离」，不参与居中。
 * 3. **边缘收敛**：
 *    - 无裁剪容器（轨道锚点）：主方向放不下返回 null，交给 Popover 的 flip 兜底，
 *      避免 clamp 后压住图标；横跨轴居中后收敛进整窗视口。
 *    - 有裁剪容器（面板锚点）：可用区 = 面板内容盒 ∩ 窗口矩形；请求方向放不下
 *      自动换向，两侧都放不下时贴空间更大的一侧（主方向允许压住锚点，但绝不越界）。
 * 4. 锚点/气泡尺寸为 0 或非有限值时返回 null，回退到 Popover 默认定位，不产生 NaN。
 */
export function computeTooltipPosition(
  anchor: TipRect,
  tip: TipRect,
  placement: Placement,
  offset: number,
  viewport: TipViewport,
  padding = VIEWPORT_PADDING,
  container?: TipRegion,
): { left: number; top: number } | null {
  const finite = [
    anchor.left,
    anchor.top,
    anchor.width,
    anchor.height,
    tip.width,
    tip.height,
    viewport.width,
    viewport.height,
  ].every((n) => Number.isFinite(n));
  if (!finite || anchor.width <= 0 || anchor.height <= 0 || tip.width <= 0 || tip.height <= 0) {
    return null;
  }
  const dist = Number.isFinite(offset) ? Math.min(MAX_OFFSET, Math.max(0, offset)) : DEFAULT_OFFSET;
  const verticalSide = placement.startsWith("top") || placement.startsWith("bottom");

  // 无裁剪容器（轨道锚点等）：沿用既有整窗视口规则——主方向放不下返回 null，
  // 交给 Popover 的 flip 兜底，避免 clamp 后压住图标。
  if (!container) {
    if (verticalSide) {
      const top = placement.startsWith("top")
        ? anchor.top - dist - tip.height
        : anchor.top + anchor.height + dist;
      // 主方向放不下不 clamp（clamp 会压住图标），交给 flip 换边
      if (top < padding || top + tip.height > viewport.height - padding) return null;
      // 横跨轴中心对齐 + 边界收敛走统一定位核心（start/center/end 只有一套实现）
      const aligned = resolvePopupAlignment({
        anchorLeft: anchor.left,
        anchorWidth: anchor.width,
        popupWidth: tip.width,
        viewportWidth: viewport.width,
        alignment: "center",
        padding,
      });
      return { left: Math.round(aligned.left), top: Math.round(top) };
    }

    const left = placement.startsWith("left")
      ? anchor.left - dist - tip.width
      : anchor.left + anchor.width + dist;
    if (left < padding || left + tip.width > viewport.width - padding) return null;
    const aligned = resolvePopupAlignment({
      anchorLeft: anchor.top,
      anchorWidth: anchor.height,
      popupWidth: tip.height,
      viewportWidth: viewport.height,
      alignment: "center",
      padding,
    });
    return { left: Math.round(left), top: Math.round(aligned.left) };
  }

  // 裁剪容器：可用区 = 面板内容盒 ∩ 窗口矩形。先按请求方向放，放不下自动换向；
  // 两侧都放不下时贴空间更大的一侧（主方向允许压住锚点，但绝不越出可用区）。
  const region = intersectRegion(container, viewport);
  const requested: TipSide = verticalSide
    ? placement.startsWith("top")
      ? "top"
      : "bottom"
    : placement.startsWith("left")
      ? "left"
      : "right";
  const opposite: TipSide =
    requested === "top"
      ? "bottom"
      : requested === "bottom"
        ? "top"
        : requested === "left"
          ? "right"
          : "left";

  const req = candidateFor(requested, anchor, tip, dist, region, padding);
  const opp = candidateFor(opposite, anchor, tip, dist, region, padding);
  const reqFits = candidateFits(req, tip, verticalSide);
  const oppFits = candidateFits(opp, tip, verticalSide);

  let chosen: TipCandidate;
  if (reqFits) chosen = req;
  else if (oppFits) chosen = opp;
  else chosen = req.mainSpace >= opp.mainSpace ? req : opp;

  const cross = alignCross(chosen, anchor, tip, region, padding, verticalSide);
  const final = reqFits || oppFits ? cross : clampMain(chosen, tip, region, padding, verticalSide);
  return { left: Math.round(final.left), top: Math.round(final.top) };
}
