// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startAgentOperationSync } from "./agentOperationSync";

const { onAgentOperationsDirty, onAgentOperationChanged } = vi.hoisted(() => ({
  onAgentOperationsDirty: vi.fn(), onAgentOperationChanged: vi.fn(),
}));
vi.mock("./bridge", () => ({ onAgentOperationChanged, onAgentOperationsDirty }));

const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
let wake: () => void;
let stop: () => void;
const offDirty = vi.fn();
const offOperation = vi.fn();
function visibility(value: DocumentVisibilityState) {
  Object.defineProperty(document, "visibilityState", { configurable: true, value });
  document.dispatchEvent(new Event("visibilitychange"));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  visibility("visible");
  onAgentOperationsDirty.mockImplementation((callback: () => void) => {
    wake = callback;
    return Promise.resolve(offDirty);
  });
  onAgentOperationChanged.mockResolvedValue(offOperation);
});
afterEach(() => {
  stop();
  if (originalVisibility) Object.defineProperty(document, "visibilityState", originalVisibility);
  else Reflect.deleteProperty(document, "visibilityState");
  vi.useRealTimers();
});

describe("CLI 变更唤醒", () => {
  it("异步监听尚未完成注册时释放，旧回调不得写入新状态", async () => {
    let finish!: (off: () => void) => void;
    onAgentOperationChanged.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const ingest = vi.fn();
    const subscribed = vi.fn();
    stop = startAgentOperationSync(vi.fn(), ingest, subscribed);
    const receive = onAgentOperationChanged.mock.calls[0][0];
    receive({ id: "live" });
    stop();
    receive({ id: "late" });
    finish(offOperation);
    await vi.advanceTimersByTimeAsync(0);
    expect(ingest.mock.calls).toEqual([[{ id: "live" }]]);
    expect(subscribed).not.toHaveBeenCalled();
    expect(offOperation).toHaveBeenCalledOnce();
  });

  it("刚同步完即响应通知，同一批只读一次，空闲时仍定时补漏", async () => {
    const sync = vi.fn(async () => {});
    stop = startAgentOperationSync(sync, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(10);
    expect(sync).toHaveBeenCalledTimes(1);
    expect(onAgentOperationsDirty).toHaveBeenCalledTimes(1);
    wake();
    wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(sync).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(3999);
    expect(sync).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sync).toHaveBeenCalledTimes(3);
  });

  it("查询中收到后续提交，结束后立即串行补读", async () => {
    let finish!: () => void;
    const sync = vi.fn(async () => {}).mockImplementationOnce(() =>
      new Promise<void>((resolve) => { finish = resolve; }));
    stop = startAgentOperationSync(sync, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    wake();
    wake();
    await vi.advanceTimersByTimeAsync(50);
    expect(sync).toHaveBeenCalledTimes(1);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(sync).toHaveBeenCalledTimes(2);
  });

  it("隐藏时暂停，恢复可见后立即同步，销毁后停止监听和定时器", async () => {
    const sync = vi.fn(async () => {});
    stop = startAgentOperationSync(sync, vi.fn(), vi.fn());
    await vi.advanceTimersByTimeAsync(0);
    visibility("hidden");
    wake();
    await vi.advanceTimersByTimeAsync(8000);
    expect(sync).toHaveBeenCalledTimes(1);
    visibility("visible");
    await vi.advanceTimersByTimeAsync(0);
    expect(sync).toHaveBeenCalledTimes(2);
    stop();
    wake();
    await vi.advanceTimersByTimeAsync(8000);
    expect(sync).toHaveBeenCalledTimes(2);
    expect(offDirty).toHaveBeenCalledTimes(1);
    expect(offOperation).toHaveBeenCalledTimes(1);
  });
});
