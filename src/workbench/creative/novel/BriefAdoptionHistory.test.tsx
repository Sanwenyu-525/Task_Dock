/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BriefAdoption } from "./storyBriefIpc";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { BriefAdoptionHistory } from "./BriefAdoptionHistory";
import { ChapterOutlineReference } from "./ChapterOutlineReference";

const saved: BriefAdoption = {
  id: "a1", linkId: "l1", noteId: "n1", noteTitle: "码头调研",
  noteRevision: 2, field: "premise", sourceExcerpts: ["旧水位", "南岸有堤坝"],
  appliedText: "用水位变化制造悬念", briefRevision: 7, createdAt: "2026-12-07T10:24:00Z", sourceAvailable: true,
};

async function open() {
  fireEvent.click(screen.getByRole("button", { name: "摘录来源记录" }));
  return screen.getByRole("dialog", { name: "摘录来源记录" });
}

beforeEach(() => invoke.mockReset());
afterEach(cleanup);

it("从记录打开历史原文和当前笔记，分别展示当时与当前的版本", async () => {
  invoke.mockResolvedValueOnce({ items: [saved], hasMore: false })
    .mockResolvedValueOnce({ id: "n1", title: "码头调研（更新）", content: "北岸新增站台", revision: 3 });
  render(<BriefAdoptionHistory projectId="novel-1" />);
  const dialog = within(await open());
  fireEvent.click(await dialog.findByText("核心卖点 · 码头调研"));
  expect(dialog.getByText(/企划 v7 · 笔记 v2/)).toBeTruthy();
  expect((dialog.getByLabelText("当时选中的笔记原文") as HTMLTextAreaElement).value).toBe("旧水位\n\n南岸有堤坝");
  expect(dialog.getByDisplayValue("用水位变化制造悬念")).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "查看当前笔记" }));
  expect(await dialog.findByLabelText(/当前笔记（v3）/)).toBeTruthy();
  expect(dialog.getByDisplayValue("北岸新增站台")).toBeTruthy();
  expect(invoke).toHaveBeenNthCalledWith(1, "novel_story_brief_adoptions_list", { projectId: "novel-1", limit: 12, offset: 0 });
  expect(invoke).toHaveBeenNthCalledWith(2, "novel_story_brief_adoption_note", { projectId: "novel-1", adoptionId: "a1" });
});

it("解除关联仍可回读历史选区，翻页不尝试打开已失效的笔记", async () => {
  invoke.mockResolvedValueOnce({ items: [{ ...saved, sourceAvailable: false }], hasMore: true })
    .mockResolvedValueOnce({ items: [{ ...saved, id: "a2", noteTitle: "下一页笔记" }], hasMore: false });
  render(<BriefAdoptionHistory projectId="novel-1" />);
  const dialog = within(await open());
  fireEvent.click(await dialog.findByText("核心卖点 · 码头调研"));
  expect(dialog.getByText(/原笔记已删除或已解除本书关联/)).toBeTruthy();
  expect(dialog.queryByRole("button", { name: "查看当前笔记" })).toBeNull();
  expect((dialog.getByLabelText("当时选中的笔记原文") as HTMLTextAreaElement).value).toBe("旧水位\n\n南岸有堤坝");
  fireEvent.click(dialog.getByRole("button", { name: "下一页" }));
  expect(await dialog.findByText("核心卖点 · 下一页笔记")).toBeTruthy();
  expect(dialog.queryByText("核心卖点 · 码头调研")).toBeNull();
  expect(invoke).toHaveBeenNthCalledWith(2, "novel_story_brief_adoptions_list", { projectId: "novel-1", limit: 12, offset: 12 });
});

it("旧桌面不认识来源查询时显示读失败，不误报为空历史", async () => {
  invoke.mockRejectedValueOnce(new Error("command not found")).mockResolvedValueOnce({ items: [], hasMore: false });
  render(<BriefAdoptionHistory projectId="novel-1" />);
  const dialog = within(await open());
  expect((await dialog.findByRole("alert")).textContent).toContain("摘录来源读取失败");
  expect(dialog.queryByText(/没有已保存的摘录来源/)).toBeNull();
  fireEvent.click(dialog.getByRole("button", { name: "重试" }));
  expect(await dialog.findByText(/没有已保存的摘录来源/)).toBeTruthy();
});

it("切章或隐藏正文资料时关闭来源弹窗，迟到的旧项目内容不会进入当前页面", async () => {
  let resolveOld!: (value: { items: BriefAdoption[]; hasMore: boolean }) => void;
  invoke.mockReturnValueOnce(new Promise((resolve) => { resolveOld = resolve; }))
    .mockResolvedValueOnce({ items: [], hasMore: false });
  const view = render(<ChapterOutlineReference projectId="p1" chapterId="first" active />);
  fireEvent.click(screen.getByRole("button", { name: "企划摘录来源" }));
  view.rerender(<ChapterOutlineReference projectId="p2" chapterId="next" active />);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "企划摘录来源" }));
  resolveOld({ items: [saved], hasMore: false });
  expect(await screen.findByText("本书还没有已保存的摘录来源。")).toBeTruthy();
  expect(screen.queryByText("核心卖点 · 码头调研")).toBeNull();
  view.rerender(<ChapterOutlineReference projectId="p2" chapterId="next" active={false} />);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(invoke).toHaveBeenNthCalledWith(1, "novel_story_brief_adoptions_list", { projectId: "p1", limit: 12, offset: 0 });
  expect(invoke).toHaveBeenNthCalledWith(2, "novel_story_brief_adoptions_list", { projectId: "p2", limit: 12, offset: 0 });
});
