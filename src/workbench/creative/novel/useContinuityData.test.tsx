/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useContinuityData } from "./useContinuityData";
import type { NovelContinuitySnapshot } from "./continuity";
import { finding, snapshot } from "./continuityCliFixtures";
const api = vi.hoisted(() => ({ novelChapterList: vi.fn(), novelScenePlanningSnapshot: vi.fn(), novelContinuitySnapshot: vi.fn() }));
vi.mock("./ipc", () => api);
afterEach(cleanup);
it("项目 A-B-A 后晚到读取与旧刷新处理器不能覆盖新快照或发起新请求", async () => {
  const requests: Array<(value: NovelContinuitySnapshot) => void> = [];
  api.novelChapterList.mockResolvedValue({ chapters: [] }); api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelContinuitySnapshot.mockImplementation(() => new Promise<NovelContinuitySnapshot>(resolve => { requests.push(resolve); }));
  const { result, rerender } = renderHook(({ projectId }) => useContinuityData(projectId), { initialProps: { projectId: "p1" } });
  const oldReload = result.current.loadAll;
  rerender({ projectId: "p2" }); rerender({ projectId: "p1" });
  expect(requests).toHaveLength(3);
  await act(async () => { requests[2](snapshot([finding({ title: "新会话结果" })], 9)); });
  await act(async () => { requests[0](snapshot([finding({ title: "旧 A" })], 1)); requests[1](snapshot([finding({ title: "旧 B" })], 2)); });
  expect(result.current.snapshot?.findings[0].title).toBe("新会话结果");
  await act(async () => { await oldReload(); });
  expect(requests).toHaveLength(3); expect(result.current.loading).toBe(false);
});

it("完整读取跨页章节，后续页失败保留上次完整目录，不伪装成首页", async () => {
  const first = Array.from({ length: 1000 }, (_, index) => ({ id: `chapter-${index}`, projectId: "p1", title: `章节 ${index}`, volumeId: null, sortOrder: index, createdAt: "2026-12-28" }));
  const tail = { ...first[0], id: "chapter-1000", title: "末页证据章", sortOrder: 1000 };
  api.novelContinuitySnapshot.mockResolvedValue(snapshot([finding()], 9));
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelChapterList.mockReset().mockResolvedValueOnce({ chapters: first, truncated: true, pageTokens: ["tail-token"], volumes: [] })
    .mockResolvedValueOnce({ chapters: [tail], truncated: false });
  const { result } = renderHook(() => useContinuityData("p1"));
  await act(async () => {});
  expect(result.current.chapters).toHaveLength(1001);
  expect(result.current.chapters[1000]).toEqual(tail);
  expect(api.novelChapterList.mock.calls).toEqual([
    ["p1", { limit: 1000, offset: 0, directorySnapshot: true }],
    ["p1", { limit: 1000, offset: 1000, expectedPageToken: "tail-token" }],
  ]);
  api.novelChapterList.mockResolvedValueOnce({ chapters: first, truncated: true, pageTokens: ["next-token"], volumes: [] })
    .mockRejectedValueOnce(new Error("后续页已变化"));
  await act(async () => { await result.current.loadAll(false); });
  expect(result.current.auxError).toContain("后续页已变化");
  expect(result.current.chapters[1000]).toEqual(tail);
  expect(result.current.canWriteData()).toBe(true);
  expect(result.current.scopeReady).toEqual({ chapter: false, scene: true });
});
