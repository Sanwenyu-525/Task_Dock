/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
const api = vi.hoisted(() => ({ novelStoryPlanningSnapshot: vi.fn(), novelChapterList: vi.fn(), novelVolumeList: vi.fn() }));
const refresh = vi.hoisted(() => ({ run: () => {} }));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (_id: string, _kinds: string[], run: () => void) => { refresh.run = run; },
}));
import { useStoryPlanningData } from "./useStoryPlanningData";
const snapshot = (title: string) => ({ brief: { title }, briefRevision: 1, nodes: [], plotlines: [], nodePlotlines: [] });
afterEach(cleanup);
beforeEach(() => { api.novelVolumeList.mockResolvedValue({ volumes: [] }); });
it("拒绝 A→B→A 晚到读取、旧刷新闭包和卸载后的刷新", async () => {
  const pending: Array<(value: unknown) => void> = [];
  api.novelStoryPlanningSnapshot.mockImplementation(() => new Promise((done) => pending.push(done)));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  const notice = vi.fn();
  const view = renderHook(({ id }) => useStoryPlanningData(id, notice), { initialProps: { id: "a" } });
  const oldReload = view.result.current.refresh;
  view.rerender({ id: "b" });
  view.rerender({ id: "a" });
  await act(async () => { pending[2](snapshot("新版 A")); });
  expect(view.result.current.snapshot?.brief?.title).toBe("新版 A");
  await act(async () => { pending[0](snapshot("旧版 A")); pending[1](snapshot("B")); });
  expect(view.result.current.snapshot?.brief?.title).toBe("新版 A");
  await act(async () => oldReload());
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(3);
  const lastReload = view.result.current.refresh;
  view.unmount();
  await lastReload();
  expect(api.novelStoryPlanningSnapshot).toHaveBeenCalledTimes(3);
});
it("外部 Operation 刷新失败保留已加载内容，随后重试能恢复", async () => {
  api.novelStoryPlanningSnapshot.mockReset().mockResolvedValueOnce(snapshot("已保存"))
    .mockRejectedValueOnce(new Error("读取失败")).mockResolvedValueOnce(snapshot("新企划"));
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  const view = renderHook(() => useStoryPlanningData("p1", vi.fn()));
  await waitFor(() => expect(view.result.current.snapshot?.brief?.title).toBe("已保存"));
  await act(async () => refresh.run());
  await waitFor(() => expect(view.result.current.loadError).toContain("读取失败"));
  expect(view.result.current.snapshot?.brief?.title).toBe("已保存");
  await act(async () => view.result.current.load());
  expect(view.result.current.snapshot?.brief?.title).toBe("新企划");
});
