/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelSceneSave: vi.fn(), novelSceneDelete: vi.fn(), novelSceneDeleteImpact: vi.fn(), novelSceneReorder: vi.fn() }));
vi.mock("./ipc", () => api);
import { useSceneEditor } from "./useSceneEditor";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import { emptySceneDraft, type NovelScenePlan } from "./timelineScene";
import type { SceneData } from "./useSceneData";
const scene: NovelScenePlan = { ...emptySceneDraft("ch1"), id: "s1", projectId: "p1", title: "原场景", createdAt: "t", updatedAt: "t" };
const other: NovelScenePlan = { ...scene, id: "s2", title: "另一场景", sortOrder: 1 };
const data: SceneData = { sceneRevision: 1, scenes: [scene, other], links: [], chapters: [{ id: "ch1", projectId: "p1", title: "章", volumeId: null, wordCount: 0, sortOrder: 0, createdAt: "t", updatedAt: "t" }], characters: [], worldviews: [], plotlines: [], nodes: [], events: [], volumes: [] };
const props = { projectId: "p1", data, archived: false, refresh: vi.fn(), onNotice: vi.fn() };
const preview = (revision = 1) => ({ projectId: "p1", target: { ...scene, revision, links: [] }, previewHash: `h-${revision}`, impact: { scenesDeleted: 1, sceneLinksRemoved: 0, chaptersDeleted: 0, presentationsDetached: 2, arcNodesDetached: 1, relationStagesDetached: 0, threadHistoryDetached: 0, reviewIssuesDetached: 0, reviewRoundsTouched: 0, findingsDetached: 1, weakThreadLinksPreserved: 0, weakFindingsPreserved: 0, weakEvidencePreserved: 0, weakRunsPreserved: 0 } });
beforeEach(() => {
  vi.clearAllMocks(); props.refresh.mockResolvedValue(undefined);
  api.novelSceneSave.mockImplementation(async (_project, draft, id, revision, links) => ({ ...scene, ...draft, id: id ?? "new", revision: revision + 1, links: links.map((l: object) => ({ ...l, sceneId: id ?? "new" })) }));
  api.novelSceneDeleteImpact.mockResolvedValue(preview()); api.novelSceneDelete.mockResolvedValue({ ok: true });
  api.novelSceneReorder.mockResolvedValue([{ ...scene, sortOrder: 1 }, { ...other, sortOrder: 0 }]);
});
afterEach(cleanup);
it("字段与关联一次保存，基线固定且失败刷新不能用旧版本再次写入", async () => {
  const h = renderHook(() => useSceneEditor(props));
  act(() => { h.result.current.setDraft({ ...h.result.current.draft, title: "我的草稿" }); h.result.current.setLinks([{ entityType: "character", entityId: "c", role: "参与者", note: "文字" }]); });
  expect(activeModuleGuard()?.isDirty()).toBe(true);
  await act(async () => h.result.current.saveSceneLinks());
  expect(api.novelSceneSave).toHaveBeenCalledExactlyOnceWith("p1", expect.objectContaining({ title: "我的草稿" }), "s1", 1, [expect.objectContaining({ note: "文字" })]);
  expect(h.result.current.dirty).toBe(false); expect(h.result.current.conflict).toBe(true);
  expect(h.result.current.selected?.title).toBe("我的草稿");
  await act(async () => h.result.current.saveScene()); expect(api.novelSceneSave).toHaveBeenCalledTimes(1);
});
it("外部移章或删除保留文字和关联草稿，放弃才采用新基线", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  act(() => { h.result.current.setDraft({ ...h.result.current.draft, title: "复制我" }); h.result.current.setLinks([{ entityType: "plotline", entityId: "p", role: "", note: "草稿" }]); });
  h.rerender({ ...props, data: { ...data, scenes: [], sceneRevision: 2 } });
  expect(h.result.current.draft.title).toBe("复制我"); expect(h.result.current.links[0].note).toBe("草稿"); expect(h.result.current.selected?.id).toBe("s1");
  await act(async () => h.result.current.saveScene()); expect(api.novelSceneSave).not.toHaveBeenCalled();
  act(() => h.result.current.discard()); expect(h.result.current.selected).toBeNull(); expect(h.result.current.dirty).toBe(false);
});
it("草稿或保存期间保护选择、章节、新建、排序与删除，归档仍保留守卫", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  act(() => h.result.current.setLinks([{ entityType: "plotline", entityId: "p", role: "", note: "草稿" }]));
  act(() => { h.result.current.selectScene(other); h.result.current.selectChapter("missing"); h.result.current.startCreate(); });
  await act(async () => { await h.result.current.moveScene(scene, 1); await h.result.current.askDelete(scene); });
  expect(h.result.current.selectedId).toBe("s1"); expect(api.novelSceneReorder).not.toHaveBeenCalled(); expect(api.novelSceneDeleteImpact).not.toHaveBeenCalled();
  h.rerender({ ...props, archived: true }); expect(activeModuleGuard()?.isDirty()).toBe(true);
});
it("删除预览必须完整、刷新后失效，冲突关闭确认", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  api.novelSceneDeleteImpact.mockResolvedValueOnce({ ...preview(), impact: {} });
  await act(async () => h.result.current.askDelete(scene)); expect(h.result.current.deleteTarget).toBeNull(); expect(h.result.current.saveError).toContain("完整删除预览");
  await act(async () => h.result.current.askDelete(scene)); expect(h.result.current.deleteTarget?.impact.presentationsDetached).toBe(2);
  h.rerender({ ...props, data: { ...data, sceneRevision: 2 } }); expect(h.result.current.deleteTarget).toBeNull();
  api.novelSceneDeleteImpact.mockResolvedValue(preview(2)); await act(async () => h.result.current.askDelete(scene));
  api.novelSceneDelete.mockRejectedValueOnce(new Error("引用已变化")); await act(async () => h.result.current.deleteScene());
  expect(h.result.current.deleteTarget).toBeNull(); expect(h.result.current.saveError).toContain("引用已变化");
});
it("等价快照重载保留已确认的删除预览，提交仍使用原版本和指纹", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  await act(async () => h.result.current.askDelete(scene));
  const confirmed = h.result.current.deleteTarget;
  expect(confirmed?.impact.presentationsDetached).toBe(2);
  h.rerender({ ...props, data: { ...data, scenes: data.scenes.map((row) => ({ ...row })), links: [...data.links], chapters: data.chapters.map((row) => ({ ...row })) } });
  expect(h.result.current.deleteTarget).toBe(confirmed);
  expect(api.novelSceneDeleteImpact).toHaveBeenCalledTimes(1);
  await act(async () => h.result.current.deleteScene());
  expect(api.novelSceneDelete).toHaveBeenCalledExactlyOnceWith("p1", "s1", 1, "h-1");
});
it("同场景版本的跨模块影响变化仍提交原指纹，由后端拒绝旧确认", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  await act(async () => h.result.current.askDelete(scene));
  h.rerender({ ...props, data: { ...data, scenes: [...data.scenes], links: [...data.links] } });
  expect(h.result.current.deleteTarget?.previewHash).toBe("h-1");
  api.novelSceneDelete.mockRejectedValueOnce(new Error("删除影响已变化，请重新预览"));
  await act(async () => h.result.current.deleteScene());
  expect(api.novelSceneDelete).toHaveBeenCalledExactlyOnceWith("p1", "s1", 1, "h-1");
  expect(h.result.current.deleteTarget).toBeNull();
  expect(h.result.current.saveError).toContain("影响已变化");
  expect(h.result.current.scenes).toHaveLength(2);
});
it.each([
  ["场景版本", { ...props, data: { ...data, sceneRevision: 2 } }],
  ["项目", { ...props, projectId: "p2" }],
  ["归档", { ...props, archived: true }],
])("%s变化后晚到的删除预览不能重新打开确认框", async (_name, nextProps) => {
  let resolve!: (value: ReturnType<typeof preview>) => void;
  api.novelSceneDeleteImpact.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  let pending!: Promise<void>;
  act(() => { pending = h.result.current.askDelete(scene); });
  h.rerender(nextProps);
  await act(async () => { resolve(preview()); await pending; });
  expect(h.result.current.deleteTarget).toBeNull();
  await act(async () => h.result.current.deleteScene());
  expect(api.novelSceneDelete).not.toHaveBeenCalled();
});
it("归档时关闭已打开的预览，不能提交先前确认", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: props });
  await act(async () => h.result.current.askDelete(scene));
  expect(h.result.current.deleteTarget).not.toBeNull();
  h.rerender({ ...props, archived: true });
  expect(h.result.current.deleteTarget).toBeNull();
  await act(async () => h.result.current.deleteScene());
  expect(api.novelSceneDelete).not.toHaveBeenCalled();
});
it("删除提交成功但刷新失败不复活；原始快照不可再次提交", async () => {
  props.refresh.mockRejectedValueOnce(new Error("刷新失败")); const h = renderHook(() => useSceneEditor(props));
  await act(async () => h.result.current.askDelete(scene)); await act(async () => h.result.current.deleteScene());
  expect(h.result.current.scenes.map((s) => s.id)).toEqual(["s2"]); expect(h.result.current.selected).toBeNull(); expect(h.result.current.conflict).toBe(true);
  expect(api.novelSceneDelete).toHaveBeenCalledExactlyOnceWith("p1", "s1", 1, "h-1");
});
it("排序使用完整同章集合和版本，缺版本时写入口全部关闭", async () => {
  const h = renderHook((p) => useSceneEditor(p), { initialProps: { ...props, data: { ...data, sceneRevision: undefined } } as typeof props });
  await act(async () => h.result.current.saveScene()); expect(api.novelSceneSave).not.toHaveBeenCalled();
  h.rerender(props); await act(async () => h.result.current.moveScene(scene, 1));
  expect(api.novelSceneReorder).toHaveBeenCalledExactlyOnceWith("p1", "ch1", ["s2", "s1"], 1);
});
it("重复点击只写一次，卸载后晚到响应不通知或刷新", async () => {
  let resolve!: (value: unknown) => void; api.novelSceneSave.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const h = renderHook(() => useSceneEditor(props)); act(() => { void h.result.current.saveScene(); void h.result.current.saveScene(); });
  expect(api.novelSceneSave).toHaveBeenCalledTimes(1); h.unmount(); await act(async () => resolve({ ...scene, revision: 2, links: [] }));
  expect(props.refresh).not.toHaveBeenCalled(); expect(props.onNotice).not.toHaveBeenCalled();
});
