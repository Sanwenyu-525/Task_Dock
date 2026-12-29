/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ get: vi.fn(), listen: vi.fn() }));
vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return { ...actual, getSettings: state.get, onSettingsChanged: state.listen };
});

import { useShellTheme } from "./useShellTheme";

beforeEach(() => {
  state.get.mockReset();
  state.listen.mockReset();
  state.get.mockResolvedValue({ theme: "light", visual_preset: "frosted" });
  state.listen.mockResolvedValue(() => {});
  document.documentElement.dataset.theme = "light";
  document.documentElement.dataset.preset = "frosted";
});

afterEach(cleanup);

describe("壳层主题同步", () => {
  it("快速切主题时最新设置回读胜出，旧初始亮色/预设不能覆盖已显示的暗色", async () => {
    let resolveOld!: (value: { theme: string; visual_preset: string }) => void;
    let receive!: (payload: { keys: string[] }) => void;
    state.get.mockImplementationOnce(() => new Promise(resolve => { resolveOld = resolve; }));
    state.listen.mockImplementation(async handler => { receive = handler; return () => {}; });
    renderHook(useShellTheme);
    await waitFor(() => expect(state.get).toHaveBeenCalledTimes(1));

    state.get.mockResolvedValueOnce({ theme: "dark", visual_preset: "dream-gradient" });
    await act(async () => { receive({ keys: ["theme", "visual_preset"] }); });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.preset).toBe("dream-gradient");

    await act(async () => { resolveOld({ theme: "light", visual_preset: "frosted" }); });
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(document.documentElement.dataset.preset).toBe("dream-gradient");
  });

  it("注册设置广播后才发出初始回读，避免启动时丢弃切主题事件", async () => {
    let finishRegistration!: (unlisten: () => void) => void;
    state.listen.mockImplementationOnce(() => new Promise(resolve => { finishRegistration = resolve; }));
    renderHook(useShellTheme);
    expect(state.listen).toHaveBeenCalledTimes(1);
    expect(state.get).not.toHaveBeenCalled();
    await act(async () => { finishRegistration(() => {}); });
    expect(state.get).toHaveBeenCalledTimes(1);
  });

  it("监听失败仍回读一次当前主题，使用权威值而非默认HTML", async () => {
    state.listen.mockRejectedValueOnce(new Error("listener unavailable"));
    state.get.mockResolvedValueOnce({ theme: "dark", visual_preset: "dream-gradient" });
    renderHook(useShellTheme);
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(document.documentElement.dataset.preset).toBe("dream-gradient");
    expect(state.get).toHaveBeenCalledTimes(1);
  });

  it("组件卸载时释放迟到监听，不触发无主回读", async () => {
    let finishRegistration!: (unlisten: () => void) => void;
    const unlisten = vi.fn();
    state.listen.mockImplementationOnce(() => new Promise(resolve => { finishRegistration = resolve; }));
    const hook = renderHook(useShellTheme);
    hook.unmount();
    await act(async () => { finishRegistration(unlisten); });
    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(state.get).not.toHaveBeenCalled();
  });
});
