//! 独立搜索面板纯模型单测：多关键词 AND 匹配、文件 / 操作过滤、分组构建与计数。

import { describe, expect, it } from "vitest";
import type { DesktopShellApp } from "../lib/bridge";
import type { DesktopFileItem } from "../lib/bridge/desktopLayer";
import type { GlobalSearchGroup, GlobalSearchResult } from "../lib/globalSearchBridge";
import {
  actionMatches,
  buildSearchRows,
  fileMatches,
  queryTokens,
  recentFiles,
  rowCounts,
  SEARCH_QUICK_ACTIONS,
  webSearchUrl,
} from "./searchPanelModel";

function makeFile(overrides: Partial<DesktopFileItem> & Pick<DesktopFileItem, "id" | "name">): DesktopFileItem {
  return {
    ext: "",
    zone: "docs",
    auto_zone: "docs",
    path: "C:\\Users\\ASUS\\Desktop",
    size: 0,
    modified_ms: 0,
    is_dir: false,
    ...overrides,
  };
}

function makeApp(id: string, name: string): DesktopShellApp {
  return {
    target_id: id,
    display_name: name,
    category: "应用",
    favorite: false,
    search_keys: [name.toLowerCase()],
    last_used_at: null,
    use_count: 0,
    running: false,
    is_foreground: false,
  };
}

function makeResult(id: string, category: string, title: string): GlobalSearchResult {
  return {
    id,
    category,
    kind: "task",
    title,
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: null,
    parent_id: null,
    workspace_project_id: null,
  };
}

describe("queryTokens", () => {
  it("空白拆词并小写归一，过滤空段", () => {
    expect(queryTokens("  VS   Code  ")).toEqual(["vs", "code"]);
    expect(queryTokens("")).toEqual([]);
    expect(queryTokens("   ")).toEqual([]);
  });
});

describe("fileMatches", () => {
  it("空查询不做过滤", () => {
    expect(fileMatches(makeFile({ id: "f1", name: "a.txt" }), [])).toBe(true);
  });

  it("大小写不敏感，名称 / 扩展名 / 分区 / 路径任一命中", () => {
    const file = makeFile({ id: "f1", name: "Report.md", ext: "md", zone: "docs", path: "C:\\Desktop\\Report" });
    expect(fileMatches(file, ["report"])).toBe(true);
    expect(fileMatches(file, ["MD"])).toBe(true);
    expect(fileMatches(file, ["docs"])).toBe(true);
    expect(fileMatches(file, ["desktop"])).toBe(true);
  });

  it("多关键词 AND：必须全部命中", () => {
    const file = makeFile({ id: "f1", name: "Contract.pdf", ext: "pdf", path: "C:\\Desktop" });
    expect(fileMatches(file, ["contract", "pdf"])).toBe(true);
    expect(fileMatches(file, ["contract", "xlsx"])).toBe(false);
  });
});

describe("actionMatches", () => {
  it("匹配展示名与别名，多词 AND", () => {
    const lock = SEARCH_QUICK_ACTIONS.find((def) => def.id === "lock")!;
    expect(actionMatches(lock, ["lock"], "锁定桌面")).toBe(true);
    expect(actionMatches(lock, ["suoding"], "锁定桌面")).toBe(true);
    expect(actionMatches(lock, ["lock", "wifi"], "锁定桌面")).toBe(false);
  });
});

describe("recentFiles", () => {
  it("按修改时间倒序并截断", () => {
    const files = [
      makeFile({ id: "f1", name: "a", modified_ms: 100 }),
      makeFile({ id: "f2", name: "b", modified_ms: 300 }),
      makeFile({ id: "f3", name: "c", modified_ms: 200 }),
    ];
    expect(recentFiles(files, 2).map((file) => file.id)).toEqual(["f2", "f3"]);
  });
});

describe("buildSearchRows", () => {
  const apps = [makeApp("wechat", "微信")];
  const files = [
    makeFile({ id: "f1", name: "Contract.pdf", ext: "pdf", path: "C:\\Desktop" }),
    makeFile({ id: "f2", name: "Notes.txt", ext: "txt", path: "C:\\Desktop" }),
  ];
  const contentGroups: GlobalSearchGroup[] = [
    { category: "task", has_more: false, items: [makeResult("t1", "task", "本周任务")] },
  ];
  const actionLabels = Object.fromEntries(SEARCH_QUICK_ACTIONS.map((def) => [def.id, def.id]));

  it("scope=all 合并四类结果", () => {
    const rows = buildSearchRows({
      apps,
      files,
      contentGroups,
      actions: SEARCH_QUICK_ACTIONS,
      scope: "all",
      tokens: [],
      actionLabels,
    });
    expect(rows.map((row) => row.kind)).toEqual(["app", "file", "file", "content", "action", "action", "action", "action", "action", "action", "action"]);
  });

  it("scope=apps 只保留应用", () => {
    const rows = buildSearchRows({
      apps,
      files,
      contentGroups,
      actions: SEARCH_QUICK_ACTIONS,
      scope: "apps",
      tokens: [],
      actionLabels,
    });
    expect(rows.every((row) => row.kind === "app")).toBe(true);
  });

  it("scope=files 按文件 token 过滤", () => {
    const rows = buildSearchRows({
      apps,
      files,
      contentGroups,
      actions: SEARCH_QUICK_ACTIONS,
      scope: "files",
      tokens: ["contract"],
      actionLabels,
    });
    expect(rows.map((row) => row.kind)).toEqual(["file"]);
    expect(rows[0].key).toBe("file:f1");
  });
});

describe("webSearchUrl 与网页搜索行", () => {
  it("对关键词做 URL 编码并生成 Bing 搜索地址", () => {
    expect(webSearchUrl("  task dock 中文 ")).toBe(
      "https://www.bing.com/search?q=task%20dock%20%E4%B8%AD%E6%96%87",
    );
  });

  it("仅 scope=all 且有关键词时追加 web 行，计数计入总览", () => {
    const base = {
      apps: [],
      files: [],
      contentGroups: [],
      actions: SEARCH_QUICK_ACTIONS,
      tokens: ["wechat"],
      actionLabels: {},
    };
    const rows = buildSearchRows({ ...base, scope: "all", webQuery: " wechat " });
    const web = rows[rows.length - 1];
    expect(rows.map((row) => row.kind)).toEqual(["web"]);
    expect(web).toMatchObject({
      kind: "web",
      query: "wechat",
      url: "https://www.bing.com/search?q=wechat",
    });
    expect(buildSearchRows({ ...base, scope: "actions", webQuery: "wechat" }).some((row) => row.kind === "web")).toBe(false);
    expect(buildSearchRows({ ...base, scope: "all", webQuery: "   " }).some((row) => row.kind === "web")).toBe(false);

    const counts = rowCounts({ ...base, scope: "all", webQuery: "wechat" });
    expect(counts.all).toBe(1);
    expect(counts.actions).toBe(0);
  });
});

describe("rowCounts", () => {
  it("分类计数与总览一致", () => {
    const counts = rowCounts({
      apps: [makeApp("a", "A")],
      files: [makeFile({ id: "f1", name: "a" })],
      contentGroups: [{ category: "note", has_more: false, items: [makeResult("n1", "note", "N")] }],
      actions: SEARCH_QUICK_ACTIONS,
      scope: "all",
      tokens: [],
      actionLabels: Object.fromEntries(SEARCH_QUICK_ACTIONS.map((def) => [def.id, def.id])),
    });
    expect(counts.apps).toBe(1);
    expect(counts.files).toBe(1);
    expect(counts.content).toBe(1);
    expect(counts.actions).toBe(SEARCH_QUICK_ACTIONS.length);
    expect(counts.all).toBe(counts.apps + counts.files + counts.content + counts.actions);
  });
});
