/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelOutlineNodeSave: vi.fn(), novelOutlineNodeMove: vi.fn(), novelOutlineReorder: vi.fn(), novelOutlineNodeDelete: vi.fn(), novelOutlineNodeDeleteImpact: vi.fn() }));
vi.mock("./ipc", () => api);
import { useOutlineEditor } from "./useOutlineEditor";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { NovelOutlineNode, NovelStoryPlanningSnapshot } from "./storyPlanning";
const a: NovelOutlineNode = { id: "a", projectId: "p1", title: "幕一", summary: "", nodeKind: "act", status: "planned", sortOrder: 0, parentId: null, targetChapterId: null, createdAt: "t", updatedAt: "t" };
const b: NovelOutlineNode = { ...a, id: "b", title: "子项", parentId: "a" };
const snapshot: NovelStoryPlanningSnapshot = { brief: null, outlineRevision: 1, nodes: [a, b], plotlines: [], nodePlotlines: [] };
const props = { projectId: "p1", snapshot, archived: false, refresh: vi.fn(), onNotice: vi.fn(), onDirtyChange: vi.fn() };
const preview = (revision = 1) => ({ projectId: "p1", target: { ...a, revision, plotlineIds: [] }, previewHash: `hash-${revision}`, nodes: [a, b], impact: { nodesDeleted: 2, descendants: 1, nodeLinksRemoved: 2, arcNodesDetached: 2, arcsTouched: 1, chaptersDeleted: 0, briefRefsRemoved: 0, briefRefVersionsRemoved: 0 } });
beforeEach(() => {
  vi.clearAllMocks(); props.refresh.mockResolvedValue(undefined);
  api.novelOutlineNodeSave.mockImplementation(async (_p, draft, id, revision, ids) => ({ ...a, ...draft, id: id ?? "new", revision: revision + 1, plotlineIds: ids }));
  api.novelOutlineNodeMove.mockResolvedValue([a, { ...b, parentId: null }]);
  api.novelOutlineReorder.mockResolvedValue([a, b]);
  api.novelOutlineNodeDeleteImpact.mockResolvedValue(preview());
  api.novelOutlineNodeDelete.mockResolvedValue({ ok: true });
});
afterEach(cleanup);

it.each([[0, "planned"], [10, "drafting"]] as const)("补写章纲按 %i 字预填，放弃不写入且不会自动重开", (wordCount, status) => {
  const initialChapter = { id: "c1", projectId: "p1", volumeId: null, title: "归港", wordCount,
    sortOrder: 2, createdAt: "t", updatedAt: "t" };
  const h = renderHook(() => useOutlineEditor({ ...props, initialChapter }));
  expect(h.result.current.draft).toMatchObject({ title: "归港", summary: "", targetChapterId: "c1", status, nodeKind: "chapter_ref" });
  expect(h.result.current.dirty).toBe(true);
  act(() => h.result.current.discardOutlineEdits());
  h.rerender();
  expect(h.result.current.selectedId).toBe(a.id);
  expect(h.result.current.dirty).toBe(false);
  expect(api.novelOutlineNodeSave).not.toHaveBeenCalled();
});

it("只改关联也标记草稿，节点与关联一次原子提交并锁定页签", async () => {
  const h = renderHook(() => useOutlineEditor(props));
  act(() => h.result.current.setPlotlineIds(["plot"]));
  expect(h.result.current.dirty).toBe(true); expect(activeModuleGuard()?.isDirty()).toBe(true);
  expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
  await act(async () => h.result.current.save());
  expect(api.novelOutlineNodeSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ title: "幕一" }), "a", 1, ["plot"]);
  expect(h.result.current.plotlineIds).toEqual(["plot"]); expect(h.result.current.conflict).toBe(true);
  expect(h.result.current.dirty).toBe(false);
});
it("外部更新或删除保留可复制草稿，放弃后才换最新基线", async () => {
  const h = renderHook((p) => useOutlineEditor(p), { initialProps: props });
  act(() => h.result.current.setDraft({ ...h.result.current.draft!, title: "保留我的草稿" }));
  h.rerender({ ...props, snapshot: { ...snapshot, outlineRevision: 2, nodes: [] } });
  expect(h.result.current.draft?.title).toBe("保留我的草稿"); expect(h.result.current.conflict).toBe(true);
  await act(async () => h.result.current.save()); expect(api.novelOutlineNodeSave).not.toHaveBeenCalled();
  act(() => h.result.current.discardOutlineEdits()); expect(h.result.current.draft).toBeNull();
});
it("未保存时不允许选择、新建、移动或排序，归档仍保护草稿", async () => {
  const h = renderHook((p) => useOutlineEditor(p), { initialProps: props });
  act(() => h.result.current.setPlotlineIds(["plot"]));
  act(() => { h.result.current.select(b); h.result.current.startNew(null); });
  await act(async () => { await h.result.current.moveNode("b", null, 0); await h.result.current.reorder(null, ["a"]); });
  expect(h.result.current.selectedId).toBe("a"); expect(api.novelOutlineNodeMove).not.toHaveBeenCalled(); expect(api.novelOutlineReorder).not.toHaveBeenCalled();
  h.rerender({ ...props, archived: true }); expect(activeModuleGuard()?.isDirty()).toBe(true);
});
it("缺版本不写入；错误保存保持关联与文字草稿", async () => {
  const h = renderHook((p: typeof props) => useOutlineEditor(p), { initialProps: { ...props, snapshot: { ...snapshot, outlineRevision: undefined } } as typeof props });
  await act(async () => h.result.current.save()); expect(api.novelOutlineNodeSave).not.toHaveBeenCalled();
  h.rerender(props); await waitFor(() => expect(h.result.current.conflict).toBe(false));
  api.novelOutlineNodeSave.mockRejectedValueOnce(new Error("版本冲突"));
  act(() => h.result.current.setPlotlineIds(["plot"]));
  await act(async () => h.result.current.save()); expect(h.result.current.plotlineIds).toEqual(["plot"]); expect(h.result.current.saveError).toContain("版本冲突");
});
it("删除预览失效关闭确认；冲突后不得重用旧确认", async () => {
  const h = renderHook((p) => useOutlineEditor(p), { initialProps: props });
  await act(async () => h.result.current.askDelete("a")); expect(h.result.current.deleteTarget?.impact.arcNodesDetached).toBe(2);
  h.rerender({ ...props, snapshot: { ...snapshot, outlineRevision: 2 } });
  expect(h.result.current.deleteTarget).toBeNull();
  api.novelOutlineNodeDeleteImpact.mockResolvedValue(preview(2));
  await act(async () => h.result.current.askDelete("a"));
  api.novelOutlineNodeDelete.mockRejectedValueOnce(new Error("关联已变化"));
  await act(async () => h.result.current.confirmDelete()); expect(h.result.current.deleteTarget).toBeNull(); expect(h.result.current.saveError).toContain("关联已变化");
  expect(api.novelOutlineNodeDelete).toHaveBeenCalledExactlyOnceWith("p1", "a", true, 2, "hash-2");
});
it("删除提交成功后刷新失败不复活子树", async () => {
  props.refresh.mockRejectedValueOnce(new Error("刷新失败"));
  const h = renderHook(() => useOutlineEditor(props));
  await act(async () => h.result.current.askDelete("a")); await act(async () => h.result.current.confirmDelete());
  expect(h.result.current.nodes).toEqual([]); expect(h.result.current.draft).toBeNull(); expect(h.result.current.saveError).toContain("刷新失败");
});
it("移动和完整排序带版本，载入新快照后允许继续写", async () => {
  const h = renderHook((p) => useOutlineEditor(p), { initialProps: props });
  await act(async () => h.result.current.moveNode("b", null, 0));
  expect(api.novelOutlineNodeMove).toHaveBeenCalledWith("p1", "b", null, 0, 1);
  h.rerender({ ...props, snapshot: { ...snapshot, nodes: [a, { ...b, parentId: null }], outlineRevision: 2 } });
  await act(async () => h.result.current.reorder(null, ["b", "a"])); expect(api.novelOutlineReorder).toHaveBeenCalledWith("p1", null, ["b", "a"], 2);
});
it("重复提交只写一次，卸载后的晚到响应不触发通知或刷新", async () => {
  let resolve!: (value: unknown) => void; api.novelOutlineNodeSave.mockImplementation(() => new Promise((done) => { resolve = done; }));
  const h = renderHook(() => useOutlineEditor(props));
  act(() => { void h.result.current.save(); void h.result.current.save(); }); expect(api.novelOutlineNodeSave).toHaveBeenCalledTimes(1);
  h.unmount(); await act(async () => resolve({ ...a, revision: 2, plotlineIds: [] }));
  expect(props.onNotice).not.toHaveBeenCalled(); expect(props.refresh).not.toHaveBeenCalled();
});

it("旧删除预览不含企划引用影响时，直接调用确认也不会绕过保护", async () => {
  const old = preview();
  const { briefRefsRemoved: _refs, briefRefVersionsRemoved: _versions, ...oldImpact } = old.impact;
  api.novelOutlineNodeDeleteImpact.mockResolvedValueOnce({ ...old, impact:oldImpact });
  const h = renderHook(() => useOutlineEditor(props));
  await act(async () => h.result.current.askDelete("a"));
  expect(h.result.current.deleteTarget).toBeTruthy();
  await act(async () => h.result.current.confirmDelete());
  expect(h.result.current.saveError).toContain("无法核实企划引用删除影响");
  expect(api.novelOutlineNodeDelete).not.toHaveBeenCalled();
  expect(h.result.current.nodes).toEqual(snapshot.nodes);
  act(() => h.result.current.cancelDelete());
  expect(h.result.current.deleteTarget).toBeNull();
});
