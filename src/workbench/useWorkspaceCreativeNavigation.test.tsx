/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useWorkspaceCreativeNavigation } from "./useWorkspaceCreativeNavigation";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";

afterEach(cleanup);

function navigation(projectId: string) {
  const attempts: Array<{ current: () => boolean; finish: (ok: boolean) => void }> = [];
  const move = vi.fn((_moduleId: WorkspaceModuleId, guard?: () => boolean, _settings?: "devProject", _persist?: boolean) => new Promise<boolean>((finish) => {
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

it("世界观反查与返回只进行临时模块切换，普通定位仍沿用默认持久化", async () => {
  const { result, move, attempts } = navigation("book");
  const origin = { moduleId: "worldview" as const, entryId: "entry",
    sceneReturn: { projectId: "book", sceneId: "scene", kindFilter: "all" as const, search: "海边", referenceOffset: 25 } };
  act(() => result.current.navigateToCreative({ moduleId: "scenePlanning", sceneId: "scene", returnTo: origin }));
  expect(move).toHaveBeenLastCalledWith("scenePlanning", expect.any(Function), undefined, false);
  await act(async () => attempts[0].finish(true));
  act(() => result.current.navigateToCreative(origin));
  expect(move).toHaveBeenLastCalledWith("worldview", expect.any(Function), undefined, false);
  await act(async () => attempts[1].finish(true));
  expect(result.current.creativeNavigation?.target).toEqual(origin);
  act(() => result.current.navigateToCreative({ moduleId: "worldview", entryId: "other" }));
  expect(move).toHaveBeenLastCalledWith("worldview", expect.any(Function));
  await act(async () => attempts[2].finish(true));
});

it("错项目或错场景的世界观返回上下文不能发出模块切换", () => {
  const { result, move } = navigation("book");
  const origin = { moduleId: "worldview" as const, entryId: "entry",
    sceneReturn: { projectId: "old-book", sceneId: "scene", kindFilter: "all" as const, search: "", referenceOffset: 0 } };
  act(() => result.current.navigateToCreative(origin));
  act(() => result.current.navigateToCreative({ moduleId: "scenePlanning", sceneId: "another",
    returnTo: { ...origin, sceneReturn: { ...origin.sceneReturn, projectId: "book" } } }));
  expect(move).not.toHaveBeenCalled();
  expect(result.current.creativeNavigation).toBeNull();
});
