// @vitest-environment jsdom
import { useLayoutEffect } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { arc, relation } from "./arcCliFixtures";
const api = vi.hoisted(() => ({ novelCharacterArcSnapshot: vi.fn(), novelCharacterRelationList: vi.fn(),
  novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(), novelStoryPlanningSnapshot: vi.fn() }));
vi.mock("./ipc", () => api);
import { useArcData } from "./useArcData";
const nextArc = { ...arc, id: "arc-p2", projectId: "p2" };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((done) => { resolve = done; }); return { promise, resolve }; }
beforeEach(() => {
  vi.resetAllMocks();
  api.novelCharacterArcSnapshot.mockImplementation(async (project: string) => ({ arcs: [project === "p1" ? arc : nextArc], nodes: [], relationStages: [] }));
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [], volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ plotlines: [], nodes: [] });
});
afterEach(cleanup);

it("切项目后的首帧隐藏旧数据，旧 reload 回调不能再发请求", async () => {
  let firstFrame: { count: number; loading: boolean; ready: boolean } | undefined;
  const { result, rerender } = renderHook((project) => {
    const state = useArcData(project);
    useLayoutEffect(() => { if (project === "p2") firstFrame = { count: state.arcs.length, loading: state.loading, ready: state.scopeReady }; }, [project]);
    return state;
  }, { initialProps: "p1" });
  await waitFor(() => expect(result.current.arcs[0]?.id).toBe(arc.id));
  const old = result.current.reload;
  rerender("p2");
  expect(firstFrame).toEqual({ count: 0, loading: true, ready: false });
  await waitFor(() => expect(result.current.arcs[0]?.id).toBe(nextArc.id));
  const calls = api.novelCharacterArcSnapshot.mock.calls.length;
  await act(async () => { await old(); });
  expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(calls);
});

it("旧项目晚到的核心响应不能覆盖新项目", async () => {
  const pending = deferred<{ arcs: typeof arc[]; nodes: never[]; relationStages: never[] }>();
  api.novelCharacterArcSnapshot.mockReturnValueOnce(pending.promise);
  const { result, rerender } = renderHook((project) => useArcData(project), { initialProps: "p1" });
  rerender("p2");
  await waitFor(() => expect(result.current.arcs[0]?.id).toBe(nextArc.id));
  await act(async () => { pending.resolve({ arcs: [arc], nodes: [], relationStages: [] }); });
  expect(result.current.arcs[0]?.id).toBe(nextArc.id);
  expect(result.current.loadError).toBeNull();
});

it("后台刷新失败保留已加载快照，只报告可重试的刷新错误", async () => {
  const { result } = renderHook(() => useArcData("p1"));
  await waitFor(() => expect(result.current.arcs[0]?.id).toBe(arc.id));
  api.novelCharacterArcSnapshot.mockRejectedValueOnce(new Error("离线"));
  await act(async () => { await result.current.reload(); });
  expect(result.current.arcs[0]?.id).toBe(arc.id);
  expect(result.current.loadError).toBeNull();
  expect(result.current.refreshError).toBe("离线");
  await act(async () => { await result.current.reload(); });
  expect(result.current.refreshError).toBeNull();
});

it("旧项目晚到的辅助数据不能串入新项目，卸载后的 reload 也失效", async () => {
  const pending = deferred<{ relations: typeof relation[] }>();
  api.novelCharacterRelationList.mockReturnValueOnce(pending.promise);
  const other = { ...relation, id: "relation-p2", projectId: "p2" };
  api.novelCharacterRelationList.mockResolvedValue({ relations: [other] });
  const { result, rerender, unmount } = renderHook((project) => useArcData(project), { initialProps: "p1" });
  await waitFor(() => expect(result.current.arcs[0]?.id).toBe(arc.id));
  rerender("p2");
  await waitFor(() => expect(result.current.relations[0]?.id).toBe(other.id));
  await act(async () => { pending.resolve({ relations: [relation] }); });
  expect(result.current.relations[0]?.id).toBe(other.id);
  const reload = result.current.reload;
  const calls = api.novelCharacterArcSnapshot.mock.calls.length;
  unmount();
  await reload();
  expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(calls);
});

it("A-B-A 后旧 A 回调不可刷新新会话，当前目录核验仍可使用", async () => {
  const { result, rerender } = renderHook((project) => useArcData(project), { initialProps: "p1" });
  await waitFor(() => expect(result.current.auxLoading).toBe(false));
  const old = result.current;
  rerender("p2"); await waitFor(() => expect(result.current.arcs[0]?.id).toBe(nextArc.id));
  rerender("p1"); await waitFor(() => expect(result.current.arcs[0]?.id).toBe(arc.id));
  const calls = api.novelCharacterArcSnapshot.mock.calls.length;
  await act(async () => { await old.reload(); expect(await old.readCore()).toBeNull(); });
  expect(api.novelCharacterArcSnapshot.mock.calls).toHaveLength(calls);
});
