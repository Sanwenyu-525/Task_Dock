//! R27 actual cabin entry point with independent backend contract fixtures (not native IPC).
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const listen = vi.fn();
const status = vi.fn();
const setScene = vi.fn();
const closeCabin = vi.fn();
const desktopFiles = vi.fn();
const partitionMutate = vi.fn();
const zoneReplace = vi.fn();
const orderReplace = vi.fn();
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
    desktopLayerPartitionMutate: (...args: unknown[]) => partitionMutate(...args),
    desktopLayerZoneOverridesReplace: (...args: unknown[]) => zoneReplace(...args),
    desktopLayerItemOrderReplace: (...args: unknown[]) => orderReplace(...args),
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

import type { DesktopFiles, DesktopLayerStatus, DesktopPartition, DesktopPartitionOperation, DesktopPartitionReceipt } from "../lib/bridge/desktopLayer";
import DesktopLayerCabin from "./DesktopLayerCabin";
import { useIconDrag } from "./useIconDrag";
import { useCabinDrag } from "./cabin/useCabinDrag";
import { partitionCatalog, partitionGestureChanged } from "./partitionCatalog";
import { layoutReorderTicket, layoutUndoTicket, replaceLayoutOrder } from "./desktopLayoutContract";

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
  partitionMutate.mockReset(); zoneReplace.mockReset(); orderReplace.mockReset();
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


const customId = "custom-4c86a5ce-97d8-4fd5-a6c0-0d9c2b15ff20" as const;
const name = "项目资料";
const path = "C:/Desktop/report.md";
const normalized = String.raw`c:\desktop\report.md`;
const offline = String.raw`c:\desktop\offline.md`;
const builtin: DesktopPartition[] = [
  { id: "dev", kind: "builtin", label_key: "desktopLayer.cabin.zone.dev", name: null, visible_scenes: ["daily", "coding"] },
  { id: "docs", kind: "builtin", label_key: "desktopLayer.cabin.zone.docs", name: null, visible_scenes: ["daily", "writing"] },
  { id: "apps", kind: "builtin", label_key: "desktopLayer.cabin.zone.apps", name: null, visible_scenes: ["daily", "coding", "writing"] },
  { id: "inbox", kind: "builtin", label_key: "desktopLayer.cabin.zone.inbox", name: null, visible_scenes: ["daily", "coding", "writing"] },
];
function modern(rev: string, version: 1 | 2, custom: string | null, assigned = false): DesktopFiles {
  return {
    user_desktop: "C:/Desktop", public_desktop: null,
    items: [{ id: "report", name: "report.md", path, is_dir: false, ext: "md", size: 12, modified_ms: 30,
      auto_zone: "docs", zone: assigned ? customId : "docs" }],
    zone_schema_version: version, supports_partition_mutation: true,
    partition_catalog: [...builtin, ...(custom === null ? [] : [{
      id: customId, kind: "custom" as const, label_key: null, name: custom, visible_scenes: ["daily", "coding", "writing"] as DesktopPartition["visible_scenes"],
    }])],
    layout_revisions: { zone_overrides: rev, item_order: "order-0", view_prefs: "view-0" },
    zone_overrides: assigned ? { [normalized]: customId, [offline]: customId } : {},
    item_order: [normalized], listing_complete: true, listing_truncated: false, listing_read_errors: 0,
  };
}
function serverRead(initial: DesktopFiles) {
  let current = initial;
  desktopFiles.mockImplementation(async () => structuredClone(current));
  return { get: () => current, set: (value: DesktopFiles) => { current = value; } };
}
async function openManage() {
  fireEvent.click(await screen.findByRole("button", { name: "管理分区" }));
  return screen.getByRole("dialog", { name: "管理分区" });
}
function closeManage(dialog: HTMLElement) {
  const buttons = within(dialog).getAllByRole("button", { name: "关闭" });
  fireEvent.click(buttons[buttons.length - 1]);
}
function receipt(files: DesktopFiles, created_id: DesktopPartitionReceipt["created_id"] = null, affected_assignment_count = 0): DesktopPartitionReceipt {
  return { files, created_id, affected_assignment_count, changed: true };
}

describe("R27 real cabin partition workflow", () => {
  it("旧二进制保留四分区，未支持CRUD时没有伪入口", async () => {
    render(<DesktopLayerCabin />);
    await waitFor(() => expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("report.md"));
    expect(screen.getByTestId("desktop-layer-cabin-zone-dev")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-cabin-zone-inbox")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "管理分区" })).toBeNull();
    expect(partitionMutate).not.toHaveBeenCalled();
  });
  it("V1真实入口新建，仅权威回执ID可见，重复点击不重复写", async () => {
    const server = serverRead(modern("zone-1", 1, null));
    let finish!: (value: DesktopPartitionReceipt) => void;
    partitionMutate.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    render(<DesktopLayerCabin />);
    const dialog = await openManage();
    fireEvent.click(within(dialog).getByRole("button", { name: "新建分区" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "分区名称" }), { target: { value: name } });
    const save = within(dialog).getByRole("button", { name: "保存" });
    fireEvent.click(save); fireEvent.click(save);
    expect(partitionMutate).toHaveBeenCalledTimes(1);
    expect(partitionMutate).toHaveBeenCalledWith("zone-1", { type: "create", name });
    expect(screen.queryByTestId(`desktop-layer-cabin-zone-${customId}`)).toBeNull();
    const next = modern("zone-2", 2, name);
    server.set(next);
    await act(async () => { finish(receipt(next, customId)); });
    await screen.findByTestId(`desktop-partition-row-${customId}`);
    closeManage(dialog);
    const zone = await screen.findByTestId(`desktop-layer-cabin-zone-${customId}`);
    fireEvent.click(zone);
    expect(zone.getAttribute("aria-pressed")).toBe("true");
  });

  it("重命名使用原ID/revision，保已有选中与真实关联", async () => {
    const server = serverRead(modern("zone-2", 2, name, true));
    partitionMutate.mockImplementation(async (_revision: string, op: DesktopPartitionOperation) => {
      expect(op.type).toBe("rename");
      const next = modern("zone-3", 2, "新名称", true);
      server.set(next); return receipt(next);
    });
    render(<DesktopLayerCabin />);
    const zone = await screen.findByTestId(`desktop-layer-cabin-zone-${customId}`);
    fireEvent.click(zone);
    await screen.findByTestId("desktop-layer-cabin-file");
    const dialog = await openManage();
    fireEvent.click(within(screen.getByTestId(`desktop-partition-row-${customId}`)).getByRole("button", { name: "重命名" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "分区名称" }), { target: { value: "新名称" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByTestId(`desktop-partition-row-${customId}`).textContent).toContain("新名称"));
    expect(partitionMutate).toHaveBeenCalledWith("zone-2", { type: "rename", id: customId, name: "新名称" });
    closeManage(dialog);
    expect(zone.getAttribute("aria-pressed")).toBe("true");
    expect(zone.textContent).toContain("新名称");
    expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("report.md");
  });

  it("删除确认包含offline归类，取消零写，确认后只回待整理并保文件", async () => {
    const initial = { ...modern("zone-2", 2, name, true), listing_complete: false, listing_truncated: true };
    const server = serverRead(initial);
    const next: DesktopFiles = { ...modern("zone-3", 2, null),
      items: [{ ...initial.items[0], zone: "inbox" }],
      zone_overrides: { [normalized]: "inbox", [offline]: "inbox" },
      listing_complete: false, listing_truncated: true };
    partitionMutate.mockImplementation(async () => { server.set(next); return receipt(next, null, 2); });
    render(<DesktopLayerCabin />);
    fireEvent.click(await screen.findByTestId(`desktop-layer-cabin-zone-${customId}`));
    const dialog = await openManage();
    const row = () => screen.getByTestId(`desktop-partition-row-${customId}`);
    expect(within(screen.getByTestId("desktop-partition-row-dev")).queryByRole("button", { name: "删除" })).toBeNull();
    fireEvent.click(within(row()).getByRole("button", { name: "删除" }));
    expect(dialog.textContent).toContain("2 条已保存的归类");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(partitionMutate).not.toHaveBeenCalled();
    fireEvent.click(within(row()).getByRole("button", { name: "删除" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除分区" }));
    await waitFor(() => expect(screen.queryByTestId(`desktop-partition-row-${customId}`)).toBeNull());
    expect(partitionMutate).toHaveBeenCalledWith("zone-2", { type: "delete", id: customId });
    expect(dialog.textContent).toContain("2 条归类已转到待整理");
    closeManage(dialog);
    await waitFor(() => expect(screen.getByTestId("desktop-layer-cabin-zone-inbox").getAttribute("aria-pressed")).toBe("true"));
    expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("report.md");
    expect(server.get().items[0].path).toBe(path);
  });

  it("删除预览失效时保原确认，不把新revision悄悄替换进去", async () => {
    const server = serverRead(modern("zone-2", 2, name, true));
    render(<DesktopLayerCabin />);
    const dialog = await openManage();
    fireEvent.click(within(screen.getByTestId(`desktop-partition-row-${customId}`)).getByRole("button", { name: "删除" }));
    server.set({ ...modern("zone-3", 2, name, true), zone_overrides: { [normalized]: customId, [offline]: customId, "another": customId } });
    const cb = listen.mock.calls.find(args => args[0] === "settings-changed")?.[1];
    expect(cb).toBeTypeOf("function");
    act(() => cb({ payload: { keys: ["desktop_layer_zone_overrides"] } }));
    await waitFor(() => expect((within(dialog).getByRole("button", { name: "确认删除分区" }) as HTMLButtonElement).disabled).toBe(true));
    expect(within(dialog).getByRole("alert").textContent).toContain("重新选择并核对");
    expect(partitionMutate).not.toHaveBeenCalled();
  });

  it("V2实际右键移动保全量旧override与exact codec；不使用真实文件移动", async () => {
    const start = { ...modern("zone-2", 2, name), zone_overrides: { [offline]: customId } };
    const server = serverRead(start);
    const next = modern("zone-3", 2, name, true);
    zoneReplace.mockImplementation(async () => { server.set(next); return next; });
    render(<DesktopLayerCabin />);
    const file = await screen.findByTestId("desktop-layer-cabin-file");
    fireEvent.contextMenu(file, { clientX: 120, clientY: 120 });
    const menu = screen.getByTestId("desktop-layer-cabin-file-menu");
    const target = within(menu).getByRole("menuitem", { name });
    fireEvent.click(target);
    await waitFor(() => expect(zoneReplace).toHaveBeenCalledWith({ [offline]: customId, [normalized]: customId }, "zone-2", 2));
    expect(partitionMutate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId(`desktop-layer-cabin-zone-${customId}`));
    expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("report.md");
  });

  it("未知写结果不显示成功或盲目重试，等待权威刷新", async () => {
    const initial = modern("zone-1", 1, null);
    const server = serverRead(initial);
    let refreshDone!: (value: DesktopFiles) => void;
    partitionMutate.mockRejectedValueOnce(new Error("transport closed"));
    render(<DesktopLayerCabin />);
    const dialog = await openManage();
    desktopFiles.mockImplementation(() => new Promise(resolve => { refreshDone = resolve; }));
    fireEvent.click(within(dialog).getByRole("button", { name: "新建分区" }));
    fireEvent.change(within(dialog).getByRole("textbox", { name: "分区名称" }), { target: { value: name } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await within(dialog).findByRole("alert");
    const create = within(dialog).getByRole("button", { name: "新建分区" }) as HTMLButtonElement;
    expect(create.disabled).toBe(true);
    fireEvent.click(create);
    expect(partitionMutate).toHaveBeenCalledTimes(1);
    expect(dialog.textContent).not.toContain("分区已保存");
    await waitFor(() => expect(refreshDone).toBeTypeOf("function"));
    const next = modern("zone-2", 2, name);
    server.set(next);
    await act(async () => refreshDone(next));
    await screen.findByTestId(`desktop-partition-row-${customId}`);
    expect(partitionMutate).toHaveBeenCalledTimes(1);
  });
});

describe("R27 V2 catalog/receipt and actual drag hook", () => {
  it("显式未知schema和悬空归类不回旧协议，旧四区仍是有效兼容", () => {
    const v2 = modern("zone-2", 2, name);
    expect(partitionCatalog(v2).mode).toBe("v2");
    expect(partitionCatalog({ ...v2, zone_schema_version: null }).mode).toBe("invalid");
    expect(partitionCatalog({ ...v2, zone_overrides: { [offline]: "custom-absent" } }).mode).toBe("invalid");
    expect(partitionCatalog({ items: [], user_desktop: null, public_desktop: null }).mode).toBe("legacy");
    expect(partitionGestureChanged(v2, modern("zone-3", 2, name))).toBe(true);
  });
  it("重排及撤销使用同一权威回执中的order与zone两张票", async () => {
    const source = modern("zone-2", 2, name);
    const ticket = layoutReorderTicket(source);
    const next = { ...source, layout_revisions: { ...source.layout_revisions!, item_order: "order-1" } };
    orderReplace.mockResolvedValue(next);
    await replaceLayoutOrder([normalized], ticket, "reorder");
    expect(orderReplace).toHaveBeenCalledWith([normalized], "order-0", "reorder", 2, "zone-2");
    const undo = layoutUndoTicket(ticket, next, "item_order");
    expect(undo).not.toBeNull();
    await replaceLayoutOrder([normalized], undo!, "restore");
    expect(orderReplace).toHaveBeenLastCalledWith([normalized], "order-1", "restore", 2, "zone-2");
  });
  const moved = vi.fn(), stale = vi.fn();
  const callbacks = { enabled: true, onReorder: () => {}, onMoveFolder: () => {}, onShelf: () => {}, onDragOut: () => {},
    onMoveZone: moved, onStaleLayout: stale, resolvePaths: () => [path] };
  type DragProps = { files: DesktopFiles };
  function IconHarness({ files }: DragProps) {
    const api = useIconDrag({ ...callbacks, files });
    return <><button data-testid="source" onPointerDown={event => api.onItemPointerDown(files.items[0], event)}>源</button>
      <button data-testid="target" data-zone={customId} data-drop-role="zone"
        data-active={api.drag?.target?.kind === "zone"}>目标</button></>;
  }
  function CabinHarness({ files }: DragProps) {
    const api = useCabinDrag({ ...callbacks, files });
    return <><button data-testid="source" onPointerDown={event => api.onItemPointerDown(files.items[0], event)}>源</button>
      <button data-testid="target" data-zone={customId} data-drop-role="zone"
        data-active={api.drag?.target?.kind === "zone"}>目标</button></>;
  }
  for (const [label, Harness] of [["图标面", IconHarness], ["桌面舱", CabinHarness]] as const) {
    it(`${label}真实指针落点识别合法custom，原票不变可归类`, async () => {
      moved.mockClear(); stale.mockClear();
      render(<Harness files={modern("zone-2", 2, name)} />);
      const source = screen.getByTestId("source"), target = screen.getByTestId("target");
      fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(target, { buttons: 1, pointerId: 1, clientX: 60, clientY: 60 });
      await waitFor(() => expect(target.getAttribute("data-active")).toBe("true"));
      fireEvent.pointerUp(target, { pointerId: 1 });
      expect(moved).toHaveBeenCalledWith([path], customId);
      expect(stale).not.toHaveBeenCalled();
    });
    it(`${label}在真实指针手势中catalog变化时取消，禁止旧意图换新票`, async () => {
      moved.mockClear(); stale.mockClear();
      const sourceView = render(<Harness files={modern("zone-2", 2, name)} />);
      const source = screen.getByTestId("source"), target = screen.getByTestId("target");
      fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerMove(target, { buttons: 1, pointerId: 1, clientX: 60, clientY: 60 });
      await waitFor(() => expect(target.getAttribute("data-active")).toBe("true"));
      sourceView.rerender(<Harness files={modern("zone-3", 2, "改名")} />);
      fireEvent.pointerUp(target, { pointerId: 1 });
      expect(stale).toHaveBeenCalledTimes(1);
      expect(moved).not.toHaveBeenCalled();
    });
  }
});
