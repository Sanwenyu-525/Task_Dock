/**
 * @vitest-environment jsdom
 */
//! 手机投屏面板（3A）：状态渲染、帧显示、停止动作与结束原因。
//!
//! 真正的 TLS 帧流与 MediaProjection 只在真机 + 桌面端联调中验证；
//! 这里锁住「UI 只反映后端状态、不伪造投屏中」这条契约。

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  MobileCastFrameEvent,
  MobileCastStateEvent,
  MobileCastStatus,
} from "../../lib/contracts/models";

const handlers = vi.hoisted(() => ({
  frame: null as ((event: { payload: MobileCastFrameEvent }) => void) | null,
  state: null as ((event: { payload: MobileCastStateEvent }) => void) | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === "mobile-cast-frame") {
      handlers.frame = handler as (event: { payload: MobileCastFrameEvent }) => void;
    }
    if (name === "mobile-cast-state") {
      handlers.state = handler as (event: { payload: MobileCastStateEvent }) => void;
    }
    return () => {};
  }),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    mobileCastStatus: vi.fn(),
    mobileCastStop: vi.fn(async () => true),
  };
});

import MobileCastSection from "./MobileCastSection";
import { mobileCastStatus, mobileCastStop } from "../../lib/bridge";

const statusMock = vi.mocked(mobileCastStatus);
const stopMock = vi.mocked(mobileCastStop);

const IDLE: MobileCastStatus = {
  enabled: true,
  listening: true,
  port: 47823,
  fingerprint: "a".repeat(64),
  error: null,
  session: null,
};

const LIVE: MobileCastStatus = {
  ...IDLE,
  session: {
    session: "s1",
    device_id: "d1",
    device_name: "沈文源的手机",
    width: 720,
    height: 1280,
    fps: 4.8,
    frames: 42,
    bytes: 512_000,
    started_at: "2026-12-14T21:00:00+08:00",
  },
};

function frameEvent(overrides: Partial<MobileCastFrameEvent> = {}): MobileCastFrameEvent {
  return {
    session: "s1",
    seq: 42,
    width: 720,
    height: 1280,
    bytes: 12_288,
    frames: 42,
    fps: 4.8,
    ts: Date.now(),
    data: "data:image/jpeg;base64,AAAA",
    ...overrides,
  };
}

beforeEach(() => {
  handlers.frame = null;
  handlers.state = null;
  statusMock.mockReset();
  stopMock.mockClear();
});

afterEach(() => {
  cleanup();
});

describe("MobileCastSection", () => {
  it("手机接入关闭时提示去开启，而不是显示「等待中」", async () => {
    statusMock.mockResolvedValue({ ...IDLE, enabled: false, listening: false, port: null });
    render(<MobileCastSection />);

    await waitFor(() => expect(screen.getByText("手机接入未开启")).toBeTruthy());
    expect(screen.getByText(/投屏复用手机接入的端口与证书/)).toBeTruthy();
  });

  it("监听中但无会话时说明如何开始，停止按钮不可点", async () => {
    statusMock.mockResolvedValue(IDLE);
    render(<MobileCastSection />);

    await waitFor(() => expect(screen.getByText("还没有手机连进来")).toBeTruthy());
    expect(screen.getByText("等待手机开始投屏")).toBeTruthy();
    expect(screen.getByText("47823")).toBeTruthy();
    const stop = screen.getByRole("button", { name: "停止投屏" }) as HTMLButtonElement;
    expect(stop.disabled).toBe(true);
  });

  it("收到帧后显示画面与分辨率，停止走后端命令", async () => {
    statusMock.mockResolvedValue(LIVE);
    const user = userEvent.setup();
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent() });
    });

    const img = screen.getByAltText("手机投屏") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe("data:image/jpeg;base64,AAAA");
    expect(screen.getByText("720 × 1280 · 4.8 fps")).toBeTruthy();
    expect(screen.getByText("沈文源的手机")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "停止投屏" }));
    expect(stopMock).toHaveBeenCalledTimes(1);
  });

  it("结束事件带错误时展示原因并清空画面", async () => {
    statusMock.mockResolvedValue(LIVE);
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.state).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent() });
    });
    await act(async () => {
      handlers.state?.({
        payload: { phase: "ended", session: null, error: "手机端连接已断开" },
      });
    });

    expect(screen.queryByAltText("手机投屏")).toBeNull();
    expect(screen.getByText(/手机端连接已断开/)).toBeTruthy();
  });
});