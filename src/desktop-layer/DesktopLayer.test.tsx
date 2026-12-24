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
const setTakeOver = vi.fn();
const openCabin = vi.fn();
const desktopFiles = vi.fn();
const agenda = vi.fn();
const metrics = vi.fn();
const openWorkbench = vi.fn();
const focusSnapshot = vi.fn();
const focusStart = vi.fn();
const focusFinish = vi.fn();
const listen = vi.fn();
const drawerShow = vi.fn();
const drawerHide = vi.fn();
const zoneOverridesReplace = vi.fn();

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
    desktopLayerSetTakeOverIcons: (enabled: boolean) => setTakeOver(enabled),
    desktopLayerOpenCabin: (focusSearch = false, target?: unknown) => openCabin(focusSearch, target),
    desktopLayerDesktopFiles: () => desktopFiles(),
    desktopLayerAgenda: () => agenda(),
    desktopLayerMetrics: () => metrics(),
    desktopLayerOpenInWorkbench: (target: unknown, requestId: number) => openWorkbench(target, requestId),
    desktopLayerFocusSnapshot: () => focusSnapshot(),
    desktopLayerFocusStart: () => focusStart(),
    desktopLayerFocusFinish: () => focusFinish(),
    desktopLayerZoneOverridesReplace: (overrides: Record<string, string>) => zoneOverridesReplace(overrides),
  };
});
vi.mock("../lib/bridge/shelf", () => ({ shelfList: vi.fn() }));
vi.mock("../lib/bridge/tasks", () => ({ toggleTask: vi.fn() }));
vi.mock("../lib/bridge/desktopLayerDrawer", () => ({
  desktopLayerDrawerShow: (zone: string) => drawerShow(zone),
  desktopLayerDrawerHide: () => drawerHide(),
}));

import type { DesktopLayerStatus } from "../lib/bridge/desktopLayer";
import { shelfList } from "../lib/bridge/shelf";
import { toggleTask } from "../lib/bridge/tasks";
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
  setTakeOver.mockReset();
  setTakeOver.mockImplementation((enabled: boolean) => Promise.resolve({ ...RUNNING, take_over_icons: enabled }));
  openCabin.mockReset();
  openCabin.mockResolvedValue(RUNNING);
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue({ items: [], user_desktop: null, public_desktop: null });
  agenda.mockReset();
  agenda.mockResolvedValue({ month: "2026-12", tasks: [] });
  metrics.mockReset();
  metrics.mockResolvedValue({
    cpu_percent: 20,
    memory_percent: 40,
    memory_used_bytes: 1,
    memory_total_bytes: 2,
    disk_label: "C:",
    disk_percent: 50,
    disk_used_bytes: 3,
    disk_total_bytes: 4,
  });
  openWorkbench.mockReset();
  openWorkbench.mockResolvedValue(undefined);
  vi.mocked(shelfList).mockReset();
  vi.mocked(shelfList).mockResolvedValue({ total: 3, items: [] });
  vi.mocked(toggleTask).mockReset();
  vi.mocked(toggleTask).mockResolvedValue({ id: "t1" } as never);
  focusSnapshot.mockReset();
  focusSnapshot.mockResolvedValue(FOCUS_IDLE);
  focusStart.mockReset();
  focusStart.mockResolvedValue(FOCUS_ACTIVE);
  focusFinish.mockReset();
  focusFinish.mockResolvedValue(FOCUS_IDLE);
  drawerShow.mockReset();
  drawerShow.mockResolvedValue(undefined);
  drawerHide.mockReset();
  drawerHide.mockResolvedValue(undefined);
  zoneOverridesReplace.mockReset();
  zoneOverridesReplace.mockResolvedValue({ items: [], user_desktop: null, public_desktop: null });
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1920 });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: 1080 });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
});

afterEach(() => cleanup());

describe("DesktopLayer", () => {
  it("默认态显示场景胶囊、搜索入口与时钟胶囊，不再保留底部悬浮拉手，不处于暂停态", async () => {
    render(<DesktopLayer />);
    const root = await screen.findByTestId("desktop-layer");
    await waitFor(() => expect(status).toHaveBeenCalled());
    expect(root.hasAttribute("data-paused")).toBe(false);
    expect(screen.getByTestId("desktop-layer-search")).toBeTruthy();
    expect(screen.queryByTestId("desktop-layer-cabin-handle")).toBeNull();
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

  it("顶栏接管图标按钮：关闭态点击先确认再调用接管，已接管点击直接释放", async () => {
    render(<DesktopLayer />);
    const button = await screen.findByTestId("desktop-layer-takeover");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button);
    expect(await screen.findByTestId("desktop-layer-takeover-panel")).toBeTruthy();
    expect(setTakeOver).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("desktop-layer-takeover-confirm"));
    await waitFor(() => expect(setTakeOver).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-takeover-panel")).toBeNull());

    cleanup();
    status.mockResolvedValue({ ...RUNNING, take_over_icons: true });
    render(<DesktopLayer />);
    const activeButton = await screen.findByTestId("desktop-layer-takeover");
    expect(activeButton.getAttribute("aria-pressed")).toBe("true");
    expect(activeButton.className).toContain("is-on");
    fireEvent.click(activeButton);
    await waitFor(() => expect(setTakeOver).toHaveBeenCalledWith(false));
    expect(screen.queryByTestId("desktop-layer-takeover-panel")).toBeNull();
  });

  it("搜索入口带 focusSearch 开舱，层内不渲染输入框，桌面舱入口由任务栏 Dock 承担", async () => {
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-search");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByTestId("desktop-layer-cabin-handle")).toBeNull();

    fireEvent.click(screen.getByTestId("desktop-layer-search"));
    await waitFor(() => expect(openCabin).toHaveBeenCalledWith(true, undefined));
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

  it("左侧分区胶囊显示真实分区计数与暂存总数，点击分区按 zone 开舱", async () => {
    desktopFiles.mockResolvedValue({
      items: [
        { id: "1", name: "a", path: "a", is_dir: false, ext: "", size: 0, modified_ms: 1, zone: "dev" },
        { id: "2", name: "b", path: "b", is_dir: false, ext: "", size: 0, modified_ms: 1, zone: "docs" },
        { id: "3", name: "c", path: "c", is_dir: false, ext: "", size: 0, modified_ms: 1, zone: "dev" },
      ],
      user_desktop: null,
      public_desktop: null,
    });
    render(<DesktopLayer />);

    await waitFor(() => expect(screen.getByTestId("desktop-layer-zone-dev").textContent).toContain("2"));
    expect(screen.getByTestId("desktop-layer-zone-docs").textContent).toContain("1");
    expect(screen.getByTestId("desktop-layer-zone-apps").textContent).toContain("0");
    expect(screen.getByTestId("desktop-layer-zone-inbox").textContent).toContain("0");
    expect(screen.getByTestId("desktop-layer-rail-shelf").textContent).toContain("3");

    fireEvent.click(screen.getByTestId("desktop-layer-zone-inbox"));
    await waitFor(() =>
      expect(openCabin).toHaveBeenCalledWith(false, { zone: "inbox" }),
    );
  });

  it("状态胶囊展开面板：勾选调 toggleTask，标题跳转工作台，便签入口直达面板", async () => {
    const due = new Date().toISOString();
    agenda.mockResolvedValue({
      month: "2026-12",
      tasks: [{ id: "t1", title: "写周报", due_at: due, status: "pending", priority: 1, category: "" }],
    });
    render(<DesktopLayer />);

    const statusPill = await screen.findByTestId("desktop-layer-status");
    await waitFor(() => expect(agenda).toHaveBeenCalled());
    expect(statusPill.textContent).toContain("待办 0/1");

    fireEvent.click(statusPill);
    const panel = await screen.findByTestId("desktop-layer-status-panel");
    expect(panel.textContent).toContain("写周报");

    fireEvent.click(screen.getByTestId("desktop-layer-panel-note"));
    await waitFor(() =>
      expect(openCabin).toHaveBeenCalledWith(false, { panel: "note" }),
    );

    fireEvent.click(panel.querySelector(".dl-panel-todo-check") as HTMLElement);
    await waitFor(() => expect(toggleTask).toHaveBeenCalledWith("t1"));

    fireEvent.click(panel.querySelector(".dl-panel-todo-title") as HTMLElement);
    await waitFor(() => expect(openWorkbench).toHaveBeenCalled());
  });

  it("面板收起 / 离开前台后不再采样系统状态；Esc 收起面板", async () => {
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-status");
    await waitFor(() => expect(metrics).not.toHaveBeenCalled());

    fireEvent.click(screen.getByTestId("desktop-layer-status"));
    await waitFor(() => expect(metrics).toHaveBeenCalled());

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-status-panel")).toBeNull());
  });

  it("分区与暂存胶囊悬停 170ms 才出快速抽屉，提前离开取消，移出收起", async () => {
    render(<DesktopLayer />);
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-zone-dev"));
      expect(screen.getByTestId("desktop-layer-zone-dev").className).toContain("is-arming");
      act(() => vi.advanceTimersByTime(169));
      expect(drawerShow).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(drawerShow).toHaveBeenCalledWith("dev");
      expect(screen.getByTestId("desktop-layer-zone-dev").className).not.toContain("is-arming");

      fireEvent.pointerLeave(screen.getByTestId("desktop-layer-zone-dev"));
      expect(drawerHide).toHaveBeenCalledTimes(1);

      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-rail-shelf"));
      expect(screen.getByTestId("desktop-layer-rail-shelf").className).toContain("is-arming");
      act(() => vi.advanceTimersByTime(100));
      fireEvent.pointerLeave(screen.getByTestId("desktop-layer-rail-shelf"));
      expect(screen.getByTestId("desktop-layer-rail-shelf").className).not.toContain("is-arming");
      act(() => vi.advanceTimersByTime(200));
      expect(drawerShow).toHaveBeenCalledTimes(1);

      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-rail-shelf"));
      act(() => vi.advanceTimersByTime(170));
      expect(drawerShow).toHaveBeenLastCalledWith("shelf");
      fireEvent.pointerCancel(screen.getByTestId("desktop-layer-rail-shelf"));
      expect(drawerHide).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("直接滑到另一胶囊先收起旧抽屉再重新计时；点击胶囊先收抽屉再按目标开舱", async () => {
    render(<DesktopLayer />);
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-zone-dev"));
      act(() => vi.advanceTimersByTime(170));
      expect(drawerShow).toHaveBeenLastCalledWith("dev");

      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-zone-docs"));
      expect(drawerHide).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(170));
      expect(drawerShow).toHaveBeenLastCalledWith("docs");

      fireEvent.click(screen.getByTestId("desktop-layer-zone-docs"));
      expect(drawerHide).toHaveBeenCalledTimes(2);
      expect(openCabin).toHaveBeenCalledWith(false, { zone: "docs" });

      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-rail-shelf"));
      act(() => vi.advanceTimersByTime(170));
      expect(drawerShow).toHaveBeenLastCalledWith("shelf");
      fireEvent.click(screen.getByTestId("desktop-layer-rail-shelf"));
      expect(openCabin).toHaveBeenCalledWith(false, { panel: "shelf" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("专注场景不显示分区胶囊，悬停仍不请求快速抽屉", async () => {
    status.mockResolvedValue({ ...RUNNING, scene: "focus" });
    render(<DesktopLayer />);
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
    expect(screen.queryByTestId("desktop-layer-zone-dev")).toBeNull();
    expect(screen.queryByTestId("desktop-layer-zone-docs")).toBeNull();
    vi.useFakeTimers();
    try {
      fireEvent.pointerEnter(screen.getByTestId("desktop-layer-rail-shelf"));
      act(() => vi.advanceTimersByTime(300));
      expect(drawerShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("场景过滤左侧分区胶囊：编码隐藏文档资料，写作隐藏开发项目", async () => {
    status.mockResolvedValue({ ...RUNNING, scene: "coding" });
    const { unmount } = render(<DesktopLayer />);
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
    expect(screen.queryByTestId("desktop-layer-zone-docs")).toBeNull();
    expect(screen.getByTestId("desktop-layer-zone-dev")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-zone-apps")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-zone-inbox")).toBeTruthy();
    unmount();

    status.mockResolvedValue({ ...RUNNING, scene: "writing" });
    render(<DesktopLayer />);
    await waitFor(() => expect(screen.getByTestId("desktop-layer-zone-docs")).toBeTruthy());
    expect(screen.queryByTestId("desktop-layer-zone-dev")).toBeNull();
    expect(screen.getByTestId("desktop-layer-zone-apps")).toBeTruthy();
  });

  it("接管图标时悬停胶囊不请求快速抽屉", async () => {
    status.mockResolvedValue({ ...RUNNING, take_over_icons: true });
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-icons");
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());
    vi.useFakeTimers();
    try {
      const railCapsule = document.querySelector<HTMLElement>(
        '.dl-rail [data-testid="desktop-layer-zone-dev"]',
      );
      expect(railCapsule).toBeTruthy();
      fireEvent.pointerEnter(railCapsule!);
      act(() => vi.advanceTimersByTime(300));
      expect(drawerShow).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("顶部一键整理：确认前先显示归类预览，确认后只写分区归类并可撤销", async () => {
    const inboxFiles = {
      items: [
        {
          id: "i1",
          name: "Note.txt",
          path: "C:/Desktop/Note.txt",
          is_dir: false,
          ext: "txt",
          size: 12,
          modified_ms: 100,
          zone: "inbox",
          auto_zone: "inbox",
        },
      ],
      user_desktop: "C:/Desktop",
      public_desktop: null,
      zone_overrides: {},
    };
    desktopFiles.mockResolvedValue(inboxFiles);
    render(<DesktopLayer />);
    const tidyBtn = await screen.findByTestId("desktop-layer-tidy");
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());

    fireEvent.click(tidyBtn);
    const panel = await screen.findByTestId("desktop-layer-tidy-panel");
    expect(panel.textContent).toContain("一键整理");
    expect(panel.textContent).toContain("1 项");
    expect(zoneOverridesReplace).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("desktop-layer-tidy-confirm"));
    await waitFor(() =>
      expect(zoneOverridesReplace).toHaveBeenCalledWith({ "c:\\desktop\\note.txt": "docs" }),
    );
    expect(screen.queryByTestId("desktop-layer-tidy-panel")).toBeNull();
    const toast = await screen.findByTestId("desktop-layer-tidy-toast");
    expect(toast.textContent).toContain("已整理 1 项");

    zoneOverridesReplace.mockResolvedValue(inboxFiles);
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(zoneOverridesReplace).toHaveBeenLastCalledWith({}));
    await waitFor(() => expect(screen.getByTestId("desktop-layer-tidy-toast").textContent).toContain("已撤销整理"));
  });

  it("一键整理：没有待整理项时只提示，不打开确认面板也不写库", async () => {
    render(<DesktopLayer />);
    const tidyBtn = await screen.findByTestId("desktop-layer-tidy");
    await waitFor(() => expect(desktopFiles).toHaveBeenCalled());

    fireEvent.click(tidyBtn);
    const toast = await screen.findByTestId("desktop-layer-tidy-toast");
    expect(toast.textContent).toContain("待整理分区没有可归类的文件");
    expect(screen.queryByTestId("desktop-layer-tidy-panel")).toBeNull();
    expect(zoneOverridesReplace).not.toHaveBeenCalled();
  });

  it("接管图标拖到左侧分区胶囊：高亮落点并写分类覆盖", async () => {
    status.mockResolvedValue({ ...RUNNING, take_over_icons: true });
    const inboxFiles = {
      items: [
        {
          id: "C:\\Desktop\\note.txt",
          name: "note.txt",
          path: "C:\\Desktop\\note.txt",
          is_dir: false,
          ext: "txt",
          size: 12,
          modified_ms: 100,
          zone: "inbox",
          auto_zone: "inbox",
        },
      ],
      user_desktop: "C:\\Desktop",
      public_desktop: null,
      zone_overrides: {},
    };
    desktopFiles.mockResolvedValue(inboxFiles);
    zoneOverridesReplace.mockResolvedValue({
      ...inboxFiles,
      items: [{ ...inboxFiles.items[0], zone: "dev" }],
      zone_overrides: { "c:\\desktop\\note.txt": "dev" },
    });
    render(<DesktopLayer />);
    await screen.findByTestId("desktop-layer-icons");
    await waitFor(() =>
      expect(document.querySelector('[data-testid="desktop-layer-desktop-item"]')).toBeTruthy(),
    );
    const source = document.querySelector<HTMLElement>('[data-testid="desktop-layer-desktop-item"]')!;
    const railTarget = document.querySelector<HTMLElement>(
      '.dl-rail [data-testid="desktop-layer-zone-dev"]',
    )!;
    expect(railTarget.getAttribute("data-drop-role")).toBe("zone");
    fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(railTarget, { buttons: 1, pointerId: 1, clientX: 30, clientY: 30 });
    await waitFor(() => expect(railTarget.getAttribute("data-drop-target")).toBe("true"));
    fireEvent.pointerUp(document, { pointerId: 1 });
    await waitFor(() =>
      expect(zoneOverridesReplace).toHaveBeenCalledWith({ "c:\\desktop\\note.txt": "dev" }),
    );
  });
});
