/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptCrossModuleActions } from "./ManuscriptChapterNavigation";
import { useManuscriptChapterEntry } from "./useManuscriptChapterEntry";

afterEach(cleanup);
const target = { moduleId: "storyPlanning", outlineNodeId: "node-2" } as const;

it("正文仅在来源章显示大纲返回入口，归档仍可返回", () => {
  const onReturn = vi.fn();
  const props = { chapterId: "ch2", archived: true, disabled: false, issueReturn: { chapterId: "ch2", target, onReturn } };
  const view = render(<ManuscriptCrossModuleActions {...props} />);
  fireEvent.click(screen.getByRole("button", { name: "返回大纲节点" }));
  expect(onReturn).toHaveBeenCalledOnce();
  view.rerender(<ManuscriptCrossModuleActions {...props} chapterId="ch1" />);
  expect(screen.queryByRole("button", { name: "返回大纲节点" })).toBeNull();
});

it("目标章已不存在时返回原节点，不能选中首章或其他书的同 ID 章", () => {
  const onReturn = vi.fn(), onNotice = vi.fn(), onInitialChapterApplied = vi.fn(), select = vi.fn();
  const { result } = renderHook(() => useManuscriptChapterEntry("book", {
    initialChapterId: "ch2", onNotice, onInitialChapterApplied,
    issueReturn: { chapterId: "ch2", target, onReturn },
  }));
  const summary = { title: "同名章", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" };
  result.current.selectFromDirectory([
    { ...summary, id: "ch1", projectId: "book" },
    { ...summary, id: "ch2", projectId: "another" },
  ], null, select);
  expect(select).not.toHaveBeenCalled();
  expect(onInitialChapterApplied).toHaveBeenCalledOnce();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("大纲关联的章节"));
});
