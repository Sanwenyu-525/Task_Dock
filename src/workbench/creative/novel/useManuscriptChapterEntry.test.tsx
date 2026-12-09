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
