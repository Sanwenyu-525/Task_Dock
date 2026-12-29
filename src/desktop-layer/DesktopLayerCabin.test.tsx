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
    desktopLayerCloseCabin: (revision?: string) => closeCabin(revision),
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

import type { DesktopFiles, DesktopLayerStatus } from "../lib/bridge/desktopLayer";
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

  it("桌面搜索入口只展示统一搜索，管理入口回到原桌面舱；明确目标打开清除旧查询", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    const root = screen.getByTestId("desktop-layer-cabin");
    const handler = listen.mock.calls.find(([name]) => name === "desktop-layer://cabin")![1] as (event: { payload: unknown }) => void;
    const emit = (focus_search: boolean, zone: string | null = null) => act(async () => {
      handler({ payload: { open: true, reason: "layer", focus_search, zone, panel: null } });
    });
    await emit(true);
    expect(root.getAttribute("data-mode")).toBe("search");
    expect(screen.queryByTestId("desktop-layer-cabin-grid")).toBeNull();
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    const input = screen.getByTestId("desktop-layer-cabin-search") as HTMLInputElement;
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.change(input, { target: { value: "周报" } });
    await waitFor(() => expect(globalSearch).toHaveBeenCalledWith("周报", null, 6));
    await screen.findByTestId("desktop-layer-cabin-search-results");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.value).toBe("");
    expect(screen.queryByTestId("desktop-layer-cabin-grid")).toBeNull();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-show-management"));
    expect(root.getAttribute("data-mode")).toBe("cabin");
    await screen.findByTestId("desktop-layer-cabin-grid");
    fireEvent.change(input, { target: { value: "周报" } });
    await emit(false, "apps");
    expect(input.value).toBe("");
    await screen.findByTestId("desktop-layer-cabin-grid");
    expect(screen.queryByTestId("desktop-layer-cabin-search-results")).toBeNull();
    await emit(true);
    fireEvent.keyDown(input, { key: "Escape" });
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

describe("shortcut-display R1 real cabin", () => {
  it("常用应用网格显示简称且双击打开真实.lnk路径", async () => {
    render(<DesktopLayerCabin />);
    const root = await screen.findByTestId("desktop-layer-cabin");
    await waitFor(() => expect(root.hasAttribute("data-open")).toBe(true));
    await screen.findByTestId("desktop-layer-cabin-grid");
    // Open the actual apps capsule entry; the initial zone must be chosen
    // from the native cabin event, not from a premature boot-time click.
    const call = listen.mock.calls.find(([name]) => name === "desktop-layer://cabin");
    expect(call).toBeTruthy();
    const handler = call![1] as (event: { payload: unknown }) => void;
    await act(async () => {
      handler({payload:{open:true,reason:"layer",focus_search:false,zone:"apps",panel:null}});
    });
    const cell = await waitFor(() => {
      expect(screen.getByTestId("desktop-layer-cabin-zone-apps").getAttribute("aria-pressed")).toBe("true");
      const node = screen.getAllByTestId("desktop-layer-cabin-file").find(
        (entry) => entry.getAttribute("title") === "C:/Desktop/钉钉.lnk",
      );
      expect(node).toBeTruthy();
      return node!;
    });
    const label = cell.querySelector(".dlc-file-name")?.textContent;
    expect(cell.getAttribute("title")).toBe("C:/Desktop/钉钉.lnk");
    fireEvent.doubleClick(cell);
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith("C:/Desktop/钉钉.lnk"));
    expect(label).toBe("钉钉");
  });
  it("最近文件显示简称，但打开保持原路径", async () => {
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    const row = await waitFor(() => {
      const node = document.querySelector<HTMLButtonElement>('.dlc-recent[title="C:/Desktop/钉钉.lnk"]');
      expect(node).not.toBeNull();
      return node!;
    });
    const label = row.querySelector(".dlc-recent-name")?.textContent;
    fireEvent.click(row);
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith("C:/Desktop/钉钉.lnk"));
    expect(label).toBe("钉钉");
  });
  it("搜索原始扩展名仍命中，结果显示简称并仅打开原路径", async () => {
    globalSearch.mockResolvedValue({query:".lnk",groups:[],total_returned:0});
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-grid");
    fireEvent.change(screen.getByTestId("desktop-layer-cabin-search"), {target:{value:".lnk"}});
    const row = await screen.findByTestId("desktop-layer-cabin-result-0");
    const label = row.querySelector(".dlc-result-text b")?.textContent;
    fireEvent.click(row);
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith("C:/Desktop/钉钉.lnk"));
    expect(label).toBe("钉钉");
  });
});


describe("cabin-zone-intent R1 actual runtime", () => {
  function delayed<T>() {
    let resolve!: (value:T) => void;
    const promise = new Promise<T>(done => { resolve = done; });
    return {promise, resolve};
  }
  const files: DesktopFiles = {
    user_desktop:"C:/Desktop",public_desktop:null,
    items:[
      {id:"d1",name:"Task_Dock",path:"C:/Desktop/Task_Dock",is_dir:true,ext:"",size:0,modified_ms:300,zone:"dev"},
      {id:"d2",name:"report.md",path:"C:/Desktop/report.md",is_dir:false,ext:"md",size:12,modified_ms:200,zone:"docs"},
      {id:"d3",name:"钉钉.lnk",path:"C:/Desktop/钉钉.lnk",is_dir:false,ext:"lnk",size:12,modified_ms:100,zone:"apps"},
    ],
  };
  const rawByZone = {docs:"C:/Desktop/report.md",dev:"C:/Desktop/Task_Dock",apps:"C:/Desktop/钉钉.lnk"} as const;
  type FixtureZone = keyof typeof rawByZone;
  async function emitCabin(open:boolean,zone:FixtureZone|null=null) {
    const calls = await waitFor(() => {
      const call = listen.mock.calls.find(([name]) => name === "desktop-layer://cabin");
      expect(call).toBeTruthy();
      return call!;
    });
    const handler = calls[1] as (event:{payload:unknown})=>void;
    await act(async()=>{handler({payload:{open,reason:"layer",focus_search:false,zone,panel:null}});});
  }
  async function waitOpen() {
    const root = await screen.findByTestId("desktop-layer-cabin");
    await waitFor(()=>expect(root.hasAttribute("data-open")).toBe(true));
    return root;
  }
  async function waitZone(zone:FixtureZone) {
    await waitFor(()=>{
      expect(screen.getByTestId("desktop-layer-cabin-zone-"+zone).getAttribute("aria-pressed")).toBe("true");
      const item = screen.getAllByTestId("desktop-layer-cabin-file").find(el=>el.getAttribute("title")===rawByZone[zone]);
      expect(item).toBeTruthy();
    });
  }
  async function selectZone(zone:FixtureZone) {
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-"+zone));
    await waitZone(zone);
  }
  function nativeStatus(revision: string, open: boolean, focusSearch=false, zone: string | null=null, panel: "note" | "shelf" | null=null): DesktopLayerStatus {
    return { ...RUNNING, cabin_open: open, cabin_intent: { revision, open, focus_search: focusSearch, zone, panel } };
  }
  async function emitRevision(revision: string, open: boolean, focusSearch=false, zone: string | null=null, panel: "note" | "shelf" | null=null) {
    const call = listen.mock.calls.find(([name]) => name === "desktop-layer://cabin")!;
    const handler = call[1] as (event: { payload: unknown }) => void;
    await act(async () => handler({ payload: { revision, open, focus_search: focusSearch, zone, panel } }));
  }
  it("冷启动错过事件，从原生 status 恢复快速搜索，并忽略同代重复与更旧关闭", async () => {
    status.mockResolvedValue(nativeStatus("9007199254740993",true,true));
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    const root=screen.getByTestId("desktop-layer-cabin");
    const input=screen.getByTestId("desktop-layer-cabin-search") as HTMLInputElement;
    expect(root.getAttribute("data-mode")).toBe("search");
    fireEvent.change(input,{target:{value:"周报"}});
    await emitRevision("9007199254740993",true,true);
    await emitRevision("9007199254740992",false);
    expect(input.value).toBe("周报");
    expect(root.hasAttribute("data-open")).toBe(true);
    // Newer intent, including an explicit full-cabin target, clears old query.
    await emitRevision("9007199254740994",true,false,"apps");
    expect(input.value).toBe("");
    expect(root.getAttribute("data-mode")).toBe("cabin");
    await waitZone("apps");
  });

  it("冷启动快照直达暂存托盘，重复同代事件不改变用户手动收起", async () => {
    status.mockResolvedValue(nativeStatus("8",true,false,null,"shelf"));
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-tray");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-shelf-btn"));
    expect(screen.queryByTestId("desktop-layer-cabin-tray")).toBeNull();
    await emitRevision("8",true,false,null,"shelf");
    expect(screen.queryByTestId("desktop-layer-cabin-tray")).toBeNull();
  });

  it("旧文件打开异步完成，不能再发关闭当前新搜索意图的 IPC", async () => {
    const pending=delayed<void>();
    fsOpen.mockReturnValueOnce(pending.promise);
    status.mockResolvedValue(nativeStatus("10",true,true));
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    fireEvent.change(screen.getByTestId("desktop-layer-cabin-search"),{target:{value:"report"}});
    await screen.findByText("report.md",{exact:true});
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-result-0"));
    await waitFor(()=>expect(fsOpen).toHaveBeenCalledWith("C:/Desktop/report.md"));
    await emitRevision("11",true,true);
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    await act(async()=>{pending.resolve();});
    expect(closeCabin).not.toHaveBeenCalled();
    expect(screen.getByTestId("desktop-layer-cabin").getAttribute("data-mode")).toBe("search");
  });

  it("关闭携带精确意图 revision；旧关闭回执到达时不覆盖更新开舱", async () => {
    const reply=delayed<DesktopLayerStatus>();
    status.mockResolvedValue(nativeStatus("12",true,true));
    closeCabin.mockReturnValueOnce(reply.promise);
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-close"));
    await waitFor(()=>expect(closeCabin).toHaveBeenCalledWith("12"));
    await emitRevision("14",true,false,"apps");
    await waitZone("apps");
    await act(async()=>{reply.resolve(nativeStatus("13",false));});
    expect(screen.getByTestId("desktop-layer-cabin").hasAttribute("data-open")).toBe(true);
    await waitZone("apps");
  });

  it("关闭失败读回同代仍打开，不把 IPC 失败伪装成成功", async () => {
    status.mockResolvedValue(nativeStatus("16",true,true));
    closeCabin.mockRejectedValueOnce(new Error("fixture close failed"));
    render(<DesktopLayerCabin />);
    await screen.findByTestId("desktop-layer-cabin-search-hint");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-close"));
    await waitFor(()=>expect(status).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("desktop-layer-cabin").hasAttribute("data-open")).toBe(true);
    expect(screen.getByTestId("desktop-layer-cabin").getAttribute("data-mode")).toBe("search");
    closeCabin.mockResolvedValueOnce(nativeStatus("17",false));
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-close"));
    await waitFor(()=>expect(closeCabin).toHaveBeenCalledTimes(2));
    expect(closeCabin.mock.calls[1]).toEqual(["16"]);
    await waitFor(()=>expect(screen.getByTestId("desktop-layer-cabin").hasAttribute("data-open")).toBe(false));
  });

  it("真实开舱事件与用户主动分区确定后，较早初始status不能关闭已打开舱或复位选择",async()=>{
    const initial=delayed<DesktopLayerStatus>();
    status.mockReturnValueOnce(initial.promise);
    render(<DesktopLayerCabin />);
    await emitCabin(true,"apps");const root=await waitOpen();await waitZone("apps");
    await selectZone("dev");
    await act(async()=>{initial.resolve({...RUNNING,cabin_open:false});});
    expect(root.hasAttribute("data-open")).toBe(true);
    await waitZone("dev");
  });
  it("已打开后用户切换，下一次同名明确原生分区事件仍重新定位",async()=>{
    render(<DesktopLayerCabin />);await waitOpen();await screen.findByTestId("desktop-layer-cabin-grid");
    await emitCabin(true,"apps");await waitZone("apps");
    await selectZone("dev");
    await emitCabin(true,"apps");await waitZone("apps");
  });
  it("初读文件未返回时主动选分区，真实数据晚到不得覆盖该意图",async()=>{
    const list=delayed<DesktopFiles>();
    desktopFiles.mockReturnValueOnce(list.promise);
    render(<DesktopLayerCabin />);await waitOpen();
    await waitFor(()=>expect(desktopFiles).toHaveBeenCalled());
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-apps"));
    await waitFor(()=>expect(screen.getByTestId("desktop-layer-cabin-zone-apps").getAttribute("aria-pressed")).toBe("true"));
    await act(async()=>{list.resolve(files);});
    await waitZone("apps");
  });
  it("普通已开事件保留本代手动选择，关闭后普通重新开启依原默认规则定位文档",async()=>{
    render(<DesktopLayerCabin />);await waitOpen();await screen.findByTestId("desktop-layer-cabin-grid");
    await emitCabin(true,"apps");await waitZone("apps");
    await selectZone("dev");
    await emitCabin(true,null);await waitZone("dev");
    await emitCabin(false,null);
    expect(screen.getByTestId("desktop-layer-cabin").hasAttribute("data-open")).toBe(false);
    await emitCabin(true,null);await waitOpen();await waitZone("docs");
  });
  it("场景隐藏当前分区时按既有顺序回退，恢复日常保持已经有效的分区",async()=>{
    render(<DesktopLayerCabin />);await waitOpen();await screen.findByTestId("desktop-layer-cabin-grid");
    await emitCabin(true,"docs");await waitZone("docs");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-scene-coding"));
    await waitFor(()=>expect(screen.getByTestId("desktop-layer-cabin").getAttribute("data-scene")).toBe("coding"));
    expect(screen.queryByTestId("desktop-layer-cabin-zone-docs")).toBeNull();
    await waitZone("dev");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-scene-daily"));
    await waitFor(()=>expect(screen.getByTestId("desktop-layer-cabin").getAttribute("data-scene")).toBe("daily"));
    await waitZone("dev");
  });
  it("较早关闭操作的延迟响应不能再关闭后续真实重新开舱",async()=>{
    const reply=delayed<DesktopLayerStatus>();
    closeCabin.mockReturnValueOnce(reply.promise);
    render(<DesktopLayerCabin />);await waitOpen();await screen.findByTestId("desktop-layer-cabin-grid");
    await emitCabin(true,"apps");await waitZone("apps");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-close"));
    await waitFor(()=>expect(closeCabin).toHaveBeenCalledTimes(1));
    await emitCabin(false,null);
    await emitCabin(true,"dev");const root=await waitOpen();await waitZone("dev");
    await act(async()=>{reply.resolve({...RUNNING,cabin_open:false});});
    expect(root.hasAttribute("data-open")).toBe(true);
    await waitZone("dev");
  });
  it("场景切换请求失败不吞掉仍然真实有效的初始场景读回",async()=>{
    const initial=delayed<DesktopLayerStatus>();
    status.mockReturnValueOnce(initial.promise);
    setScene.mockRejectedValueOnce(new Error("synthetic scene error"));
    render(<DesktopLayerCabin />);
    await emitCabin(true,"docs");await waitOpen();await waitZone("docs");
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-scene-coding"));
    await waitFor(()=>expect(setScene).toHaveBeenCalledWith("coding"));
    await act(async()=>{initial.resolve({...RUNNING,scene:"writing"});});
    await waitFor(()=>expect(screen.getByTestId("desktop-layer-cabin").getAttribute("data-scene")).toBe("writing"));
    await waitZone("docs");
  });
});
