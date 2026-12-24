//! 提示条定位纯函数测试：裁剪容器（胶囊面板）收敛、换向与兜底，以及折叠态翼片锚点。
//!
//! 与 `CapsuleRail.tooltip.test.tsx` 的分工：那边锁定轨道锚点的真实几何契约；
//! 这里锁定「面板锚点的可用区收窄规则」——气泡不越出给定可用区、方向合理。

import { describe, expect, it } from "vitest";
import { computeTooltipPosition, type TipRegion } from "./TooltipLayer";

const TIP = { left: 0, top: 0, width: 120, height: 28 };

/** 面板可见区：left=200, top=60, 340×440。 */
const PANEL: TipRegion = { left: 200, top: 60, width: 340, height: 440 };
const VIEWPORT = { width: 1280, height: 800 };

/** 气泡矩形是否完整落在可用区内（留 0.5px 抗锯齿余量）。 */
function inside(
  pos: { left: number; top: number },
  region: TipRegion,
  tip: { width: number; height: number },
  padding: number,
): boolean {
  return (
    pos.left >= region.left + padding - 0.5 &&
    pos.top >= region.top + padding - 0.5 &&
    pos.left + tip.width <= region.left + region.width - padding + 0.5 &&
    pos.top + tip.height <= region.top + region.height - padding + 0.5
  );
}

describe("面板锚点：可用区收窄为面板内容盒", () => {
  it("贴右缘：气泡横跨轴收敛进面板右边界，不越出可用区", () => {
    const anchor = { left: 470, top: 200, width: 32, height: 32 };
    const pos = computeTooltipPosition(anchor, TIP, "top", 6, VIEWPORT, 8, PANEL);
    expect(pos).not.toBeNull();
    expect(inside(pos!, PANEL, TIP, 8)).toBe(true);
    // 锚点中心 486，气泡宽 120：居中会落到 426–546，越出面板右缘 540，必须被夹回
    expect(pos!.left + TIP.width).toBeLessThanOrEqual(PANEL.left + PANEL.width - 8 + 0.5);
  });

  it("贴首行（顶部）：上方放不下自动翻到下方，仍落在面板内", () => {
    const anchor = { left: 300, top: 68, width: 32, height: 32 };
    const pos = computeTooltipPosition(anchor, TIP, "top", 6, VIEWPORT, 8, PANEL);
    expect(pos).not.toBeNull();
    expect(inside(pos!, PANEL, TIP, 8)).toBe(true);
    // 翻到下方：气泡顶边在锚点底边 + offset 之外
    expect(pos!.top).toBeGreaterThanOrEqual(anchor.top + anchor.height + 6 - 0.5);
  });

  it("面板过短、两侧都放不下：贴空间更大一侧，压住锚点但不越界", () => {
    const shortPanel: TipRegion = { left: 200, top: 60, width: 340, height: 60 };
    const anchor = { left: 300, top: 78, width: 32, height: 32 };
    const pos = computeTooltipPosition(anchor, TIP, "top", 6, VIEWPORT, 8, shortPanel);
    expect(pos).not.toBeNull();
    expect(inside(pos!, shortPanel, TIP, 8)).toBe(true);
  });
});

describe("折叠态 56px 翼片锚点（无裁剪容器，沿用整窗视口）", () => {
  it("沿翼片方向弹出，横跨轴居中后落在 56px 厚度带内", () => {
    const wing = { width: 536, height: 56 };
    const anchor = { left: 100, top: 10, width: 36, height: 36 };
    const pos = computeTooltipPosition(anchor, TIP, "right", 6, wing, 8);
    expect(pos).not.toBeNull();
    expect(pos!.top).toBeGreaterThanOrEqual(0);
    expect(pos!.top + TIP.height).toBeLessThanOrEqual(wing.height);
    // 垂直中心对齐：气泡中心与图标中心偏差 ≤1px
    expect(Math.abs(pos!.top + TIP.height / 2 - (anchor.top + anchor.height / 2))).toBeLessThanOrEqual(1);
  });

  it("整窗视口路径保持既有行为：主方向放不下返回 null（交 Popover flip 兜底）", () => {
    const anchor = { left: VIEWPORT.width - 36, top: 400, width: 36, height: 36 };
    expect(computeTooltipPosition(anchor, TIP, "right", 6, VIEWPORT, 8)).toBeNull();
  });
});
