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
function openChapterButton() { return within(presentationRow()).getByRole<HTMLButtonElement>("button", { name: /^打开正文/ }); }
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
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "chapter", projectId: "p1", title: "唯一章节" }] });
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

const characterOrigin = { moduleId: "characters" as const, characterId: "author" };
const participant = { id: "participant", projectId: "p1", eventId: "c", entityType: "character" as const,
  entityId: characterOrigin.characterId, role: "见证人", note: "", createdAt: "t" };

it("从人物进入已关联事件，归档仍可从呈现读正文、返回原呈现，再返回原人物", async () => {
  current.eventLinks = [participant];
  const target = { moduleId: "timeline" as const, eventId: "c", returnTo: characterOrigin };
  const view = render(<TimelinePanel {...props} archived navigationRequest={request({ ...target, characterLinkId: participant.id })} />);
  await waitFor(() => expect(detail().getAttribute("data-timeline-event-id")).toBe("c"));
  fireEvent.click(selectedTab("叙事呈现"));
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  fireEvent.click(openChapterButton());
  const returnTo = { ...target, presentationId: "present-2" };
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: "chapter", returnTo }));
  view.unmount();
  render(<TimelinePanel {...props} archived navigationRequest={request(returnTo, "return-to-presentation")} />);
  await waitFor(() => expect(document.activeElement).toBe(presentationRow()));
  fireEvent.click(screen.getByRole("button", { name: "返回人物档案" }));
  expect(props.navigateTo).toHaveBeenLastCalledWith(characterOrigin);
});

it("参与方摘要打开同名人物的实际链接，草稿锁定返回与打开操作", async () => {
  const second = { ...participant, id: "link-2", entityId: "namesake" };
  current.eventLinks = [participant, second];
  api.novelCharacterList.mockResolvedValue({ total: 2, characters: [participant, second].map(link => ({
    id: link.entityId, projectId: "p1", name: "黎安", tags: [], aliases: link.id === participant.id ? "渡口守望人" : "城中抄录员", faction: "",
  })) });
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "c", returnTo: characterOrigin })} />);
  await waitFor(() => expect(detail().getAttribute("data-timeline-event-id")).toBe("c"));
  const rail = within(detail()).getByRole("region", { name: "参与方摘要" });
  const open = await waitFor(() => {
    const button = rail.querySelector<HTMLButtonElement>('[data-character-id="namesake"]');
    expect(button?.textContent).toBe("黎安（城中抄录员 · 见证人）");
    return button!;
  });
  fireEvent.click(open);
  expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "characters", characterId: second.entityId,
    returnTo: { moduleId: "timeline", eventId: "c", returnTo: characterOrigin } });
  fireEvent.click(rail.querySelector<HTMLButtonElement>('[data-character-id="author"]')!);
  expect(props.navigateTo).toHaveBeenLastCalledWith(characterOrigin);
  fireEvent.change(await screen.findByDisplayValue("第三事件"), { target: { value: "未保存的事件标题" } });
  expect(open.disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "返回人物档案" }).disabled).toBe(true);
});

it.each(["解除关联", "重新绑定", "人物改变", "跨项目", "已删除"])("人物入口遇到%s不会定位到同名或无关事件", async reason => {
  current.eventLinks = reason === "解除关联" ? [] : [{ ...participant, entityId: reason === "人物改变" ? "other" : participant.entityId,
    projectId: reason === "跨项目" ? "other" : "p1", id: reason === "重新绑定" ? "recreated-link" : participant.id }];
  if (reason === "已删除") current.events = current.events.filter(event => event.id !== "c");
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "c", characterLinkId: participant.id, returnTo: characterOrigin })} />);
  await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。"));
  expect(screen.queryByRole("button", { name: "返回人物档案" })).toBeNull();
  expect(document.querySelector('[aria-label="时间线事件详情"][data-timeline-event-id="c"]')).toBeNull();
});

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
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  fireEvent.click(openChapterButton());
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledWith({
    moduleId: "manuscript", chapterId: "chapter", returnTo: { moduleId: "timeline", eventId: "c", presentationId: "present-2", returnTo: back },
  }));
  fireEvent.click(screen.getByRole("button", { name: "返回连续性发现" }));
  expect(props.navigateTo).toHaveBeenCalledWith(back);
});

it("从两卷同名章的第二条呈现打开实际章节，并按事件与呈现 ID 返回原行", async () => {
  current.presentations = current.presentations.map((row, index) => ({ ...row, eventId: "c", chapterId: index ? "west" : "east" }));
  api.novelChapterList.mockResolvedValue({ chapters: ["east", "west"].map(id => ({
    id, projectId: "p1", volumeId: id, title: "第十二章", sortOrder: 0,
  })), volumes: [{ id: "east", title: "东岸卷", sortOrder: 0 }, { id: "west", title: "西岸卷", sortOrder: 1 }] });
  const view = render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "c" })} />);
  await waitFor(() => expect(detail().getAttribute("data-timeline-event-id")).toBe("c"));
  fireEvent.click(selectedTab("叙事呈现"));
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  expect(openChapterButton().getAttribute("aria-label")).toBe("打开正文：西岸卷 / 第十二章");
  fireEvent.click(openChapterButton());
  const returnTo = { moduleId: "timeline" as const, eventId: "c", presentationId: "present-2" };
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledExactlyOnceWith({ moduleId: "manuscript", chapterId: "west", returnTo }));
  view.unmount();
  render(<TimelinePanel {...props} navigationRequest={request(returnTo, "back-to-row")} />);
  await waitFor(() => expect(document.activeElement).toBe(presentationRow()));
  expect(presentationRow().textContent).toContain("已返回此呈现");
  expect(presentationRow("present-1").hasAttribute("aria-current")).toBe(false);
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
});

it.each(["不同事件", "其他项目", "已删除"])("返回时拒绝定位%s的呈现", async (reason) => {
  const row = current.presentations[1];
  if (reason === "已删除") current.presentations.pop();
  else if (reason === "其他项目") row.projectId = "other";
  else row.eventId = "b";
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", eventId: "c", presentationId: row.id, returnTo: back })} />);
  await waitFor(() => expect(props.onNotice).toHaveBeenCalledWith("info", "当前项目已找不到这条关联记录。"));
  expect(detail().getAttribute("data-timeline-event-id")).toBe("a");
  expect(screen.queryByRole("button", { name: "返回连续性发现" })).toBeNull();
});

it("所属章节仅在另一个项目出现时，保留呈现并禁用正文入口", async () => {
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "chapter", projectId: "other", title: "同名章节" }] });
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", presentationId: "present-2" })} />);
  await waitFor(() => expect(presentationRow()?.textContent).toContain("暂不可用"));
  expect(openChapterButton().disabled).toBe(true);
  fireEvent.click(openChapterButton());
  expect(props.navigateTo).not.toHaveBeenCalled();
});

it("打开前发现外部改绑会刷新原呈现，读者可以确认后再打开新章", async () => {
  const dest = { id: "other", projectId: "p1", title: "新归属", sortOrder: 1, createdAt: "t" };
  api.novelChapterList.mockResolvedValue({ chapters: [{ ...dest, id: "chapter", title: "原归属", sortOrder: 0 }, dest] });
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", presentationId: "present-2" })} />);
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  current = { ...current, timelineRevision: 2, presentations: current.presentations.map(row =>
    row.id === "present-2" ? { ...row, chapterId: "other" } : row) };
  fireEvent.click(openChapterButton());
  await waitFor(() => expect(openChapterButton().getAttribute("aria-label")).toContain("新归属"));
  expect(props.navigateTo).not.toHaveBeenCalled();
  expect(props.onNotice).toHaveBeenCalledWith("info", expect.stringContaining("归属已变化"));
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  fireEvent.click(openChapterButton());
  await waitFor(() => expect(props.navigateTo).toHaveBeenCalledWith(expect.objectContaining({ chapterId: "other" })));
});

it("呈现核对期间开始编辑或发生版本冲突，晚到的读取不会带走草稿", async () => {
  render(<TimelinePanel {...props} navigationRequest={request({ moduleId: "timeline", presentationId: "present-2" })} />);
  await waitFor(() => expect(openChapterButton().disabled).toBe(false));
  let resolveRead!: (snapshot: NovelTimelineSnapshot) => void;
  api.novelTimelineSnapshot.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
  fireEvent.click(openChapterButton());
  expect(openChapterButton().disabled).toBe(true);
  fireEvent.click(within(presentationRow()).getByRole("button", { name: "编辑事件呈现" }));
  fireEvent.change(await screen.findByDisplayValue("目标呈现备注"), { target: { value: "保留我的草稿" } });
  await act(async () => resolveRead(current));
  expect(props.navigateTo).not.toHaveBeenCalled();
  current = { ...current, timelineRevision: 2 };
  await refresh();
  expect(openChapterButton().disabled).toBe(true);
  expect(screen.getByDisplayValue("保留我的草稿")).toBeTruthy();
  expect(api.novelEventPresentationSave).not.toHaveBeenCalled();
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
