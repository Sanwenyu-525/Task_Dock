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
    expect(resolveViewPrefs(null)).toEqual({ auto_arrange: false, snap_to_grid: true });
    expect(resolveViewPrefs(FILES)).toEqual({ auto_arrange: false, snap_to_grid: true });
    expect(
      resolveViewPrefs({ ...FILES, view_prefs: { auto_arrange: true, snap_to_grid: false } }),
    ).toEqual({ auto_arrange: true, snap_to_grid: false });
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
      view_prefs: { auto_arrange: true, snap_to_grid: true },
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
      view_prefs: { auto_arrange: false, snap_to_grid: true },
    };
    expect(orderedItems(manualFiles).map((entry) => entry.name)).toEqual([
      "Beta.txt",
      "file2.txt",
      "file10.txt",
      "Alpha",
    ]);
  });
});