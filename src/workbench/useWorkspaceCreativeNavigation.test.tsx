/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkspaceCreativeNavigation } from "./useWorkspaceCreativeNavigation";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";

afterEach(cleanup);

function navigation(projectId: string) {
  const attempts: Array<{ current: () => boolean; finish: (ok: boolean) => void }> = [];
  const move = vi.fn((_moduleId: WorkspaceModuleId, guard?: () => boolean) => new Promise<boolean>((finish) => {
    attempts.push({ current: guard!, finish });
  }));
  const hook = renderHook(({ id }) => useWorkspaceCreativeNavigation(id, move, vi.fn()), { initialProps: { id: projectId } });
  return { ...hook, attempts, move };
}

it("项目切走再回来后，旧来源和仍在等离开确认的请求一起失效", async () => {
  const { result, rerender, attempts, move } = navigation("book-a");
  const previousSource = result.current.navigateToCreative;
  act(() => previousSource({ moduleId: "threads", threadId: "thread-a" }));
  const [pending] = attempts;
  expect(pending.current()).toBe(true);
  rerender({ id: "book-b" });
  expect(result.current.creativeNavigation).toBeNull();
  rerender({ id: "book-a" });
  expect(result.current.creativeNavigation).toBeNull();
  expect(pending.current()).toBe(false);
  act(() => previousSource({ moduleId: "scenePlanning", sceneId: "scene-a" }));
  expect(move).toHaveBeenCalledTimes(1);
  await act(async () => pending.finish(false));
});

it("同项目接受后发定位，旧切换结束时保留新请求", async () => {
  const { result, attempts } = navigation("book");
  act(() => result.current.navigateToCreative({ moduleId: "threads", threadId: "thread-a" }));
  act(() => result.current.navigateToCreative({ moduleId: "timeline", eventId: "event-b" }));
  const [earlier, later] = attempts;
  expect(earlier.current()).toBe(false);
  expect(later.current()).toBe(true);
  await act(async () => earlier.finish(false));
  expect(result.current.creativeNavigation?.target).toEqual({ moduleId: "timeline", eventId: "event-b" });
  await act(async () => later.finish(false));
  expect(result.current.creativeNavigation).toBeNull();
});
