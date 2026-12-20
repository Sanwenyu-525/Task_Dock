import { describe, expect, it } from "vitest";
import type { DesktopShellApp } from "../lib/bridge";
import { clampPopoverLeft, isPinnedDockApp, moveDockId, pinnedDockIds, sortDockByOrder } from "./dockModel";

function app(id: string, overrides: Partial<DesktopShellApp> = {}): DesktopShellApp {
  return {
    target_id: id,
    display_name: id,
    exe_path: `C:\\Apps\\${id}.exe`,
    category: "工具",
    favorite: true,
    search_keys: [],
    last_used_at: null,
    use_count: 0,
    running: false,
    is_foreground: false,
    ...overrides,
  };
}

describe("dockModel", () => {
  it("按 is_pinned 判断固定项，旧数据按分类回退", () => {
    expect(isPinnedDockApp(app("a", { is_pinned: true }))).toBe(true);
    expect(isPinnedDockApp(app("b", { is_pinned: false }))).toBe(false);
    expect(isPinnedDockApp(app("c", { category: "运行中" }))).toBe(false);
    expect(isPinnedDockApp(app("d", { category: "工具" }))).toBe(true);
    expect(isPinnedDockApp(app("e", { is_pinned: false, category: "运行中" }))).toBe(false);
  });

  it("按自定义顺序排列固定项，并把未记录项与运行中应用保持原序追加在后", () => {
    const apps = [
      app("a", { is_pinned: true }),
      app("run1", { is_pinned: false }),
      app("b", { is_pinned: true }),
      app("c", { is_pinned: true }),
      app("run2", { is_pinned: false }),
    ];
    expect(sortDockByOrder(apps, null).map((item) => item.target_id)).toEqual([
      "a",
      "run1",
      "b",
      "c",
      "run2",
    ]);
    expect(sortDockByOrder(apps, ["c", "missing", "a"]).map((item) => item.target_id)).toEqual([
      "c",
      "a",
      "b",
      "run1",
      "run2",
    ]);
  });

  it("拖拽槽位移动把目标插入其余固定项之间并夹紧边界", () => {
    const order = ["a", "b", "c", "d"];
    expect(moveDockId(order, "a", 5)).toEqual(["b", "c", "d", "a"]);
    expect(moveDockId(order, "d", -3)).toEqual(["d", "a", "b", "c"]);
    expect(moveDockId(order, "b", 2)).toEqual(["a", "c", "b", "d"]);
    expect(order).toEqual(["a", "b", "c", "d"]);
  });

  it("只从当前顺序提取固定项 id", () => {
    const apps = [
      app("a", { is_pinned: true }),
      app("run", { is_pinned: false }),
      app("b", { is_pinned: true }),
    ];
    expect(pinnedDockIds(apps)).toEqual(["a", "b"]);
  });

  it("弹层 left 值按锚点偏移居中并夹紧在舞台内", () => {
    expect(clampPopoverLeft(600, 300, 0)).toBe(150);
    expect(clampPopoverLeft(600, 300, 240)).toBe(292);
    expect(clampPopoverLeft(600, 300, -240)).toBe(8);
    expect(clampPopoverLeft(0, 300, 0)).toBe(0);
    expect(clampPopoverLeft(600, 0, 0)).toBe(0);
  });
});