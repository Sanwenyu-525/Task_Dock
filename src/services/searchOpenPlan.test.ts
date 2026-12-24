//! 共享搜索结果打开计划：桌面舱与开始菜单共用的定位映射。

import { describe, expect, it } from "vitest";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { planSearchOpen, searchResultSubtitle } from "./searchOpenPlan";

function item(overrides: Partial<GlobalSearchResult>): GlobalSearchResult {
  return {
    id: "row-1",
    category: "tasks",
    kind: "task",
    title: "标题",
    subtitle: "",
    snippet: "",
    occurred_at: null,
    status: null,
    priority: null,
    target_id: "target-1",
    parent_id: null,
    workspace_project_id: null,
    ...overrides,
  };
}

describe("searchOpenPlan", () => {
  it("maps workbench categories to their locate contracts", () => {
    const cases: Array<[string, string]> = [
      ["tasks", "tasks"],
      ["workspace", "tasks"],
      ["clipboard", "clipboard"],
      ["capture", "inbox"],
      ["shelf", "shelf"],
      ["life", "life"],
      ["planning", "roadmap"],
      ["notes", "inbox"],
      ["knowledge", "capability"],
    ];
    for (const [category, tab] of cases) {
      const plan = planSearchOpen(item({ category, kind: category }), "关键词");
      expect(plan.kind).toBe("workbench");
      if (plan.kind === "workbench") {
        expect(plan.target.tab).toBe(tab);
        expect(plan.target.locate).toEqual({
          category,
          id: "target-1",
          kind: category,
          parentId: null,
          workspaceProjectId: null,
          keyword: "关键词",
        });
      }
    }
  });

  it("keeps planning scope and agent focus context", () => {
    const planning = planSearchOpen(
      item({ category: "planning", kind: "feature", target_id: "f-1", parent_id: "plan-1", workspace_project_id: "wp-1" }),
      "规划",
    );
    expect(planning.kind).toBe("workbench");
    if (planning.kind === "workbench") {
      expect(planning.target.tab).toBe("roadmap");
      expect(planning.target.locate?.workspaceProjectId).toBe("wp-1");
      expect(planning.target.locate?.parentId).toBe("plan-1");
    }

    const agent = planSearchOpen(
      item({ category: "agents", kind: "run", id: "run-1", target_id: "session-1", parent_id: "src-1" }),
      "agent",
    );
    expect(agent).toEqual({
      kind: "workbench",
      target: { tab: "agents", sourceId: "src-1", sessionId: "session-1", refId: "run-1" },
    });
  });

  it("routes app / website categories to unified launch and reports unknown categories", () => {
    expect(planSearchOpen(item({ category: "apps", kind: "application", target_id: "app-1" }), "")).toEqual({
      kind: "app",
      targetId: "app-1",
    });
    // 网址分类同样走统一启动（后端按 target_type='url' 打开网址），不能落到不支持的定位页。
    expect(planSearchOpen(item({ category: "websites", kind: "url", target_id: "site-1" }), "")).toEqual({
      kind: "app",
      targetId: "site-1",
    });
    expect(planSearchOpen(item({ category: "mystery" }), "")).toEqual({ kind: "unsupported" });
  });

  it("builds a compact subtitle from subtitle and snippet", () => {
    expect(searchResultSubtitle(item({ subtitle: "任务", snippet: "内容摘要" }))).toBe("任务 · 内容摘要");
    expect(searchResultSubtitle(item({ subtitle: " ", snippet: "" }))).toBe("");
  });
});