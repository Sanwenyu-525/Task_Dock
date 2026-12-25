import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TransferContext } from "../../lib/crossTab/types";

const mocks = vi.hoisted(() => ({
  label: vi.fn(), context: vi.fn(), set: vi.fn(), batch: vi.fn(), off: vi.fn(),
  handlers: new Map<string, (payload: unknown) => void>(),
}));
vi.mock("../../store/useTransferStore", () => ({ useTransferStore: { getState: () => ({ setContext: mocks.set, handleBatchEvent: mocks.batch }) } }));
vi.mock("../../lib/crossTab/contextResolver", () => ({ currentWindowLabel: mocks.label }));
vi.mock("../../lib/crossTab/transferClient", () => ({ getContext: mocks.context }));
vi.mock("../../lib/crossTab/modules/tasks", () => ({ installTaskActions: vi.fn(), uninstallTaskActions: vi.fn() }));
vi.mock("../../lib/crossTab/modules/tray", () => ({ installTrayActions: vi.fn(), uninstallTrayActions: vi.fn() }));
vi.mock("../../lib/crossTab/eventBus", () => ({
  TRANSFER_EVENTS: { contextChanged: "context", batchChanged: "batch" },
  subscribe: (event: string, handler: (payload: unknown) => void) => { mocks.handlers.set(event, handler); return mocks.off; },
}));

function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>((r) => { resolve = r; }); return { promise, resolve }; }
const context = (projectId: string, window = "workspace") => ({ projectId, window } as TransferContext);
async function settle() { await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); }
beforeEach(() => { vi.resetModules(); vi.clearAllMocks(); mocks.handlers.clear(); mocks.label.mockResolvedValue("workspace"); mocks.context.mockResolvedValue(context("initial")); });

describe("跨窗口初始化生命周期", () => {
  it("旧初始响应不能覆盖已经收到的新事件", async () => {
    const pending = deferred<TransferContext>(); mocks.context.mockReturnValue(pending.promise);
    const app = await import("./initialize"); app.initializeCrossTabModules(); await settle();
    mocks.handlers.get("context")!(context("new")); await settle();
    pending.resolve(context("old")); await settle();
    expect(mocks.set.mock.calls).toEqual([[context("new")]]);
    app.disposeCrossTabModules();
  });
  it("释放后迟到的初始请求不得写入状态", async () => {
    const pending = deferred<TransferContext>(); mocks.context.mockReturnValue(pending.promise);
    const app = await import("./initialize"); app.initializeCrossTabModules(); app.disposeCrossTabModules();
    pending.resolve(context("old")); await settle();
    expect(mocks.set).not.toHaveBeenCalled(); expect(mocks.off).toHaveBeenCalledTimes(2);
  });
  it("窗口标识尚未解析时也不能接收其他窗口上下文", async () => {
    const label = deferred<string>(); mocks.label.mockReturnValue(label.promise);
    const app = await import("./initialize"); app.initializeCrossTabModules();
    mocks.handlers.get("context")!(context("foreign", "main"));
    label.resolve("workspace"); await settle();
    expect(mocks.set.mock.calls.some(([value]) => value.projectId === "foreign")).toBe(false);
    app.disposeCrossTabModules();
  });
  it("卸载后重建时，旧请求不能污染新一代上下文", async () => {
    const old = deferred<TransferContext>();
    mocks.context.mockReturnValueOnce(old.promise).mockResolvedValueOnce(context("new"));
    const app = await import("./initialize");
    app.initializeCrossTabModules(); app.disposeCrossTabModules();
    app.initializeCrossTabModules(); await settle();
    old.resolve(context("old")); await settle();
    expect(mocks.set.mock.calls).toEqual([[context("new")]]);
    expect(app.crossTabModulesReady()).toBe(true);
    app.disposeCrossTabModules();
  });
  it("其他窗口事件不会让本窗口初始上下文失效", async () => {
    const pending = deferred<TransferContext>(); mocks.context.mockReturnValue(pending.promise);
    const app = await import("./initialize"); app.initializeCrossTabModules(); await settle();
    mocks.handlers.get("context")!(context("foreign", "main")); await settle();
    pending.resolve(context("own")); await settle();
    expect(mocks.set.mock.calls).toEqual([[context("own")]]);
    app.disposeCrossTabModules();
  });
  it("窗口标识就绪前收到的本窗口事件优先于初始快照", async () => {
    const label = deferred<string>(); mocks.label.mockReturnValue(label.promise);
    const app = await import("./initialize"); app.initializeCrossTabModules();
    mocks.handlers.get("context")!(context("latest"));
    label.resolve("workspace"); await settle();
    expect(mocks.set.mock.calls).toEqual([[context("latest")]]);
    app.disposeCrossTabModules();
  });
});
