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
