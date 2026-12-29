/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { isNovelSourceAutoScan } from "./novelSourceAutoScanRegistry";
import { useNovelSourceAutoScan } from "./useNovelSourceAutoScan";

const api = vi.hoisted(() => ({
  novelSourceAutoScanActivate: vi.fn(),
  novelSourceAutoScanDeactivate: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("../../../lib/novelSources", () => api);
vi.mock("@tauri-apps/api/event", () => eventApi);

beforeEach(() => {
  vi.clearAllMocks();
  api.novelSourceAutoScanActivate.mockImplementation(async (projectId: string) => ({
    active: true, projectId, rootCount: 1,
  }));
  api.novelSourceAutoScanDeactivate.mockResolvedValue(true);
});

it("进入未归档项目时自动激活，离开、归档或切换项目时停用旧项目", async () => {
  const hook = renderHook(
    ({ projectId, archived, workspaceRootPath }) => useNovelSourceAutoScan({ projectId, archived, workspaceRootPath }),
    { initialProps: { projectId: "p1", archived: false, workspaceRootPath: "D:\\book" as string | null } },
  );
  await waitFor(() =>
    expect(api.novelSourceAutoScanActivate).toHaveBeenCalledExactlyOnceWith("p1", "D:\\book"));

  hook.rerender({ projectId: "p1", archived: true, workspaceRootPath: "D:\\book" });
  await waitFor(() => expect(api.novelSourceAutoScanDeactivate).toHaveBeenCalledWith("p1"));

  api.novelSourceAutoScanDeactivate.mockClear();
  hook.rerender({ projectId: "p1", archived: false, workspaceRootPath: "D:\\book" });
  await waitFor(() =>
    expect(api.novelSourceAutoScanActivate).toHaveBeenLastCalledWith("p1", "D:\\book"));

  hook.rerender({ projectId: "p2", archived: false, workspaceRootPath: "D:\\book2" });
  await waitFor(() => expect(api.novelSourceAutoScanDeactivate).toHaveBeenCalledWith("p1"));
  await waitFor(() =>
    expect(api.novelSourceAutoScanActivate).toHaveBeenLastCalledWith("p2", "D:\\book2"));

  api.novelSourceAutoScanDeactivate.mockClear();
  hook.unmount();
  await waitFor(() => expect(api.novelSourceAutoScanDeactivate).toHaveBeenCalledWith("p2"));
});

it("归档项目不激活自动扫描", async () => {
  const hook = renderHook(() => useNovelSourceAutoScan({ projectId: "p1", archived: true, workspaceRootPath: "D:\\book" }));
  await act(async () => { await Promise.resolve(); });
  expect(api.novelSourceAutoScanActivate).not.toHaveBeenCalled();
  hook.unmount();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
  expect(api.novelSourceAutoScanDeactivate).not.toHaveBeenCalled();
});

it("记录全局自动扫描事件，供稍后打开的弹窗保持安静", async () => {
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
  let handler: ((event: { payload: Record<string, string> }) => void) | null = null;
  eventApi.listen.mockImplementation(async (_name: string, next: (event: { payload: Record<string, string> }) => void) => {
    handler = next;
    return vi.fn();
  });
  const hook = renderHook(() => useNovelSourceAutoScan({ projectId: "p1", archived: false, workspaceRootPath: null }));
  await waitFor(() => expect(handler).not.toBeNull());
  act(() => handler!({
    payload: { projectId: "p1", rootId: "r1", scanId: "global-auto-1", trigger: "auto", phase: "started" },
  }));
  expect(isNovelSourceAutoScan("global-auto-1")).toBe(true);
  hook.unmount();
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});