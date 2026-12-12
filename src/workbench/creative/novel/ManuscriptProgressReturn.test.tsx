/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ManuscriptCrossModuleActions } from "./ManuscriptChapterNavigation";

afterEach(cleanup);

const target = {
  moduleId: "storyPlanning",
  progress: { rowId: "row-2", query: "重逢", kind: "all", volume: "vol-1", onlyIssues: true, page: 2 },
} as const;

it("从进度对照查看正文时仅来源章显示返回入口，归档后仍能返回", () => {
  const onReturn = vi.fn();
  const props = { chapterId: "ch2", archived: true, disabled: false, issueReturn: { chapterId: "ch2", target, onReturn } };
  const view = render(<ManuscriptCrossModuleActions {...props} />);
  expect(screen.queryByRole("button", { name: "返回大纲节点" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "返回进度对照" }));
  expect(onReturn).toHaveBeenCalledOnce();
  view.rerender(<ManuscriptCrossModuleActions {...props} chapterId="ch1" />);
  expect(screen.queryByRole("button", { name: "返回进度对照" })).toBeNull();
});

it("正文操作禁用期间不能返回进度对照，恢复后可返回", () => {
  const onReturn = vi.fn();
  const props = { chapterId: "ch2", archived: false, issueReturn: { chapterId: "ch2", target, onReturn } };
  const view = render(<ManuscriptCrossModuleActions {...props} disabled />);
  const button = screen.getByRole("button", { name: "返回进度对照" });
  expect(button.hasAttribute("disabled")).toBe(true);
  fireEvent.click(button);
  expect(onReturn).not.toHaveBeenCalled();
  view.rerender(<ManuscriptCrossModuleActions {...props} disabled={false} />);
  fireEvent.click(screen.getByRole("button", { name: "返回进度对照" }));
  expect(onReturn).toHaveBeenCalledOnce();
});
