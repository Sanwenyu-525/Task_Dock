/**
 * @vitest-environment jsdom
 */
//! 手机投屏面板（3A）：状态渲染、帧显示、停止动作与结束原因。
//!
//! 真正的 TLS 帧流与 MediaProjection 只在真机 + 桌面端联调中验证；
//! 这里锁住「UI 只反映后端状态、不伪造投屏中」这条契约。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  MobileCastFrameEvent,
  MobileCastStateEvent,
  MobileCastStatus,
  MobileControlSnapshot,
} from "../../lib/contracts/models";

const handlers = vi.hoisted(() => ({
  frame: null as ((event: { payload: MobileCastFrameEvent }) => void) | null,
  state: null as ((event: { payload: MobileCastStateEvent }) => void) | null,
  control: null as ((event: { payload: MobileControlSnapshot }) => void) | null,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, handler: (event: { payload: unknown }) => void) => {
    if (name === "mobile-cast-frame") {
      handlers.frame = handler as (event: { payload: MobileCastFrameEvent }) => void;
    }
    if (name === "mobile-cast-state") {
      handlers.state = handler as (event: { payload: MobileCastStateEvent }) => void;
    }
    if (name === "mobile-control-state") {
      handlers.control = handler as (event: { payload: MobileControlSnapshot }) => void;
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
    mobileControlStatus: vi.fn(),
    mobileControlSend: vi.fn(async () => ({ seq: 1 })),
    mobileControlStop: vi.fn(async () => true),
  };
});

import MobileCastSection from "./MobileCastSection";
import {
  mobileCastStatus,
  mobileCastStop,
  mobileControlSend,
  mobileControlStatus,
  mobileControlStop,
} from "../../lib/bridge";

const statusMock = vi.mocked(mobileCastStatus);
const stopMock = vi.mocked(mobileCastStop);
const controlStatusMock = vi.mocked(mobileControlStatus);
const controlSendMock = vi.mocked(mobileControlSend);
const controlStopMock = vi.mocked(mobileControlStop);

const IDLE_CONTROL: MobileControlSnapshot = {
  phase: "idle",
  session_id: null,
  device_id: null,
  device_name: null,
  scopes: [],
  identity_fingerprint: null,
  started_at: null,
  inputs_sent: 0,
  error: null,
};

const PENDING_CONTROL: MobileControlSnapshot = {
  ...IDLE_CONTROL,
  phase: "waiting_auth",
  session_id: "ctrl-1",
  device_id: "d1",
  device_name: "沈文源的手机",
  scopes: ["SCREEN_VIEW", "INPUT_TOUCH"],
};

const ACTIVE_CONTROL: MobileControlSnapshot = {
  ...PENDING_CONTROL,
  phase: "active",
  inputs_sent: 0,
};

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

const LIVE_CONTROL_CAST: MobileCastStatus = {
  ...LIVE,
  session: { ...LIVE.session!, mode: "control", control_scopes: ["SCREEN_VIEW", "INPUT_TOUCH"] },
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
  handlers.control = null;
  statusMock.mockReset();
  stopMock.mockClear();
  controlStatusMock.mockReset().mockResolvedValue(IDLE_CONTROL);
  controlSendMock.mockClear();
  controlStopMock.mockClear().mockResolvedValue(true);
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

  it("受控会话等待认证时：提示手机确认、禁用导航键，可断开待认证会话", async () => {
    statusMock.mockResolvedValue(IDLE);
    controlStatusMock.mockResolvedValue(PENDING_CONTROL);
    const user = userEvent.setup();
    render(<MobileCastSection />);

    await waitFor(() => expect(screen.getAllByText("等待手机确认…").length).toBeGreaterThan(0));
    expect(screen.getByText(/请在手机上完成锁屏密码验证并允许录屏/)).toBeTruthy();
    expect(screen.getByText("查看屏幕 · 触摸输入")).toBeTruthy();
    expect((screen.getByRole("button", { name: "返回" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Home" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "最近任务" }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole("button", { name: "断开控制" }));
    expect(controlStopMock).toHaveBeenCalledWith("ctrl-1");
  });

  it("受控激活时：画面挂载输入覆盖层，导航键与点击手势发给后端，断开走控制命令", async () => {
    statusMock.mockResolvedValue(LIVE_CONTROL_CAST);
    controlStatusMock.mockResolvedValue(ACTIVE_CONTROL);
    const user = userEvent.setup();
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent() });
    });

    const overlay = await screen.findByTestId("mobile-control-overlay");
    expect(screen.getAllByText("正在控制手机").length).toBeGreaterThanOrEqual(1);

    // 点击「返回」导航键
    await user.click(screen.getByRole("button", { name: "返回" }));
    expect(controlSendMock).toHaveBeenCalledWith({ t: "key", key: "BACK" });

    // 覆盖层点击：200×400 画面中央 (100,200) → 归一化 (0.5, 0.5)
    overlay.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 200, height: 400, right: 200, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
    fireEvent.pointerDown(overlay, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 100, clientY: 200 });
    fireEvent.pointerUp(overlay, { pointerId: 1, button: 0, pointerType: "mouse", clientX: 100, clientY: 200 });
    await waitFor(() => expect(controlSendMock).toHaveBeenCalledWith({ t: "tap", x: 0.5, y: 0.5 }));

    await user.click(screen.getByRole("button", { name: "断开控制" }));
    expect(controlStopMock).toHaveBeenCalledWith("ctrl-1");
  });

  it("受控会话因锁屏结束后：撤掉输入覆盖层并显示可读原因", async () => {
    statusMock.mockResolvedValue(LIVE_CONTROL_CAST);
    controlStatusMock.mockResolvedValue(ACTIVE_CONTROL);
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent() });
    });
    expect(screen.getByTestId("mobile-control-overlay")).toBeTruthy();

    await waitFor(() => expect(handlers.control).not.toBeNull());
    await act(async () => {
      handlers.control?.({
        payload: { ...ACTIVE_CONTROL, phase: "ended", error: "device_locked" },
      });
    });

    expect(screen.queryByTestId("mobile-control-overlay")).toBeNull();
    expect(screen.getByText("手机已锁屏或息屏，远程控制已结束")).toBeTruthy();
  });

  it("完整页按帧刷新会话统计：帧数、平均帧率与累计流量不冻结在初始快照", async () => {
    statusMock.mockResolvedValue(LIVE);
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent({ frames: 43, fps: 5.2, bytes: 2048 }) });
    });

    expect(screen.getByText("43")).toBeTruthy();
    expect(screen.getByText("5.2 fps")).toBeTruthy();
    expect(screen.getByText("502.0 KB")).toBeTruthy();
  });

  it("受控激活且画面长时间未变化时不提示画面冻结（静止不重复发帧是正常行为）", async () => {
    statusMock.mockResolvedValue(LIVE_CONTROL_CAST);
    controlStatusMock.mockResolvedValue(ACTIVE_CONTROL);
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent({ ts: Date.now() - 10_000 }) });
    });

    expect(await screen.findByTestId("mobile-control-overlay")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.queryByText(/画面已.*秒没有更新/)).toBeNull();
  });

  it("只读投屏不挂输入覆盖层、不出现控制工具条", async () => {
    statusMock.mockResolvedValue(LIVE);
    render(<MobileCastSection />);

    await waitFor(() => expect(handlers.frame).not.toBeNull());
    await act(async () => {
      handlers.frame?.({ payload: frameEvent() });
    });

    expect(screen.getByAltText("手机投屏")).toBeTruthy();
    expect(screen.queryByTestId("mobile-control-overlay")).toBeNull();
    expect(screen.queryByRole("button", { name: "返回" })).toBeNull();
  });
});