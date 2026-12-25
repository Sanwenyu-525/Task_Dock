import { afterEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  invoke.mockReset();
});

describe("关闭诊断通道", () => {
  it("按调用顺序同步投递，失败停用且不进入业务诊断队列", async () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const { traceWorkbenchClose } = await import("./closeTrace");
    const { clientDiagnosticsStats } = await import("./diagnostics");
    invoke.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("closed"));
    traceWorkbenchClose("FLUSH_COMPLETED", { durationMs: 12 });
    traceWorkbenchClose("ALLOWED");
    expect(invoke.mock.calls).toEqual([
      ["workbench_close_trace", { payload: { stage: "FLUSH_COMPLETED", durationMs: 12 } }],
      ["workbench_close_trace", { payload: { stage: "ALLOWED" } }],
    ]);
    await Promise.resolve();
    traceWorkbenchClose("ALLOWED");
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(clientDiagnosticsStats().queued).toBe(0);
  });

  it("非 Tauri 环境不发送", async () => {
    vi.stubGlobal("window", {});
    const { traceWorkbenchClose } = await import("./closeTrace");
    traceWorkbenchClose("ALLOWED");
    expect(invoke).not.toHaveBeenCalled();
  });
});
