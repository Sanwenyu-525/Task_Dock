//! 分类胶囊几何单测：与 Rust `capsule_regions` 同一组数字（跨端契约）。

import { describe, expect, it } from "vitest";
import {
  CAPSULE_GAP_CSS,
  PANEL_HEIGHT_CSS,
  PANEL_MAX_WIDTH_CSS,
  PANEL_MIN_WIDTH_CSS,
  PANEL_RADIUS_CSS,
  PANEL_WIDTH_CSS,
  RAIL_MAX_SLOTS,
  RAIL_QUICK_SLOTS,
  RAIL_SHOULDER_CSS,
  RAIL_LENGTH_CSS,
  RAIL_THICKNESS_CSS,
  alongCenterOf,
  capsuleContainerSize,
  capsuleRegionsPhysical,
  capsuleWindowRect,
  clampPanelWidth,
  isCapsuleContainerSize,
  needsContainerResize,
  pointInCapsule,
  pointInRoundedRect,
  railContentExtent,
  railSlotPlan,
  toPhysical,
} from "./capsuleLayout";
import { wingThicknessAt } from "./capsuleShape";

const MAIN = { x: 0, y: 0, w: 1920, h: 1032 };

describe("常量契约（与 window_shape.rs 同步）", () => {
  it("轨道 56×536（主体 360 + 两侧肩部 88）/ 面板 340×440 / 间隙 8 / 圆角 24", () => {
    expect(RAIL_THICKNESS_CSS).toBe(56);
    expect(RAIL_LENGTH_CSS).toBe(360);
    expect(RAIL_SHOULDER_CSS).toBe(88);
    expect(PANEL_WIDTH_CSS).toBe(340);
    expect(PANEL_MIN_WIDTH_CSS).toBe(280);
    expect(PANEL_MAX_WIDTH_CSS).toBe(480);
    expect(PANEL_HEIGHT_CSS).toBe(440);
    expect(CAPSULE_GAP_CSS).toBe(8);
    expect(PANEL_RADIUS_CSS).toBe(24);
  });

  it("容器按面板最大宽度预留：垂直 544×536，水平 536×504", () => {
    expect(capsuleContainerSize("left")).toEqual({ w: 544, h: 536 });
    expect(capsuleContainerSize("right")).toEqual({ w: 544, h: 536 });
    expect(capsuleContainerSize("top")).toEqual({ w: 536, h: 504 });
    expect(capsuleContainerSize("bottom")).toEqual({ w: 536, h: 504 });
  });

  /**
   * P0-01 回归（2026-11-13）：轨道是 Win32 区域裁剪窗口，内容组两端超出
   * 「翼片仍有足够厚度」的区间时，端头按钮会被裁掉一部分（可见但点不到）。
   * 之前 5 分类 + 工作空间直接入口共 7 个控件全部塞进 cap-nav，内容 375px
   * 居中后端点落在 ±187.5，肩部只剩 ~13.7px 厚度 → Agent 球与形态出口同时缺角。
   * 修复：直接入口降到 26px 并移入底部快捷区，平直主体 270→300。
   *
   * 路线 C（2026-12-14）：分类与页面直入合并成统一 36px 槽位，槽位上限 7；
   * 平直主体 300→360 换来的 60px 正好给「文件工作区」「手机互传」两个新槽位。
   */
  it("轨道内容组端点始终落在肩部厚度 ≥ 控件边长的区间（P0-01 几何契约）", () => {
    // 上限配置：7 个槽位 + 底部 2 个 26px 快捷按钮（完整工作台 / 极简标签）
    const content = railContentExtent(RAIL_MAX_SLOTS, RAIL_QUICK_SLOTS);
    expect(content).toBe(415);
    const extent = content / 2; // 207.5
    // 两端：Agent 球与槽位都是 36px，快捷区是 26px，取各自的边长
    expect(wingThicknessAt(1, extent)).toBeGreaterThanOrEqual(36);
    // 伸入肩部的深度以平直主体半长为基准：360/2=180 → 27.5
    expect(extent - RAIL_LENGTH_CSS / 2).toBeCloseTo(27.5, 6);
    expect(extent - RAIL_LENGTH_CSS / 2).toBeLessThanOrEqual(30.5);
    // 再多一个槽位就挤出安全区 → 必须同步加长平直主体，不能只加入口
    const crowded = railContentExtent(RAIL_MAX_SLOTS + 1, RAIL_QUICK_SLOTS) / 2;
    expect(wingThicknessAt(1, crowded)).toBeLessThan(36);
    // 高 DPI 下按物理像素同比例放大，判定不变
    for (const scale of [1.25, 1.5, 2]) {
      const physicalExtent = (content / 2) * scale;
      expect(wingThicknessAt(scale, physicalExtent)).toBeGreaterThanOrEqual(36 * scale - 0.5);
    }
  });

  it("槽位分配：不超上限全上轨，超出时留最后一槽给「更多」", () => {
    const six = [1, 2, 3, 4, 5, 6];
    expect(railSlotPlan(six)).toEqual({ visible: six, overflow: [], slots: 6 });
    const nine = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const plan = railSlotPlan(nine);
    expect(plan.slots).toBe(RAIL_MAX_SLOTS);
    expect(plan.visible).toEqual([1, 2, 3, 4, 5, 6]);
    expect(plan.overflow).toEqual([7, 8, 9]);
    // 上限本身不再分叉：恰好 7 个时不出现「更多」
    expect(railSlotPlan([1, 2, 3, 4, 5, 6, 7]).overflow).toEqual([]);
  });

  it("面板宽度收敛：取整、钳制到 280–480，非法值回落默认 340", () => {
    expect(clampPanelWidth(340)).toBe(340);
    expect(clampPanelWidth(357.4)).toBe(357);
    expect(clampPanelWidth(200)).toBe(PANEL_MIN_WIDTH_CSS);
    expect(clampPanelWidth(999)).toBe(PANEL_MAX_WIDTH_CSS);
    expect(clampPanelWidth(Number.NaN)).toBe(PANEL_WIDTH_CSS);
    expect(clampPanelWidth(Number.POSITIVE_INFINITY)).toBe(PANEL_WIDTH_CSS);
  });
});

describe("停靠位置", () => {
  it("左/右停靠贴边齐平，沿边居中并钳制进工作区", () => {
    const l = capsuleWindowRect("left", MAIN, 500, { w: 404, h: 560 });
    expect(l.x).toBe(0);
    expect(l.y).toBe(500 - 280);

    const r = capsuleWindowRect("right", MAIN, 500, { w: 404, h: 560 });
    expect(r.x).toBe(1920 - 404);

    // 靠近顶部：钳制到工作区上边界，不把窗口推出屏幕
    const top = capsuleWindowRect("left", MAIN, 10, { w: 404, h: 560 });
    expect(top.y).toBe(0);
    // 靠近底部：钳制到下边界
    const bottom = capsuleWindowRect("left", MAIN, 5000, { w: 404, h: 560 });
    expect(bottom.y).toBe(1032 - 560);
  });

  it("上/下停靠贴边齐平，水平居中", () => {
    const t = capsuleWindowRect("top", MAIN, 960, { w: 404, h: 440 });
    expect(t.y).toBe(0);
    expect(t.x).toBe(960 - 202);

    const b = capsuleWindowRect("bottom", MAIN, 960, { w: 404, h: 440 });
    expect(b.y).toBe(1032 - 440);
  });

  it("负坐标多屏：钳制基于传入工作区，不做非负假设", () => {
    const left = { x: -1920, y: -200, w: 1920, h: 1080 };
    const p = capsuleWindowRect("left", left, -600, { w: 404, h: 560 });
    expect(p.x).toBe(-1920);
    // 中心 -600 会把窗口顶出工作区（上边界 -200），必须钳制回来
    expect(p.y).toBe(-200);
  });
});

describe("可见区域（物理像素，窗口局部）", () => {
  it("折叠态只有轨道，贴停靠边并居中；外框含两侧液态肩部", () => {
    // 容器按面板最大宽度 480 预留：垂直 544×536 / 水平 536×504
    const r = capsuleRegionsPhysical(544, 536, "left", false, 1);
    expect(r.rail).toEqual({ x: 0, y: 0, w: 56, h: 536 });
    expect(r.panel).toBeNull();
    // 轮廓多边形：贴边一侧压在窗口边界上（无缝），另一侧是液态肩部曲线
    expect(r.railOutline.length).toBe(40); // 38 个轮廓点 + 两个贴边尖点的斜切补偿
    expect(Math.min(...r.railOutline.map((p) => p.x))).toBe(0);
    expect(Math.max(...r.railOutline.map((p) => p.y))).toBe(536);

    const right = capsuleRegionsPhysical(544, 536, "right", false, 1);
    expect(right.rail.x).toBe(544 - 56);
    expect(Math.max(...right.railOutline.map((p) => p.x))).toBe(544);

    const top = capsuleRegionsPhysical(536, 504, "top", false, 1);
    expect(top.rail).toEqual({ x: (536 - 536) / 2, y: 0, w: 536, h: 56 });
    expect(Math.min(...top.railOutline.map((p) => p.y))).toBe(0);

    const bottom = capsuleRegionsPhysical(536, 504, "bottom", false, 1);
    expect(bottom.rail).toEqual({ x: (536 - 536) / 2, y: 504 - 56, w: 536, h: 56 });
    expect(Math.max(...bottom.railOutline.map((p) => p.y))).toBe(504);
  });

  it("展开态面板在轨道内侧，与 Rust 几何一致；圆角为 CSS 24px 内收 2px", () => {
    const l = capsuleRegionsPhysical(544, 536, "left", true, 1);
    expect(l.panel).toEqual({ x: 64, y: 48, w: 340, h: 440 });
    expect(l.panelRadius).toBe(22);
    const r = capsuleRegionsPhysical(544, 536, "right", true, 1);
    expect(r.panel).toEqual({ x: 544 - 56 - 8 - 340, y: 48, w: 340, h: 440 });
    const t = capsuleRegionsPhysical(536, 504, "top", true, 1);
    expect(t.panel).toEqual({ x: (536 - 340) / 2, y: 64, w: 340, h: 440 });
  });

  it("面板宽度可变：280–480 都在同一窗口内按当前宽度正确定位", () => {
    // 左停靠：面板左缘固定在轨道 + 间隙之后，宽度向右延伸
    expect(capsuleRegionsPhysical(544, 536, "left", true, 1, 280).panel).toEqual({
      x: 64,
      y: 48,
      w: 280,
      h: 440,
    });
    expect(capsuleRegionsPhysical(544, 536, "left", true, 1, 480).panel).toEqual({
      x: 64,
      y: 48,
      w: 480,
      h: 440,
    });
    // 右停靠：面板右缘贴在轨道之前，宽度向左延伸
    expect(capsuleRegionsPhysical(544, 536, "right", true, 1, 480).panel).toEqual({
      x: 544 - 56 - 8 - 480,
      y: 48,
      w: 480,
      h: 440,
    });
    // 上停靠：面板居中，宽度变化两边对称
    expect(capsuleRegionsPhysical(536, 504, "top", true, 1, 280).panel).toEqual({
      x: (536 - 280) / 2,
      y: 64,
      w: 280,
      h: 440,
    });
    // 越界宽度按 280–480 收敛（不是原样使用）
    expect(capsuleRegionsPhysical(544, 536, "left", true, 1, 999).panel).toMatchObject({
      w: 480,
    });
  });

  it("DPI 缩放：56 → 70（125%），外框 536 → 670", () => {
    const r = capsuleRegionsPhysical(505, 670, "left", false, 1.25);
    expect(r.rail.w).toBe(toPhysical(56, 1.25));
    expect(r.rail.h).toBe(670);
  });

  it("窗口放不下面板时不认定面板可见（与后端退化一致）", () => {
    expect(capsuleRegionsPhysical(120, 536, "left", true, 1).panel).toBeNull();
    // 还停在旧 404 容器宽度时，480 面板必须整体失败，而不是被裁小
    expect(capsuleRegionsPhysical(404, 536, "left", true, 1, 480).panel).toBeNull();
  });
});

describe("命中判定", () => {
  it("轨道内命中、间隙不命中、面板内命中", () => {
    const regions = capsuleRegionsPhysical(544, 536, "left", true, 1);
    expect(pointInCapsule({ x: 28, y: 268 }, regions)).toBe(true);
    expect(pointInCapsule({ x: 62, y: 268 }, regions)).toBe(false); // 间隙内（56~64）
    expect(pointInCapsule({ x: 200, y: 268 }, regions)).toBe(true);
    expect(pointInCapsule({ x: 300, y: 340 }, regions)).toBe(true);
  });

  it("面板圆角之外不命中：命中区与 CreateRoundRectRgn 语义一致", () => {
    const regions = capsuleRegionsPhysical(544, 536, "left", true, 1);
    // 面板右下角外：圆角半径 22 的弧外，属于桌面
    expect(pointInCapsule({ x: 402, y: 486 }, regions)).toBe(false);
    // 同一条边向内 24px 处命中（弧内）
    expect(pointInCapsule({ x: 380, y: 486 }, regions)).toBe(true);
    // 纯几何函数与 Rust 区域同口径
    const rect = { x: 0, y: 0, w: 100, h: 100 };
    expect(pointInRoundedRect(0, 0, rect, 20)).toBe(false);
    expect(pointInRoundedRect(20, 20, rect, 20)).toBe(true);
    expect(pointInRoundedRect(50, 50, rect, 20)).toBe(true);
    expect(pointInRoundedRect(101, 50, rect, 20)).toBe(false);
  });

  it("外框缺角（翼片轮廓之外、外框之内）不命中：命中区与原生区域一致", () => {
    const regions = capsuleRegionsPhysical(544, 536, "left", false, 1);
    // 外框内、主体区之外：桌面，不能算作胶囊
    expect(pointInCapsule({ x: 28, y: 508 }, regions)).toBe(false);
    expect(pointInCapsule({ x: 28, y: 28 }, regions)).toBe(false);
    // 贴边尖点附近仍属于胶囊（液态过渡区可命中）
    expect(pointInCapsule({ x: 4, y: 268 }, regions)).toBe(true);
  });

  it("margin 覆盖间隙：鼠标从轨道跨到面板不算离开", () => {
    const regions = capsuleRegionsPhysical(544, 536, "left", true, 1);
    expect(pointInCapsule({ x: 62, y: 268 }, regions, CAPSULE_GAP_CSS)).toBe(true);
  });

  it("折叠态：面板位置不算命中（自动收起必须按可见区域判定）", () => {
    const regions = capsuleRegionsPhysical(544, 536, "left", false, 1);
    expect(pointInCapsule({ x: 200, y: 268 }, regions)).toBe(false);
    expect(pointInCapsule({ x: 28, y: 268 }, regions)).toBe(true);
  });
});

describe("容器归一", () => {
  it("大于或小于容器都要调整（Aero Snap 的半屏尺寸也收拢）", () => {
    const c = { w: 544, h: 536 };
    expect(needsContainerResize({ w: 544, h: 536 }, c)).toBe(false);
    expect(needsContainerResize({ w: 280, h: 140 }, c)).toBe(true);
    expect(needsContainerResize({ w: 404, h: 536 }, c)).toBe(true);
    expect(needsContainerResize({ w: 1280, h: 690 }, c)).toBe(true);
  });

  it("能识别「解除后仍停在胶囊容器尺寸」（垂直 544×536 / 水平 536×504）", () => {
    // 125% DPI 的物理尺寸
    expect(isCapsuleContainerSize({ w: 680, h: 670 }, 1.25)).toBe(true);
    expect(isCapsuleContainerSize({ w: 670, h: 630 }, 1.25)).toBe(true);
    // 旧的 404 容器不再被当成停靠容器（默认窗口宽度 400/用户尺寸）
    expect(isCapsuleContainerSize({ w: 505, h: 670 }, 1.25)).toBe(false);
    // 用户模式尺寸不是容器尺寸
    expect(isCapsuleContainerSize({ w: 500, h: 700 }, 1.25)).toBe(false); // full
    expect(isCapsuleContainerSize({ w: 500, h: 475 }, 1.25)).toBe(false); // compact
  });

  it("沿边中心换算：垂直用 y、水平用 x", () => {
    expect(alongCenterOf("left", { x: 0, y: 300, w: 404, h: 560 })).toBe(580);
    expect(alongCenterOf("top", { x: 100, y: 0, w: 404, h: 440 })).toBe(302);
  });
});
