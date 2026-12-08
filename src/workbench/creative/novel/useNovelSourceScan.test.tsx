/** @vitest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useNovelSourceScan } from "./useNovelSourceScan";
import type { NovelSourceScanRun } from "../../../lib/bridge";

const api = vi.hoisted(() => ({
  novelSourceScanCancel: vi.fn(), novelSourceScanList: vi.fn(),
  novelSourceScanStart: vi.fn(), novelSourceScanStatus: vi.fn(),
}));
vi.mock("../../../lib/novelSources", () => api);

const rootId = "root-a";
const running = { id: "scan-a", projectId: "p", rootId, status: "running" } as NovelSourceScanRun;
const props = { projectId: "p", rootId, open: true, archived: false, onError: vi.fn(), onStarted: vi.fn(), onSettled: vi.fn() };
beforeEach(() => {
  vi.clearAllMocks();
  api.novelSourceScanList.mockResolvedValue({ items: [] });
});

it("扫描启动期间关闭后可以重开并取消同一任务", async () => {
  let accepted!: (value: { scan: NovelSourceScanRun }) => void;
  api.novelSourceScanStart.mockImplementationOnce(() => new Promise((resolve) => { accepted = resolve; }));
  const cancelled = { ...running, status: "cancelled" };
  api.novelSourceScanCancel.mockResolvedValueOnce(cancelled);
  const hook = renderHook(useNovelSourceScan, { initialProps: props });

  let starting!: Promise<void>;
  act(() => { starting = hook.result.current.startScan(); });
  expect(api.novelSourceScanStart).toHaveBeenCalledExactlyOnceWith("p", rootId, "incremental");
  expect(hook.result.current.scanBusy).toBe(true);
  hook.rerender({ ...props, open: false });
  await act(async () => { accepted({ scan: running }); await starting; });
  expect(hook.result.current.scanBusy).toBe(false);
  api.novelSourceScanList.mockResolvedValueOnce({ items: [running] });
  hook.rerender(props);
  await waitFor(() => expect(hook.result.current.scanning).toBe(true));

  await act(() => hook.result.current.cancelScan());
  expect(api.novelSourceScanCancel).toHaveBeenCalledWith("p", "scan-a");
  expect(hook.result.current.scanning).toBe(false);
  expect(props.onSettled).toHaveBeenCalledExactlyOnceWith(cancelled);
});

it("重新核验请求按文件内容重新读取当前目录", async () => {
  const verified = { ...running, status: "succeeded" };
  api.novelSourceScanStart.mockResolvedValueOnce({ scan: verified });
  const hook = renderHook(useNovelSourceScan, { initialProps: props });
  await act(() => hook.result.current.startScan("verify"));
  expect(api.novelSourceScanStart).toHaveBeenCalledExactlyOnceWith("p", rootId, "verify");
  expect(props.onSettled).toHaveBeenCalledExactlyOnceWith(verified);
});

it("重读可发现 CLI 扫描，切换来源时不会显示上一根的迟到结果", async () => {
  const hook = renderHook(useNovelSourceScan, { initialProps: props });
  api.novelSourceScanList.mockResolvedValueOnce({ items: [running] });
  await act(() => hook.result.current.refreshScan());
  expect(hook.result.current.scan?.id).toBe("scan-a");

  let older!: (value: { items: NovelSourceScanRun[] }) => void;
  api.novelSourceScanList.mockImplementationOnce(() => new Promise((resolve) => { older = resolve; }));
  let refreshing!: Promise<void>;
  act(() => { refreshing = hook.result.current.refreshScan(); });
  hook.rerender({ ...props, rootId: "root-b" });
  await act(async () => { older({ items: [running] }); await refreshing; });
  expect(hook.result.current.scan).toBeNull();
});
