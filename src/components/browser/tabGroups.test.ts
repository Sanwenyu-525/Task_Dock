//! 内嵌浏览器标签组（v24）纯函数测试：命名/配色、归一化连续块、渲染条目与快捷键槽位。

import { describe, expect, it } from "vitest";
import type { BrowserTabGroup } from "../../lib/browser";
import {
  MAX_TAB_GROUPS,
  MAX_TAB_GROUP_NAME_CHARS,
  buildStripItems,
  isTabGroupColor,
  nextTabGroupColor,
  nextTabGroupName,
  normalizeTabGroupName,
  normalizeTabGroups,
  selectableTabSlots,
  TAB_GROUP_COLORS,
} from "./tabGroups";

function group(overrides: Partial<BrowserTabGroup> & { id: string }): BrowserTabGroup {
  return {
    name: overrides.id,
    color: "blue",
    collapsed: false,
    ...overrides,
  };
}

function member(id: string, groupId: string | null = null) {
  return { id, groupId };
}

describe("标签组命名与配色", () => {
  it("组名去首尾空白、折叠连续空白，并按字符截断到 24 字", () => {
    expect(normalizeTabGroupName("  工作   资料  ")).toBe("工作 资料");
    const long = "组".repeat(40);
    expect(normalizeTabGroupName(long)).toHaveLength(MAX_TAB_GROUP_NAME_CHARS);
    // 按码点计数，emoji 不会被切成半个代理对
    const emoji = "😀".repeat(30);
    expect(Array.from(normalizeTabGroupName(emoji))).toHaveLength(MAX_TAB_GROUP_NAME_CHARS);
    expect(normalizeTabGroupName("   ")).toBe("");
  });

  it("默认名称取第一个未占用序号", () => {
    expect(nextTabGroupName([], "标签组")).toBe("标签组 1");
    expect(nextTabGroupName([{ name: "标签组 1" }, { name: "标签组 3" }], "标签组")).toBe(
      "标签组 2",
    );
    expect(nextTabGroupName([{ name: "Tab group 1" }], "Tab group")).toBe("Tab group 2");
  });

  it("默认颜色优先未占用色名，色板用尽后循环", () => {
    expect(nextTabGroupColor([])).toBe("grey");
    expect(nextTabGroupColor([{ color: "grey" }, { color: "blue" }])).toBe("red");
    const all = TAB_GROUP_COLORS.map((color) => ({ color }));
    expect(nextTabGroupColor(all)).toBe(TAB_GROUP_COLORS[all.length % TAB_GROUP_COLORS.length]);
    expect(isTabGroupColor("pink")).toBe(true);
    expect(isTabGroupColor("magenta")).toBe(false);
    expect(isTabGroupColor(null)).toBe(false);
  });
});

describe("normalizeTabGroups", () => {
  it("清理悬空 groupId、丢弃空组，并把同组成员收拢成连续块", () => {
    const tabs = [
      member("a"),
      member("b", "g1"),
      member("c"),
      member("d", "g1"),
      member("e", "missing"),
      member("f"),
    ];
    const groups = [
      group({ id: "g1", name: "工作", color: "green", collapsed: true }),
      group({ id: "empty", name: "空组", color: "red" }),
      group({ id: "g1", name: "重复 id", color: "pink" }),
      group({ id: "bad id!", name: "非法 id", color: "cyan" }),
    ];
    const result = normalizeTabGroups(tabs, groups, "标签组");
    expect(result.tabs.map((tab) => tab.id)).toEqual(["a", "b", "d", "c", "e", "f"]);
    expect(result.tabs.map((tab) => tab.groupId)).toEqual([null, "g1", "g1", null, null, null]);
    expect(result.groups).toEqual([
      { id: "g1", name: "工作", color: "green", collapsed: true },
    ]);
  });

  it("非法颜色回退 grey、空名回退默认名、组数上限 12", () => {
    const groups = Array.from({ length: 16 }, (_, index) =>
      group({ id: `g${index}`, name: index === 0 ? "  " : `组 ${index}`, color: "magenta" as never }),
    );
    const tabs = groups.map((g) => member(`t-${g.id}`, g.id));
    const result = normalizeTabGroups(tabs, groups, "标签组");
    expect(result.groups).toHaveLength(MAX_TAB_GROUPS);
    expect(result.groups[0]).toMatchObject({ name: "标签组", color: "grey" });
    // 超出上限的组被裁掉，对应标签降为散标签
    expect(result.tabs.find((tab) => tab.id === "t-g12")?.groupId).toBeNull();
    expect(result.groups.some((g) => g.id === "g12")).toBe(false);
  });

  it("不修改入参", () => {
    const tabs = [member("a", "g1"), member("b"), member("c", "g1")];
    const groups = [group({ id: "g1" })];
    const snapshotTabs = JSON.stringify(tabs);
    const snapshotGroups = JSON.stringify(groups);
    normalizeTabGroups(tabs, groups);
    expect(JSON.stringify(tabs)).toBe(snapshotTabs);
    expect(JSON.stringify(groups)).toBe(snapshotGroups);
  });
});

describe("buildStripItems", () => {
  it("按视觉顺序输出散标签与组条目，并标出组内活动成员", () => {
    const tabs = [
      member("a"),
      member("b", "g1"),
      member("c"),
      member("d", "g1"),
      member("e", "g2"),
    ];
    const groups = [
      group({ id: "g1", name: "工作", collapsed: false }),
      group({ id: "g2", name: "阅读", collapsed: true }),
    ];
    const items = buildStripItems(tabs, groups, "d");
    expect(items.map((item) => item.kind)).toEqual(["tab", "group", "tab", "group"]);
    expect(items[0]).toMatchObject({ kind: "tab", tab: { id: "a" } });
    expect(items[1]).toMatchObject({
      kind: "group",
      group: { id: "g1" },
      activeTabId: "d",
    });
    if (items[1]?.kind === "group") {
      expect(items[1].tabs.map((tab) => tab.id)).toEqual(["b", "d"]);
    }
    expect(items[2]).toMatchObject({ kind: "tab", tab: { id: "c" } });
    expect(items[3]).toMatchObject({
      kind: "group",
      group: { id: "g2" },
      activeTabId: null,
    });
  });
});

describe("selectableTabSlots", () => {
  it("展开组每个成员各占一槽；折叠组整体占一槽并指向活动/首成员", () => {
    const tabs = [
      member("a"),
      member("b", "g-open"),
      member("c", "g-open"),
      member("d", "g-closed"),
      member("e", "g-closed"),
      member("f"),
    ];
    const groups = [
      group({ id: "g-open", collapsed: false }),
      group({ id: "g-closed", collapsed: true }),
    ];
    expect(selectableTabSlots(tabs, groups, "a").map((slot) => slot.tabId)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "f",
    ]);

    // 折叠组内当前活动标签为 e 时，槽位指向 e；没有活动成员时指向首成员
    expect(selectableTabSlots(tabs, groups, "e").map((slot) => slot.tabId)).toEqual([
      "a",
      "b",
      "c",
      "e",
      "f",
    ]);
    expect(selectableTabSlots(tabs, groups, null).map((slot) => slot.tabId)).toEqual([
      "a",
      "b",
      "c",
      "d",
      "f",
    ]);
  });
});