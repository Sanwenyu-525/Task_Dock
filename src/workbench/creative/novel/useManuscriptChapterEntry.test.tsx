/** @vitest-environment jsdom */
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useManuscriptChapterEntry } from "./useManuscriptChapterEntry";

it("打开期间原章消失时返回弧光，不能用目录中第一份同名章代替", () => {
  const onReturn = vi.fn(), onNotice = vi.fn(), onInitialChapterApplied = vi.fn(), select = vi.fn();
  const { result } = renderHook(() => useManuscriptChapterEntry("book", {
    initialChapterId: "original", onNotice, onInitialChapterApplied,
    issueReturn: { chapterId: "original", onReturn, target: {
      moduleId: "characterArcs", arcId: "arc", nodeId: "node", fromChapterId: "original",
    } },
  }));
  result.current.selectFromDirectory([
    { id: "unrelated", title: "同名章", projectId: "book", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" },
  ], null, select);
  expect(select).not.toHaveBeenCalled();
  expect(onInitialChapterApplied).toHaveBeenCalledOnce();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到弧光节点关联的章节"));
});

it.each([
  { moduleId: "characters", characterId: "person", fromChapterId: "original" },
  { moduleId: "worldview", entryId: "entry", fromChapterId: "original" },
] as const)("$moduleId 来源章丢失时返回档案，不打开同名章", (target) => {
  const onReturn = vi.fn(), onNotice = vi.fn(), onInitialChapterApplied = vi.fn(), select = vi.fn();
  const { result } = renderHook(() => useManuscriptChapterEntry("book", {
    initialChapterId: "original", onNotice, onInitialChapterApplied,
    issueReturn: { chapterId: "original", onReturn, target },
  }));
  const summary = { title: "同名章", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" };
  result.current.selectFromDirectory([
    { ...summary, id: "unrelated", projectId: "book" },
    { ...summary, id: "original", projectId: "different-book" },
  ], null, select);
  expect(select).not.toHaveBeenCalled();
  expect(onInitialChapterApplied).toHaveBeenCalledOnce();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到来源章节"));
});
