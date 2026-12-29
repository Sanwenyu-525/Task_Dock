/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useNovelSourceScan } from "./useNovelSourceScan";
import type { NovelSourceScanRun } from "../../../lib/contracts/models/novel-sources";

const api = vi.hoisted(() => ({
  novelSourceScanCancel: vi.fn(), novelSourceScanList: vi.fn(),
  novelSourceScanStart: vi.fn(), novelSourceScanStatus: vi.fn(),
}));
const eventApi = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("../../../lib/novelSources", () => api);
vi.mock("@tauri-apps/api/event", () => eventApi);

const rootId = "root-a";
const running = { id: "auto-1", projectId: "p", rootId, status: "running" } as NovelSourceScanRun;
const settled = { ...running, status: "succeeded", filesNew: 2 } as NovelSourceScanRun;
let handlers: Array<(event: { payload: Record<string, string> }) => void> = [];
let unlisten: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.clearAllMocks();
  handlers = [];
  unlisten = vi.fn();
  Object.defineProperty(window, "__TAURI_INTERNALS__", { configurable: true, value: {} });
  eventApi.listen.mockImplementation(async (_name: string, handler: (event: { payload: Record<string, string> }) => void) => {
    handlers.push(handler);
    return unlisten;
  });
  api.novelSourceScanList.mockResolvedValue({ items: [] });
});
afterEach(() => {
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

function props(overrides: Record<string, unknown> = {}) {
  return {
    projectId: "p", rootId, open: true, archived: false,
    onError: vi.fn(), onStarted: vi.fn(), onSettled: vi.fn(), onAutoSettled: vi.fn(),
    ...overrides,
  };
}

it("自动扫描事件只走安静回调，不触发手动扫描提示", async () => {
  const initial = props();
  const hook = renderHook(() => useNovelSourceScan(initial));
  await waitFor(() => expect(handlers).toHaveLength(1));

  api.novelSourceScanList.mockResolvedValue({ items: [running] });
  await act(async () => {
    handlers[0]!({ payload: { projectId: "p", rootId, scanId: "auto-1", trigger: "auto", phase: "started" } });
  });
  await waitFor(() => expect(hook.result.current.scanning).toBe(true));

  api.novelSourceScanStatus.mockResolvedValue(settled);
  await act(async () => {
    handlers[0]!({ payload: { projectId: "p", rootId, scanId: "auto-1", trigger: "auto", phase: "settled" } });
  });
  await waitFor(() => expect(initial.onAutoSettled).toHaveBeenCalledExactlyOnceWith(settled));
  expect(initial.onSettled).not.toHaveBeenCalled();
  expect(hook.result.current.scan?.status).toBe("succeeded");

  await act(async () => {
    handlers[0]!({ payload: { projectId: "p", rootId, scanId: "auto-1", trigger: "auto", phase: "settled" } });
  });
  await act(async () => { await Promise.resolve(); });
  expect(initial.onAutoSettled).toHaveBeenCalledTimes(1);
  hook.unmount();
});

it("手动扫描完成事件保持原有提示回调", async () => {
  const manual = { ...running, id: "manual-1", status: "succeeded" } as NovelSourceScanRun;
  const initial = props();
  const hook = renderHook(() => useNovelSourceScan(initial));
  await waitFor(() => expect(handlers).toHaveLength(1));

  api.novelSourceScanStatus.mockResolvedValue(manual);
  await act(async () => {
    handlers[0]!({ payload: { projectId: "p", rootId, scanId: "manual-1", trigger: "manual", phase: "settled" } });
  });
  await waitFor(() => expect(initial.onSettled).toHaveBeenCalledExactlyOnceWith(manual));
  expect(initial.onAutoSettled).not.toHaveBeenCalled();
  hook.unmount();
});