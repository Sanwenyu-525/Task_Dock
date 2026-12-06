/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NovelOutlineNode, NovelStoryPlanningSnapshot } from "./storyPlanning";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn() }));
vi.mock("./ipc", () => api);
import { ChapterOutlineReference } from "./ChapterOutlineReference";

const node: NovelOutlineNode = { id: "n1", projectId: "p1", parentId: null, nodeKind: "chapter_ref", title: "第二章章纲", summary: "发现信件\n决定赴约", status: "planned", targetChapterId: "c2", sortOrder: 1, createdAt: "t", updatedAt: "t" };
const snapshot = (nodes: NovelOutlineNode[] = [node]): NovelStoryPlanningSnapshot => ({ brief: null, nodes, plotlines: [], nodePlotlines: [] });
const props = { projectId: "p1", chapterId: "c2", active: true };
const expand = () => fireEvent.click(screen.getByRole("button", { name: "本章大纲" }));
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "重新读取本章大纲" }));
function deferred() {
  let resolve!: (value: NovelStoryPlanningSnapshot) => void;
  const promise = new Promise<NovelStoryPlanningSnapshot>((res) => { resolve = res; });
  return { promise, resolve };
}
beforeEach(() => { vi.resetAllMocks(); api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot()); });
afterEach(cleanup);

it("主动展开才读取已保存的当前章纲，展示摘要原文并提供续写入口", async () => {
  const resume = vi.fn();
  api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot([node, { ...node, id: "other", title: "第一章章纲", targetChapterId: "c1" }]));
  render(<ChapterOutlineReference {...props} onResumeWriting={resume} />);
  expect(api.novelStoryPlanningSnapshot).not.toHaveBeenCalled();
  expand();
  expect(await screen.findByRole("heading", { name: node.title })).toBeTruthy();
  expect(screen.getByText(/发现信件/).textContent).toBe(node.summary);
  expect(screen.queryByText("第一章章纲")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "回正文续写" }));
  expect(resume).toHaveBeenCalledOnce();
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledExactlyOnceWith("p1");
});

it("资料隐藏时不读取；同章重开复用成功快照，切章默认收起", async () => {
  const view = render(<ChapterOutlineReference {...props} active={false} />);
  expand();
  expect(api.novelStoryPlanningSnapshot).not.toHaveBeenCalled();
  view.rerender(<ChapterOutlineReference {...props} />);
  await screen.findByRole("heading", { name: node.title });
  view.rerender(<ChapterOutlineReference {...props} active={false} />);
  view.rerender(<ChapterOutlineReference {...props} />);
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(1);
  view.rerender(<ChapterOutlineReference {...props} chapterId="c1" />);
  expect(screen.getByRole("button", { name: "本章大纲" }).getAttribute("aria-expanded")).toBe("false");
  expect(screen.queryByRole("heading", { name: node.title })).toBeNull();
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(1);
});

it.each([{ projectId: "p1", chapterId: "c1" }, { projectId: "p2", chapterId: "c2" }])("切章或项目后旧请求不串入当前参考：%j", async (next) => {
  const old = deferred(); const current = deferred();
  api.novelStoryPlanningSnapshot.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
  const view = render(<ChapterOutlineReference {...props} />); expand();
  view.rerender(<ChapterOutlineReference {...props} {...next} />); expand();
  await act(async () => { old.resolve(snapshot()); });
  expect(screen.queryByText(node.title)).toBeNull();
  await act(async () => { current.resolve(snapshot([{ ...node, ...next, title: "当前章纲", targetChapterId: next.chapterId }])); });
  expect(await screen.findByRole("heading", { name: "当前章纲" })).toBeTruthy();
});

it("隐藏时作废在途响应，再展开重读，不能显示过期结果", async () => {
  const old = deferred();
  api.novelStoryPlanningSnapshot.mockReturnValueOnce(old.promise).mockResolvedValueOnce(snapshot([{ ...node, title: "重新读取的章纲" }]));
  const view = render(<ChapterOutlineReference {...props} />); expand();
  view.rerender(<ChapterOutlineReference {...props} active={false} />);
  await act(async () => { old.resolve(snapshot()); });
  expect(screen.queryByText(node.title)).toBeNull();
  view.rerender(<ChapterOutlineReference {...props} />);
  expect(await screen.findByRole("heading", { name: "重新读取的章纲" })).toBeTruthy();
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(2);
});

it("首读失败不伪装无关联，刷新失败保留上次摘要并可重试", async () => {
  api.novelStoryPlanningSnapshot.mockRejectedValueOnce(new Error("读取中断"));
  render(<ChapterOutlineReference {...props} />); expand();
  expect((await screen.findByRole("alert")).textContent).toContain("本章大纲读取失败");
  expect(screen.queryByText(/本章尚未关联/)).toBeNull();
  refresh(); await screen.findByRole("heading", { name: node.title });
  api.novelStoryPlanningSnapshot.mockRejectedValueOnce(new Error("刷新中断"));
  refresh();
  expect((await screen.findByRole("alert")).textContent).toContain("仍显示上次读取的大纲");
  expect(screen.getByRole("heading", { name: node.title })).toBeTruthy();
  api.novelStoryPlanningSnapshot.mockResolvedValueOnce(snapshot([])); refresh();
  expect(await screen.findByText(/本章尚未关联/)).toBeTruthy();
  expect(screen.queryByRole("heading", { name: node.title })).toBeNull();
});
