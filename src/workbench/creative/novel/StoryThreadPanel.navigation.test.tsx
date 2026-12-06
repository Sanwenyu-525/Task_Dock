// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreativeModuleProps, CreativeNavigationRequest, CreativeNavigationTarget } from "../types";
import type { NovelStoryThread, NovelStoryThreadLink, NovelStoryThreadSnapshot } from "./arcsThreads";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(), novelStoryThreadDelete: vi.fn(), novelStoryThreadDeleteImpact: vi.fn(),
  novelStoryThreadLinksSet: vi.fn(), novelStoryThreadSave: vi.fn(), novelStoryThreadSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useMainUiVisible", () => ({ useFullViewVisible: () => true }));
import { StoryThreadPanel } from "./StoryThreadPanel";

const first: NovelStoryThread = {
  id: "thread-1", projectId: "p1", title: "先前的线索", threadKind: "clue", description: "第一条",
  status: "planned", importance: 3, expectedPayoff: "", actualPayoff: "", revision: 1, createdAt: "", updatedAt: "",
};
const second: NovelStoryThread = { ...first, id: "thread-2", title: "准确的原线索", description: "第二条" };
const link: NovelStoryThreadLink = {
  id: "original-link", projectId: "p1", threadId: second.id, role: "actual_payoff", targetType: "chapter",
  targetId: "chapter-deleted", targetName: "已删除的原章节", invalid: true, note: "原位置的证据备注", createdAt: "",
};
function snapshot(threads = [first, second], links: NovelStoryThreadLink[] = []): NovelStoryThreadSnapshot {
  return { threads, links, statusHistory: [], warnings: [] };
}
function request(target: Extract<CreativeNavigationTarget, { moduleId: "threads" }>, id = "req-1"): CreativeNavigationRequest {
  return { id, target, createdAt: Date.now() };
}
function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1", projectName: "小说", kind: "novel", archived: false, rootPath: null,
    rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(),
    onNavigationConsumed: vi.fn(), ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
const returnTo = { moduleId: "continuity", findingId: "finding-original" } as const;
beforeEach(() => {
  vi.resetAllMocks(); useAgentOperationsStore.setState({ recent: [] });
  api.novelStoryThreadSnapshot.mockResolvedValue(snapshot());
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], presentations: [], eventLinks: [] });
});
afterEach(cleanup);

describe("伏笔线索的连续性证据往返", () => {
  it("按稳定 ID 选中原条目，对焦标题并返回同一 Finding", async () => {
    const p = props({ navigationRequest: request({ moduleId: "threads", threadId: second.id, returnTo }) });
    render(<StoryThreadPanel {...p} />);
    const heading = await screen.findByRole("heading", { name: second.title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe(second.title);
    expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("req-1");
    fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).toHaveBeenCalledWith(returnTo);
  });

  it("按关联 ID 选择所属原线索，显示失效目标与原备注并对焦准确记录", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue(snapshot([first, second], [link, { ...link, id: "another-link", targetName: "另一章", note: "另一条备注" }]));
    render(<StoryThreadPanel {...props({ navigationRequest: request({ moduleId: "threads", threadLinkId: link.id, returnTo }) })} />);
    const region = await screen.findByRole("region", { name: "定位的线索关联" });
    expect(region.getAttribute("data-thread-link-id")).toBe(link.id);
    expect(within(region).getByText("关联备注：原位置的证据备注")).toBeTruthy();
    expect(within(region).getByText("关联目标已失效，原关联记录仍保留。")).toBeTruthy();
    expect(within(region).queryByText("另一条备注")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(within(region).getByRole("heading")));
    expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe(second.title);
  });

  it("清除挡住目标的搜索筛选，重复请求及普通选择不重复抢焦点", async () => {
    const p = props();
    const view = render(<StoryThreadPanel {...p} />);
    await screen.findByRole("heading", { name: first.title });
    fireEvent.change(screen.getByRole("textbox", { name: "搜索伏笔与线索" }), { target: { value: "先前" } });
    const nav = request({ moduleId: "threads", threadId: second.id });
    view.rerender(<StoryThreadPanel {...p} navigationRequest={nav} />);
    const heading = await screen.findByRole("heading", { name: second.title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect((screen.getByRole("textbox", { name: "搜索伏笔与线索" }) as HTMLInputElement).value).toBe("");
    const title = screen.getByLabelText("条目标题");
    title.focus();
    view.rerender(<StoryThreadPanel {...p} navigationRequest={{ ...nav }} />);
    expect(document.activeElement).toBe(title);
    expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText(first.title, { selector: ".novel-row-name" }));
    const otherHeading = await screen.findByRole("heading", { name: first.title });
    expect(document.activeElement).not.toBe(otherHeading);
  });

  it("条目草稿阻止新的深链定位并保留输入", async () => {
    const p = props();
    const view = render(<StoryThreadPanel {...p} />);
    await screen.findByRole("heading", { name: first.title });
    fireEvent.change(screen.getByLabelText("条目标题"), { target: { value: "未保存的原草稿" } });
    view.rerender(<StoryThreadPanel {...p} navigationRequest={request({ moduleId: "threads", threadId: second.id })} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1));
    expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("未保存的原草稿");
    expect(screen.getByRole("heading", { name: first.title })).toBeTruthy();
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("未完成的修改"));
    expect(api.novelStoryThreadSave).not.toHaveBeenCalled();
  });

  it("新建表单阻止定位，不把新条目草稿当成原记录", async () => {
    const p = props();
    const view = render(<StoryThreadPanel {...p} />);
    await screen.findByRole("heading", { name: first.title });
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("heading", { name: "未命名条目" });
    view.rerender(<StoryThreadPanel {...p} navigationRequest={request({ moduleId: "threads", threadId: second.id })} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("heading", { name: "未命名条目" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: /^条目标题/ }) as HTMLInputElement).value).toBe("");
  });

  it("保存进行中不切换原条目，保存结束后保留返回入口", async () => {
    const pending = deferred<NovelStoryThread>();
    api.novelStoryThreadSave.mockReturnValueOnce(pending.promise);
    const p = props({ navigationRequest: request({ moduleId: "threads", threadId: first.id, returnTo }) });
    const view = render(<StoryThreadPanel {...p} />);
    await screen.findByRole("button", { name: "返回连续性发现" });
    fireEvent.change(screen.getByLabelText("条目标题"), { target: { value: "保存中的内容" } });
    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));
    await waitFor(() => expect(api.novelStoryThreadSave).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("button", { name: "返回连续性发现" }).hasAttribute("disabled")).toBe(true);
    view.rerender(<StoryThreadPanel {...p} navigationRequest={request({ moduleId: "threads", threadId: second.id }, "req-2")} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenLastCalledWith("req-2"));
    expect((screen.getByLabelText("条目标题") as HTMLInputElement).value).toBe("保存中的内容");
    const saved = { ...first, title: "保存中的内容", revision: 2 };
    api.novelStoryThreadSnapshot.mockResolvedValue(snapshot([saved, second]));
    await act(async () => pending.resolve(saved));
    await screen.findByRole("heading", { name: saved.title });
    expect(screen.getByRole("button", { name: "返回连续性发现" }).hasAttribute("disabled")).toBe(false);
  });

  it.each([
    { moduleId: "threads" as const, threadId: "missing-thread" },
    { moduleId: "threads" as const, threadLinkId: "missing-link" },
  ])("不存在的目标不回退其他对象，也不显示返回成功入口：%j", async (target) => {
    const p = props({ navigationRequest: request({ ...target, returnTo }) });
    render(<StoryThreadPanel {...p} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1));
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到"));
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
    expect(screen.queryByRole("region", { name: "定位的线索关联" })).toBeNull();
  });

  it("拒绝快照里其他项目的同名条目和关联，不按标题猜测", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue(snapshot([first, { ...second, projectId: "p2" }], [{ ...link, projectId: "p2" }]));
    const p = props({ navigationRequest: request({ moduleId: "threads", threadLinkId: link.id, returnTo }) });
    render(<StoryThreadPanel {...p} />);
    await waitFor(() => expect(p.onNavigationConsumed).toHaveBeenCalledTimes(1));
    expect(p.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("找不到"));
    expect(screen.queryByRole("region", { name: "定位的线索关联" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  });

  it("归档项目可定位及返回，既有写入口保持禁用", async () => {
    const p = props({ archived: true, navigationRequest: request({ moduleId: "threads", threadId: second.id, returnTo }) });
    render(<StoryThreadPanel {...p} />);
    await screen.findByRole("heading", { name: second.title });
    expect(screen.getByRole("button", { name: "保存条目" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "返回连续性发现" }).hasAttribute("disabled")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
    expect(p.navigateTo).toHaveBeenCalledWith(returnTo);
  });

  it("读取失败先保留定位请求，成功重试后再消费", async () => {
    api.novelStoryThreadSnapshot.mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce(snapshot());
    const p = props({ navigationRequest: request({ moduleId: "threads", threadId: second.id }) });
    render(<StoryThreadPanel {...p} />);
    await screen.findByText("伏笔与线索读取失败");
    expect(p.onNavigationConsumed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    const heading = await screen.findByRole("heading", { name: second.title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(p.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("req-1");
  });

  it("切换项目时不复用旧定位卡片和返回目标", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValueOnce(snapshot([first, second], [link]));
    const p = props({ navigationRequest: request({ moduleId: "threads", threadLinkId: link.id, returnTo }) });
    const view = render(<StoryThreadPanel {...p} />);
    await screen.findByRole("region", { name: "定位的线索关联" });
    const next = deferred<NovelStoryThreadSnapshot>();
    api.novelStoryThreadSnapshot.mockReturnValueOnce(next.promise);
    view.rerender(<StoryThreadPanel {...p} projectId="p2" navigationRequest={null} />);
    expect(screen.queryByRole("region", { name: "定位的线索关联" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
    await act(async () => next.resolve(snapshot([{ ...first, projectId: "p2" }])));
    await screen.findByRole("heading", { name: first.title });
    expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  });
});
