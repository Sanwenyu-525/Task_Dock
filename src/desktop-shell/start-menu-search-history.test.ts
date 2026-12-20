//! 开始菜单搜索筛选与历史记录的纯函数测试。

import { describe, expect, it } from "vitest";
import type { DesktopShellApp } from "../lib/bridge";
import type { GlobalSearchGroup, GlobalSearchResult } from "../lib/globalSearchBridge";
import {
  availableSearchCategories,
  buildStartMenuSearchRows,
  filterContentGroups,
  mergeSearchHistory,
  normalizeSearchKeyword,
  resolveSearchFilter,
  SEARCH_FILTER_ALL,
  SEARCH_HISTORY_LIMIT,
} from "./startMenuSearchModel";

function app(targetId: string, name: string): DesktopShellApp {
  return {
    target_id: targetId,
    app_key: targetId,
    display_name: name,
    exe_path: "",
    category: "工具",
    source: "startmenu",
    favorite: false,
    search_keys: [name],
    last_used_at: null,
    use_count: 0,
    running: false,
    is_foreground: false,
  };
}

function item(category: string, id: string, title: string): GlobalSearchResult {
  return {
    id,
    category: category as GlobalSearchResult["category"],
    kind: "item",
    title,
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: id,
    parent_id: null,
    workspace_project_id: null,
  };
}

const groups: GlobalSearchGroup[] = [
  { category: "tasks", has_more: true, items: [item("tasks", "t1", "任务一")] },
  { category: "notes", has_more: false, items: [item("notes", "n1", "笔记一"), item("notes", "n2", "笔记二")] },
];

describe("start menu search model", () => {
  it("normalizes and merges search history with case-insensitive dedupe and limit", () => {
    expect(normalizeSearchKeyword("  周报\t 复盘  ")).toBe("周报 复盘");
    expect(normalizeSearchKeyword("   ")).toBeNull();
    expect(normalizeSearchKeyword("字".repeat(120))?.length).toBe(80);

    const merged = mergeSearchHistory(["a", "VS Code", "c"], "  vs   code ");
    expect(merged).toEqual(["vs code", "a", "c"]);

    const full = Array.from({ length: 12 }, (_, index) => `q${index}`);
    const capped = mergeSearchHistory(full, "new");
    expect(capped).toHaveLength(SEARCH_HISTORY_LIMIT);
    expect(capped[0]).toBe("new");
  });

  it("lists available categories, filters groups, and falls back when filter disappears", () => {
    expect(availableSearchCategories(groups)).toEqual(["tasks", "notes"]);
    expect(filterContentGroups(groups, SEARCH_FILTER_ALL)).toBe(groups);
    expect(filterContentGroups(groups, "notes").map((group) => group.category)).toEqual(["notes"]);
    expect(resolveSearchFilter(groups, "notes")).toBe("notes");
    expect(resolveSearchFilter(groups, "life")).toBe(SEARCH_FILTER_ALL);
  });

  it("builds rows for all results or only the chosen content category", () => {
    const allRows = buildStartMenuSearchRows([app("installed:calc", "计算器")], groups);
    expect(allRows.map((row) => row.key)).toEqual([
      "app:installed:calc",
      "content:tasks:tasks:t1",
      "content:notes:notes:n1",
      "content:notes:notes:n2",
    ]);

    const noteRows = buildStartMenuSearchRows([app("installed:calc", "计算器")], groups, "notes");
    expect(noteRows.map((row) => row.key)).toEqual([
      "content:notes:notes:n1",
      "content:notes:notes:n2",
    ]);
    expect(noteRows.every((row) => row.kind === "content")).toBe(true);
  });
});