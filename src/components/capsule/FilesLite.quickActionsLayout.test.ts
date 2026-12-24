import { describe, expect, it } from "vitest";
import { computeQuickActionsLeft } from "./FilesLite.quickActionsLayout";

describe("computeQuickActionsLeft（快捷操作面板锚点居中 + 边界 clamp）", () => {
  it("空间足够时中心对齐锚点", () => {
    expect(computeQuickActionsLeft(160, 320, 120)).toBe(100);
    expect(computeQuickActionsLeft(240, 320, 120)).toBe(180);
    // 靠右时 raw 超过 maxLeft，clamp 到 320 - 120 = 200。
    expect(computeQuickActionsLeft(276, 320, 120)).toBe(200);
  });

  it("靠左边界时 clamp 到 0，靠右边界时 clamp 到 containerWidth - actionsWidth", () => {
    expect(computeQuickActionsLeft(20, 320, 120)).toBe(0);
    expect(computeQuickActionsLeft(310, 320, 120)).toBe(200);
    expect(computeQuickActionsLeft(500, 320, 120)).toBe(200);
  });

  it("取整且不返回负值；面板比容器宽时返回 0（由 CSS max-width:100% 收敛）", () => {
    expect(computeQuickActionsLeft(101.4, 320, 120)).toBe(41);
    expect(computeQuickActionsLeft(-50, 320, 120)).toBe(0);
    expect(computeQuickActionsLeft(160, 320, 400)).toBe(0);
  });

  it("非法 / 零尺寸输入返回 0", () => {
    expect(computeQuickActionsLeft(Number.NaN, 320, 120)).toBe(0);
    expect(computeQuickActionsLeft(160, 0, 120)).toBe(0);
    expect(computeQuickActionsLeft(160, 320, 0)).toBe(0);
    expect(computeQuickActionsLeft(160, Number.POSITIVE_INFINITY, 120)).toBe(0);
  });
});