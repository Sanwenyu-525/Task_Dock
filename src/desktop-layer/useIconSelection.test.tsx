// @vitest-environment jsdom
//! 选区与锚点 hook：Ctrl 切换、Shift 连选、框选替换/追加、全选/失效清理与方向键移动。

import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";
import { useIconSelection } from "./useIconSelection";

function item(id: string): DesktopFileItem {
  return {
    id,
    name: id,
    path: `C:\\Users\\demo\\Desktop\\${id}`,
    is_dir: false,
    ext: "txt",
    size: 1,
    modified_ms: 1,
    zone: "docs",
  };
}

const ITEMS = [item("a"), item("b"), item("c"), item("d")];
const IDS = ITEMS.map((entry) => entry.id);

describe("useIconSelection", () => {
  it("Shift 连选以最后一次点击为锚点，Ctrl 切换不丢失锚点", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.selectItem("a", IDS, {}));
    expect([...result.current.selected]).toEqual(["a"]);
    act(() => result.current.selectItem("c", IDS, { ctrlKey: true }));
    expect([...result.current.selected].sort()).toEqual(["a", "c"]);
    act(() => result.current.selectItem("c", IDS, { ctrlKey: true }));
    expect([...result.current.selected]).toEqual(["a"]);
    // Ctrl 取消 c 之后锚点仍是 c，Shift 点 b 应连选 b..c，而不是从 a 起算。
    act(() => result.current.selectItem("b", IDS, { shiftKey: true }));
    expect([...result.current.selected].sort()).toEqual(["a", "b", "c"]);
    expect(result.current.getCursorId()).toBe("b");
  });

  it("无锚点时 Shift 点击退回单选并建立锚点", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.selectItem("b", IDS, { shiftKey: true }));
    expect([...result.current.selected]).toEqual(["b"]);
    act(() => result.current.selectItem("d", IDS, { shiftKey: true }));
    expect([...result.current.selected].sort()).toEqual(["b", "c", "d"]);
  });

  it("普通框选替换选区，Ctrl/Shift 框选保留起始快照取并集", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.selectItem("a", IDS, {}));
    act(() => result.current.beginMarquee(true));
    act(() => result.current.applyMarquee(["c", "d"]));
    act(() => result.current.endMarquee());
    expect([...result.current.selected].sort()).toEqual(["a", "c", "d"]);
    expect(result.current.getCursorId()).toBe("d");

    act(() => result.current.beginMarquee(false));
    act(() => result.current.applyMarquee(["b"]));
    act(() => result.current.endMarquee());
    expect([...result.current.selected]).toEqual(["b"]);

    act(() => result.current.beginMarquee(false));
    act(() => result.current.applyMarquee([]));
    act(() => result.current.endMarquee());
    expect([...result.current.selected]).toEqual([]);
  });

  it("框选命中集合不变时复用原选区引用，避免无意义重渲染", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.beginMarquee(false));
    act(() => result.current.applyMarquee(["a", "b"]));
    const first = result.current.selected;
    act(() => result.current.applyMarquee(["a", "b"]));
    expect(result.current.selected).toBe(first);
    act(() => result.current.endMarquee());
  });

  it("全选、清空与失效项清理同时维护光标", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.selectAll(ITEMS));
    expect([...result.current.selected]).toEqual(IDS);
    expect(result.current.getCursorId()).toBe("a");

    act(() => result.current.selectForNavigation("c", false));
    expect(result.current.getCursorId()).toBe("c");
    act(() => result.current.pruneSelection(ITEMS.filter((entry) => entry.id !== "c")));
    expect([...result.current.selected]).toEqual([]);
    expect(result.current.getCursorId()).toBeNull();

    act(() => result.current.selectAll(ITEMS));
    act(() => result.current.clearSelection());
    expect(result.current.selected.size).toBe(0);
  });

  it("方向键普通移动重置单选与锚点，Shift 追加并推进光标", () => {
    const { result } = renderHook(() => useIconSelection());
    act(() => result.current.selectItem("a", IDS, {}));
    act(() => result.current.selectForNavigation("b", true));
    act(() => result.current.selectForNavigation("c", true));
    expect([...result.current.selected].sort()).toEqual(["a", "b", "c"]);
    expect(result.current.getCursorId()).toBe("c");

    act(() => result.current.selectForNavigation("d", false));
    expect([...result.current.selected]).toEqual(["d"]);
    expect(result.current.getCursorId()).toBe("d");
    // 普通移动后锚点重置为 d：Shift 点 b 只保留 d 并并入选区 b..d。
    act(() => result.current.selectItem("b", IDS, { shiftKey: true }));
    expect([...result.current.selected].sort()).toEqual(["b", "c", "d"]);
  });
});