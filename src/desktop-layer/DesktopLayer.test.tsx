//! 桌面层窗口默认态：场景胶囊、搜索入口、拉手、隐身 / 恢复、离开桌面的暂停态。
//!
//! 回归点：
//! 1. 桌面不在前台时根节点带 `data-paused`（时钟与过渡随之停掉），回到桌面即恢复；
//! 2. 隐身只留恢复拉手，且状态以后端事件为准（另一个窗口切换时同步）；
//! 3. 胶囊让开任务栏盖住的那一条（工作区留白）；
//! 4. 搜索入口 / 拉手只通过后端开舱：搜索入口带 focusSearch，拉手不带；
//! 5. 场景切换走专用命令；舱打开时 A 侧淡出由 `data-cabin-open` 驱动。

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const status = vi.fn();
const setHidden = vi.fn();
const setScene = vi.fn();
const openCabin = vi.fn();
const desktopFiles = vi.fn();
const focusSnapshot = vi.fn();
const focusStart = vi.fn();
const focusFinish = vi.fn();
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
    desktopLayerSetScene: (scene: string) => setScene(scene),
    desktopLayerOpenCabin: (focusSearch = false) => openCabin(focusSearch),
    desktopLayerDesktopFiles: () => desktopFiles(),
    desktopLayerFocusSnapshot: () => focusSnapshot(),
    desktopLayerFocusStart: () => focusStart(),
    desktopLayerFocusFinish: () => focusFinish(),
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
  scene: "daily",
  cabin_open: false,
  take_over_icons: false,
  icons_last_error: null,
  last_error: null,
};

const FOCUS_IDLE = {
  active: null,
  prefs: {
    focus_minutes: 25,
    short_break_minutes: 5,
    long_break_minutes: 15,
    long_break_every: 4,
    auto_start_break: false,
    auto_start_next: false,
    sedentary_enabled: false,
    sedentary_interval_minutes: 60,
  },
  today: { day: "2026-12-19", focus_ms: 0, break_ms: 0, completed_focus: 0 },
  rounds_since_long: 0,
  sedentary: { enabled: false, interval_minutes: 60, next_at: null },
  server_now: "2026-12-19T00:00:00Z",
};

const FOCUS_ACTIVE = {
  ...FOCUS_IDLE,
  active: {
    id: "focus-1",
    kind: "focus",
    state: "focusing",
    task_id: null,
    task_title: "",
    task_deleted: false,
    planned_seconds: 1500,
    extension_seconds: 0,
    accumulated_ms: 0,
    remaining_ms: 1_500_000,
    started_at: "2026-12-19T00:00:00Z",
    running_since: "2026-12-19T00:00:00Z",
    paused_at: null,
    pause_reason: null,
    round_index: 1,
    clock_jumps: 0,
  },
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
  setScene.mockReset();
  setScene.mockImplementation((scene: string) => Promise.resolve({ ...RUNNING, scene }));
  openCabin.mockReset();
  openCabin.mockResolvedValue(RUNNING);
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue({ items: [], user_desktop: null, public_desktop: null });
  focusSnapshot.mockReset();
  focusSnapshot.mockResolvedValue(FOCUS_IDLE);
  focusStart.mockReset();
  focusStart.mockResolvedValue(FOCUS_ACTIVE);
  focusFinish.mockReset();
  focusFinish.mockResolvedValue(FOCUS_IDLE);
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 1080 });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
});

afterEach(() => cleanup());

describe("DesktopLayer", () => {
  it("默认态显示场景胶囊、搜索入口、拉手与时钟胶囊，不处于暂停态", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(root.hasAttribute("data-paused")).toBe(false);
    expect(screen.getByTestId("desktop-layer-search")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-cabin-handle")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-scene-daily").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("desktop-layer-status").textContent).toMatch(/\d{2}:\d{2}/);
    expect(screen.queryByTestId("desktop-layer-restore")).toBeNull();
  });

  it("胶囊让开任务栏盖住的那一条", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(root.style.getPropertyValue("--dl-bottom")).toBe("52px"));
    expect(root.style.getPropertyValue("--dl-right")).toBe("12px");
    expect(root.style.getPropertyValue("--dl-top")).toBe("12px");
  });

  it("离开桌面进入暂停态，回到桌面恢复", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(status).toHaveBeenCalled());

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

  it("搜索入口带 focusSearch 开舱，拉手普通开舱，都不在层内渲染输入框", async () => {
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-search");
    expect(screen.queryByRole("textbox")).toBeNull();

    fireEvent.click(screen.getByTestId("desktop-layer-search"));
    await waitFor(() => expect(openCabin).toHaveBeenCalledWith(true));
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-handle"));
    await waitFor(() => expect(openCabin).toHaveBeenCalledWith(false));
  });

  it("场景切换走专用命令；切到专注会启动既有专注会话", async () => {
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-scene-coding");
    fireEvent.click(screen.getByTestId("desktop-layer-scene-coding"));
    await waitFor(() => expect(setScene).toHaveBeenCalledWith("coding"));

    fireEvent.click(screen.getByTestId("desktop-layer-scene-focus"));
    await waitFor(() => expect(setScene).toHaveBeenCalledWith("focus"));
    await waitFor(() => expect(focusStart).toHaveBeenCalled());
  });

  it("舱打开事件让 A 侧淡出，关闭后恢复", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await emit("desktop-layer://cabin", { open: true, reason: "layer", focus_search: false });
    await waitFor(() => expect(root.hasAttribute("data-cabin-open")).toBe(true));
    await emit("desktop-layer://cabin", { open: false, reason: "blur", focus_search: false });
    await waitFor(() => expect(root.hasAttribute("data-cabin-open")).toBe(false));
  });

  it("后端报告已接管原生图标时渲染图标视图并读取桌面文件", async () => {
    status.mockResolvedValue({ ...RUNNING, take_over_icons: true });
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(root.hasAttribute("data-takeover-icons")).toBe(true));
    expect(await screen.findByTestId("desktop-layer-icons")).toBeTruthy();
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
  });
});