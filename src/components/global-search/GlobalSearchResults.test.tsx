// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

it("悬停改选中项不触发 scrollIntoView，键盘选中仍滚动（滚轮滚动时列表与吸顶组头不跳动）", () => {
  const scrollSpy = vi.fn();
  const original = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = scrollSpy;
  const groups = [{
    category: "clipboard",
    has_more: false,
    items: [0, 1, 2].map((i) => ({
      id: `c${i}`, title: `截图 ${i}`, category: "clipboard", kind: "text", status: null,
      subtitle: "", snippet: "", occurred_at: null, priority: null,
      target_id: null, parent_id: null, workspace_project_id: null,
    })),
  }];
  const onHoverIndex = vi.fn();
  try {
    const { rerender } = render(<GlobalSearchResults
      groups={groups} keyword="" activeIndex={0} onSelect={vi.fn()} onHoverIndex={onHoverIndex}
    />);
    scrollSpy.mockClear();
    // 悬停到当前已选中项（索引未变）不应吞掉下一次键盘滚动的可见性维护
    fireEvent.mouseEnter(screen.getAllByRole("option")[0]);
    rerender(<GlobalSearchResults
      groups={groups} keyword="" activeIndex={1} onSelect={vi.fn()} onHoverIndex={onHoverIndex}
    />);
    expect(scrollSpy).toHaveBeenCalledTimes(1);

    // 悬停切到另一条：列表不滚动
    scrollSpy.mockClear();
    fireEvent.mouseEnter(screen.getAllByRole("option")[2]);
    expect(onHoverIndex).toHaveBeenCalledWith(2);
    rerender(<GlobalSearchResults
      groups={groups} keyword="" activeIndex={2} onSelect={vi.fn()} onHoverIndex={onHoverIndex}
    />);
    expect(scrollSpy).not.toHaveBeenCalled();

    // 随后键盘切换到下一条：恢复滚动
    rerender(<GlobalSearchResults
      groups={groups} keyword="" activeIndex={1} onSelect={vi.fn()} onHoverIndex={onHoverIndex}
    />);
    expect(scrollSpy).toHaveBeenCalledTimes(1);
  } finally {
    Element.prototype.scrollIntoView = original;
  }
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
