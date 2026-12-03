/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelTimelineSnapshot: vi.fn(), novelChapterList: vi.fn(), novelCharacterList: vi.fn(), novelWorldviewList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineEventSave: vi.fn(), novelTimelineEventLinksSet: vi.fn(), novelTimelineRelationSave: vi.fn(), novelEventPresentationSave: vi.fn(), novelTimelineDeleteImpact: vi.fn(), novelTimelineEventDelete: vi.fn(), novelTimelineRelationDelete: vi.fn(), novelEventPresentationDelete: vi.fn() }));
const operation = vi.hoisted(() => ({ refresh: () => {} }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({ useProjectOperationRefresh: (_id: string, _kinds: readonly string[], refresh: () => void) => { operation.refresh = refresh; } }));
import { TimelinePanel } from "./TimelinePanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import { emptyEventDraft, type NovelTimelineSnapshot, type EventLinkDraft } from "./timelineScene";
const a = { ...emptyEventDraft(), id: "a", projectId: "p1", title: "事件A", createdAt: "t", updatedAt: "t" };
const b = { ...a, id: "b", title: "事件B" };
let current: NovelTimelineSnapshot;
const props = { projectId: "p1", projectName: "小说", kind: "novel" as const, rootPath: null, rootExists: false, devProjectId: null, switchModule: vi.fn(), archived: false, onNotice: vi.fn() };
const groupKind = (group: string) => group === "timeline-event" ? "novel.timeline_event" : group === "timeline-relation" ? "novel.timeline_relation" : "novel.event_presentation";
function preview(group: string, id: string) {
  return { projectId: "p1", kind: groupKind(group), target: { id, title: current.events.find((e) => e.id === id)?.title, revision: current.timelineRevision }, previewHash: `hash-${current.timelineRevision}`, blockedByAnchors: [], impact: { eventsDeleted: group === "timeline-event" ? 1 : 0, relationsDeleted: 1, presentationsDeleted: 1, eventLinksRemoved: 0, arcNodesDetached: 2, relationStagesDetached: 1, threadHistoryDetached: 1, arcParentsTouched: 1, relationParentsTouched: 1, threadsTouched: 1, weakSceneLinksPreserved: 1, weakThreadLinksPreserved: 1, chaptersDeleted: 0 } };
}
beforeEach(() => {
  vi.clearAllMocks();
  current = { timelineRevision: 1, events: [a, b], relations: [{ id: "r1", projectId: "p1", fromEventId: "a", toEventId: "b", relationType: "before", hardConstraint: false, note: "旧关系", createdAt: "t", updatedAt: "t" }], presentations: [{ id: "p1", projectId: "p1", eventId: "a", chapterId: "c1", sceneId: null, presentationOrder: 0, presentationMode: "present", disclosureLevel: "full", note: "旧呈现", createdAt: "t", updatedAt: "t" }], eventLinks: [] };
  api.novelTimelineSnapshot.mockImplementation(async () => current);
  api.novelChapterList.mockResolvedValue({ chapters: [{ id: "c1", projectId: "p1", title: "章节一", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "t", updatedAt: "t" }] });
  api.novelCharacterList.mockResolvedValue({ characters: [{ id: "char1", projectId: "p1", name: "人物一", aliases: "", tags: [], status: "active" }], total: 1, limit: 200, offset: 0, truncated: false });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0, truncated: false });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "s1", projectId: "p1", chapterId: "c1", title: "场景一" }], links: [] });
  api.novelTimelineEventSave.mockImplementation(async (_project, draft, id, expected) => {
    const saved = { ...a, ...draft, id: id ?? "new", revision: expected + 1, links: [] };
    current = { ...current, timelineRevision: expected + 1, events: current.events.map((e) => e.id === id ? saved : e) }; return saved;
  });
  api.novelTimelineEventLinksSet.mockImplementation(async (_project, id, links: EventLinkDraft[], expected) => {
    const rows = links.map((link, i) => ({ ...link, id: `link-${i}`, projectId: "p1", eventId: id, createdAt: "t" }));
    current = { ...current, timelineRevision: expected + 1, eventLinks: rows }; return rows;
  });
  api.novelTimelineRelationSave.mockImplementation(async (_project, draft, _id, expected) => {
    const saved = { ...draft, id: "r2", projectId: "p1", createdAt: "t", updatedAt: "t", revision: expected + 1 };
    current = { ...current, timelineRevision: expected + 1, relations: [...current.relations, saved] }; return saved;
  });
  api.novelEventPresentationSave.mockImplementation(async (_project, draft, _id, expected) => {
    const saved = { ...draft, id: "p2", projectId: "p1", createdAt: "t", updatedAt: "t", revision: expected + 1 };
    current = { ...current, timelineRevision: expected + 1, presentations: [...current.presentations, saved] }; return saved;
  });
  api.novelTimelineDeleteImpact.mockImplementation(async (_project, group, id) => preview(group, id));
  api.novelTimelineEventDelete.mockImplementation(async (_project, id, expected) => { current = { ...current, timelineRevision: expected + 1, events: current.events.filter((e) => e.id !== id) }; return { ok: true }; });
  api.novelTimelineRelationDelete.mockImplementation(async (_project, id, expected) => { current = { ...current, timelineRevision: expected + 1, relations: current.relations.filter((r) => r.id !== id) }; return { ok: true }; });
  api.novelEventPresentationDelete.mockImplementation(async (_project, id, expected) => { current = { ...current, timelineRevision: expected + 1, presentations: current.presentations.filter((p) => p.id !== id) }; return { ok: true }; });
});
afterEach(cleanup);
async function ready() { render(<TimelinePanel {...props} />); await screen.findByDisplayValue("事件A"); }
function detail() { return screen.getByRole("complementary", { name: "时间线事件详情" }); }
function tab(name: string) { const scope = within(detail()); return scope.queryByRole("tab", { name }) ?? scope.getByRole("button", { name }); }
async function choose(label: string, option: string) { fireEvent.click(screen.getByLabelText(label)); fireEvent.click(await screen.findByRole("option", { name: option })); }
async function refresh() { await act(async () => operation.refresh()); }

it("事件修改锁住内部页签，外部删除保留草稿，放弃后才切换基线", async () => {
  await ready(); fireEvent.change(screen.getByLabelText(/^事件名称/), { target: { value: "保留事件草稿" } });
  expect((tab("时间关系") as HTMLButtonElement).disabled).toBe(true); expect(activeModuleGuard()?.isDirty()).toBe(true);
  current = { ...current, timelineRevision: 2, events: [b] }; await refresh();
  expect(screen.getByDisplayValue("保留事件草稿")).toBeTruthy(); expect((screen.getByRole("button", { name: "保存字段" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" })); expect(await screen.findByDisplayValue("事件B")).toBeTruthy();
});
it("参与方修改保护模块与页签，单次保存透传起始版本并能继续编辑", async () => {
  await ready(); fireEvent.click(tab("参与方")); fireEvent.change(screen.getByLabelText("搜索参与人物"), { target: { value: "人物一" } }); fireEvent.click(await screen.findByRole("checkbox", { name: "人物一" }));
  expect((tab("事件详情") as HTMLButtonElement).disabled).toBe(true); expect(activeModuleGuard()?.isDirty()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  await waitFor(() => expect(api.novelTimelineEventLinksSet).toHaveBeenCalledExactlyOnceWith("p1", "a", [{ entityType: "character", entityId: "char1", role: "", note: "" }], 1));
  await waitFor(() => expect((tab("事件详情") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(tab("事件详情")); fireEvent.change(screen.getByLabelText(/^事件名称/), { target: { value: "关联后修改" } }); fireEvent.click(screen.getByRole("button", { name: "保存字段" }));
  await waitFor(() => expect(api.novelTimelineEventSave).toHaveBeenCalledWith("p1", expect.objectContaining({ title: "关联后修改" }), "a", 2));
});
it("关系草稿刷新后仍保留，显式放弃后使用新版本保存与预览删除", async () => {
  await ready(); fireEvent.click(tab("时间关系")); fireEvent.change(screen.getByLabelText("备注"), { target: { value: "保留关系草稿" } });
  expect(activeModuleGuard()?.isDirty()).toBe(true); current = { ...current, timelineRevision: 2 }; await refresh();
  expect(screen.getByDisplayValue("保留关系草稿")).toBeTruthy(); expect((screen.getByRole("button", { name: "添加关系" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "放弃修改" })); await choose("关系目标事件", "事件B"); fireEvent.click(screen.getByRole("button", { name: "添加关系" }));
  await waitFor(() => expect(api.novelTimelineRelationSave).toHaveBeenCalledWith("p1", expect.objectContaining({ fromEventId: "a", toEventId: "b" }), null, 2));
  await waitFor(() => expect((tab("事件详情") as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(screen.getAllByRole("button", { name: "删除事件关系" })[0]); let dialog = await screen.findByRole("dialog"); expect(api.novelTimelineRelationDelete).not.toHaveBeenCalled();
  fireEvent.click(within(dialog).getByRole("button", { name: "取消" })); fireEvent.click(screen.getAllByRole("button", { name: "删除事件关系" })[0]); dialog = await screen.findByRole("dialog"); fireEvent.click(within(dialog).getByRole("button", { name: "删除事件关系" }));
  await waitFor(() => expect(api.novelTimelineRelationDelete).toHaveBeenCalledExactlyOnceWith("p1", "r1", 3, "hash-3"));
});
it("呈现表单保存与删除均带版本，不能绕过未保存保护", async () => {
  await ready(); fireEvent.click(tab("叙事呈现")); await choose("呈现场景", "场景一"); fireEvent.change(screen.getByLabelText(/^叙事顺序/), { target: { value: "1" } });
  expect((tab("时间关系") as HTMLButtonElement).disabled).toBe(true); fireEvent.click(screen.getByRole("button", { name: "添加呈现" }));
  await waitFor(() => expect(api.novelEventPresentationSave).toHaveBeenCalledWith("p1", expect.objectContaining({ eventId: "a", chapterId: "c1", sceneId: "s1", presentationOrder: 1 }), null, 1));
  await waitFor(() => expect((tab("事件详情") as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(screen.getAllByRole("button", { name: "删除叙事呈现" })[0]);
  const dialog = await screen.findByRole("dialog"); fireEvent.click(within(dialog).getByRole("button", { name: "删除叙事呈现" }));
  await waitFor(() => expect(api.novelEventPresentationDelete).toHaveBeenCalledExactlyOnceWith("p1", "p1", 2, "hash-2"));
});
it("删除列明引用影响，刷新关闭旧确认后必须重新预览", async () => {
  await ready(); fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" })); let dialog = await screen.findByRole("dialog");
  expect(dialog.textContent).toContain("事件A"); expect(dialog.textContent).toContain("2 个弧光节点"); expect(dialog.textContent).toContain("1 个关系阶段"); expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();
  current = { ...current, timelineRevision: 2 }; await refresh(); await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" })); dialog = await screen.findByRole("dialog"); fireEvent.click(within(dialog).getByRole("button", { name: "删除事件" }));
  await waitFor(() => expect(api.novelTimelineEventDelete).toHaveBeenCalledExactlyOnceWith("p1", "a", 2, "hash-2")); expect(await screen.findByDisplayValue("事件B")).toBeTruthy();
});
it("缺版本禁止写入；旧后端返回普通快照不能误触删除", async () => {
  current = { ...current, timelineRevision: undefined }; await ready(); expect((screen.getByRole("button", { name: "保存字段" }) as HTMLButtonElement).disabled).toBe(true);
  current = { ...current, timelineRevision: 1 }; await refresh(); api.novelTimelineDeleteImpact.mockResolvedValueOnce(current);
  fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" })); expect(await screen.findByRole("alert")).toBeTruthy(); expect(screen.queryByRole("dialog")).toBeNull(); expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();
});
it("参与方提交后读取失败，其他表单等待新快照再允许写入", async () => {
  await ready(); fireEvent.click(tab("参与方")); fireEvent.change(screen.getByLabelText("搜索参与人物"), { target: { value: "人物一" } }); fireEvent.click(await screen.findByRole("checkbox", { name: "人物一" }));
  api.novelTimelineSnapshot.mockRejectedValueOnce(new Error("刷新暂时失败")); fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
  await waitFor(() => expect(api.novelTimelineEventLinksSet).toHaveBeenCalledTimes(1));
  await waitFor(() => expect((tab("事件详情") as HTMLButtonElement).disabled).toBe(false)); fireEvent.click(tab("事件详情"));
  expect((screen.getByRole("button", { name: "保存字段" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "重新读取时间线" }));
  await waitFor(() => expect((screen.getByRole("button", { name: "保存字段" }) as HTMLButtonElement).disabled).toBe(false));
});
