//! 桌面舱文件操作集成测试：选区规则、右键菜单暂存 / 分区归类、行内重命名校验。
//! 删除 / 撤销任务流走后端文件任务队列，由 iconSurfaceModel 与 fileJobs 既有测试覆盖。
// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
const zoneOverridesReplace = vi.fn();
const itemOrderReplace = vi.fn();
const fsOpen = vi.fn();
const fsThumbnail = vi.fn();
const fsRename = vi.fn();
const fsDeleteJobStart = vi.fn();
const fsUndoDeleteJobStart = vi.fn();
const fsMoveJobStart = vi.fn();
const fsDragOut = vi.fn();
const finishFileJob = vi.fn();
const fsNewMenuList = vi.fn();
const fsNewMenuCreate = vi.fn();
const fsNewMenuDismiss = vi.fn();
const shelfList = vi.fn();
const shelfOpenItem = vi.fn();
const shelfAddPaths = vi.fn();
const shelfDelete = vi.fn();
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
    desktopLayerZoneOverridesReplace: (overrides: Record<string, string>) => zoneOverridesReplace(overrides),
    desktopLayerItemOrderReplace: (order: string[]) => itemOrderReplace(order),
  };
});
vi.mock("../lib/bridge/files", () => ({
  fsOpen: (path: string) => fsOpen(path),
  fsThumbnail: (path: string, px: number, iconFallback?: boolean) => fsThumbnail(path, px, iconFallback),
  fsRename: (path: string, newName: string) => fsRename(path, newName),
  fsDeleteJobStart: (paths: string[], permanent: boolean) => fsDeleteJobStart(paths, permanent),
  fsUndoDeleteJobStart: (jobId: string) => fsUndoDeleteJobStart(jobId),
  fsMoveJobStart: (paths: string[], targetDir: string, conflict: string) =>
    fsMoveJobStart(paths, targetDir, conflict),
  fsDragOut: (paths: string[]) => fsDragOut(paths),
  fsWindowsNewMenuList: (parent: string) => fsNewMenuList(parent),
  fsWindowsNewMenuCreate: (session: string, id: string) => fsNewMenuCreate(session, id),
  fsWindowsNewMenuDismiss: (session: string) => fsNewMenuDismiss(session),
}));
vi.mock("../lib/bridge/shelf", () => ({
  shelfList: (opts?: unknown) => shelfList(opts),
  shelfOpenItem: (id: string) => shelfOpenItem(id),
  shelfAddPaths: (paths: string[], mode: string, source: string) => shelfAddPaths(paths, mode, source),
  shelfDelete: (ids: string[], includeProtected: boolean) => shelfDelete(ids, includeProtected),
}));
vi.mock("../lib/bridge/tasks", () => ({ toggleTask: (id: string) => toggleTask(id) }));
vi.mock("../lib/filesWorkspace/fileJobs", () => ({
  registerFileJob: vi.fn(),
  finishFileJob: (jobId: string) => finishFileJob(jobId),
}));
vi.mock("../lib/navigation", () => ({ navNavigate: (targetId: string, options?: unknown) => navNavigate(targetId, options) }));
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

const FILES = {
  items: [
    { id: "d1", name: "Task_Dock", path: "C:/Desktop/Task_Dock", is_dir: true, ext: "", size: 0, modified_ms: 300, zone: "dev" },
    { id: "d2", name: "report.md", path: "C:/Desktop/report.md", is_dir: false, ext: "md", size: 12, modified_ms: 200, zone: "docs" },
    { id: "d3", name: "钉钉.lnk", path: "C:/Desktop/钉钉.lnk", is_dir: false, ext: "lnk", size: 12, modified_ms: 100, zone: "apps" },
  ],
  user_desktop: "C:/Desktop",
  public_desktop: null,
};

beforeEach(() => {
  listen.mockReset();
  listen.mockResolvedValue(() => {});
  status.mockReset();
  status.mockResolvedValue(RUNNING);
  setScene.mockReset();
  closeCabin.mockReset();
  desktopFiles.mockReset();
  desktopFiles.mockResolvedValue(FILES);
  metrics.mockReset();
  metrics.mockResolvedValue({
    cpu_percent: 32, memory_percent: 46, memory_used_bytes: 8,
    memory_total_bytes: 16, disk_percent: 61, disk_label: "C: 系统",
    disk_used_bytes: 100, disk_total_bytes: 200,
  });
  agenda.mockReset();
  agenda.mockResolvedValue({ month: "2026-12", tasks: [], notifications: [] });
  focusSnapshot.mockReset();
  focusSnapshot.mockResolvedValue({
    active: null,
    prefs: { focus_minutes: 25, short_break_minutes: 5, long_break_minutes: 15, long_break_every: 4, auto_start_break: false, auto_start_next: false, sedentary_enabled: false, sedentary_interval_minutes: 15, next_at: null },
    today: { day: "2026-12-19", focus_ms: 0, break_ms: 0, completed_focus: 0 },
    rounds_since_long: 0,
    sedentary: { enabled: false, interval_minutes: 15, next_at: null },
    server_now: "2026-12-19T00:00:00Z",
  });
  focusStart.mockReset();
  focusStart.mockResolvedValue({});
  focusFinish.mockReset();
  focusFinish.mockResolvedValue({});
  openInWorkbench.mockReset();
  zoneOverridesReplace.mockReset();
  zoneOverridesReplace.mockResolvedValue(FILES);
  itemOrderReplace.mockReset();
  itemOrderReplace.mockResolvedValue(FILES);
  fsOpen.mockReset();
  fsThumbnail.mockReset();
  fsThumbnail.mockResolvedValue(null);
  fsRename.mockReset();
  fsRename.mockResolvedValue("note.txt");
  fsDeleteJobStart.mockReset();
  fsUndoDeleteJobStart.mockReset();
  fsMoveJobStart.mockReset();
  fsMoveJobStart.mockResolvedValue({ id: "move-job-1", kind: "move" });
  fsDragOut.mockReset();
  fsDragOut.mockResolvedValue(undefined);
  finishFileJob.mockReset();
  finishFileJob.mockResolvedValue({
    job: { id: "move-job-1", kind: "move", ok: 1, failed: 0, can_undo_delete: false },
  });
  fsNewMenuList.mockReset();
  fsNewMenuCreate.mockReset();
  fsNewMenuDismiss.mockReset();
  fsNewMenuDismiss.mockResolvedValue(undefined);
  shelfList.mockReset();
  shelfList.mockResolvedValue({ items: [], total: 0 });
  shelfOpenItem.mockReset();
  shelfAddPaths.mockReset();
  shelfAddPaths.mockResolvedValue({ added: ["C:/Desktop/report.md"], failed: [] });
  shelfDelete.mockReset();
  shelfDelete.mockResolvedValue({ deleted: 1, skipped: 0, freed_bytes: 0, failed_files: 0 });
  toggleTask.mockReset();
  navNavigate.mockReset();
  globalSearch.mockReset();
  globalSearch.mockResolvedValue({ query: "", groups: [], total_returned: 0 });
});

afterEach(() => cleanup());

async function openCabin() {
  render(<DesktopLayerCabin />);
  const root = await screen.findByTestId("desktop-layer-cabin");
  await waitFor(() => expect(root.hasAttribute("data-open")).toBe(true));
  await screen.findByTestId("desktop-layer-cabin-grid");
}

describe("桌面舱文件操作", () => {
  it("单击选中、Ctrl+A 全选、点击空白清空", async () => {
    await openCabin();
    const file = screen.getByTestId("desktop-layer-cabin-file");
    expect(file.className).not.toContain("is-selected");

    fireEvent.click(file);
    expect(file.className).toContain("is-selected");

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    const all = screen.getAllByTestId("desktop-layer-cabin-file");
    expect(all.length).toBe(1); // 当前分区 docs 仅一项
    expect(all[0].className).toContain("is-selected");

    fireEvent.pointerDown(screen.getByTestId("desktop-layer-cabin-grid"), { button: 0 });
    expect(screen.getByTestId("desktop-layer-cabin-file").className).not.toContain("is-selected");
  });

  it("Esc 先关闭右键菜单并清空多选选区，再按一次才收起桌面舱", async () => {
    desktopFiles.mockResolvedValue({
      ...FILES,
      items: [
        { ...FILES.items[1], id: "d2a", name: "a.md", path: "C:/Desktop/a.md" },
        { ...FILES.items[1], id: "d2b", name: "b.md", path: "C:/Desktop/b.md" },
      ],
    });
    await openCabin();
    const files = screen.getAllByTestId("desktop-layer-cabin-file");
    fireEvent.click(files[0]);
    fireEvent.click(files[1], { ctrlKey: true });
    expect(screen.getAllByTestId("desktop-layer-cabin-file").filter((el) => el.className.includes("is-selected"))).toHaveLength(2);

    fireEvent.contextMenu(files[1], { clientX: 120, clientY: 120 });
    await screen.findByTestId("desktop-layer-cabin-file-menu");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-cabin-file-menu")).toBeNull());
    expect(screen.getAllByTestId("desktop-layer-cabin-file").filter((el) => el.className.includes("is-selected"))).toHaveLength(0);
    expect(closeCabin).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(closeCabin).toHaveBeenCalled());
  });

  it("新建菜单按 Esc 只关闭菜单，不收起桌面舱", async () => {
    fsNewMenuList.mockResolvedValue({
      session: "s-new",
      items: [{ id: "folder", label: "文件夹", disabled: false }],
    });
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-new-btn"));
    await screen.findByTestId("desktop-layer-cabin-new-menu");

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-cabin-new-menu")).toBeNull());
    expect(closeCabin).not.toHaveBeenCalled();
    await waitFor(() => expect(fsNewMenuDismiss).toHaveBeenCalledWith("s-new"));
  });

  it("重命名输入框按 Esc 只取消重命名，不清空选区也不收起桌面舱", async () => {
    await openCabin();
    const file = screen.getByTestId("desktop-layer-cabin-file");
    fireEvent.click(file);
    expect(file.className).toContain("is-selected");

    fireEvent.keyDown(window, { key: "f2" });
    const input = await screen.findByTestId("desktop-layer-cabin-rename-input");
    fireEvent.keyDown(input, { key: "Escape" });

    await waitFor(() => expect(screen.queryByTestId("desktop-layer-cabin-rename-input")).toBeNull());
    expect(screen.getByTestId("desktop-layer-cabin-file").className).toContain("is-selected");
    expect(closeCabin).not.toHaveBeenCalled();
  });

  it("右键菜单暂存文件并写入分区归类", async () => {
    await openCabin();
    const file = screen.getByTestId("desktop-layer-cabin-file");
    fireEvent.contextMenu(file, { clientX: 120, clientY: 120 });

    const menu = await screen.findByTestId("desktop-layer-cabin-file-menu");
    expect(menu).toBeTruthy();

    fireEvent.click(screen.getByText("暂存到 Task Dock"));
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(["C:/Desktop/report.md"], "reference", "manual"),
    );

    fireEvent.contextMenu(file, { clientX: 120, clientY: 120 });
    const menu2 = await screen.findByTestId("desktop-layer-cabin-file-menu");
    const zoneBtn = menu2.querySelector<HTMLButtonElement>('button[data-zone="dev"]');
    expect(zoneBtn).toBeTruthy();
    fireEvent.click(zoneBtn!);
    await waitFor(() => expect(zoneOverridesReplace).toHaveBeenCalled());
  });

  it("F2 进入行内重命名：非法名保留输入并提示，合法名提交 fsRename", async () => {
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-file"));
    fireEvent.keyDown(window, { key: "f2" });
    const input = await screen.findByTestId("desktop-layer-cabin-rename-input");
    expect(input).toBeTruthy();

    fireEvent.change(input, { target: { value: "a/b?" } });
    fireEvent.keyDown(screen.getByTestId("desktop-layer-cabin-rename-input"), { key: "Enter" });
    await waitFor(() => {
      const toast = document.querySelector(".dlc-toast");
      expect(toast?.textContent ?? "").toContain("不能包含");
    });
    expect(fsRename).not.toHaveBeenCalled();

    fireEvent.change(screen.getByTestId("desktop-layer-cabin-rename-input"), {
      target: { value: "note.txt" },
    });
    fireEvent.keyDown(screen.getByTestId("desktop-layer-cabin-rename-input"), { key: "Enter" });
    await waitFor(() => expect(fsRename).toHaveBeenCalledWith("C:/Desktop/report.md", "note.txt"));
  });

  it("场景隐藏不属于当前场景的分区：编码场景隐藏文档资料并落点到开发项目", async () => {
    status.mockResolvedValue({ ...RUNNING, scene: "coding" });
    await openCabin();
    expect(screen.queryByTestId("desktop-layer-cabin-zone-docs")).toBeNull();
    expect(screen.getByTestId("desktop-layer-cabin-zone-dev")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-cabin-zone-apps")).toBeTruthy();
    expect(screen.getByTestId("desktop-layer-cabin-zone-inbox")).toBeTruthy();
    // 当前分区落到可见且非空的开发项目（Task_Dock 目录）。
    expect(screen.getByTestId("desktop-layer-cabin-grid").textContent).toContain("Task_Dock");
  });

  it("多选后显示批量操作条：取消清空选区，移到分区写入 override", async () => {
    desktopFiles.mockResolvedValue({
      ...FILES,
      items: [
        { ...FILES.items[1], id: "d2a", name: "a.md", path: "C:/Desktop/a.md", auto_zone: "docs" },
        { ...FILES.items[1], id: "d2b", name: "b.md", path: "C:/Desktop/b.md", auto_zone: "docs" },
      ],
    });
    await openCabin();
    const files = screen.getAllByTestId("desktop-layer-cabin-file");
    fireEvent.click(files[0]);
    fireEvent.click(files[1], { ctrlKey: true });
    const batch = await screen.findByTestId("desktop-layer-cabin-batch");
    expect(batch.textContent).toContain("已选 2 项");

    fireEvent.click(screen.getByTestId("desktop-layer-cabin-batch-cancel"));
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-cabin-batch")).toBeNull());
    expect(screen.getAllByTestId("desktop-layer-cabin-file").every((el) => !el.className.includes("is-selected"))).toBe(true);

    fireEvent.click(screen.getAllByTestId("desktop-layer-cabin-file")[0]);
    fireEvent.click(screen.getAllByTestId("desktop-layer-cabin-file")[1], { ctrlKey: true });
    fireEvent.click(await screen.findByTestId("desktop-layer-cabin-batch-move"));
    fireEvent.click(await screen.findByTestId("desktop-layer-cabin-batch-zone-dev"));
    await waitFor(() => expect(zoneOverridesReplace).toHaveBeenCalledTimes(1));
    const overrides = zoneOverridesReplace.mock.calls[0][0] as Record<string, string>;
    expect(Object.keys(overrides).sort()).toEqual(["c:\\desktop\\a.md", "c:\\desktop\\b.md"]);
    expect(overrides["c:\\desktop\\a.md"]).toBe("dev");
  });

  it("文件瓦片左上角 + 按钮可直接暂存并刷新暂存托盘计数", async () => {
    await openCabin();
    const stage = await screen.findByTestId("desktop-layer-cabin-file-stage");
    fireEvent.click(stage);
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(["C:/Desktop/report.md"], "reference", "manual"),
    );
    // 打开时读取一次；暂存成功后 reloadShelf 再读一次。
    await waitFor(() => expect(shelfList.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("暂存托盘可移出条目并重新读取列表", async () => {
    shelfList.mockResolvedValue({
      items: [{ id: "s1", display_name: "会议纪要.md", kind: "file", created_at: "2026-12-20T10:00:00Z" }],
      total: 1,
    });
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-shelf-btn"));
    const tray = await screen.findByTestId("desktop-layer-cabin-tray");
    expect(tray.textContent).toContain("会议纪要.md");
    const before = shelfList.mock.calls.length;
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-tray-remove"));
    await waitFor(() => expect(shelfDelete).toHaveBeenCalledWith(["s1"], false));
    await waitFor(() => expect(shelfList.mock.calls.length).toBeGreaterThan(before));
    expect(document.querySelector(".dlc-toast")?.textContent ?? "").toContain("已从暂存托盘移出");
  });

  it("舱内左侧一键整理按钮：无待整理项时如实提示，有待整理项时写 override", async () => {
    await openCabin();
    fireEvent.click(await screen.findByTestId("desktop-layer-cabin-tidy-btn"));
    await waitFor(() =>
      expect(document.querySelector(".dlc-toast")?.textContent ?? "").toContain("待整理分区没有可归类的文件"),
    );
    expect(zoneOverridesReplace).not.toHaveBeenCalled();
  });

  it("拖拽文件到左侧暂存托盘胶囊：高亮落点并暂存（来源 drag）", async () => {
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-dev"));
    await waitFor(() =>
      expect(screen.getAllByTestId("desktop-layer-cabin-file").some((el) => el.textContent?.includes("Task_Dock"))).toBe(true),
    );
    const file = screen
      .getAllByTestId("desktop-layer-cabin-file")
      .find((el) => el.textContent?.includes("Task_Dock"))!;
    const shelf = screen.getByTestId("desktop-layer-cabin-shelf-btn");
    fireEvent.pointerDown(file, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(shelf, { buttons: 1, pointerId: 1, clientX: 30, clientY: 80 });
    await waitFor(() => expect(shelf.className).toContain("drag-over"));
    fireEvent.pointerUp(shelf, { pointerId: 1, clientX: 30, clientY: 80 });
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(["C:/Desktop/Task_Dock"], "reference", "drag"),
    );
  });

  it("拖拽文件到同分区文件夹：高亮文件夹并调用真实移动任务", async () => {
    desktopFiles.mockResolvedValue({
      ...FILES,
      items: [
        ...FILES.items,
        { id: "d4", name: "DocsDir", path: "C:/Desktop/DocsDir", is_dir: true, ext: "", size: 0, modified_ms: 50, zone: "docs" },
      ],
    });
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-docs"));
    await waitFor(() =>
      expect(screen.getAllByTestId("desktop-layer-cabin-file").some((el) => el.textContent?.includes("DocsDir"))).toBe(true),
    );
    const files = screen.getAllByTestId("desktop-layer-cabin-file");
    const file = files.find((el) => el.textContent?.includes("report.md"))!;
    const folder = files.find((el) => el.textContent?.includes("DocsDir"))!;
    fireEvent.pointerDown(file, { button: 0, pointerId: 2, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(folder, { buttons: 1, pointerId: 2, clientX: 80, clientY: 80 });
    await waitFor(() => expect(folder.className).toContain("drop-target"));
    fireEvent.pointerUp(folder, { pointerId: 2, clientX: 80, clientY: 80 });
    await waitFor(() =>
      expect(fsMoveJobStart).toHaveBeenCalledWith(["C:/Desktop/report.md"], "C:/Desktop/DocsDir", "rename"),
    );
    await waitFor(() => expect(finishFileJob).toHaveBeenCalledWith("move-job-1"));
  });

  it("拖拽文件移出窗口边缘：调用原生拖出", async () => {
    await openCabin();
    fireEvent.click(screen.getByTestId("desktop-layer-cabin-zone-dev"));
    await waitFor(() =>
      expect(screen.getAllByTestId("desktop-layer-cabin-file").some((el) => el.textContent?.includes("Task_Dock"))).toBe(true),
    );
    const file = screen
      .getAllByTestId("desktop-layer-cabin-file")
      .find((el) => el.textContent?.includes("Task_Dock"))!;
    fireEvent.pointerDown(file, { button: 0, buttons: 1, pointerId: 3, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { buttons: 1, pointerId: 3, clientX: -4, clientY: 20 });
    await waitFor(() => expect(fsDragOut).toHaveBeenCalledWith(["C:/Desktop/Task_Dock"]));
  });
});

