/**
 * @vitest-environment jsdom
 */
//! 快速设置音量混合器：按需加载真实会话、按应用拖动滑杆提交、空态与失败重试。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const mixerMocks = vi.hoisted(() => ({
  sessions: vi.fn(),
  setVolume: vi.fn(),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    desktopShellAudioSessions: mixerMocks.sessions,
    desktopShellSetAudioSessionVolume: mixerMocks.setVolume,
  };
});

import VolumeMixer from "./panels/VolumeMixer";

const initialSessions = {
  available: true,
  message: null,
  sessions: [
    { id: "exe:chrome", name: "Google Chrome", process: "chrome.exe", volume: 35, session_count: 1 },
    { id: "exe:cloudmusic", name: "网易云音乐", process: "cloudmusic.exe", volume: 80, session_count: 2 },
  ],
};

describe("VolumeMixer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mixerMocks.sessions.mockResolvedValue(initialSessions);
    mixerMocks.setVolume.mockImplementation(async (id: string, percent: number) => ({
      available: true,
      message: null,
      sessions: initialSessions.sessions.map((item) =>
        item.id === id ? { ...item, volume: percent } : item,
      ),
    }));
  });

  afterEach(() => {
    cleanup();
  });

  it("loads sessions on expand and commits per-app volume from the slider", async () => {
    const user = userEvent.setup();
    render(<VolumeMixer />);
    const toggle = screen.getByRole("button", { name: /音量混合器/ });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(mixerMocks.sessions).not.toHaveBeenCalled();

    await user.click(toggle);
    expect(await screen.findByText("Google Chrome")).toBeTruthy();
    expect(screen.getByText("网易云音乐")).toBeTruthy();
    expect(document.querySelector('.ds-mixer-row[data-tip="网易云音乐 · 2 个会话"]')).toBeTruthy();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    const slider = screen.getByLabelText("Google Chrome 音量") as HTMLInputElement;
    expect(slider.value).toBe("35");
    fireEvent.change(slider, { target: { value: "55" } });
    expect(slider.value).toBe("55");
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(mixerMocks.setVolume).toHaveBeenCalledWith("exe:chrome", 55));
    await waitFor(() => expect(screen.getByText("55%")).toBeTruthy());
    expect(screen.getByText("80%")).toBeTruthy();
  });

  it("shows an honest empty state when no applications are playing audio", async () => {
    const user = userEvent.setup();
    mixerMocks.sessions.mockResolvedValue({ available: true, sessions: [], message: null });
    render(<VolumeMixer />);
    await user.click(screen.getByRole("button", { name: /音量混合器/ }));
    expect(await screen.findByText("当前没有应用正在播放声音")).toBeTruthy();
  });

  it("retries after a load failure and reverts the slider when commit fails", async () => {
    const user = userEvent.setup();
    mixerMocks.sessions
      .mockRejectedValueOnce(new Error("无法读取应用音量会话"))
      .mockResolvedValue(initialSessions);
    mixerMocks.setVolume.mockRejectedValueOnce(new Error("该应用的声音会话已结束，请刷新后重试"));
    render(<VolumeMixer />);
    await user.click(screen.getByRole("button", { name: /音量混合器/ }));
    expect(await screen.findByText(/无法读取应用音量会话/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("Google Chrome")).toBeTruthy();

    const slider = screen.getByLabelText("Google Chrome 音量") as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "70" } });
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(screen.getByText(/该应用的声音会话已结束/)).toBeTruthy());
    await waitFor(() => expect(slider.value).toBe("35"));
  });
});