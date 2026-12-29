/* @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

import { useReaderReadAloud } from "../useReaderReadAloud";

const engine = vi.hoisted(() => ({
  capabilities: vi.fn(),
  speak: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("../readAloudEngine", () => ({
  readAloudEnginePresent: true,
  getReadAloudCapabilities: engine.capabilities,
  speakParagraph: engine.speak,
  stopReadAloud: engine.stop,
}));

const mounted: Array<{ root: ReturnType<typeof createRoot>; host: HTMLDivElement }> = [];
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  while (mounted.length > 0) {
    const entry = mounted.pop()!;
    act(() => entry.root.unmount());
    entry.host.remove();
  }
  vi.clearAllMocks();
});

function mountHook(paragraphs: string[]) {
  const controllerRef: { current: ReturnType<typeof useReaderReadAloud> | null } = {
    current: null,
  };

  function Harness() {
    controllerRef.current = useReaderReadAloud({ paragraphs });
    return null;
  }

  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(React.createElement(Harness)));
  mounted.push({ root, host });

  if (!controllerRef.current) throw new Error("朗读 Hook 未初始化");
  return controllerRef;
}

describe("useReaderReadAloud", () => {
  it("系统正常读完末段后进入 finished，不自动切章", async () => {
    engine.capabilities.mockResolvedValue({ available: true, reason: null });
    let resolveSpeak: () => void = () => undefined;
    engine.speak.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveSpeak = resolve;
        }),
    );

    const controllerRef = mountHook(["唯一一段正文"]);
    let started = false;
    await act(async () => {
      started = await controllerRef.current!.start(0);
    });

    expect(started).toBe(true);
    expect(controllerRef.current!.status).toBe("playing");
    expect(controllerRef.current!.index).toBe(0);
    expect(engine.speak).toHaveBeenCalledWith("唯一一段正文", 1);

    await act(async () => {
      resolveSpeak();
      await Promise.resolve();
    });

    expect(controllerRef.current!.status).toBe("finished");
    expect(controllerRef.current!.index).toBe(0);
  });

  it("主动退出产生的 cancel 拒绝不会被当作朗读故障", async () => {
    engine.capabilities.mockResolvedValue({ available: true, reason: null });
    let rejectSpeak: (error: Error) => void = () => undefined;
    engine.speak.mockImplementation(
      () =>
        new Promise<void>((_, reject) => {
          rejectSpeak = reject;
        }),
    );

    const controllerRef = mountHook(["第一段"]);
    await act(async () => {
      await controllerRef.current!.start(0);
    });

    act(() => {
      controllerRef.current!.exit();
    });

    expect(controllerRef.current!.status).toBe("idle");
    // 启动新段时会先停止旧引擎，退出时再停止一次。
    expect(engine.stop).toHaveBeenCalledTimes(2);

    await act(async () => {
      rejectSpeak(new Error("已停止朗读 (cancel)"));
      await Promise.resolve();
    });

    expect(controllerRef.current!.status).toBe("idle");
  });

  it("播放中 toggle 暂停，再次 toggle 从当前段恢复播放", async () => {
    engine.capabilities.mockResolvedValue({ available: true, reason: null });
    // speak 一直不 resolve，模拟朗读进行中，避免自动推进到下一段。
    engine.speak.mockImplementation(() => new Promise<void>(() => undefined));

    const controllerRef = mountHook(["第一段", "第二段"]);
    await act(async () => {
      await controllerRef.current!.start(0);
    });

    expect(controllerRef.current!.status).toBe("playing");
    expect(controllerRef.current!.index).toBe(0);
    const stopAfterStart = engine.stop.mock.calls.length;

    act(() => {
      controllerRef.current!.toggle();
    });

    expect(controllerRef.current!.status).toBe("paused");
    expect(controllerRef.current!.index).toBe(0);
    expect(engine.stop).toHaveBeenCalledTimes(stopAfterStart + 1);

    act(() => {
      controllerRef.current!.toggle();
    });

    expect(controllerRef.current!.status).toBe("playing");
    expect(controllerRef.current!.index).toBe(0);
    // 恢复时重新朗读当前段，而不是跳到下一段。
    expect(engine.speak).toHaveBeenCalledTimes(2);
  });

  it("引擎或中文不可用时只显示说明，不启动朗读、不伪造进度", async () => {
    engine.capabilities.mockResolvedValue({
      available: false,
      reason: "系统 TTS 不支持中文语言",
    });

    const controllerRef = mountHook(["第一段"]);
    let started = true;
    await act(async () => {
      started = await controllerRef.current!.start(0);
    });

    expect(started).toBe(false);
    expect(controllerRef.current!.active).toBe(false);
    expect(controllerRef.current!.status).toBe("idle");
    expect(controllerRef.current!.engineDialogVisible).toBe(true);
    expect(controllerRef.current!.engineReason).toBe("系统 TTS 不支持中文语言");
    expect(engine.speak).not.toHaveBeenCalled();

    act(() => controllerRef.current!.dismissEngineDialog());
    expect(controllerRef.current!.engineDialogVisible).toBe(false);
  });
});
