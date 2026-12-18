// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, it, expect, vi } from "vitest";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import { GlobalSearchResults } from "./GlobalSearchResults";

afterEach(() => cleanup());

it("任务用界面状态，收集箱副标题不重复展示内部状态码", () => {
  const item = (category: string, status: string, subtitle = ""): GlobalSearchResult => ({
    id: status, title: "回访", category, kind: category === "tasks" ? "task" : "text",
    status, subtitle, snippet: "", occurred_at: null, priority: null, target_id: null,
    parent_id: null, workspace_project_id: null,
  });
  render(<GlobalSearchResults
    groups={[
      { category: "tasks", has_more: false, items: [item("tasks", "pending"), item("tasks", "completed")] },
      { category: "capture", has_more: false, items: [item("capture", "inbox", "未处理 · 链接")] },
    ]}
    keyword="" activeIndex={-1} onSelect={vi.fn()} onHoverIndex={vi.fn()}
  />);
  const rows = screen.getAllByRole("option").map(row => row.textContent);
  expect(rows[0]).toContain("未完成");
  expect(rows[1]).toContain("已完成");
  expect(rows[2]).toContain("未处理 · 链接");
  expect(rows.join("")).not.toMatch(/pending|completed|inbox/);
});

it("分组带 data-category，供分类色（--gs-cat）与浮卡样式定位", () => {
  const groups = (["tasks", "components"] as const).map((category) => ({
    category,
    has_more: false,
    items: [{
      id: `${category}-1`, title: "DeepSeek", category, kind: "component", status: null,
      subtitle: "", snippet: "", occurred_at: null, priority: null,
      target_id: null, parent_id: null, workspace_project_id: null,
    }],
  }));
  render(<GlobalSearchResults
    groups={groups} keyword="deep" activeIndex={1} onSelect={vi.fn()} onHoverIndex={vi.fn()}
  />);
  const sections = [...document.querySelectorAll(".gs-group")];
  expect(sections.map((node) => node.getAttribute("data-category"))).toEqual(["tasks", "components"]);
  // 分类色挂在分组上，卡片作为子节点继承，不需要逐条写内联色。
  expect(sections[1].querySelector(".gs-item")).toBeTruthy();
  expect(screen.getAllByRole("option")[1].classList.contains("active")).toBe(true);
});

it("胶囊变体：条目挂全局卡片类（cap-card + is-interactive），默认弹窗形态保持扁平行", () => {
  const groups = [{
    category: "tasks",
    has_more: false,
    items: [{
      id: "t1", title: "登录", category: "tasks", kind: "task", status: null,
      subtitle: "", snippet: "", occurred_at: null, priority: null,
      target_id: "t1", parent_id: null, workspace_project_id: null,
    }],
  }];
  const { rerender } = render(<GlobalSearchResults
    groups={groups} keyword="" activeIndex={-1} onSelect={vi.fn()} onHoverIndex={vi.fn()}
  />);
  expect(screen.getByRole("option").classList.contains("cap-card")).toBe(false);

  rerender(<GlobalSearchResults
    groups={groups} keyword="" activeIndex={0} onSelect={vi.fn()} onHoverIndex={vi.fn()} capsule
  />);
  const row = screen.getByRole("option");
  expect(row.classList.contains("cap-card")).toBe(true);
  expect(row.classList.contains("is-interactive")).toBe(true);
  expect(row.classList.contains("active")).toBe(true);
});
