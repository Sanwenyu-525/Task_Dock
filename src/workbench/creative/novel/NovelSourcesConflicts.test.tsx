/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import * as sourceIpc from "../../../lib/novelSources";
import { NovelSourcesConflicts } from "./NovelSourcesConflicts";
import type { NovelImportConflict } from "../../../lib/bridge";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it("采用来源必须明确确认替换正文，取消时不提交", () => {
  const conflict = {
    id: "conflict", chapterId: "chapter", chapterTitle: "第一章", relativePath: "第一章.md",
    kind: "source_changed_local_changed", detail: "双方都修改了正文",
  } as NovelImportConflict;
  const resolve = vi.fn();
  render(<NovelSourcesConflicts projectId="book" conflicts={[conflict]} total={1} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={resolve} />);
  expect(screen.getByText(/正文和来源都已修改/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "采用来源" }));
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "取消" }));
  expect(resolve).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "采用来源" }));
  fireEvent.click(screen.getByRole("button", { name: "替换正文" }));
  expect(resolve).toHaveBeenCalledExactlyOnceWith(conflict, "use_source");
});

it("按需回读处理记录，显示章节、来源和作者的决定", async () => {
  const read = vi.spyOn(sourceIpc, "novelImportConflictList").mockResolvedValue({
    items: [{ id: "resolved", chapterTitle: "第一章", relativePath: "卷一/第一章.md", resolution: "keep_local" } as NovelImportConflict],
    total: 1,
  });
  render(<NovelSourcesConflicts projectId="book" conflicts={[]} total={0} archived={false} resolvingId={null} onRefresh={vi.fn()} onResolve={vi.fn()} />);
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "已解决记录" }));
  const record = within(await screen.findByRole("region", { name: "已解决的导入冲突" }));
  expect(read).toHaveBeenCalledWith("book", "resolved", 20);
  expect(record.getByText("第一章")).toBeTruthy();
  expect(record.getByText("已保留本地正文")).toBeTruthy();
  expect(record.getByText("卷一/第一章.md")).toBeTruthy();
  expect(record.queryByRole("button")).toBeNull();
});
