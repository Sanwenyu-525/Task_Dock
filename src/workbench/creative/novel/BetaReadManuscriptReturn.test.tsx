/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptCrossModuleActions } from "./ManuscriptChapterNavigation";
import { useManuscriptChapterEntry } from "./useManuscriptChapterEntry";

afterEach(cleanup);
const target = { moduleId: "publish", exportId: "old", betaReadFeedbackId: "feedback" } as const;

it("打开试读原章期间章节消失，退回原反馈，不选中其他同名章节", () => {
  const onReturn = vi.fn(), select = vi.fn(), onNotice = vi.fn();
  const { result } = renderHook(() => useManuscriptChapterEntry("book", {
    initialChapterId: "c2", onNotice, issueReturn: { chapterId: "c2", target, onReturn },
  }));
  result.current.selectFromDirectory([
    { id: "c1", title: "回声", projectId: "book", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "", updatedAt: "" },
  ], null, select);
  expect(select).not.toHaveBeenCalled();
  expect(onReturn).toHaveBeenCalledOnce();
  expect(onNotice).toHaveBeenCalledWith("info", expect.stringContaining("试读反馈"));
});

it("只有试读反馈的目标章节显示返回入口，忙碌时禁止返回", () => {
  const onReturn = vi.fn();
  const props = { chapterId: "c2", archived: false, disabled: true, issueReturn: { chapterId: "c2", target, onReturn } };
  const view = render(<ManuscriptCrossModuleActions {...props} />);
  const button = screen.getByRole("button", { name: "返回试读反馈" });
  fireEvent.click(button);
  expect(onReturn).not.toHaveBeenCalled();
  view.rerender(<ManuscriptCrossModuleActions {...props} disabled={false} />);
  fireEvent.click(button);
  expect(onReturn).toHaveBeenCalledOnce();
  view.rerender(<ManuscriptCrossModuleActions {...props} chapterId="c1" />);
  expect(screen.queryByRole("button", { name: "返回试读反馈" })).toBeNull();
});
