/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/bridge/desktopShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopShell")>();
  return { ...actual, desktopShellAppearanceGet: vi.fn(), onDesktopShellAppearance: vi.fn() };
});

import { desktopShellAppearanceGet, onDesktopShellAppearance } from "../lib/bridge/desktopShell";
import { DEFAULT_APPEARANCE, type ShellAppearance } from "./shellAppearanceModel";
import { __resetShellAppearanceForTests, getCurrentAppearance, initShellAppearance } from "./useShellAppearance";

const getMock = vi.mocked(desktopShellAppearanceGet);
const listenMock = vi.mocked(onDesktopShellAppearance);
const appearance = (patch: Partial<ShellAppearance> = {}): ShellAppearance => ({ ...DEFAULT_APPEARANCE, ...patch });

beforeEach(() => {
  __resetShellAppearanceForTests();
  getMock.mockReset();
  listenMock.mockReset();
  getMock.mockResolvedValue(appearance());
  listenMock.mockResolvedValue(() => {});
});

afterEach(() => __resetShellAppearanceForTests());

describe("壳层外观启动同步", () => {
  it("先接收外观变更广播，再读取初始快照，迟到快照不能覆盖最新壳层CSS变量", async () => {
    let receive!: (value: ShellAppearance) => void;
    let resolveRead!: (value: ShellAppearance) => void;
    listenMock.mockImplementation(async handler => { receive = handler; return () => {}; });
    getMock.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));

    const initial = initShellAppearance();
    await Promise.resolve();
    await Promise.resolve();

    // 真实启动顺序：初始读还在等待，监听必须已经建立，才能捕获设置页广播。
    expect(listenMock).toHaveBeenCalledTimes(1);
    expect(getMock).toHaveBeenCalledTimes(1);
    const latest = appearance({ clarity: 42, blur: 21, dock_position: "right" });
    receive(latest);
    resolveRead(appearance({ clarity: 80, blur: 55, dock_position: "left" }));
    await initial;

    expect(getCurrentAppearance()).toEqual(latest);
    expect(document.documentElement.dataset.dockPosition).toBe("right");
    expect(document.documentElement.style.getPropertyValue("--ds-glass-clarity")).toBe("42");
    expect(document.documentElement.style.getPropertyValue("--ds-glass-blur")).toBe("21px");
  });

  it("初始读取失败时也不会把已接收的新外观重置为默认", async () => {
    let receive!: (value: ShellAppearance) => void;
    let rejectRead!: (reason: Error) => void;
    listenMock.mockImplementation(async handler => { receive = handler; return () => {}; });
    getMock.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
    const initial = initShellAppearance();
    await Promise.resolve();
    await Promise.resolve();
    expect(listenMock).toHaveBeenCalledTimes(1);
    const latest = appearance({ radius: 25, wave_enabled: false });
    receive(latest);
    rejectRead(new Error("initial snapshot unavailable"));
    await initial;
    expect(getCurrentAppearance()).toEqual(latest);
    expect(document.documentElement.style.getPropertyValue("--ds-glass-radius")).toBe("25px");
    expect(document.documentElement.style.getPropertyValue("--ds-wave-enabled")).toBe("0");
  });

  it("事件订阅不可用时仍能读取外观快照，不让壳层永远停在默认值", async () => {
    listenMock.mockRejectedValueOnce(new Error("listener unavailable"));
    getMock.mockResolvedValueOnce(appearance({ clarity: 55, dock_position: "left" }));
    await initShellAppearance();
    expect(getCurrentAppearance().clarity).toBe(55);
    expect(document.documentElement.dataset.dockPosition).toBe("left");
  });

  it("模块重置时释放迟到的订阅，不继续启动旧代际的回读", async () => {
    let finishRegistration!: (unlisten: () => void) => void;
    const unlisten = vi.fn();
    listenMock.mockImplementationOnce(() => new Promise(resolve => { finishRegistration = resolve; }));
    const initial = initShellAppearance();
    __resetShellAppearanceForTests();
    finishRegistration(unlisten);
    await initial;
    expect(unlisten).toHaveBeenCalledTimes(1);
    expect(getMock).not.toHaveBeenCalled();
  });
});
