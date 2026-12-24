//! 桌面图标排序 / 文件夹落点 / 插入位置纯模型测试。

import { describe, expect, it } from "vitest";
import type { DesktopFileItem, DesktopFiles } from "../lib/bridge/desktopLayer";
import {
  autoArrangeItems,
  canMoveIntoFolder,
  desktopItemOrder,
  orderedItems,
  placementFromPointer,
  reorderItemOrder,
  resolveViewPrefs,
  zoneItems,
} from "./iconSurfaceModel";

function item(name: string, overrides: Partial<DesktopFileItem> = {}): DesktopFileItem {
  const path = `C:\\Users\\demo\\Desktop\\${name}`;
  return {
    id: path,
    name,
    path,
    is_dir: false,
    ext: "txt",
    size: 1,
    modified_ms: 1,
    auto_zone: "docs",
    zone: "docs",
    ...overrides,
  };
}

const A = item("a.txt");
const B = item("b.txt");
const C = item("c.txt");
const FOLDER = item("Projects", { is_dir: true, ext: "", zone: "dev", auto_zone: "dev" });
const FILES: DesktopFiles = {
  items: [A, B, C, FOLDER],
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: null,
};

describe("iconSurfaceModel drag helpers", () => {
  it("orderedItems / zoneItems 按 item_order 排在前，未登记项保持原顺序", () => {
    const ordered: DesktopFiles = {
      ...FILES,
      item_order: ["c:\\users\\demo\\desktop\\c.txt", "c:\\users\\demo\\desktop\\b.txt"],
    };
    expect(orderedItems(ordered).map((entry) => entry.name)).toEqual([
      "c.txt",
      "b.txt",
      "a.txt",
      "Projects",
    ]);
    expect(zoneItems(ordered, "docs").map((entry) => entry.name)).toEqual([
      "c.txt",
      "b.txt",
      "a.txt",
    ]);
    expect(desktopItemOrder(ordered)[0]).toBe("c:\\users\\demo\\desktop\\c.txt");
  });

  it("reorderItemOrder 支持拖到目标前/后与多选保持相对顺序", () => {
    const names = (keys: string[]) => keys.map((key) => key.split("\\").pop());
    expect(names(reorderItemOrder(FILES, [A.path], B, "before"))).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
      "projects",
    ]);
    expect(names(reorderItemOrder(FILES, [A.path], C, "before"))).toEqual([
      "b.txt",
      "a.txt",
      "c.txt",
      "projects",
    ]);
    expect(names(reorderItemOrder(FILES, [A.path], C, "after"))).toEqual([
      "b.txt",
      "c.txt",
      "a.txt",
      "projects",
    ]);
    expect(names(reorderItemOrder(FILES, [A.path, B.path], C, "before"))).toEqual([
      "a.txt",
      "b.txt",
      "c.txt",
      "projects",
    ]);
    expect(reorderItemOrder(FILES, [A.path], A, "before")).toEqual(desktopItemOrder(FILES));
  });

  it("canMoveIntoFolder 拒绝非目录、自身、子目录与祖先", () => {
    expect(canMoveIntoFolder([A.path], FOLDER)).toBe(true);
    expect(canMoveIntoFolder([A.path], A)).toBe(false);
    const inside = item("inside.txt");
    inside.path = `${FOLDER.path}\\inside.txt`;
    expect(canMoveIntoFolder([inside.path], FOLDER)).toBe(false);
    const ancestor: DesktopFileItem = {
      ...FOLDER,
      id: "C:\\Users\\demo\\Desktop\\Ancestor",
      name: "Ancestor",
      path: "C:\\Users\\demo\\Desktop\\Ancestor",
    };
    const descendant: DesktopFileItem = {
      ...FOLDER,
      id: "C:\\Users\\demo\\Desktop\\Ancestor\\Child",
      name: "Child",
      path: "C:\\Users\\demo\\Desktop\\Ancestor\\Child",
    };
    expect(canMoveIntoFolder([ancestor.path], descendant)).toBe(false);
    expect(canMoveIntoFolder([FOLDER.path], FOLDER)).toBe(false);
  });

  it("placementFromPointer 按网格中线与上下边界判定前/后", () => {
    const rect = { left: 100, top: 100, right: 180, bottom: 180, width: 80 };
    expect(placementFromPointer(rect, 120, 140)).toBe("before");
    expect(placementFromPointer(rect, 160, 140)).toBe("after");
    expect(placementFromPointer(rect, 140, 90)).toBe("before");
    expect(placementFromPointer(rect, 140, 200)).toBe("after");
  });

  it("resolveViewPrefs 缺省关闭自动排列、开启网格对齐并兼容部分字段", () => {
    expect(resolveViewPrefs(null)).toEqual({
      auto_arrange: false,
      snap_to_grid: true,
      sort_by: "name",
      icon_size: "medium",
      show_icons: true,
    });
    expect(resolveViewPrefs(FILES)).toEqual({
      auto_arrange: false,
      snap_to_grid: true,
      sort_by: "name",
      icon_size: "medium",
      show_icons: true,
    });
    expect(
      resolveViewPrefs({
        ...FILES,
        view_prefs: {
          auto_arrange: true,
          snap_to_grid: false,
          sort_by: "date",
          icon_size: "large",
          show_icons: false,
        },
      }),
    ).toEqual({
      auto_arrange: true,
      snap_to_grid: false,
      sort_by: "date",
      icon_size: "large",
      show_icons: false,
    });
    // 旧版本仅两项或非法枚举：逐项回默认，不整体丢弃。
    expect(
      resolveViewPrefs({
        ...FILES,
        view_prefs: { auto_arrange: true, sort_by: "size", icon_size: 3 } as never,
      }),
    ).toEqual({
      auto_arrange: true,
      snap_to_grid: true,
      sort_by: "name",
      icon_size: "medium",
      show_icons: true,
    });
  });

  it("自动排列忽略 item_order：文件夹优先、名称自然升序，关闭后恢复手动顺序", () => {
    const manualOrder = [
      "c:\\users\\demo\\desktop\\beta.txt",
      "c:\\users\\demo\\desktop\\file2.txt",
    ];
    const items = [
      item("file10.txt"),
      item("file2.txt"),
      item("Beta.txt"),
      item("Alpha", { is_dir: true, ext: "" }),
    ];
    const autoFiles: DesktopFiles = {
      ...FILES,
      items,
      item_order: manualOrder,
      view_prefs: { auto_arrange: true, snap_to_grid: true, sort_by: "name", icon_size: "medium", show_icons: true },
    };
    expect(autoArrangeItems(autoFiles).map((entry) => entry.name)).toEqual([
      "Alpha",
      "Beta.txt",
      "file2.txt",
      "file10.txt",
    ]);
    expect(orderedItems(autoFiles).map((entry) => entry.name)).toEqual([
      "Alpha",
      "Beta.txt",
      "file2.txt",
      "file10.txt",
    ]);
    const manualFiles: DesktopFiles = {
      ...autoFiles,
      view_prefs: { auto_arrange: false, snap_to_grid: true, sort_by: "name", icon_size: "medium", show_icons: true },
    };
    expect(orderedItems(manualFiles).map((entry) => entry.name)).toEqual([
      "Beta.txt",
      "file2.txt",
      "file10.txt",
      "Alpha",
    ]);
  });

  it("自动排列支持按类型与修改日期排序", () => {
    const items = [
      item("note.txt", { ext: "txt", modified_ms: 100 }),
      item("photo.png", { ext: "png", modified_ms: 300 }),
      item("zdir", { is_dir: true, ext: "", modified_ms: 50 }),
      item("app.ts", { ext: "ts", modified_ms: 200 }),
    ];
    const base: DesktopFiles = {
      ...FILES,
      items,
      view_prefs: { auto_arrange: true, snap_to_grid: true, sort_by: "type", icon_size: "medium", show_icons: true },
    };
    // 文件夹优先；其余按扩展名升序（png → ts → txt）。
    expect(autoArrangeItems(base).map((entry) => entry.name)).toEqual([
      "zdir",
      "photo.png",
      "app.ts",
      "note.txt",
    ]);

    const byDate: DesktopFiles = {
      ...base,
      view_prefs: { ...base.view_prefs!, sort_by: "date" },
    };
    // 文件夹优先；其余按修改时间倒序（新的在前）。
    expect(autoArrangeItems(byDate).map((entry) => entry.name)).toEqual([
      "zdir",
      "photo.png",
      "app.ts",
      "note.txt",
    ]);
    const byDate2: DesktopFiles = {
      ...base,
      view_prefs: { ...base.view_prefs!, sort_by: "date" },
      items: [
        item("old.txt", { ext: "txt", modified_ms: 10 }),
        item("new.md", { ext: "md", modified_ms: 900 }),
        item("mid.md", { ext: "md", modified_ms: 500 }),
      ],
    };
    expect(autoArrangeItems(byDate2).map((entry) => entry.name)).toEqual(["new.md", "mid.md", "old.txt"]);

    const nameDesc: DesktopFiles = {
      ...base,
      view_prefs: { auto_arrange: true, snap_to_grid: true, sort_by: "name", sort_desc: true, icon_size: "medium", show_icons: true },
    };
    expect(autoArrangeItems(nameDesc).map((entry) => entry.name)).toEqual([
      "zdir",
      "photo.png",
      "note.txt",
      "app.ts",
    ]);
    const dateAsc: DesktopFiles = {
      ...byDate2,
      view_prefs: { ...byDate2.view_prefs!, sort_by: "date", sort_desc: false },
    };
    expect(autoArrangeItems(dateAsc).map((entry) => entry.name)).toEqual(["old.txt", "mid.md", "new.md"]);
  });
});
