/**
 * @vitest-environment jsdom
 */
//! 外观设置区块：回读后端参数、滑杆防抖保存、波浪开关联动禁用、恢复默认与失败回滚。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

vi.mock("../../lib/bridge/desktopShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge/desktopShell")>();
  return {
    ...actual,
    desktopShellAppearanceGet: vi.fn(),
    desktopShellSetAppearance: vi.fn(),
    onDesktopShellAppearance: vi.fn(),
  };
});
vi.mock("../../lib/errorReport", () => ({ reportError: vi.fn() }));

import DesktopShellAppearanceSection from "./DesktopShellAppearanceSection";
import {
  desktopShellAppearanceGet,
  desktopShellSetAppearance,
  onDesktopShellAppearance,
} from "../../lib/bridge/desktopShell";
import { DEFAULT_APPEARANCE, type ShellAppearance } from "../../desktop-shell/shellAppearanceModel";

const getMock = vi.mocked(desktopShellAppearanceGet);
const setMock = vi.mocked(desktopShellSetAppearance);
const onEventMock = vi.mocked(onDesktopShellAppearance);

function makeAppearance(overrides: Partial<ShellAppearance> = {}): ShellAppearance {
  return { ...DEFAULT_APPEARANCE, ...overrides };
}

function valueOf(name: string): string | null {
  return screen.getByRole("slider", { name }).getAttribute("value");
}

beforeEach(() => {
  getMock.mockReset();
  setMock.mockReset();
  onEventMock.mockReset();
  onEventMock.mockResolvedValue(() => {});
  getMock.mockResolvedValue(makeAppearance());
  setMock.mockImplementation(async (next) => next);
});

afterEach(() => cleanup());

describe("DesktopShellAppearanceSection", () => {
  it("回读后端外观并显示当前数值", async () => {
    getMock.mockResolvedValue(
      makeAppearance({ clarity: 60, blur: 24, radius: 16, wave_enabled: false, wave_gain: 55 }),
    );
    render(<DesktopShellAppearanceSection />);

    await screen.findByRole("slider", { name: "玻璃透明度" });
    expect(valueOf("玻璃透明度")).toBe("60");
    expect(valueOf("模糊强度")).toBe("24");
    expect(valueOf("圆角")).toBe("16");
    expect((screen.getByRole("slider", { name: "放大强度" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("拖动清晰度滑杆后防抖保存，调用后端写入完整外观", async () => {
    render(<DesktopShellAppearanceSection />);
    const clarity = await screen.findByRole("slider", { name: "玻璃透明度" });

    fireEvent.change(clarity, { target: { value: "50" } });

    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    const saved = setMock.mock.calls[0][0];
    expect(saved.clarity).toBe(50);
    expect(saved.blur).toBe(DEFAULT_APPEARANCE.blur);
    expect(saved.radius).toBe(DEFAULT_APPEARANCE.radius);
    expect(saved.wave_enabled).toBe(true);
    expect(saved.wave_gain).toBe(DEFAULT_APPEARANCE.wave_gain);
  });

  it("关闭波浪放大开关后立即保存，强度滑杆禁用", async () => {
    render(<DesktopShellAppearanceSection />);
    const user = userEvent.setup();

    const waveSwitch = await screen.findByRole("switch", { name: "波浪放大" });
    await user.click(waveSwitch);

    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    expect(setMock.mock.calls[0][0].wave_enabled).toBe(false);
    expect((screen.getByRole("slider", { name: "放大强度" }) as HTMLInputElement).disabled).toBe(true);
  });

  it("切换 Dock 位置：默认居中，点击靠右立即保存并回显选中态", async () => {
    render(<DesktopShellAppearanceSection />);
    const user = userEvent.setup();

    const center = await screen.findByRole("button", { name: "居中" });
    const right = screen.getByRole("button", { name: "靠右" });
    expect(center.getAttribute("aria-pressed")).toBe("true");
    expect(right.getAttribute("aria-pressed")).toBe("false");

    await user.click(right);

    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    expect(setMock.mock.calls[0][0].dock_position).toBe("right");
    expect(setMock.mock.calls[0][0].clarity).toBe(DEFAULT_APPEARANCE.clarity);
    await waitFor(() => expect(right.getAttribute("aria-pressed")).toBe("true"));
    expect(center.getAttribute("aria-pressed")).toBe("false");

    // 再次点击当前项不重复保存。
    await user.click(right);
    expect(setMock).toHaveBeenCalledTimes(1);
  });

  it("恢复默认写回默认外观并同步所有窗口", async () => {
    render(<DesktopShellAppearanceSection />);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("appearance-reset"));

    await waitFor(() => expect(setMock).toHaveBeenCalledTimes(1));
    expect(setMock).toHaveBeenCalledWith(DEFAULT_APPEARANCE);
  });

  it("保存失败时回滚到原值并提示", async () => {
    setMock.mockRejectedValue(new Error("写入失败"));
    render(<DesktopShellAppearanceSection />);
    const user = userEvent.setup();

    await user.click(await screen.findByTestId("appearance-reset"));

    await waitFor(() => expect(screen.getByTestId("appearance-save-failed")).toBeTruthy());
    // 回滚：清晰度回到默认 82。
    expect(valueOf("玻璃透明度")).toBe("82");
  });

  it("滑杆待防抖时关闭波浪：即时保存包含最新滑杆值，旧timer不能恢复波浪", async () => {
    vi.useFakeTimers();
    try {
      render(<DesktopShellAppearanceSection />);
      await act(async () => {});
      fireEvent.change(screen.getByRole("slider", { name: "玻璃透明度" }), { target: { value: "50" } });
      fireEvent.click(screen.getByRole("switch", { name: "波浪放大" }));
      await act(async () => { await vi.advanceTimersByTimeAsync(401); });

      expect(setMock.mock.calls.map(([next]) => [next.clarity, next.wave_enabled])).toEqual([[50, false]]);
      expect(valueOf("玻璃透明度")).toBe("50");
      // 公共 Switch 使用原生 checkbox 的 checked，而非自定义 aria-checked 属性。
      expect((screen.getByRole("switch", { name: "波浪放大" }) as HTMLInputElement).checked).toBe(false);
      expect((screen.getByRole("slider", { name: "放大强度" }) as HTMLInputElement).disabled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("前一次保存未完成时继续拖动滑杆：串行保存最终意图，不回显旧回包", async () => {
    vi.useFakeTimers();
    try {
      let resolveFirst!: (value: ShellAppearance) => void;
      setMock.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
      render(<DesktopShellAppearanceSection />);
      await act(async () => {});

      fireEvent.change(screen.getByRole("slider", { name: "玻璃透明度" }), { target: { value: "55" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(401); });
      expect(setMock).toHaveBeenCalledTimes(1);
      fireEvent.change(screen.getByRole("slider", { name: "模糊强度" }), { target: { value: "30" } });
      await act(async () => { await vi.advanceTimersByTimeAsync(401); });

      // 仍等待第一笔提交；不能并行发送包含旧字段的全量配置。
      expect(setMock).toHaveBeenCalledTimes(1);
      expect(valueOf("模糊强度")).toBe("30");
      await act(async () => { resolveFirst(makeAppearance({ clarity: 55 })); });
      expect(setMock.mock.calls.map(([next]) => [next.clarity, next.blur])).toEqual([[55, 38], [55, 30]]);
      expect(valueOf("玻璃透明度")).toBe("55");
      expect(valueOf("模糊强度")).toBe("30");
    } finally {
      vi.useRealTimers();
    }
  });

  it("已有本地待保存值时同步广播已保存配置，不覆盖新预览", async () => {
    vi.useFakeTimers();
    try {
      let receive!: (appearance: ShellAppearance) => void;
      onEventMock.mockImplementation(async handler => { receive = handler; return () => {}; });
      render(<DesktopShellAppearanceSection />);
      await act(async () => {});

      fireEvent.change(screen.getByRole("slider", { name: "玻璃透明度" }), { target: { value: "48" } });
      act(() => receive(makeAppearance({ clarity: 82 })));
      expect(valueOf("玻璃透明度")).toBe("48");
      await act(async () => { await vi.advanceTimersByTimeAsync(401); });
      expect(setMock.mock.calls.map(([next]) => next.clarity)).toEqual([48]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("初始真实值尚未回读时禁止编辑，新的广播优先于迟到的初始快照", async () => {
    let resolveRead!: (value: ShellAppearance) => void;
    let receive!: (appearance: ShellAppearance) => void;
    getMock.mockImplementationOnce(() => new Promise(resolve => { resolveRead = resolve; }));
    onEventMock.mockImplementation(async handler => { receive = handler; return () => {}; });
    render(<DesktopShellAppearanceSection />);
    await act(async () => {});

    expect((screen.getByRole("slider", { name: "玻璃透明度" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("switch", { name: "波浪放大" }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByTestId("appearance-reset") as HTMLButtonElement).disabled).toBe(true);
    act(() => receive(makeAppearance({ clarity: 45, dock_position: "right" })));
    expect((screen.getByRole("slider", { name: "玻璃透明度" }) as HTMLInputElement).disabled).toBe(false);
    expect(valueOf("玻璃透明度")).toBe("45");
    await act(async () => { resolveRead(makeAppearance({ clarity: 80, dock_position: "left" })); });
    expect(valueOf("玻璃透明度")).toBe("45");
    expect(screen.getByRole("button", { name: "靠右" }).getAttribute("aria-pressed")).toBe("true");
    expect(setMock).not.toHaveBeenCalled();
  });
});
