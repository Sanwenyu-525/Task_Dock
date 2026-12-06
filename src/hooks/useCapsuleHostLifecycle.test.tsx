// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useEdgeSnapStore } from "../store/useEdgeSnapStore";
import { StrictMode } from "react";

const runtime = vi.hoisted(() => ({
  show: vi.fn(async () => {}), hide: vi.fn(async () => {}), unminimize: vi.fn(async () => {}),
  reportFailure: vi.fn(async () => {}),
  ready: vi.fn(async () => true),
  openHome: vi.fn(async () => ({ status: "succeeded" })),
  take: vi.fn(async () => false), stop: vi.fn(), toast: vi.fn(),
  handler: null as null | (() => void),
  settings: null as null | { snap_enabled: boolean },
  changed: new Set<() => void>(),
}));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => runtime }));
vi.mock("../lib/workbenchNav", () => ({ openWorkbenchHome: runtime.openHome }));
vi.mock("../lib/bridge", () => ({
  notifyUiReady: runtime.ready,
  takeCapsuleShowRequest: runtime.take,
  reportCapsuleShowFailure: runtime.reportFailure,
  onCapsuleShow: async (handler: () => void) => { runtime.handler = handler; return runtime.stop; },
}));
vi.mock("../store/useSettingsStore", () => ({ useSettingsStore: {
  getState: () => ({ settings: runtime.settings, load: async () => {} }),
  subscribe: (cb: () => void) => { runtime.changed.add(cb); return () => runtime.changed.delete(cb); },
} }));
vi.mock("../store/useUiStore", () => ({ useUiStore: { getState: () => ({ showToast: runtime.toast }) } }));
import { useCapsuleHostLifecycle } from "./useCapsuleHostLifecycle";

beforeEach(() => {
  vi.clearAllMocks(); runtime.take.mockResolvedValue(false);
  runtime.settings = null; runtime.handler = null; runtime.changed.clear();
  useEdgeSnapStore.getState().reset();
});
afterEach(cleanup);

it("冷启动的显示请求等设置和吸附引擎就绪后领取，无历史停靠也能唤出胶囊", async () => {
  runtime.take.mockResolvedValueOnce(true);
  renderHook(() => useCapsuleHostLifecycle());
  await waitFor(() => expect(runtime.handler).toBeTypeOf("function"));
  expect(runtime.take).not.toHaveBeenCalled();
  const redock = vi.fn(async () => {
    useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right" }); return true;
  });
  act(() => {
    runtime.settings = { snap_enabled: true };
    useEdgeSnapStore.setState({ redock });
  });
  await waitFor(() => expect(runtime.show).toHaveBeenCalledTimes(1));
  expect(redock).toHaveBeenCalledWith("capsule");
  expect(runtime.ready).toHaveBeenCalledTimes(1);
  expect(runtime.ready.mock.invocationCallOrder[0]).toBeLessThan(runtime.show.mock.invocationCallOrder[0]);
  expect(runtime.unminimize).not.toHaveBeenCalled();
  expect(runtime.openHome).not.toHaveBeenCalled();
});

it("拖离胶囊隐藏后台主窗并召回工作台，不留下自由小面板", async () => {
  runtime.settings = { snap_enabled: true };
  useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right" });
  renderHook(() => useCapsuleHostLifecycle());
  act(() => useEdgeSnapStore.setState({ phase: "free", dockedEdge: null }));
  await waitFor(() => expect(runtime.openHome).toHaveBeenCalledTimes(1));
  expect(runtime.hide).toHaveBeenCalled();
});

it("旧完整停靠态只恢复胶囊，并在卸载时释放显示请求监听", async () => {
  const formSwitch = vi.fn(async () => true);
  useEdgeSnapStore.setState({ phase: "docked-full", dockedEdge: "right", formSwitch });
  const view = renderHook(() => useCapsuleHostLifecycle());
  await waitFor(() => expect(formSwitch).toHaveBeenCalledWith("capsule"));
  view.unmount();
  expect(runtime.stop).toHaveBeenCalledTimes(1);
});

it("几何事务未提交或失败时都不显示空的主窗，失败交给工作台反馈", async () => {
  runtime.settings = { snap_enabled: true };
  runtime.take.mockResolvedValueOnce(true);
  let finish!: (value: boolean) => void;
  useEdgeSnapStore.setState({ redock: vi.fn(() => new Promise<boolean>((resolve) => { finish = resolve; })) });
  renderHook(() => useCapsuleHostLifecycle());
  await waitFor(() => expect(finish).toBeTypeOf("function"));
  expect(runtime.show).not.toHaveBeenCalled();
  await act(async () => finish(false));
  await waitFor(() => expect(runtime.reportFailure).toHaveBeenCalled());
  expect(runtime.show).not.toHaveBeenCalled();
  expect(runtime.unminimize).not.toHaveBeenCalled();
});

it("初始自由态和显示后的设置同步都不排入隐藏命令", async () => {
  runtime.settings = { snap_enabled: true };
  const redock = vi.fn(async () => {
    useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right" }); return true;
  });
  useEdgeSnapStore.setState({ redock });
  renderHook(() => useCapsuleHostLifecycle());
  await waitFor(() => expect(runtime.handler).toBeTypeOf("function"));
  expect(runtime.hide).not.toHaveBeenCalled();
  runtime.take.mockResolvedValueOnce(true);
  await act(async () => { runtime.handler!(); });
  await waitFor(() => expect(runtime.show).toHaveBeenCalledTimes(1));
  act(() => { for (const listener of runtime.changed) listener(); });
  expect(runtime.hide).not.toHaveBeenCalled();
});

it("重新显示先等拖离隐藏收尾，rail 相位变化也不会取消揭示", async () => {
  runtime.settings = { snap_enabled: true };
  const redock = vi.fn(async () => {
    useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right" }); return true;
  });
  useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right", redock });
  renderHook(() => useCapsuleHostLifecycle());
  await waitFor(() => expect(runtime.handler).toBeTypeOf("function"));
  let finishHide!: () => void;
  runtime.hide.mockImplementationOnce(() => new Promise<void>((resolve) => { finishHide = resolve; }));
  act(() => useEdgeSnapStore.setState({ phase: "free", dockedEdge: null }));
  await waitFor(() => expect(finishHide).toBeTypeOf("function"));
  runtime.take.mockResolvedValueOnce(true);
  await act(async () => { runtime.handler!(); });
  await waitFor(() => expect(redock).toHaveBeenCalled());
  expect(runtime.show).not.toHaveBeenCalled();
  act(() => useEdgeSnapStore.setState({ phase: "docked-hidden" }));
  await act(async () => finishHide());
  await waitFor(() => expect(runtime.show).toHaveBeenCalledTimes(1));
});

it("StrictMode 的首轮清理不领取冷启动请求，只有有效监听者揭示胶囊", async () => {
  runtime.settings = { snap_enabled: true };
  runtime.take.mockResolvedValueOnce(true);
  useEdgeSnapStore.setState({ redock: vi.fn(async () => {
    useEdgeSnapStore.setState({ phase: "docked-visible", dockedEdge: "right" }); return true;
  }) });
  renderHook(() => useCapsuleHostLifecycle(), { wrapper: StrictMode });
  await waitFor(() => expect(runtime.show).toHaveBeenCalledTimes(1));
  expect(runtime.take).toHaveBeenCalledTimes(1);
});
