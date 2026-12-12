/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn() }));
const progress = vi.hoisted(() => vi.fn());
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
vi.mock("./outlineProgressIpc", () => ({ novelOutlineProgressRead: progress }));
const create = vi.hoisted(() => vi.fn());
vi.mock("./ipc", () => api);
vi.mock("./outlineIpc", () => ({ novelOutlineChapterCreate: create }));
import { StoryPlanningPanel } from "./StoryPlanningPanel";
import { dirtyModuleGuard } from "../../../lib/moduleGuard";
const node = { id: "outline-2", projectId: "p1", parentId: null, nodeKind: "chapter_ref" as const, title: "第二章 初次交锋", summary: "章纲摘要不应进入正文", status: "planned" as const, targetChapterId: null as string | null, sortOrder: 0, createdAt: "t", updatedAt: "t" };
const snapshot = { brief: null, outlineRevision: 3, nodes: [node], plotlines: [], nodePlotlines: [] };
const chapter = { id: "chapter-2", projectId: "p1", volumeId: null, title: node.title, wordCount: 0, sortOrder: 1, createdAt: "t", updatedAt: "t" };
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null,
  switchModule: vi.fn(), archived: false, onNotice: vi.fn(), initialTab: "outline" as const, openManuscriptChapter: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks(); localStorage.clear(); api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot);
  api.novelChapterList.mockResolvedValue({ chapters: [] }); api.novelVolumeList.mockResolvedValue({ volumes: [] });
  create.mockImplementation(async () => {
    api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, outlineRevision: 4, nodes: [{ ...node, targetChapterId: chapter.id }] });
    return { chapter, node: { ...node, targetChapterId: chapter.id, revision: 4, plotlineIds: [] }, created: true };
  });
});
afterEach(() => { cleanup(); localStorage.clear(); });

it("补写草稿绑定选中章节，放弃后重新打开大纲不会恢复已放弃的草稿", async () => {
  progress.mockResolvedValue({ projectId: "p1", outlineRevision: 3, nodes: [], volumes: [], chapters: [chapter] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  render(<StoryPlanningPanel {...props} initialTab="progress" />);
  fireEvent.change(await screen.findByRole("textbox", { name: "搜索进度对照" }), { target: { value: "初次" } });
  fireEvent.click(await screen.findByRole("button", { name: "补写章纲：" + chapter.title }));
  expect(screen.getByRole<HTMLInputElement>("combobox", { name: "目标章节" }).value).toContain(chapter.title);
  expect(screen.getByRole<HTMLButtonElement>("tab", { name: "进度对照" }).disabled).toBe(true);
  const back = screen.getByRole<HTMLButtonElement>("button", { name: "返回进度对照" });
  expect(back.disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  fireEvent.click(back);
  expect((await screen.findByRole<HTMLInputElement>("textbox", { name: "搜索进度对照" })).value).toBe("初次");
  expect(progress).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole("tab", { name: "大纲" }));
  expect(screen.queryByRole("button", { name: "返回进度对照" })).toBeNull();
  expect(screen.queryByRole("button", { name: "创建节点" })).toBeNull();
  expect(create).not.toHaveBeenCalled();
});

it("进度中的章已不在当前目录时留在对照，不跳到其他节点", async () => {
  progress.mockResolvedValue({ projectId: "p1", outlineRevision: 3, nodes: [], volumes: [], chapters: [chapter] });
  render(<StoryPlanningPanel {...props} initialTab="progress" />);
  fireEvent.click(await screen.findByRole("button", { name: "补写章纲：" + chapter.title }));
  expect(props.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("刷新进度对照"));
  expect(screen.getByRole("tab", { name: "进度对照" }).getAttribute("aria-selected")).toBe("true");
  expect(create).not.toHaveBeenCalled();
});

it("正文入口指定大纲页；从保存章纲创建后刷新关联并精确导航，导航时无脏表单", async () => {
  const open = vi.fn(() => expect(dirtyModuleGuard()).toBeNull());
  render(<StoryPlanningPanel {...props} openManuscriptChapter={open} />);
  const button = await screen.findByRole("button", { name: "创建章节并写作" });
  expect(screen.getByRole("tab", { name: /大纲/ }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByText(/新章位于「未分卷」/)).toBeTruthy();
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(open).toHaveBeenCalledExactlyOnceWith(chapter.id));
  expect(create).toHaveBeenCalledExactlyOnceWith("p1", node.id, 3, null);
  expect(props.onNotice).toHaveBeenCalledWith("ok", expect.stringContaining(node.title));
});

it("建章成功后携带来源节点进入正文，不重复调用旧导航", async () => {
  const navigateTo = vi.fn(() => expect(dirtyModuleGuard()).toBeNull());
  render(<StoryPlanningPanel {...props} navigateTo={navigateTo} />);
  fireEvent.click(await screen.findByRole("button", { name: "创建章节并写作" }));
  await waitFor(() => expect(navigateTo).toHaveBeenCalledExactlyOnceWith({
    moduleId: "manuscript", chapterId: chapter.id, returnTo: { moduleId: "storyPlanning", outlineNodeId: node.id },
  }));
  expect(props.openManuscriptChapter).not.toHaveBeenCalled();
});

it("多个节点引用同章时，查看正文并返回后定位实际来源子节点", async () => {
  const navigateTo = vi.fn();
  const parent = { ...node, id: "parent", title: "初遇", targetChapterId: chapter.id };
  const child = { ...node, parentId: parent.id, targetChapterId: chapter.id };
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, nodes: [parent, child] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  const view = render(<StoryPlanningPanel {...props} archived navigateTo={navigateTo} openManuscriptChapter={undefined} />);
  fireEvent.click(await screen.findByRole("button", { name: /第二章 初次交锋/ }));
  fireEvent.click(screen.getByRole("button", { name: "查看关联正文" }));
  const source = { moduleId: "storyPlanning" as const, outlineNodeId: child.id };
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: chapter.id, returnTo: source });
  expect(create).not.toHaveBeenCalled();
  view.unmount();
  render(<StoryPlanningPanel {...props} archived initialTab="brief"
    navigationRequest={{ id: "return-to-outline", createdAt: Date.now(), target: source }} />);
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { name: `大纲节点：${child.title}` })));
  expect(screen.getByRole("button", { name: /第二章 初次交锋/ }).closest(".is-active")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("标题").disabled).toBe(true);
});

it("从本章资料定位情节节点，未保存时保护修改，返回按原章 ID", async () => {
  const navigateTo = vi.fn();
  const source = { ...node, nodeKind: "beat", targetChapterId: chapter.id };
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, nodes: [source] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  render(<StoryPlanningPanel {...props} navigateTo={navigateTo} initialTab="brief"
    navigationRequest={{ id: "from-writing", createdAt: Date.now(), target: {
      moduleId: "storyPlanning", outlineNodeId: source.id, fromChapterId: chapter.id,
    } }} />);
  const back = await screen.findByRole("button", { name: "返回来源正文" });
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: "未保存的标题" } });
  expect(back.hasAttribute("disabled")).toBe(true);
  fireEvent.change(screen.getByLabelText("标题"), { target: { value: source.title } });
  fireEvent.click(back);
  expect(navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: chapter.id,
    returnTo: { moduleId: "storyPlanning", outlineNodeId: source.id } });
});

it("资料栏打开途中大纲已改绑，不能跳到其他章节的节点", async () => {
  const consumed = vi.fn();
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, nodes: [{ ...node, targetChapterId: "other" }] });
  render(<StoryPlanningPanel {...props} navigateTo={vi.fn()} initialTab="brief" onNavigationConsumed={consumed}
    navigationRequest={{ id: "changed", createdAt: Date.now(), target: {
      moduleId: "storyPlanning", outlineNodeId: node.id, fromChapterId: chapter.id,
    } }} />);
  await waitFor(() => expect(consumed).toHaveBeenCalledWith("changed"));
  expect(screen.queryByRole("button", { name: "返回来源正文" })).toBeNull();
  expect(screen.queryByLabelText("标题")).toBeNull();
  expect(props.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到"));
});

it("章纲有未保存修改时禁止建章并说明原因", async () => {
  render(<StoryPlanningPanel {...props} />);
  const title = await screen.findByLabelText("标题");
  fireEvent.change(title, { target: { value: "尚未保存的标题" } });
  expect((screen.getByRole("button", { name: "创建章节并写作" }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText("请先保存或放弃大纲修改，再进入正文。")).toBeTruthy();
  expect(create).not.toHaveBeenCalled();
});

it("从当前分卷续写默认上次章节所属卷，允许改选其他卷与未分卷", async () => {
  const volumes = [{ id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0 }, { id: "v2", projectId: "p1", title: "第二卷", sortOrder: 1 }];
  api.novelVolumeList.mockResolvedValue({ volumes });
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, id: "previous", volumeId: "v1" }] });
  localStorage.setItem("taskdock.novel.manuscript.resume:p1", JSON.stringify({ chapterId: "previous", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  render(<StoryPlanningPanel {...props} />);
  const select = await screen.findByRole("combobox", { name: "新章所属卷" });
  expect(select.textContent).toContain("第一卷");
  fireEvent.click(select);
  fireEvent.click(await screen.findByRole("option", { name: "第二卷" }));
  fireEvent.click(screen.getByRole("button", { name: "创建章节并写作" }));
  await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith("p1", node.id, 3, "v2"));
});

it("已有分卷但上次写的是未分卷章时保留未分卷默认，不误落第一卷", async () => {
  api.novelVolumeList.mockResolvedValue({ volumes: [{ id: "v1", projectId: "p1", title: "第一卷", sortOrder: 0 }] });
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...chapter, id: "previous", volumeId: null }] });
  localStorage.setItem("taskdock.novel.manuscript.resume:p1", JSON.stringify({ chapterId: "previous", start: 0, end: 0, direction: "none", scrollTop: 0 }));
  render(<StoryPlanningPanel {...props} />);
  expect((await screen.findByRole("combobox", { name: "新章所属卷" })).textContent).toContain("未分卷");
  fireEvent.click(screen.getByRole("button", { name: "创建章节并写作" }));
  await waitFor(() => expect(create).toHaveBeenCalledExactlyOnceWith("p1", node.id, 3, null));
});

it("建章失败不跳转、显示具体错误；已关联章节直接打开不重复建章", async () => {
  create.mockRejectedValueOnce(new Error("大纲版本已变化，请重新读取"));
  const view = render(<StoryPlanningPanel {...props} />);
  fireEvent.click(await screen.findByRole("button", { name: "创建章节并写作" }));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "大纲版本已变化，请重新读取");
  expect(props.openManuscriptChapter).not.toHaveBeenCalled();
  expect((screen.getByLabelText("标题") as HTMLInputElement).value).toBe(node.title);
  view.unmount(); create.mockClear();
  api.novelStoryPlanningSnapshot.mockResolvedValue({ ...snapshot, nodes: [{ ...node, targetChapterId: chapter.id }] });
  render(<StoryPlanningPanel {...props} archived />);
  fireEvent.click(await screen.findByRole("button", { name: "查看关联正文" }));
  expect(props.openManuscriptChapter).toHaveBeenCalledExactlyOnceWith(chapter.id);
  expect(create).not.toHaveBeenCalled();
});
