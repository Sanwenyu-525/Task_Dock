/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeModuleProps, CreativeNavigationTarget } from "../types";
import { emptyEventDraft, type NovelTimelineSnapshot } from "./timelineScene";
import { TimelinePanel } from "./TimelinePanel";

const api = vi.hoisted(() => ({ novelTimelineSnapshot: vi.fn(), novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineEventSave: vi.fn(), novelTimelineEventLinksSet: vi.fn(), novelTimelineRelationSave: vi.fn(), novelEventPresentationSave: vi.fn(), novelTimelineDeleteImpact: vi.fn(), novelTimelineEventDelete: vi.fn(), novelTimelineRelationDelete: vi.fn(), novelEventPresentationDelete: vi.fn() }));
const operation = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: (_id: string, _kinds: readonly string[], refresh: () => void) => { operation.refresh = refresh; } }));

const a = { ...emptyEventDraft(), id: "a", projectId: "p1", title: "同名事件", summary: "首条事件", createdAt: "t", updatedAt: "t" };
const b = { ...a, id: "b", summary: "精确目标" };
const c = { ...a, id: "c", title: "第三事件" };
const back = { moduleId: "continuity" as const, findingId: "finding-1" };
let current: NovelTimelineSnapshot;
let props: CreativeModuleProps;
function request(target: CreativeNavigationTarget, id = "navigation-1") { return { id, target, createdAt: Date.now() }; }
function detail() { return screen.getByRole("complementary", { name: "时间线事件详情" }); }
function selectedTab(name: string) { return within(detail()).getByRole("tab", { name }); }
function relationRow(id = "r2") { return document.querySelector<HTMLElement>(`[data-timeline-relation-id="${id}"]`)!; }
function presentationRow(id = "present-2") { return document.querySelector<HTMLElement>(`[data-timeline-presentation-id="${id}"]`)!; }
async function choose(label: string, option: string) { fireEvent.click(screen.getByLabelText(label)); fireEvent.click(await screen.findByRole("option", { name: option })); }
async function refresh() { await act(async () => operation.refresh()); }

beforeEach(() => {
  vi.clearAllMocks();
  props = { projectId: "p1", projectName: "小说", kind: "novel", rootPath: null, rootExists: false, devProjectId: null, archived: false, onNotice: vi.fn(), switchModule: vi.fn(), navigateTo: vi.fn(), onNavigationConsumed: vi.fn() };
  current = { timelineRevision: 1, events: [a, b, c], relations: [
    { id: "r1", projectId: "p1", fromEventId: "a", toEventId: "b", relationType: "before", hardConstraint: false, note: "无关关系", createdAt: "t", updatedAt: "t" },
    { id: "r2", projectId: "p1", fromEventId: "c", toEventId: "b", relationType: "before", hardConstraint: false, note: "目标关系备注", createdAt: "t", updatedAt: "t" },
  ], presentations: [
    { id: "present-1", projectId: "p1", eventId: "a", chapterId: "chapter", sceneId: null, presentationOrder: 0, presentationMode: "present", disclosureLevel: "full", note: "无关呈现", createdAt: "t", updatedAt: "t" },
    { id: "present-2", projectId: "p1", eventId: "c", chapterId: "chapter", sceneId: "scene", presentationOrder: 7, presentationMode: "flashback", disclosureLevel: "partial", note: "目标呈现备注", createdAt: "t", updatedAt: "t" },
  ], eventLinks: [] };
  api.novelTimelineSnapshot.mockImplementation(async () => current);
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "chapter", title: "唯一章节" }] });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0 });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "scene", chapterId: "chapter", title: "目标场景" }], links: [] });
  api.novelTimelineRelationSave.mockImplementation(async (_project, draft, id, expected) => {
    const saved = { ...current.relations.find((row) => row.id === id), ...draft, id, revision: expected + 1 };
    current = { ...current, timelineRevision: expected + 1, relations: current.relations.map((row) => row.id === id ? saved : row) };
    return saved;
  });
  api.novelEventPresentationSave.mockImplementation(async (_project, draft, id, expected) => {
    const saved = { ...current.presentations.find((row) => row.id === id), ...draft, id, revision: expected + 1 };
    current = { ...current, timelineRevision: expected + 1, presentations: current.presentations.map((row) => row.id === id ? saved : row) };
    return saved;
  });
});
afterEach(cleanup);

it("按事件 ID 定位同名记录，清除筛选，并返回原发现", async () => {
  const view = render(<TimelinePanel {...props} />);
  await screen.findByDisplayValue("首条事件");
  fireEvent.change(screen.getByLabelText("搜索时间线事件"), { target: { value: "首条事件" } });
  view.rerender(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "b", returnTo: back })} />);
  expect(await screen.findByDisplayValue("精确目标")).toBeTruthy();
  await waitFor(() => expect((screen.getByLabelText("搜索时间线事件") as HTMLInputElement).value).toBe(""));
  expect(detail().getAttribute("data-timeline-event-id")).toBe("b");
  expect(document.activeElement).toBe(within(detail()).getByRole("heading", { name: "同名事件" }));
  fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
  expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith(back);
  expect(props.onNavigationConsumed).toHaveBeenCalledExactlyOnceWith("navigation-1");
});

it("按关系 ID 打开真实行，编辑保存同一 ID 和版本后返回", async () => {
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", relationId: "r2", returnTo: back })} />);
  await waitFor(() => expect(relationRow()?.textContent).toContain("连续性定位"));
  expect(selectedTab("时间关系").getAttribute("aria-selected")).toBe("true");
  expect(detail().getAttribute("data-timeline-event-id")).toBe("c");
  expect(document.activeElement).toBe(relationRow());
  fireEvent.click(within(relationRow()).getByRole("button", { name: "编辑时间关系" }));
  const note = await screen.findByDisplayValue("目标关系备注");
  fireEvent.change(note, { target: { value: "修改原关系" } });
  expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存时间关系" }));
  await waitFor(() => expect(api.novelTimelineRelationSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ fromEventId: "c", toEventId: "b", note: "修改原关系" }), "r2", 1));
  await waitFor(() => expect(relationRow().textContent).toContain("修改原关系"));
  await waitFor(() => expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
  expect(props.navigateTo).toHaveBeenCalledWith(back);
});

it("按呈现 ID 打开原行，修改场景与顺序更新原记录，取消不写入", async () => {
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", presentationId: "present-2", returnTo: back })} />);
  await waitFor(() => expect(presentationRow()?.textContent).toContain("连续性定位"));
  expect(selectedTab("叙事呈现").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(presentationRow());
  fireEvent.click(within(presentationRow()).getByRole("button", { name: "编辑事件呈现" }));
  fireEvent.change(await screen.findByDisplayValue("目标呈现备注"), { target: { value: "放弃这一修改" } });
  fireEvent.click(screen.getByRole("button", { name: "取消编辑呈现" }));
  expect(api.novelEventPresentationSave).not.toHaveBeenCalled();
  expect(presentationRow().textContent).toContain("目标呈现备注");
  fireEvent.click(within(presentationRow()).getByRole("button", { name: "编辑事件呈现" }));
  await screen.findByDisplayValue("目标呈现备注");
  fireEvent.change(screen.getByLabelText(/^叙事顺序/), { target: { value: "9" } });
  fireEvent.change(screen.getByDisplayValue("目标呈现备注"), { target: { value: "修改原呈现" } });
  await choose("呈现场景", "章节级呈现，不指定场景");
  fireEvent.click(screen.getByRole("button", { name: "保存事件呈现" }));
  await waitFor(() => expect(api.novelEventPresentationSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ eventId: "c", sceneId: null, presentationOrder: 9, presentationMode: "flashback", disclosureLevel: "partial", note: "修改原呈现" }), "present-2", 1));
  await waitFor(() => expect(presentationRow().textContent).toContain("修改原呈现"));
});

it("未知 ID 或跨项目归属不能退回首条记录冒充定位", async () => {
  current = { ...current, relations: [{ ...current.relations[1], projectId: "other" }] };
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", relationId: "r2", returnTo: back })} />);
  await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。"));
  expect(detail().getAttribute("data-timeline-event-id")).toBe("a");
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
  expect(props.onNavigationConsumed).toHaveBeenCalledTimes(1);
});

it("本地事件草稿和新建会话阻止导航且保留当前输入", async () => {
  const view = render(<TimelinePanel {...props} />);
  fireEvent.change(await screen.findByDisplayValue("首条事件"), { target: { value: "保留草稿" } });
  view.rerender(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "b" })} />);
  await waitFor(() => expect(props.onNavigationConsumed).toHaveBeenCalledTimes(1));
  expect(screen.getByDisplayValue("保留草稿")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" }));
  fireEvent.click(screen.getByRole("button", { name: "新建事件" }));
  view.rerender(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "b" }, "navigation-2")} />);
  await waitFor(() => expect(props.onNavigationConsumed).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("button", { name: "创建事件" })).toBeTruthy();
});

it("归档项目允许精确查看和返回，同时禁止原记录编辑", async () => {
  render(<TimelinePanel {...props} archived navigationRequest={request({ moduleId: "timeline", presentationId: "present-2", returnTo: back })} />);
  await waitFor(() => expect(presentationRow()?.textContent).toContain("连续性定位"));
  expect((within(presentationRow()).getByRole("button", { name: "编辑事件呈现" }) as HTMLButtonElement).disabled).toBe(true);
  expect((within(presentationRow()).getByRole("button", { name: "删除叙事呈现" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
  expect(props.navigateTo).toHaveBeenCalledWith(back);
});

it("原关系编辑遇到外部版本更新保留输入并禁写，取消不修改原记录", async () => {
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", relationId: "r2", returnTo: back })} />);
  await waitFor(() => expect(relationRow()).toBeTruthy());
  fireEvent.click(within(relationRow()).getByRole("button", { name: "编辑时间关系" }));
  fireEvent.change(await screen.findByDisplayValue("目标关系备注"), { target: { value: "本地关系草稿" } });
  current = { ...current, timelineRevision: 2 };
  await refresh();
  expect(screen.getByDisplayValue("本地关系草稿")).toBeTruthy();
  expect((screen.getByRole("button", { name: "保存时间关系" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "取消编辑关系" }));
  expect(api.novelTimelineRelationSave).not.toHaveBeenCalled();
  expect(relationRow().textContent).toContain("目标关系备注");
});

it("原记录提交期间锁住返回和新定位，响应后才恢复", async () => {
  let complete!: (saved: unknown) => void;
  api.novelTimelineRelationSave.mockImplementationOnce(() => new Promise((resolve) => { complete = resolve; }));
  const view = render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", relationId: "r2", returnTo: back })} />);
  await waitFor(() => expect(relationRow()).toBeTruthy());
  fireEvent.click(within(relationRow()).getByRole("button", { name: "编辑时间关系" }));
  fireEvent.change(await screen.findByDisplayValue("目标关系备注"), { target: { value: "提交中草稿" } });
  fireEvent.click(screen.getByRole("button", { name: "保存时间关系" }));
  await waitFor(() => expect(api.novelTimelineRelationSave).toHaveBeenCalledTimes(1));
  expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(true);
  view.rerender(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "b" }, "navigation-2")} />);
  await waitFor(() => expect(props.onNavigationConsumed).toHaveBeenCalledTimes(2));
  expect(detail().getAttribute("data-timeline-event-id")).toBe("c");
  expect(screen.getByDisplayValue("提交中草稿")).toBeTruthy();
  const saved = { ...current.relations[1], note: "提交中草稿", revision: 2 };
  current = { ...current, timelineRevision: 2, relations: [current.relations[0], saved] };
  await act(async () => complete(saved));
  await waitFor(() => expect((screen.getByRole("button", { name: "返回连续性发现" }) as HTMLButtonElement).disabled).toBe(false));
});
