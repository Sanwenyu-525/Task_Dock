// @vitest-environment jsdom

import { describe, expect, it } from "vitest";
import {
  RAIL_DROP_ATTR,
  RAIL_KEY_ATTR,
  RAIL_UNGROUPED_KEY,
  hitRailDropTarget,
  railKeyOf,
  readRailDropTarget,
} from "./railDrop";

function railItem(drop: string, key: string | null): HTMLElement {
  const item = document.createElement("button");
  item.setAttribute(RAIL_DROP_ATTR, drop);
  if (key !== null) item.setAttribute(RAIL_KEY_ATTR, key);
  const inner = document.createElement("span");
  item.append(inner);
  document.body.append(item);
  return item;
}

describe("RAIL-DROP-01：只有带标记的条目才是落点", () => {
  it("分类条目命中自身，内部文字节点按最近祖先归属", () => {
    const item = railItem("app-category", "dev");
    expect(readRailDropTarget(item, "app-category")).toEqual({ kind: "app-category", category: "dev" });
    expect(readRailDropTarget(item.querySelector("span"), "app-category")).toEqual({
      kind: "app-category",
      category: "dev",
    });
    item.remove();
  });

  it("分区条目把 none 还原成未分组（groupId 为 null）", () => {
    const grouped = railItem("website-group", "grp-1");
    const ungrouped = railItem("website-group", RAIL_UNGROUPED_KEY);
    expect(readRailDropTarget(grouped, "website-group")).toEqual({
      kind: "website-group",
      groupId: "grp-1",
    });
    expect(readRailDropTarget(ungrouped, "website-group")).toEqual({
      kind: "website-group",
      groupId: null,
    });
    grouped.remove();
    ungrouped.remove();
  });

  it("没有标记、标记缺 key、元素为 null 都返回 null（不猜落点）", () => {
    const plain = document.createElement("button");
    const noKey = railItem("app-category", null);
    expect(readRailDropTarget(plain, "app-category")).toBeNull();
    expect(readRailDropTarget(noKey, "app-category")).toBeNull();
    expect(readRailDropTarget(null, "app-category")).toBeNull();
    expect(readRailDropTarget(undefined, "website-group")).toBeNull();
    noKey.remove();
  });
});

describe("RAIL-DROP-02：应用分类与网址分区在命中层互相隔离", () => {
  it("应用拖拽查不到分区条目，网址拖拽查不到分类条目", () => {
    const category = railItem("app-category", "dev");
    const group = railItem("website-group", "grp-1");
    expect(readRailDropTarget(group, "app-category")).toBeNull();
    expect(readRailDropTarget(category, "website-group")).toBeNull();
    category.remove();
    group.remove();
  });
});

describe("RAIL-DROP-03：坐标命中与身份 key", () => {
  it("按坐标命中，命中不到元素时返回 null", () => {
    const group = railItem("website-group", "grp-2");
    const hit = hitRailDropTarget(10, 10, "website-group", () => group);
    expect(hit).toEqual({ kind: "website-group", groupId: "grp-2" });
    expect(hitRailDropTarget(10, 10, "website-group", () => null)).toBeNull();
    group.remove();
  });

  it("railKeyOf 与条目上的 key 同源，未分组固定为 g:none", () => {
    expect(railKeyOf({ kind: "app-category", category: "dev" })).toBe("c:dev");
    expect(railKeyOf({ kind: "website-group", groupId: "grp-1" })).toBe("g:grp-1");
    expect(railKeyOf({ kind: "website-group", groupId: null })).toBe("g:none");
  });
});