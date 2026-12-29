/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelTimelineEventSave: vi.fn(), novelTimelineEventDelete: vi.fn(), novelTimelineDeleteImpact: vi.fn() }));
vi.mock("./ipc", () => api);
import { useTimelineEditor } from "./useTimelineEditor";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import { emptyEventDraft } from "./timelineScene";
import type { TimelineSnapshot } from "./timelineData";
const a = { ...emptyEventDraft(), id: "a", projectId: "p1", title: "A", createdAt: "t", updatedAt: "t" };
const b = { ...a, id: "b", title: "B" };
const snapshot: TimelineSnapshot = { timelineRevision: 1, events: [a, b], relations: [], presentations: [], eventLinks: [] };
const props = { projectId: "p1", snapshot, archived: false, refresh: vi.fn(), onNotice: vi.fn() };
const preview = (revision = 1) => ({ kind: "novel.timeline_event", projectId: "p1", target: { ...a, revision }, previewHash: "hash", blockedByAnchors: [], impact: { eventsDeleted: 1, relationsDeleted: 0, presentationsDeleted: 0, eventLinksRemoved: 0, arcNodesDetached: 2, relationStagesDetached: 1, threadHistoryDetached: 1, arcParentsTouched: 1, relationParentsTouched: 1, threadsTouched: 1, weakSceneLinksPreserved: 1, weakThreadLinksPreserved: 1, chaptersDeleted: 0 } });
beforeEach(() => {
  vi.clearAllMocks(); props.refresh.mockResolvedValue(undefined);
  api.novelTimelineEventSave.mockImplementation(async (_p, draft, id, revision) => ({ ...a, ...draft, id: id ?? "new", revision: revision + 1, links: [] }));
  api.novelTimelineEventDelete.mockResolvedValue({ ok: true }); api.novelTimelineDeleteImpact.mockResolvedValue(preview());
});
afterEach(cleanup);
it("外部删除与更新保留事件草稿，选择和新建不能绕过保护", async () => {
  const h = renderHook((p) => useTimelineEditor(p), { initialProps: props });
  act(() => h.result.current.setDraft({ ...h.result.current.draft, title: "保留草稿" }));
  h.rerender({ ...props, snapshot: { ...snapshot, timelineRevision: 2, events: [b] } });
  act(() => { h.result.current.selectEvent("b"); h.result.current.startCreate(); });
  expect(h.result.current.draft.title).toBe("保留草稿"); expect(h.result.current.selectedId).toBe("a"); expect(h.result.current.conflict).toBe(true); expect(activeModuleGuard()?.isDirty()).toBe(true);
  await act(async () => h.result.current.saveEvent()); expect(api.novelTimelineEventSave).not.toHaveBeenCalled();
  act(() => h.result.current.discardEventEdits()); expect(h.result.current.draft.title).toBe("B");
});
it("子表单脏状态与提交中由同一模块守卫保护，归档仍保留草稿", () => {
  const h = renderHook((p) => useTimelineEditor(p), { initialProps: props }); const discard = vi.fn();
  act(() => h.result.current.onGuardChange("relation", { dirty: true, pending: false, discard }));
  act(() => h.result.current.selectEvent("b")); expect(h.result.current.selectedId).toBe("a"); expect(activeModuleGuard()?.isDirty()).toBe(true);
  h.rerender({ ...props, archived: true }); expect(activeModuleGuard()?.isDirty()).toBe(true);
  act(() => h.result.current.discardEventEdits()); expect(discard).toHaveBeenCalledTimes(1);
});
it("子表单已提交但刷新失败时，其他写入口等待新快照", async () => {
  const h = renderHook(() => useTimelineEditor(props));
  act(() => h.result.current.onGuardChange("links", { dirty: false, pending: false, waiting: true, discard: vi.fn() }));
  expect(h.result.current.conflict).toBe(true); await act(async () => h.result.current.saveEvent()); expect(api.novelTimelineEventSave).not.toHaveBeenCalled();
});
it("创建成功但刷新失败仍展示已保存字段，禁止用旧快照再写", async () => {
  props.refresh.mockRejectedValueOnce(new Error("读取失败")); const h = renderHook(() => useTimelineEditor(props));
  act(() => h.result.current.startCreate()); act(() => h.result.current.setDraft({ ...h.result.current.draft, title: "新事件" }));
  await act(async () => h.result.current.saveEvent()); expect(h.result.current.selectedId).toBe("new"); expect(h.result.current.selected?.title).toBe("新事件"); expect(h.result.current.draft.title).toBe("新事件"); expect(h.result.current.conflict).toBe(true);
  act(() => h.result.current.discardEventEdits()); expect(h.result.current.draft.title).toBe("新事件");
});
it("删除预览只读并绑定版本指纹，成功后旧快照不复活已删事件", async () => {
  props.refresh.mockRejectedValueOnce(new Error("刷新失败")); const h = renderHook(() => useTimelineEditor(props));
  await act(async () => h.result.current.askDelete()); expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();
  await act(async () => h.result.current.deleteEvent()); expect(api.novelTimelineEventDelete).toHaveBeenCalledExactlyOnceWith("p1", "a", 1, "hash"); expect(h.result.current.snapshot.events.map((e) => e.id)).toEqual(["b"]); expect(h.result.current.selected).toBeNull();
});
it("同版本刷新保留确认，版本推进后关闭旧确认，锚点和无效预览禁止删除", async () => {
  const h = renderHook((p) => useTimelineEditor(p), { initialProps: props });
  await act(async () => h.result.current.askDelete());
  h.rerender({ ...props, snapshot: { ...snapshot } });
  expect(h.result.current.deleteTarget?.previewHash).toBe("hash");
  h.rerender({ ...props, snapshot: { ...snapshot, timelineRevision: 2 } });
  expect(h.result.current.deleteTarget).toBeNull();
  api.novelTimelineDeleteImpact.mockResolvedValueOnce({ ...preview(2), blockedByAnchors: [{ id: "b", title: "依赖" }] });
  await act(async () => h.result.current.askDelete()); expect(h.result.current.saveError).toContain("相对锚点"); expect(h.result.current.deleteTarget).toBeNull();
  api.novelTimelineDeleteImpact.mockResolvedValueOnce(snapshot); await act(async () => h.result.current.askDelete()); expect(h.result.current.deleteTarget).toBeNull(); expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();
});
it("旧删除确认冲突后补读，只有再次预览并确认才按新版删除", async () => {
  const h = renderHook((p) => useTimelineEditor(p), { initialProps: props });
  api.novelTimelineEventDelete.mockRejectedValueOnce("时间线事件、关系、呈现或关联已变化，请重新读取后确认");
  props.refresh.mockImplementationOnce(async () => h.rerender({ ...props, snapshot: { ...snapshot, timelineRevision: 2 } }));

  await act(async () => h.result.current.askDelete());
  await act(async () => h.result.current.deleteEvent());

  expect(props.refresh).toHaveBeenCalledTimes(1);
  expect(h.result.current.deleteTarget).toBeNull();
  expect(h.result.current.selectedId).toBe("a");
  expect(api.novelTimelineEventDelete).toHaveBeenCalledExactlyOnceWith("p1", "a", 1, "hash");

  api.novelTimelineDeleteImpact.mockResolvedValueOnce({ ...preview(2), previewHash: "fresh" });
  await act(async () => h.result.current.askDelete());
  expect(h.result.current.deleteTarget?.previewHash).toBe("fresh");
  expect(api.novelTimelineEventDelete).toHaveBeenCalledTimes(1);
  await act(async () => h.result.current.deleteEvent());
  expect(api.novelTimelineEventDelete).toHaveBeenLastCalledWith("p1", "a", 2, "fresh");
});
it("删除预览发现新版本时补读且不打开未核对的确认框", async () => {
  const h = renderHook(() => useTimelineEditor(props));
  api.novelTimelineDeleteImpact.mockResolvedValueOnce(preview(2));
  await act(async () => h.result.current.askDelete());
  expect(props.refresh).toHaveBeenCalledTimes(1);
  expect(h.result.current.deleteTarget).toBeNull();
  expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();
});
it("双提交只有一次写，卸载晚到响应不通知或刷新", async () => {
  let resolve!: (value: unknown) => void; api.novelTimelineEventSave.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const h = renderHook(() => useTimelineEditor(props)); act(() => { void h.result.current.saveEvent(); void h.result.current.saveEvent(); }); expect(api.novelTimelineEventSave).toHaveBeenCalledTimes(1);
  h.unmount(); await act(async () => resolve({ ...a, revision: 2, links: [] })); expect(props.refresh).not.toHaveBeenCalled(); expect(props.onNotice).not.toHaveBeenCalled();
});

it("主事件接受写入后读回不阻止干净离开，期间新草稿仍受保护且不被刷新覆盖", async () => {
  let finishWrite!: (value: unknown) => void;
  let finishRead!: () => void;
  api.novelTimelineEventSave.mockImplementationOnce(() => new Promise(resolve => { finishWrite = resolve; }));
  props.refresh.mockImplementationOnce(() => new Promise<void>(resolve => { finishRead = resolve; }));
  const h = renderHook((p) => useTimelineEditor(p), { initialProps: props });
  act(() => h.result.current.setDraft({ ...h.result.current.draft, title: "已提交事件" }));
  act(() => { void h.result.current.saveEvent(); });
  expect(activeModuleGuard()?.isDirty()).toBe(true);

  const saved = { ...a, title: "已提交事件", revision: 2, links: [] };
  await act(async () => finishWrite(saved));
  expect(h.result.current.saving).toBe(true);
  expect(h.result.current.eventDirty).toBe(false);
  expect(h.result.current.conflict).toBe(true);
  expect(activeModuleGuard()?.isDirty()).toBe(false);

  act(() => h.result.current.setDraft({ ...h.result.current.draft, title: "后续未保存事件" }));
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  h.rerender({ ...props, snapshot: { ...snapshot, timelineRevision: 2, events: [saved, b] } });
  await act(async () => finishRead());
  expect(h.result.current.draft.title).toBe("后续未保存事件");
  expect(h.result.current.eventDirty).toBe(true);
  expect(activeModuleGuard()?.isDirty()).toBe(true);
});

it("时间类型切换只在显式保存时提交当前类型适用字段，失败保留完整本地草稿", async () => {
  const relative = { ...a, timeKind: "relative" as const, timePrecision: "day" as const,
    relativeAnchorEventId: "b", relativeOffset: "两天后", calendarRef: "作品历" };
  const input = { ...props, snapshot: { ...snapshot, events: [relative, b] } };
  const h = renderHook(() => useTimelineEditor(input));
  act(() => h.result.current.setDraft({ ...h.result.current.draft, timeKind: "absolute", startValue: "第四天" }));
  expect(api.novelTimelineEventSave).not.toHaveBeenCalled();
  expect(h.result.current.draft.relativeOffset).toBe("两天后");
  act(() => h.result.current.setDraft({ ...h.result.current.draft, timeKind: "relative" }));
  expect(h.result.current.draft.relativeAnchorEventId).toBe("b");
  act(() => h.result.current.setDraft({ ...h.result.current.draft, timeKind: "absolute" }));
  api.novelTimelineEventSave.mockRejectedValueOnce(new Error("暂时保存失败"));
  await act(async () => h.result.current.saveEvent());
  expect(api.novelTimelineEventSave).toHaveBeenLastCalledWith("p1", expect.objectContaining({
    timeKind: "absolute", startValue: "第四天", endValue: "", relativeAnchorEventId: null,
    relativeOffset: "", calendarRef: "作品历", timePrecision: "day",
  }), "a", 1);
  expect(h.result.current.draft.relativeOffset).toBe("两天后");
  expect(h.result.current.eventDirty).toBe(true);
  await act(async () => h.result.current.saveEvent());
  expect(h.result.current.draft.relativeAnchorEventId).toBeNull();
  expect(h.result.current.draft.relativeOffset).toBe("");
  expect(h.result.current.draft.startValue).toBe("第四天");
});

it("未知时间保存不会因已隐藏的旧时间值卡住，也不会修改无关资料", async () => {
  const old = { ...a, timeKind: "interval" as const, timePrecision: "day" as const,
    startValue: "第一天", endValue: "第七天", summary: "应保留的事件说明" };
  const input = { ...props, snapshot: { ...snapshot, events: [old, b] } };
  const h = renderHook(() => useTimelineEditor(input));
  act(() => h.result.current.setDraft({ ...h.result.current.draft, timeKind: "unknown" }));
  await act(async () => h.result.current.saveEvent());
  expect(api.novelTimelineEventSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({
    timeKind: "unknown", startValue: "", endValue: "", relativeAnchorEventId: null,
    relativeOffset: "", summary: "应保留的事件说明",
  }), "a", 1);
});