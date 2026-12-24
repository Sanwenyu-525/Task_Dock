//! 桌面舱页面：真实数据加载、分区切换、暂存托盘、专注入口与搜索结果跳转。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const listen = vi.fn();
const status = vi.fn();
const setScene = vi.fn();
const closeCabin = vi.fn();
const desktopFiles = vi.fn();
const metrics = vi.fn();
const agenda = vi.fn();
const focusSnapshot = vi.fn();
const focusStart = vi.fn();
const focusFinish = vi.fn();
const openInWorkbench = vi.fn();
const fsOpen = vi.fn();
const fsThumbnail = vi.fn();
const shelfList = vi.fn();
const shelfOpenItem = vi.fn();
const toggleTask = vi.fn();
const navNavigate = vi.fn();
const globalSearch = vi.fn();

vi.mock("@tauri-apps/api/event", () => ({
  listen: (...args: unknown[]) => listen(...(args as [])),
}));
vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerStatus: () => status(),
    desktopLayerSetScene: (scene: string) => setScene(scene),
    desktopLayerCloseCabin: () => closeCabin(),
    desktopLayerDesktopFiles: () => desktopFiles(),
    desktopLayerMetrics: () => metrics(),
    desktopLayerAgenda: (month?: string) => agenda(month),
    desktopLayerFocusSnapshot: () => focusSnapshot(),
    desktopLayerFocusStart: () => focusStart(),
    desktopLayerFocusFinish: () => focusFinish(),
    desktopLayerOpenInWorkbench: (target: unknown, requestId: number) => openInWorkbench(target, requestId),
  };
});
vi.mock("../lib/bridge/files", () => ({
  fsOpen: (path: string) => fsOpen(path),
  fsThumbnail: (path: string, px: number, iconFallback?: boolean) => fsThumbnail(path, px, iconFallback),
}));
vi.mock("../lib/bridge/shelf", () => ({
  shelfList: (opts?: unknown) => shelfList(opts),
  shelfOpenItem: (id: string) => shelfOpenItem(id),
}));
vi.mock("../lib/bridge/tasks", () => ({
  toggleTask: (id: string) => toggleTask(id),
}));
vi.mock("../lib/navigation", () => ({
  navNavigate: (targetId: string, options?: unknown) => navNavigate(targetId, options),
}));
vi.mock("../lib/globalSearchBridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/globalSearchBridge")>();
  return { ...actual, globalSearch: (...args: unknown[]) => globalSearch(...args) };
});

import type { DesktopLayerStatus } from "../lib/bridge/desktopLayer";
import DesktopLayerCabin from "./DesktopLayerCabin";

const RUNNING: DesktopLayerStatus = {
  supported: true,
  enabled: true,
  desired: true,
  hidden: false,
  desktop_foreground: true,
  watcher_active: true,
  work_area: [0, 0, 1920, 1040],
  scene: "daily",
  cabin_open: true,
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

function shelfItem(id: string, name: string) {
  return {
    id,
    kind: "file",
    display_name: name,
    source_kind: "manual",
    storage_mode: "reference",
    original_path: "C:/Users/ASUS/Desktop/a.md",
    managed_path: null,
    content: null,
    byte_size: 12,
    file_ext: "md",
    favorite: false,
    pinned: false,
    exists_state: "ok",
    group_id: null,
    scene_id: null,
    origin: null,
    note: "",
    expire_at: null,
    created_at: "2026-12-19T08:00:00Z",
    updated_at: "2026-12-19T08:00:00Z",
  };
}

beforeEach(() => {
  listen.mockReset();
  listen.mockResolvedValue(() => {});
  status.mockReset();
  status.mockResolvedValue(RUNNING);
  setScene.mockReset();
  setScene.mockImplementation((scene: string) => Promise.resolve({ ...RUNNING, scene }));
  closeCabin.mockReset();
  closeCabin.mockResolvedValue({ ...RUNNING, cabin_open: false });
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue({
    items: [
      { id: "d1", name: "Task_Dock", path: "C:/Desktop/Task_Dock", is_dir: true, ext: "", size: 0, modified_ms: 300, zone: "dev" },
      { id: "d2", name: "report.md", path: "C:/Desktop/report.md", is_dir: false, ext: "md", size: 12, modified_ms: 200, zone: "docs" },
      { id: "d3", name: "钉钉.lnk", path: "C:/Desktop/钉钉.lnk", is_dir: false, ext: "lnk", size: 12, modified_ms: 100, zone: "apps" },
    ],
    user_desktop: "C:/Desktop",
    public_desktop: null,
  });
  metrics.mockReset();
  metrics.mockResolvedValue({
    cpu_percent: 32,
    memory_percent: 46,
    memory_used_bytes: 8 * 1024 ** 3,
    memory_total_bytes: 16 * 1024 ** 3,
    disk_percent: 61,
    disk_label: "C: 系统",
    disk_used_bytes: 100 * 1024 ** 3,
    disk_total_bytes: 200 * 1024 ** 3,
  });
  const now = new Date();
  const due = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 0, 0);
  agenda.mockReset();
  agenda.mockResolvedValue({
    month: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`,
    tasks: [
      { id: "t1", title: "写周报", due_at: due.toISOString(), status: "todo", priority: 0, category: "work" },
    ],
    notifications: [],
  });
  focusSnapshot.mockReset();
  focusSnapshot.mockResolvedValue(FOCUS_IDLE);
  focusStart.mockReset();
  focusStart.mockResolvedValue({
    ...FOCUS_IDLE,
    active: {
      id: "f1",
      kind: "focus",
      state: "focusing",
      task_id: null,
      task_title: "",
      task_deleted: false,
      planned_seconds: 1500,
      extension_seconds: 0,
      accumulated_ms: 0,
      remaining_ms: 1_500_000,
      started_at: due.toISOString(),
      running_since: due.toISOString(),
      paused_at: null,
      pause_reason: null,
      round_index: 1,
      clock_jumps: 0,
    },
  });
  focusFinish.mockReset();
  focusFinish.mockResolvedValue(FOCUS_IDLE);
  openInWorkbench.mockReset();
  openInWorkbench.mockResolvedValue({ request_id: 1, created: false });
  fsOpen.mockReset();
  fsOpen.mockResolvedValue(undefined);
  fsThumbnail.mockReset();
  fsThumbnail.mockResolvedValue(null);
  shelfList.mockReset();
  shelfList.mockResolvedValue({ items: [shelfItem("s1", "会议纪要.md")], total: 1 });
  shelfOpenItem.mockReset();
  shelfOpenItem.mockResolvedValue(undefined);
  toggleTask.mockReset();
  toggleTask.mockResolvedValue({ id: "t1" });
  navNavigate.mockReset();
  navNavigate.mockResolvedValue({ success: true });
  globalSearch.mockReset();
  globalSearch.mockResolvedValue({
    query: "周报",
    groups: [
      {
        category: "tasks",
        has_more: false,
        items: [
          {
            id: "t1",
            category: "tasks",
            kind: "task",
            title: "写周报",
            subtitle: "工作",
            snippet: "今天截止",
            occurred_at: null,
            status: "todo",
            priority: 0,
            target_id: "t1",
            parent_id: null,
            workspace_project_id: null,
          },
        ],
      },
    ],
    total_returned: 1,
  });
});

afterEach(() => cleanup());

describe("DesktopLayerCabin", () => {
  it("加载真实分区视图、待办与系统状态，切分区显示对应文件", async () => {
    render(<DesktopLayerCabin />);
    const root = await screen.findByTestId("desktop-layer-cabin");
    await waitFor(() => expect(root.hasAttribute("data-open")).toBe(true));
    const grid = await screen.findByTestId("desktop-layer-cabin-grid");
    expect(grid.textContent).toContain("report.md");
    expect(grid.textContent).not.toContain("Task_Dock");
    expect(screen.getByTestId("desktop-layer-cabin-zone-docs").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("写周报")).toBeTruthy();
    expect(screen.getByText("32%")).toBeTruthy();

    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-dev"));
    await waitFor(() => expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("Task_Dock"));
    expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).not.toContain("report.md");
  });

  it("桌面文件图标复用 fs_thumbnail 并请求真实 Shell 图标回退（iconFallback=true）", async () => {
    fsThumbnail.mockResolvedValue("data:image/png;base64,ICON");
    const originalObserver = globalThis.IntersectionObserver;
    class ImmediateObserver {
      root = null;
      rootMargin = "";
      thresholds = [];
      constructor(private readonly callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.callback([{ isIntersecting: true, target } as IntersectionObserverEntry], this as never);
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    }
    globalThis.IntersectionObserver = ImmediateObserver as unknown as typeof IntersectionObserver;
    try {
      render(<DesktopLayerCabin />);
      await screen.findByTestId("desktop-layer-cabin-grid");
      await waitFor(() =>
        expect(document.querySelectorAll(".dlc-file-icon img").length).toBeGreaterThan(0),
      );
      const srcs = Array.from(document.querySelectorAll(".dlc-file-icon img")).map((img) =>
        img.getAttribute("src"),
      );
      expect(srcs).toContain("data:image/png;base64,ICON");
      expect(fsThumbnail).toHaveBeenCalledWith("C:/Desktop/report.md", 64, true);
    } finally {
      globalThis.IntersectionObserver = originalObserver;
    }
  });

  it("打开暂存托盘并用现有 shelf_open_item 打开条目", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-shelf-btn"));
    const tray = await screen.findByTestId("desktop-layer-cabin-tray");
    expect(tray.textContent).toContain("会议纪要.md");
    const items = screen.getAllByTestId("desktop-layer-cabin-tray-item");
    fireEvent.click(items[0]);
    await waitFor(() => expect(shelfOpenItem).toHaveBeenCalledWith("s1"));
    await waitFor(() => expect(closeCabin).toHaveBeenCalled());
  });

  it("点击专注入口复用现有 focus_start 并切到专注场景", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-focus-btn"));
    await waitFor(() => expect(focusStart).toHaveBeenCalled());
    await waitFor(() => expect(setScene).toHaveBeenCalledWith("focus"));
  });

  it("搜索走 global_search，回车由统一导航队列打开任务", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    const input = screen.getByTestId("desktop-layer-cabin-search");
    fireEvent.change(input, { target: { value: "周报" } });
    await waitFor(() => expect(globalSearch).toHaveBeenCalledWith("周报", null, 6));
    await screen.findByTestId("desktop-layer-cabin-search-results");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(openInWorkbench).toHaveBeenCalled());
    const [target] = openInWorkbench.mock.calls[0];
    expect(target.tab).toBe("tasks");
    expect(target.locate.id).toBe("t1");
    await waitFor(() => expect(closeCabin).toHaveBeenCalled());
  });

  it("Esc 先清空搜索，再按一次收起桌面舱", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    const input = screen.getByTestId("desktop-layer-cabin-search");
    fireEvent.change(input, { target: { value: "周报" } });
    await waitFor(() => expect(globalSearch).toHaveBeenCalled());
    fireEvent.keyDown(input, { key: "Escape" });
    expect((input as HTMLInputElement).value).toBe("");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(closeCabin).toHaveBeenCalled());
  });

  it("panel=shelf 的开舱事件自动展开暂存托盘（普通重开不自动展开）", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    expect(screen.queryByTestId("desktop-layer-cabin-tray")).toBeNull();
    const call = listen.mock.calls.find(([name]) => name === "desktop-layer://cabin");
    expect(call).toBeTruthy();
    const handler = call![1] as (event: { payload: unknown }) => void;
    await act(async () => {
      handler({
        payload: { open: true, reason: "layer", focus_search: false, zone: null, panel: "shelf" },
      });
    });
    const tray = await screen.findByTestId("desktop-layer-cabin-tray");
    expect(tray.textContent).toContain("会议纪要.md");

    fireEvent.click(screen.getByTestId("desktop-layer-cabin-shelf-btn"));
    expect(screen.queryByTestId("desktop-layer-cabin-tray")).toBeNull();
    await act(async () => {
      handler({
        payload: { open: true, reason: "layer", focus_search: false, zone: null, panel: null },
      });
    });
    expect(screen.queryByTestId("desktop-layer-cabin-tray")).toBeNull();
  });
});