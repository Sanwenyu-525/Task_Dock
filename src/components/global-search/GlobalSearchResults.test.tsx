// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { it, expect, vi } from "vitest";
import type { GlobalSearchResult } from "../../lib/globalSearchBridge";
import { GlobalSearchResults } from "./GlobalSearchResults";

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
