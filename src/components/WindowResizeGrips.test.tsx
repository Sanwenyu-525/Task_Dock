/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";

// 热区尺寸与方向 cursor 是 Rust 端口命中/光标判定的跨端契约
// （`src-tauri/src/window_cursor.rs` 的 GRIP_CSS / EDGE_GRIP_CSS 与 cursor 方向）。
import css from "../styles-themes.css?raw";

const { startResizeDragging } = vi.hoisted(() => ({
  startResizeDragging: vi.fn(async () => undefined),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ startResizeDragging }),
}));

import WindowResizeGrips from "./WindowResizeGrips";

afterEach(() => {
  cleanup();
  startResizeDragging.mockClear();
});

describe("WindowResizeGrips · 四边与四角缩放命中层", () => {
  it("四条边与四个角各渲染一个热区，角手柄在边手柄之后（命中优先）", () => {
    const { container } = render(<WindowResizeGrips />);
    const grips = Array.from(container.querySelectorAll(".resize-grip"));
    expect(grips).toHaveLength(8);
    expect(grips.map((grip) => grip.className)).toEqual([
      "resize-grip grip-n",
      "resize-grip grip-s",
      "resize-grip grip-w",
      "resize-grip grip-e",
      "resize-grip grip-tl",
      "resize-grip grip-tr",
      "resize-grip grip-bl",
      "resize-grip grip-br",
    ]);
  });

  it("主键按下按边/角调用原生缩放方向", () => {
    const { container } = render(<WindowResizeGrips />);
    const cases = [
      ["n", "North"],
      ["s", "South"],
      ["w", "West"],
      ["e", "East"],
      ["tl", "NorthWest"],
      ["tr", "NorthEast"],
      ["bl", "SouthWest"],
      ["br", "SouthEast"],
    ] as const;
    for (const [grip, direction] of cases) {
      fireEvent.pointerDown(container.querySelector(`.grip-${grip}`)!, { button: 0 });
      expect(startResizeDragging).toHaveBeenLastCalledWith(direction);
    }
    expect(startResizeDragging).toHaveBeenCalledTimes(8);
  });

  it("非主键按下不触发缩放", () => {
    const { container } = render(<WindowResizeGrips />);
    fireEvent.pointerDown(container.querySelector(".grip-br")!, { button: 2 });
    fireEvent.pointerDown(container.querySelector(".grip-e")!, { button: 2 });
    expect(startResizeDragging).not.toHaveBeenCalled();
  });

  it("pointerdown 后手柄仍挂载（不依赖 hover，也不随拖拽状态卸载）", () => {
    const { container } = render(<WindowResizeGrips />);
    const tl = container.querySelector<HTMLElement>(".grip-tl")!;
    fireEvent.pointerDown(tl, { button: 0, pointerId: 1 });
    expect(startResizeDragging).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll(".resize-grip")).toHaveLength(8);
    expect(tl.isConnected).toBe(true);
    expect(tl.className).toBe("resize-grip grip-tl");
  });

  it("拖拽结束（pointerup / pointercancel / 失焦 / Esc）后手柄仍挂载且类名不变", () => {
    const { container } = render(<WindowResizeGrips />);
    const grips = Array.from(container.querySelectorAll<HTMLElement>(".resize-grip"));
    const classesBefore = grips.map((g) => g.className);

    for (const grip of grips) {
      fireEvent.pointerDown(grip, { button: 0, pointerId: 2 });
      // 缩放循环退出后指针仍停在边缘/角落：手柄不得被卸载，也不得有拖拽态类名残留。
      fireEvent.pointerUp(grip, { pointerId: 2 });
      fireEvent.pointerCancel(grip, { pointerId: 2 });
    }
    fireEvent.blur(window);
    fireEvent.keyDown(window, { key: "Escape" });

    expect(container.querySelectorAll(".resize-grip")).toHaveLength(8);
    expect(
      Array.from(container.querySelectorAll<HTMLElement>(".resize-grip")).map(
        (g) => g.className,
      ),
    ).toEqual(classesBefore);
    for (const grip of grips) {
      expect(grip.isConnected).toBe(true);
    }
  });

  it("CSS 契约：四角 12px、四边 8px，cursor 方向正确", () => {
    expect(css).toMatch(/\.resize-grip\s*\{\s*position: absolute;\s*pointer-events: auto;/);
    expect(css).toMatch(/\.resize-grip\.grip-tl\s*\{\s*top: 0;\s*left: 0;\s*width: 12px;\s*height: 12px;\s*cursor: nwse-resize;/);
    expect(css).toMatch(/\.resize-grip\.grip-tr\s*\{\s*top: 0;\s*right: 0;\s*width: 12px;\s*height: 12px;\s*cursor: nesw-resize;/);
    expect(css).toMatch(/\.resize-grip\.grip-bl\s*\{\s*bottom: 0;\s*left: 0;\s*width: 12px;\s*height: 12px;\s*cursor: nesw-resize;/);
    expect(css).toMatch(/\.resize-grip\.grip-br\s*\{\s*bottom: 0;\s*right: 0;\s*width: 12px;\s*height: 12px;\s*cursor: nwse-resize;/);
    expect(css).toMatch(/\.resize-grip\.grip-n,\s*\.resize-grip\.grip-s\s*\{\s*left: 12px;\s*right: 12px;\s*height: 8px;\s*cursor: ns-resize;/);
    expect(css).toMatch(/\.resize-grip\.grip-w,\s*\.resize-grip\.grip-e\s*\{\s*top: 12px;\s*bottom: 12px;\s*width: 8px;\s*cursor: ew-resize;/);
  });
});
