// @vitest-environment jsdom

import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { bucketFiles, GitChangedFiles } from "./GitChangedFiles";

it("在已读取的文件中组合状态与路径筛选，并可打开匹配项", () => {
  const buckets = bucketFiles([
    { path: "src/ready.ts", status: "A ", group: "src" },
    { path: "src/pending.ts", status: " M", group: "src" },
    { path: "docs/pending.md", status: "??", group: "docs" },
    { path: "src/conflict.ts", status: "UU", group: "src" },
  ]);
  const onSelect = vi.fn();
  render(<GitChangedFiles buckets={buckets} fileCount={4} truncated selectedPath={null} onSelect={onSelect} />);

  const search = screen.getByRole("searchbox", { name: "搜索变更文件" });
  const filter = screen.getByRole("button", { name: "未暂存 1" });
  const group = screen.getByRole("group", { name: "变更文件状态" });
  expect(group.compareDocumentPosition(search) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.querySelectorAll(".d1-filegroup-head")).toHaveLength(0);
  const list = () => within(screen.getByRole("region", { name: "变更文件列表" }));
  fireEvent.click(filter);
  expect(filter.getAttribute("aria-pressed")).toBe("true");
  expect(list().queryByText("src/ready.ts")).toBeNull();

  fireEvent.change(search, { target: { value: " DOCS\\PENDING " } });
  expect(screen.getByText("当前筛选条件下没有匹配的文件。")).toBeTruthy();
  expect(screen.getByText(/有 1 个文件存在未解决冲突/)).toBeTruthy();
  expect(screen.getByText(/当前清单和搜索覆盖前 4 项/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "全部 4" }));
  expect(screen.getByRole("status").textContent).toBe("匹配 1 个文件");
  fireEvent.click(list().getByRole("button", { name: /docs\/pending.md/ }));
  expect(onSelect).toHaveBeenCalledWith("docs/pending.md");
});
