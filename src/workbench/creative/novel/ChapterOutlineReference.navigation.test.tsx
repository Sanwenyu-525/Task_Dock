/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChapterOutlineReference } from "./ChapterOutlineReference";
import { ChapterBriefReferences } from "./ChapterBriefReferences";
import type { NovelOutlineNode } from "./storyPlanning";
import type { OutlineBriefRefsNode } from "./outlineBriefIpc";

const { read, invoke, operationRefresh } = vi.hoisted(() => ({ read: vi.fn(), invoke: vi.fn(), operationRefresh: vi.fn() }));
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: operationRefresh }));
vi.mock("./ipc", () => ({ novelStoryPlanningSnapshot: read }));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));

const title = "渡口约定".repeat(30);
const node: NovelOutlineNode = {
  id: "a", projectId: "p", targetChapterId: "c", title, parentId: null, nodeKind: "chapter_ref",
  status: "planned", summary: "出发", sortOrder: 1, createdAt: "t", updatedAt: "t",
};
const source: OutlineBriefRefsNode = {
  nodeId: "b", nodeTitle: title, chapterId: "c", refsVersion: 1,
  fields: [{ field: "theme", capturedValue: "守约", currentValue: "守约", capturedBriefRevision: 1, stale: false }],
};
const props = { projectId: "p", chapterId: "c", onOpenOutlineNode: vi.fn() };
function openBrief() {
  const details = screen.getByText("本章企划依据").closest("details")!;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}
beforeEach(() => {
  vi.resetAllMocks();
  read.mockResolvedValue({ nodes: [node, { ...node, id: "b" }, { ...node, id: "other", projectId: "q" },
    { ...node, id: "another", targetChapterId: "d" }] });
  invoke.mockResolvedValue({ projectId: "p", briefRevision: 1, nodes: [source, { ...source, nodeId: "a" }] });
});
afterEach(cleanup);

it("同名长标题只展示本书本章，两个入口各按所在行的 ID 打开", async () => {
  render(<ChapterOutlineReference {...props} active />);
  fireEvent.click(screen.getByRole("button", { name: "本章大纲" }));
  const actions = await screen.findAllByRole("button", { name: /^查看大纲节点/ });
  expect(actions).toHaveLength(2);
  fireEvent.click(actions[1]);
  openBrief();
  const links = await screen.findAllByRole("button", { name: /^查看来源节点/ });
  expect(links.map(link => link.textContent)).toEqual(["查看来源节点 2", "查看来源节点 1"]);
  fireEvent.click(links[1]);
  expect(props.onOpenOutlineNode.mock.calls).toEqual([["c", "b"], ["c", "a"]]);
  expect(read).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledTimes(1);
});

it("刷新失败保留摘要，两个入口均不能使用旧快照", async () => {
  render(<ChapterOutlineReference {...props} active />);
  fireEvent.click(screen.getByRole("button", { name: "本章大纲" }));
  await screen.findByText("本章企划依据");
  openBrief();
  await screen.findAllByRole("button", { name: /^查看来源节点/ });
  read.mockRejectedValueOnce(new Error("读取失败"));
  fireEvent.click(screen.getByRole("button", { name: "重新读取本章大纲" }));
  expect((await screen.findByRole("alert")).textContent).toContain("仍显示上次读取的大纲");
  expect(screen.getAllByText("出发")).toHaveLength(2);
  expect(screen.queryAllByRole("button", { name: /^查看(大纲|来源)节点/ })).toHaveLength(0);
});

it.each([["q", "c"], ["p", "d"]])("企划结果串项目或章节时禁止打开 %s/%s", async (projectId, chapterId) => {
  invoke.mockResolvedValueOnce({ projectId, nodes: [{ ...source, chapterId }] });
  render(<ChapterBriefReferences {...props} mode="writing" />);
  openBrief();
  expect((await screen.findByRole("alert")).textContent).toContain("与本章不一致");
  expect(screen.queryByRole("button", { name: /^查看来源节点/ })).toBeNull();
});

it("审校模式即使传入回调也不提供写作导航", async () => {
  render(<ChapterBriefReferences {...props} mode="review" />);
  openBrief();
  await screen.findAllByText("守约");
  expect(screen.queryByRole("button", { name: /^查看来源节点/ })).toBeNull();
});

it("大纲或企划由 CLI 更新后沿同一操作订阅刷新，展开的企划依据不会重新折叠", async () => {
  const { rerender } = render(<ChapterOutlineReference {...props} active />);
  fireEvent.click(screen.getByRole("button", { name: "本章大纲" }));
  const original = await screen.findAllByRole("button", { name: /^查看大纲节点/ });
  expect(original).toHaveLength(2);
  openBrief();
  await screen.findAllByRole("button", { name: /^查看来源节点/ });
  const details = screen.getByText("本章企划依据").closest("details")!;
  expect(details.open).toBe(true);

  // The real CLI uses novel.outline / novel.story_brief as operation kinds.
  const [, kinds, refresh, blocked] = operationRefresh.mock.calls.at(-1)!;
  expect(operationRefresh.mock.calls.at(-1)![0]).toBe("p");
  expect(kinds).toEqual(expect.arrayContaining(["novel.outline", "novel.story_brief"]));
  expect(blocked).toBe(false);
  read.mockResolvedValueOnce({nodes: [{ ...node, id:"b", title:"已变更章纲", summary:"改走北门" }]});
  invoke.mockResolvedValueOnce({projectId:"p", briefRevision:2, nodes:[{
    ...source, fields:[{...source.fields[0], currentValue:"北门见", stale:true}],
  }]});
  act(() => refresh());
  await screen.findByRole("heading", { name:"已变更章纲" });
  await screen.findByText("北门见");
  expect(screen.getByText("本章企划依据").closest("details")).toBe(details);
  expect(details.open).toBe(true);
  expect(screen.getAllByRole("button", { name: /^查看大纲节点/ })).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: /^查看来源节点/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name:/^查看来源节点/ }));
  expect(props.onOpenOutlineNode).toHaveBeenLastCalledWith("c","b");
  expect(read).toHaveBeenCalledTimes(2);
  rerender(<ChapterOutlineReference {...props} active={false} />);
  await waitFor(() => expect(operationRefresh.mock.calls.at(-1)![3]).toBe(true));
});
