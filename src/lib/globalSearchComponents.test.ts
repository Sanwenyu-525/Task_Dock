import { describe, expect, it } from "vitest";
import type { GlobalSearchResponse, GlobalSearchResult } from "./globalSearchBridge";
import {
  componentResultsFromCatalog,
  mergeComponentSearchResults,
  type BuiltinComponentCatalog,
} from "./globalSearchComponents";

function builtin(id: string, name: string, kind: GlobalSearchResult["kind"] = "component"): GlobalSearchResult {
  return {
    id,
    category: "components",
    kind,
    title: name,
    subtitle: kind === "component" ? "组件 · ui" : kind === "hook" ? "Hook · ui" : "Token · color",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: id,
    parent_id: null,
    workspace_project_id: null,
  };
}

const catalog: BuiltinComponentCatalog = {
  assets: [
    { id: "c-btn", name: "Button", moduleGroup: "ui", modulePath: "src/ui/Button.tsx", description: "基础按钮" },
    { id: "c-login", name: "LoginForm", moduleGroup: "auth", modulePath: "src/auth/LoginForm.tsx", description: "登录表单" },
    { id: "c-card", name: "Card", moduleGroup: "ui", modulePath: "src/ui/Card.tsx", description: "卡片容器" },
  ],
  hooks: [
    { id: "h-login", name: "useLoginForm", moduleGroup: "auth", modulePath: "src/auth/useLoginForm.ts", description: "登录表单状态" },
  ],
  tokens: [
    { id: "t-login", name: "--login-accent", value: "#4f46e5", category: "color", source: "src/tokens.css" },
  ],
};

describe("内置组件目录搜索", () => {
  it("标题精确 > 前缀 > 包含 > 正文命中，并按类型与目录顺序稳定排序", () => {
    expect(componentResultsFromCatalog(catalog, "login").map((item) => item.id)).toEqual([
      "c-login",
      "h-login",
      "t-login",
    ]);
    expect(componentResultsFromCatalog(catalog, "button")[0]).toMatchObject({
      id: "c-btn",
      category: "components",
      kind: "component",
      subtitle: "组件 · ui",
      snippet: "基础按钮",
      target_id: "c-btn",
      parent_id: null,
    });
  });

  it("空词无结果，limit 截断命中", () => {
    expect(componentResultsFromCatalog(catalog, "   ")).toEqual([]);
    expect(componentResultsFromCatalog(catalog, "ui", 1)).toHaveLength(1);
  });

  it("非视觉条目与误收录不进入结果，正常组件命中不受影响", () => {
    const noisy: BuiltinComponentCatalog = {
      ...catalog,
      assets: [
        ...catalog.assets,
        { id: "n-provider", name: "SearchProvider", moduleGroup: "ui" },
        { id: "n-boundary", name: "SearchBoundary", moduleGroup: "ui" },
        { id: "n-const", name: "SEARCH_ICON", moduleGroup: "ui" },
        { id: "n-icon", name: "Icon", moduleGroup: "ui", visibility: "private" },
      ],
    };
    expect(componentResultsFromCatalog(noisy, "search").map((item) => item.id)).toEqual([]);
    expect(componentResultsFromCatalog(noisy, "icon").map((item) => item.id)).toEqual([]);
    expect(componentResultsFromCatalog(noisy, "button").map((item) => item.id)).toEqual(["c-btn"]);
  });
});

describe("内置结果与后端 components 分组合并", () => {
  const backend: GlobalSearchResponse = {
    query: "login",
    groups: [
      {
        category: "tasks",
        has_more: false,
        items: [{ ...builtin("task-1", "登录任务", "task"), category: "tasks", subtitle: "任务" }],
      },
      {
        category: "agents",
        has_more: false,
        items: [builtin("agent-1", "agent")],
      },
    ],
    total_returned: 2,
  };

  it("无命中时不改动响应；有内置命中时插在 apps 之后、agents 之前", () => {
    expect(mergeComponentSearchResults(backend, [], "login")).toBe(backend);
    const merged = mergeComponentSearchResults(backend, [builtin("c-login", "LoginForm")], "login");
    expect(merged.groups.map((group) => group.category)).toEqual(["tasks", "components", "agents"]);
    expect(merged.groups[1].items[0].id).toBe("c-login");
    expect(merged.total_returned).toBe(3);
  });

  it("合并外部与内置结果并保持每类上限，如实维护 has_more", () => {
    const external: GlobalSearchResult[] = Array.from({ length: 5 }, (_, index) =>
      builtin(`ext-unrelated-${index}`, `other-${index}`),
    );
    const response: GlobalSearchResponse = {
      query: "login",
      groups: [{ category: "components", items: external, has_more: true }],
      total_returned: 5,
    };
    const merged = mergeComponentSearchResults(
      response,
      [builtin("c-login", "LoginForm"), builtin("h-login", "useLoginForm", "hook")],
      "login",
      6,
    );
    const group = merged.groups.find((entry) => entry.category === "components")!;
    expect(group.items).toHaveLength(6);
    expect(group.items.slice(0, 2).map((item) => item.id)).toEqual(["c-login", "h-login"]);
    expect(group.has_more).toBe(true);
    expect(merged.total_returned).toBe(6);
  });

  it("外部扫描来源里的 Provider / 边界 / 常量别名不展示，分组随之收敛", () => {
    const response: GlobalSearchResponse = {
      query: "login",
      groups: [{
        category: "components",
        has_more: false,
        items: [
          builtin("ext-login", "LoginPanel"),
          builtin("ext-provider", "LoginProvider"),
          builtin("ext-boundary", "LoginBoundary"),
          builtin("ext-const", "LOGIN_ICON"),
        ],
      }],
      total_returned: 4,
    };
    const merged = mergeComponentSearchResults(response, [], "login");
    const group = merged.groups.find((entry) => entry.category === "components")!;
    expect(group.items.map((item) => item.id)).toEqual(["ext-login"]);
    expect(merged.total_returned).toBe(1);
  });
});