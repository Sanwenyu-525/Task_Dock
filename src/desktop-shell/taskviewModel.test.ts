/**
 * @vitest-environment jsdom
 */
//! 任务视图纯函数：网格列数、初始高亮、方向键导航与方向映射。

import { describe, expect, it } from "vitest";
import {
  arrowDirection,
  gridColumns,
  initialHighlightIndex,
  moveHighlight,
} from "./taskviewModel";
import type { DesktopShellTaskViewWindow } from "../lib/bridge";

function makeWindow(over: Partial<DesktopShellTaskViewWindow> = {}): DesktopShellTaskViewWindow {
  return {
    hwnd: 1,
    title: "窗口",
    app_name: "应用",
    exe_path: null,
    is_foreground: false,
    is_minimized: false,
    thumbnail_data_url: null,
    ...over,
  };
}

describe("gridColumns", () => {
  it("scales with available width and clamps to 2..6", () => {
    expect(gridColumns(1200, 280, 16)).toBe(4);
    expect(gridColumns(320, 280, 16)).toBe(2);
    expect(gridColumns(3000, 280, 16)).toBe(6);
    expect(gridColumns(0, 280, 16)).toBe(2);
  });
});

describe("initialHighlightIndex", () => {
  it("picks the foreground window first", () => {
    const windows = [
      makeWindow({ hwnd: 1 }),
      makeWindow({ hwnd: 2, is_foreground: true }),
      makeWindow({ hwnd: 3 }),
    ];
    expect(initialHighlightIndex(windows)).toBe(1);
  });

  it("falls back to the first window", () => {
    const windows = [makeWindow({ hwnd: 1 }), makeWindow({ hwnd: 2 })];
    expect(initialHighlightIndex(windows)).toBe(0);
    expect(initialHighlightIndex([])).toBe(0);
  });
});

describe("moveHighlight", () => {
  const columns = 3;

  it("moves right and left within a row", () => {
    expect(moveHighlight(0, 9, columns, "right")).toBe(1);
    expect(moveHighlight(1, 9, columns, "left")).toBe(0);
  });

  it("moves down and up between rows", () => {
    expect(moveHighlight(0, 9, columns, "down")).toBe(3);
    expect(moveHighlight(3, 9, columns, "up")).toBe(0);
  });

  it("clamps at the row and grid edges", () => {
    expect(moveHighlight(2, 9, columns, "right")).toBe(2);
    expect(moveHighlight(6, 9, columns, "down")).toBe(6);
    expect(moveHighlight(0, 9, columns, "up")).toBe(0);
  });

  it("handles an empty list", () => {
    expect(moveHighlight(0, 0, columns, "right")).toBe(0);
  });
});

describe("arrowDirection", () => {
  it("maps arrow keys and ignores others", () => {
    expect(arrowDirection("ArrowUp")).toBe("up");
    expect(arrowDirection("ArrowDown")).toBe("down");
    expect(arrowDirection("ArrowLeft")).toBe("left");
    expect(arrowDirection("ArrowRight")).toBe("right");
    expect(arrowDirection("Enter")).toBeNull();
    expect(arrowDirection("Escape")).toBeNull();
  });
});
