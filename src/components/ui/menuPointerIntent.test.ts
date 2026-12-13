import { describe, expect, it } from "vitest";
import { isMovingToSubmenu } from "./menuPointerIntent";

describe("菜单斜向移动走廊", () => {
  const right = { left: 200, right: 400, top: 50, bottom: 300 };
  it("指向右侧子层时容忍斜向跨过相邻父项，反向或离开走廊立即停止", () => {
    const origin = { x: 100, y: 100 };
    expect(isMovingToSubmenu(origin, { x: 110, y: 105 }, { x: 140, y: 150 }, right)).toBe(true);
    expect(isMovingToSubmenu(origin, { x: 150, y: 150 }, { x: 140, y: 150 }, right)).toBe(false);
    expect(isMovingToSubmenu(origin, { x: 110, y: 105 }, { x: 140, y: 240 }, right)).toBe(false);
  });
  it("左翻子层使用相同方向与走廊判断", () => {
    const left = { left: 0, right: 100, top: 50, bottom: 300 };
    expect(isMovingToSubmenu({ x: 200, y: 100 }, { x: 190, y: 105 }, { x: 160, y: 150 }, left)).toBe(true);
    expect(isMovingToSubmenu({ x: 200, y: 100 }, { x: 150, y: 150 }, { x: 160, y: 150 }, left)).toBe(false);
    expect(isMovingToSubmenu(null, null, { x: 160, y: 150 }, left)).toBe(false);
  });
});
