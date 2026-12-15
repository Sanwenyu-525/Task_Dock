/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OutlineProgressSnapshot } from "./outlineProgressIpc";
import type { NovelStoryPlanningSnapshot } from "./storyPlanning";

const api = vi.hoisted(() => ({ read: vi.fn(), visible: true }));
vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: api.read }));
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => api.visible }));
import { OutlineProgressPanel } from "./OutlineProgressPanel";

function data(overrides: Partial<OutlineProgressSnapshot> = {}): OutlineProgressSnapshot {
  return { projectId: "p1", outlineRevision: 3, volumes: [],
    chapters: [{ id: "c1", volumeId: null, volumeTitle: null, title: "第一章 实稿", wordCount: 20, sortOrder: 0 }],
    nodes: [{ id: "n1", parentId: null, nodeKind: "chapter_ref", title: "待办章纲", targetChapterId: "c1", status: "planned", sortOrder: 0 }],
    ...overrides };
}
const planning: NovelStoryPlanningSnapshot = { brief: null, outlineRevision: 3, nodes: [], plotlines: [], nodePlotlines: [] };
const props = { projectId: "p1", snapshot: planning, blocked: false, archived: false,
  onOpenNode: vi.fn(), openManuscriptChapter: vi.fn(), refreshPlanning: vi.fn().mockResolvedValue(undefined) };
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "刷新进度对照" }));
function deferred() {
  let resolve!: (value: OutlineProgressSnapshot) => void;
  const promise = new Promise<OutlineProgressSnapshot>((done) => { resolve = done; });
  return { promise, resolve };
}
beforeEach(() => { vi.clearAllMocks(); api.visible = true; api.read.mockResolvedValue(data()); });
afterEach(cleanup);

it("按真实状态显示计划和正文，能定位原节点或具体正文；归档仍允许只读跳转", async () => {
  render(<OutlineProgressPanel {...props} archived />);
  await screen.findByRole("heading", { name: "待办章纲" });
  expect(screen.getByTestId("outline-progress-summary").textContent).toContain("全书 1 章 · 1 章有正文 · 20 字");
  expect(screen.getByText(/计划标记：计划/)).toBeTruthy();
  expect(screen.getByText(/计划仍标为计划，但已经有正文/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "查看大纲节点：待办章纲" }));
  expect(props.onOpenNode).toHaveBeenCalledExactlyOnceWith("n1");
  fireEvent.click(screen.getByRole("button", { name: "查看正文：第一章 实稿" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c1");
  expect(screen.getByText("归档项目可查阅进度和正文。")).toBeTruthy();
});

it("首读失败不当作没有规划；刷新失败保留旧内容但阻止使用旧关联跳转，重试可恢复", async () => {
  api.read.mockRejectedValueOnce(new Error("读取中断"));
  render(<OutlineProgressPanel {...props} />);
  expect((await screen.findByRole("alert")).textContent).toContain("进度对照读取失败");
  expect(screen.queryByText("还没有章节计划或正文")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重新读取进度对照" }));
  await screen.findByRole("heading", { name: "待办章纲" });
  api.read.mockRejectedValueOnce(new Error("刷新中断")); refresh();
  await screen.findByText("更新失败，正在显示上次进度");
  expect((screen.getByRole("button", { name: "查看大纲节点：待办章纲" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByRole("heading", { name: "待办章纲" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "重新读取进度对照" }));
  await screen.findByText(/计划仍标为计划/);
  expect((screen.getByRole("button", { name: "查看大纲节点：待办章纲" }) as HTMLButtonElement).disabled).toBe(false);
});

it("父规划版本更新后重读；版本不一致时明确提示并阻止跳转", async () => {
  const view = render(<OutlineProgressPanel {...props} />);
  await screen.findByRole("heading", { name: "待办章纲" });
  api.read.mockResolvedValueOnce(data({ outlineRevision: 4 })); refresh();
  await screen.findByText("大纲版本已变化，请更新故事规划后再定位");
  const target = screen.getByRole("button", { name: "查看大纲节点：待办章纲" }) as HTMLButtonElement;
  expect(target.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "更新故事规划" }));
  expect(props.refreshPlanning).toHaveBeenCalledOnce();
  api.read.mockResolvedValueOnce(data({ outlineRevision: 4 }));
  view.rerender(<OutlineProgressPanel {...props} snapshot={{ ...planning, outlineRevision: 4 }} />);
  await screen.findByText(/全书 1 章/);
  await act(async () => {});
  expect(target.disabled).toBe(false);
  expect(api.read).toHaveBeenCalledTimes(3);
});

it("隐藏期间作废在途响应，重新显示后补读；项目切换不会混入旧项目", async () => {
  const old = deferred(); api.read.mockReturnValueOnce(old.promise);
  const view = render(<OutlineProgressPanel {...props} />);
  api.visible = false; view.rerender(<OutlineProgressPanel {...props} />);
  await act(async () => old.resolve(data()));
  expect(screen.queryByRole("heading", { name: "待办章纲" })).toBeNull();
  api.visible = true;
  api.read.mockResolvedValueOnce(data({ projectId: "p2", chapters: [], nodes: [] }));
  view.rerender(<OutlineProgressPanel {...props} projectId="p2" />);
  await screen.findByText("还没有章节计划或正文");
  expect(screen.queryByRole("heading", { name: "待办章纲" })).toBeNull();
  expect(api.read).toHaveBeenLastCalledWith("p2");
});

it("未保存故事规划时禁用定位；仅有舍弃关联与普通无关联章节能清楚区分", async () => {
  api.read.mockResolvedValueOnce(data({ nodes: [{ ...data().nodes[0], status: "dropped" }] }));
  render(<OutlineProgressPanel {...props} blocked />);
  await screen.findByRole("heading", { name: "第一章 实稿" });
  expect(screen.getByText(/仅关联已舍弃计划：待办章纲/)).toBeTruthy();
  expect((screen.getByRole("button", { name: "查看已舍弃大纲节点：待办章纲" }) as HTMLButtonElement).disabled).toBe(true);
  expect((screen.getByRole("button", { name: "查看正文：第一章 实稿" }) as HTMLButtonElement).disabled).toBe(true);
});

it("5000章只挂载一页，搜索中文末章一步命中，整本字数不随筛选变化", async () => {
  api.read.mockResolvedValueOnce(data({ nodes: [], chapters: Array.from({ length: 5000 }, (_, index) => ({
    id: `c${index + 1}`, volumeId: null, volumeTitle: null, title: `第${index + 1}章 归途`, wordCount: 2, sortOrder: index,
  })) }));
  render(<OutlineProgressPanel {...props} />);
  const list = await screen.findByRole("list", { name: "进度对照结果" });
  expect(within(list).getAllByRole("listitem")).toHaveLength(50);
  fireEvent.click(screen.getByRole("button", { name: "下一页" }));
  expect(document.activeElement).toBe(screen.getByRole("list", { name: "进度对照结果" }));
  expect(screen.getByRole("heading", { name: "第51章 归途" })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "搜索进度对照" }), { target: { value: "第五千章" } });
  expect(within(list).getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "查看正文：第5000章 归途" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith("c5000");
  expect(screen.getByTestId("outline-progress-summary").textContent).toContain("全书 5000 章 · 5000 章有正文 · 10,000 字");
  expect(screen.queryByRole("navigation", { name: "进度对照分页" })).toBeNull();
});

it("刷新缩小结果后将回退页码写回，结果再增长不会复活旧页", async () => {
  const pagesOf = (count: number) => data({ nodes: [], chapters: Array.from({ length: count }, (_, index) => ({
    id: `c${index + 1}`, volumeId: null, volumeTitle: null, title: `第${index + 1}章 归途`, wordCount: 2, sortOrder: index,
  })) });
  api.read.mockResolvedValueOnce(pagesOf(101));
  render(<OutlineProgressPanel {...props} />);
  await screen.findByRole("list", { name: "进度对照结果" });
  const filter = screen.getByRole("textbox", { name: "搜索进度对照" });
  fireEvent.change(filter, { target: { value: "归途" } });
  const pagination = screen.getByRole("navigation", { name: "进度对照分页" });
  fireEvent.click(within(pagination).getByRole("button", { name: "下一页" }));
  fireEvent.click(within(pagination).getByRole("button", { name: "下一页" }));
  expect(within(pagination).getByText("第 3 / 3 页")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "第101章 归途" })).toBeTruthy();

  api.read.mockResolvedValueOnce(pagesOf(51)); refresh();
  expect(await within(pagination).findByText("第 2 / 2 页")).toBeTruthy();
  expect(screen.getByRole("heading", { name: "第51章 归途" })).toBeTruthy();
  api.read.mockResolvedValueOnce(pagesOf(101)); refresh();
  expect(await within(pagination).findByText("第 2 / 3 页")).toBeTruthy();
  expect(screen.queryByRole("heading", { name: "第101章 归途" })).toBeNull();
  expect(filter).toHaveProperty("value", "归途");
});

it("不完整结果保留错误语义；无定位能力时不宣称可以查看具体正文", async () => {
  api.read.mockResolvedValueOnce({ projectId: "p1", nodes: [], chapters: [] });
  render(<OutlineProgressPanel {...props} openManuscriptChapter={undefined} />);
  await screen.findByText("未取得完整的进度对照快照");
  fireEvent.click(screen.getByRole("button", { name: "重新读取进度对照" }));
  await screen.findByRole("heading", { name: "待办章纲" });
  expect(screen.queryByRole("button", { name: /查看正文/ })).toBeNull();
});
