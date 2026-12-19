//! 桌面层窗口默认态：状态胶囊、隐身 / 恢复、离开桌面的暂停态。
//!
//! 回归点：
//! 1. 桌面不在前台时根节点带 `data-paused`（时钟与过渡随之停掉），回到桌面即恢复；
//! 2. 隐身只留恢复拉手，且状态以后端事件为准（另一个窗口切换时同步）；
//! 3. 胶囊让开任务栏盖住的那一条（工作区留白）。

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const status = vi.fn();
const setHidden = vi.fn();
const listen = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...a: unknown[]) => listen(...(a as [])),
}));
vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerStatus: () => status(),
    desktopLayerSetHidden: (hidden: boolean) => setHidden(hidden),
  };
});

import type { DesktopLayerStatus } from "../lib/bridge/desktopLayer";
import DesktopLayer from "./DesktopLayer";

const RUNNING: DesktopLayerStatus = {
  supported: true,
  enabled: true,
  desired: true,
  hidden: false,
  desktop_foreground: true,
  watcher_active: true,
  work_area: [0, 0, 1920, 1040],
  last_error: null,
};

type Handler = (event: { payload: unknown }) => void;

function handlerFor(event: string): Handler {
  const call = listen.mock.calls.find(([name]) => name === event);
  if (!call) throw new Error(`${event} 未被订阅`);
  return call[1] as Handler;
}

async function emit(event: string, payload: unknown) {
  // 后端事件在 React 之外到达：包进 act，让状态更新立即落到 DOM。
  await act(async () => {
    handlerFor(event)({ payload });
  });
}

beforeEach(() => {
  listen.mockReset();
  listen.mockResolvedValue(() => {});
  status.mockReset();
  status.mockResolvedValue(RUNNING);
  setHidden.mockReset();
  setHidden.mockResolvedValue({ ...RUNNING, hidden: true });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 1080 });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
});

afterEach(() => cleanup());

describe("DesktopLayer", () => {
  it("默认态显示时钟胶囊，不处于暂停态", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(root.hasAttribute("data-paused")).toBe(false);
    expect(screen.getByTestId("desktop-layer-status").textContent).toMatch(/\d{2}:\d{2}/);
    expect(screen.queryByTestId("desktop-layer-restore")).toBeNull();
  });

  it("胶囊让开任务栏盖住的那一条", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(root.style.getPropertyValue("--dl-bottom")).toBe("52px"));
    expect(root.style.getPropertyValue("--dl-right")).toBe("12px");
  });

  it("离开桌面进入暂停态，回到桌面恢复", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(status).toHaveBeenCalled());

    // 可见性事件到达后页面会重读一次后端状态，以后端为准。
    status.mockResolvedValue({ ...RUNNING, desktop_foreground: false });
    await emit("desktop-layer://visibility", { desktop_foreground: false });
    await waitFor(() => expect(root.hasAttribute("data-paused")).toBe(true));

    status.mockResolvedValue({ ...RUNNING, desktop_foreground: true });
    await emit("desktop-layer://visibility", { desktop_foreground: true });
    await waitFor(() => expect(root.hasAttribute("data-paused")).toBe(false));
  });

  it("隐身后只留恢复拉手，恢复时再通知后端", async () => {
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-hide");

    fireEvent.click(screen.getByTestId("desktop-layer-hide"));
    await waitFor(() => expect(setHidden).toHaveBeenCalledWith(true));

    await emit("desktop-layer://hidden", { hidden: true });
    expect(screen.queryByTestId("desktop-layer-status")).toBeNull();
    fireEvent.click(screen.getByTestId("desktop-layer-restore"));
    await waitFor(() => expect(setHidden).toHaveBeenCalledWith(false));
  });
});
