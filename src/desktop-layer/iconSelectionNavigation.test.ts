//! 图标方向键几何导航纯函数：最近邻、同列/同行优先与无当前项回退。

import { describe, expect, it } from "vitest";
import { pickDirectionalTarget, type DirectionalEntry } from "./iconSelectionNavigation";

const GRID: DirectionalEntry[] = [
  { id: "a", left: 0, top: 0, width: 80, height: 80 },
  { id: "b", left: 100, top: 0, width: 80, height: 80 },
  { id: "c", left: 200, top: 0, width: 80, height: 80 },
  { id: "d", left: 0, top: 100, width: 80, height: 80 },
  { id: "e", left: 100, top: 100, width: 80, height: 80 },
  { id: "f", left: 200, top: 100, width: 80, height: 80 },
];

describe("pickDirectionalTarget", () => {
  it("按方向找最近邻，同行/同列优先于错位候选", () => {
    expect(pickDirectionalTarget(GRID, "e", "left")).toBe("d");
    expect(pickDirectionalTarget(GRID, "e", "right")).toBe("f");
    expect(pickDirectionalTarget(GRID, "e", "up")).toBe("b");
    expect(pickDirectionalTarget(GRID, "e", "down")).toBeNull();
    expect(pickDirectionalTarget(GRID, "a", "right")).toBe("b");
    expect(pickDirectionalTarget(GRID, "a", "down")).toBe("d");
    expect(pickDirectionalTarget(GRID, "c", "down")).toBe("f");
  });

  it("无当前项时向右/下取首项，向左/上取末项", () => {
    expect(pickDirectionalTarget(GRID, null, "right")).toBe("a");
    expect(pickDirectionalTarget(GRID, null, "down")).toBe("a");
    expect(pickDirectionalTarget(GRID, null, "left")).toBe("f");
    expect(pickDirectionalTarget(GRID, null, "up")).toBe("f");
    expect(pickDirectionalTarget(GRID, "missing", "right")).toBe("a");
  });

  it("空列表返回 null", () => {
    expect(pickDirectionalTarget([], "a", "right")).toBeNull();
    expect(pickDirectionalTarget([], null, "down")).toBeNull();
  });
});