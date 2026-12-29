// @vitest-environment jsdom
//! P2 桌面层图标视图：四分区、真实图标占位、双击打开、右键基础菜单、双击空白隐身。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const setHidden = vi.fn();
const shellPrepare = vi.fn();
const shellInvoke = vi.fn();
const shellDismiss = vi.fn();
const promptOpen = vi.fn();
const clipboardWrite = vi.fn();
const clipboardImageInfo = vi.fn();
const clipboardPasteImage = vi.fn();
const zoneReplace = vi.fn();
const orderReplace = vi.fn();
let promptResultListener: ((result: { request_id: string; path: string; target: string }) => void) | null = null;
vi.mock("../lib/bridge/desktopLayer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopLayer")>();
  return {
    ...actual,
    desktopLayerSetHidden: (hidden: boolean) => setHidden(hidden),
    desktopLayerShellMenuPrepare: (paths: string[]) => shellPrepare(paths),
    desktopLayerShellMenuInvoke: (session: string, id: number) =>
      shellInvoke(session, id),
    desktopLayerShellMenuDismiss: (session: string) => shellDismiss(session),
    desktopLayerPromptOpen: (path: string) => promptOpen(path),
    desktopLayerClipboardWrite: (paths: string[], cut: boolean) => clipboardWrite(paths, cut),
    desktopLayerClipboardImageInfo: () => clipboardImageInfo(),
    desktopLayerClipboardPasteImage: () => clipboardPasteImage(),
    desktopLayerZoneOverridesReplace: (overrides: Record<string, string>) =>
      zoneReplace(overrides),
    desktopLayerItemOrderReplace: (order: string[]) => orderReplace(order),
    onDesktopLayerPromptResult: (cb: (result: { request_id: string; path: string; target: string }) => void) => {
      promptResultListener = cb;
      return Promise.resolve(() => {
        promptResultListener = null;
      });
    },
  };
});

const fsOpen = vi.fn();
const fsOpenWith = vi.fn();
const fsReveal = vi.fn();
const fsShowProperties = vi.fn();
const fsCreateDir = vi.fn();
const fsDeleteJobStart = vi.fn();
const fsUndoDeleteJobStart = vi.fn();
const fsCopyJobStart = vi.fn();
const fsMoveJobStart = vi.fn();
const fsDragOut = vi.fn();
const fsWindowsNewMenuList = vi.fn();
const fsWindowsNewMenuCreate = vi.fn();
const fsWindowsNewMenuDismiss = vi.fn();
vi.mock("../lib/bridge/files", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/files")>();
  return {
    ...actual,
    fsOpen: (path: string) => fsOpen(path),
    fsOpenWith: (path: string) => fsOpenWith(path),
    fsReveal: (path: string) => fsReveal(path),
    fsShowProperties: (path: string) => fsShowProperties(path),
    fsCreateDir: (parent: string, name: string) => fsCreateDir(parent, name),
    fsDeleteJobStart: (paths: string[], permanent: boolean) => fsDeleteJobStart(paths, permanent),
    fsUndoDeleteJobStart: (jobId: string) => fsUndoDeleteJobStart(jobId),
    fsCopyJobStart: (paths: string[], targetDir: string, conflict: string) =>
      fsCopyJobStart(paths, targetDir, conflict),
    fsMoveJobStart: (paths: string[], targetDir: string, conflict: string) =>
      fsMoveJobStart(paths, targetDir, conflict),
    fsDragOut: (paths: string[]) => fsDragOut(paths),
    fsWindowsNewMenuList: (dir: string) => fsWindowsNewMenuList(dir),
    fsWindowsNewMenuCreate: (session: string, id: number) =>
      fsWindowsNewMenuCreate(session, id),
    fsWindowsNewMenuDismiss: (session: string) => fsWindowsNewMenuDismiss(session),
  };
});

const clipboardReadFilesForPaste = vi.fn();
vi.mock("../lib/bridge/clipboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/clipboard")>();
  return {
    ...actual,
    clipboardReadFilesForPaste: () => clipboardReadFilesForPaste(),
  };
});

const exportPathsToSystemClipboard = vi.fn();
vi.mock("../lib/filesWorkspace/systemFileClipboard", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/filesWorkspace/systemFileClipboard")>();
  return {
    ...actual,
    exportPathsToSystemClipboard: (paths: string[]) => exportPathsToSystemClipboard(paths),
  };
});

const registerFileJob = vi.fn();
const finishFileJob = vi.fn();
vi.mock("../lib/filesWorkspace/fileJobs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/filesWorkspace/fileJobs")>();
  return {
    ...actual,
    registerFileJob: (job: unknown) => registerFileJob(job),
    finishFileJob: (jobId: string) => finishFileJob(jobId),
  };
});

const shelfAddPaths = vi.fn();
vi.mock("../lib/bridge/shelf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/shelf")>();
  return { ...actual, shelfAddPaths: (...args: unknown[]) => shelfAddPaths(...args) };
});
const systemAction = vi.fn();
vi.mock("../lib/bridge/desktopShell", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge/desktopShell")>();
  return {
    ...actual,
    desktopShellSystemAction: (action: string) => systemAction(action),
  };
});
vi.mock("../lib/errorReport", () => ({ reportError: vi.fn() }));
vi.mock("./cabin/CabinFileIcon", () => ({
  default: ({ item }: { item: { name: string } }) => <span data-testid="icon-stub">{item.name}</span>,
}));

import DesktopIconSurface from "./DesktopIconSurface";
import { reportError } from "../lib/errorReport";
import type { DesktopFiles } from "../lib/bridge/desktopLayer";

const FILES: DesktopFiles = {
  user_desktop: "C:\\Users\\demo\\Desktop",
  public_desktop: "C:\\Users\\Public\\Desktop",
  items: [
    {
      id: "C:\\Users\\demo\\Desktop\\Task_Dock",
      name: "Task_Dock",
      path: "C:\\Users\\demo\\Desktop\\Task_Dock",
      is_dir: true,
      ext: "",
      size: 0,
      modified_ms: 2,
      zone: "dev",
    },
    {
      id: "C:\\Users\\demo\\Desktop\\readme.md",
      name: "readme.md",
      path: "C:\\Users\\demo\\Desktop\\readme.md",
      is_dir: false,
      ext: "md",
      size: 12,
      modified_ms: 1,
      zone: "docs",
    },
  ],
};

const COMPLETED_JOB = {
  id: "job-1",
  kind: "delete",
  status: "completed",
  total: 1,
  done: 1,
  ok: 1,
  failed: 0,
  partial: 0,
  skipped: 0,
  phase: "done",
  cancelable: false,
  cancelRequested: false,
  startedMs: 1,
  finishedMs: 2,
  failures: [],
  message: null,
  canUndoDelete: true,
};

beforeEach(() => {
  promptResultListener = null;
  setHidden.mockReset();
  setHidden.mockResolvedValue({});
  shellPrepare.mockReset();
  shellPrepare.mockResolvedValue({
    session: "shell-session-1",
    items: [
      { id: 101, label: "Windows 属性", disabled: false },
      {
        id: null,
        label: "发送到",
        disabled: false,
        children: [{ id: 102, label: "桌面快捷方式", disabled: false }],
      },
    ],
  });
  shellInvoke.mockReset();
  shellInvoke.mockResolvedValue(undefined);
  shellDismiss.mockReset();
  shellDismiss.mockResolvedValue(undefined);
  promptOpen.mockReset();
  promptOpen.mockResolvedValue({ request_id: "req-1", name: "readme.md", is_dir: false });
  clipboardWrite.mockReset();
  clipboardWrite.mockResolvedValue({ status: "written", copied: 1, requested: 1 });
  clipboardImageInfo.mockReset();
  clipboardImageInfo.mockResolvedValue(null);
  clipboardPasteImage.mockReset();
  clipboardPasteImage.mockResolvedValue({ status: "notImage" });
  zoneReplace.mockReset();
  zoneReplace.mockResolvedValue(FILES);
  orderReplace.mockReset();
  orderReplace.mockResolvedValue(FILES);
  fsOpen.mockReset();
  fsOpen.mockResolvedValue(undefined);
  fsOpenWith.mockReset();
  fsReveal.mockReset();
  fsShowProperties.mockReset();
  fsCreateDir.mockReset();
  fsCreateDir.mockResolvedValue(undefined);
  systemAction.mockReset();
  systemAction.mockResolvedValue(undefined);
  promptOpen.mockReset();
  promptOpen.mockResolvedValue(undefined);
  fsDeleteJobStart.mockReset();
  fsDeleteJobStart.mockResolvedValue(COMPLETED_JOB);
  fsUndoDeleteJobStart.mockReset();
  fsUndoDeleteJobStart.mockResolvedValue({ ...COMPLETED_JOB, id: "job-undo", kind: "restore" });
  fsCopyJobStart.mockReset();
  fsCopyJobStart.mockResolvedValue({ ...COMPLETED_JOB, id: "job-copy", kind: "copy" });
  fsMoveJobStart.mockReset();
  fsMoveJobStart.mockResolvedValue({ ...COMPLETED_JOB, id: "job-move", kind: "move" });
  fsDragOut.mockReset();
  fsDragOut.mockResolvedValue(undefined);
  fsWindowsNewMenuList.mockReset();
  fsWindowsNewMenuList.mockResolvedValue({
    session: "new-session-1",
    items: [{ id: 201, label: "文件夹", disabled: false }],
  });
  fsWindowsNewMenuCreate.mockReset();
  fsWindowsNewMenuCreate.mockResolvedValue(undefined);
  fsWindowsNewMenuDismiss.mockReset();
  fsWindowsNewMenuDismiss.mockResolvedValue(undefined);
  clipboardReadFilesForPaste.mockReset();
  clipboardReadFilesForPaste.mockResolvedValue(null);
  exportPathsToSystemClipboard.mockReset();
  exportPathsToSystemClipboard.mockResolvedValue({ status: "written", copied: 1, requested: 1 });
  registerFileJob.mockReset();
  finishFileJob.mockReset();
  finishFileJob.mockImplementation(async (jobId: string) => {
    const job = jobId === "job-undo" ? { ...COMPLETED_JOB, id: jobId, kind: "restore" } : COMPLETED_JOB;
    return { job, report: null };
  });
  shelfAddPaths.mockReset();
  shelfAddPaths.mockResolvedValue({});
});

afterEach(() => cleanup());

describe("DesktopIconSurface", () => {
  it("渲染四分区与真实文件项，空分区有明确提示", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    expect(screen.getByTestId("desktop-layer-icons")).toBeTruthy();
    expect(screen.getAllByTestId("desktop-layer-desktop-item")).toHaveLength(2);
    expect(screen.getByTestId("desktop-layer-zone-dev").textContent).toContain("Task_Dock");
    expect(screen.getByTestId("desktop-layer-zone-docs").textContent).toContain("readme.md");
    expect(screen.getByTestId("desktop-layer-zone-inbox").textContent).toContain("这个分区暂时为空");
  });

  it("双击图标走统一打开路径，单击只选中", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[0];
    fireEvent.click(item);
    expect(item.getAttribute("data-selected")).toBe("true");
    expect(fsOpen).not.toHaveBeenCalled();
    fireEvent.click(item);
    await waitFor(() =>
      expect(fsOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\Task_Dock"),
    );
  });

  it("右键菜单提供打开方式、定位、暂存与属性，暂存传递完整路径", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    const menu = await screen.findByTestId("desktop-layer-icon-menu");
    expect(menu.textContent).toContain("在资源管理器中显示");
    const shelfAction = screen.getByRole("menuitem", { name: "暂存到 Task Dock" });
    fireEvent.pointerDown(shelfAction);
    expect(screen.getByTestId("desktop-layer-icon-menu")).toBeTruthy();
    fireEvent.click(shelfAction);
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Desktop\\readme.md"],
        "reference",
        "drag",
      ),
    );
  });

  it("双击空白区域调用隐身（隐藏全部桌面层图标，只留恢复入口）", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.click(surface);
    expect(setHidden).not.toHaveBeenCalled();
    fireEvent.click(surface);
    await waitFor(() => expect(setHidden).toHaveBeenCalledWith(true));
  });

  it("右键加载 Windows 原生菜单项与子菜单，点击走原生 invoke 并消费会话", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[0];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    await waitFor(() => expect(shellPrepare).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\Task_Dock"]));
    const shellMenu = await screen.findByTestId("desktop-layer-shell-menu");
    expect(shellMenu.textContent).toContain("Windows 菜单");
    expect(shellMenu.textContent).toContain("发送到");
    expect(shellMenu.textContent).toContain("桌面快捷方式");
    fireEvent.click(screen.getByRole("menuitem", { name: "Windows 属性" }));
    await waitFor(() => expect(shellInvoke).toHaveBeenCalledWith("shell-session-1", 101));
    expect(screen.queryByTestId("desktop-layer-icon-menu")).toBeNull();
    expect(shellDismiss).not.toHaveBeenCalledWith("shell-session-1");
  });

  it("原生菜单加载失败时保留任务快捷项并显示降级提示", async () => {
    shellPrepare.mockRejectedValueOnce(new Error("所选项目不在同一目录"));
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[0];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    expect(await screen.findByTestId("desktop-layer-shell-menu-error")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "暂存到 Task Dock" })).toBeTruthy();
  });

  it("重命名打开临时输入窗口，提交结果事件刷新桌面并提示", async () => {
    const onRefresh = vi.fn();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
    await waitFor(() => expect(promptOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\readme.md"));
    promptResultListener?.({
      request_id: "req-1",
      path: "C:\\Users\\demo\\Desktop\\readme.md",
      target: "C:\\Users\\demo\\Desktop\\notes.md",
    });
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已重命名为 notes.md"),
    );
  });

  it("复制 / 剪切分别写入系统剪贴板与桌面层剪切标记", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "复制" }));
    await waitFor(() =>
      expect(exportPathsToSystemClipboard).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\readme.md"]),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已复制 1 项"),
    );

    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "剪切" }));
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\readme.md"], true),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已剪切 1 项"),
    );
  });

  it("删除先确认再进回收站，成功后 Toast 可撤销并刷新桌面", async () => {
    const onRefresh = vi.fn();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByTestId("desktop-layer-delete-action"));
    expect(fsDeleteJobStart).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByTestId("desktop-layer-delete-confirm-btn"));
    await waitFor(() =>
      expect(fsDeleteJobStart).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\readme.md"], false),
    );
    const undo = await screen.findByTestId("desktop-layer-toast-action");
    expect(screen.getByTestId("desktop-layer-toast").textContent).toContain("已移入回收站 1 项");
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.click(undo);
    await waitFor(() => expect(fsUndoDeleteJobStart).toHaveBeenCalledWith("job-1"));
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已恢复 1 项"),
    );
  });

  it("空白右键读取剪贴板，剪切粘贴走移动任务且同目录不移动", async () => {
    const onRefresh = vi.fn();
    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 9,
      files: ["C:\\Users\\demo\\Downloads\\a.txt"],
      effect: "cut",
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    const paste = await screen.findByTestId("desktop-layer-paste");
    fireEvent.click(paste);
    await waitFor(() =>
      expect(fsMoveJobStart).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Downloads\\a.txt"],
        "C:\\Users\\demo\\Desktop",
        "rename",
      ),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已粘贴 1 项到桌面"),
    );
    expect(onRefresh).toHaveBeenCalled();

    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 10,
      files: ["C:\\Users\\demo\\Desktop\\readme.md"],
      effect: "cut",
    });
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    fireEvent.click(await screen.findByTestId("desktop-layer-paste"));
    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-toast").textContent).toContain("已在桌面"),
    );
    expect(fsMoveJobStart).toHaveBeenCalledTimes(1);
  });

  it("空白右键复制粘贴走复制任务；非文件剪贴板不显示粘贴", async () => {
    clipboardReadFilesForPaste.mockResolvedValueOnce(null);
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    await waitFor(() => expect(clipboardReadFilesForPaste).toHaveBeenCalled());
    await screen.findByTestId("desktop-layer-new-menu");
    expect(screen.queryByTestId("desktop-layer-paste")).toBeNull();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(fsWindowsNewMenuDismiss).toHaveBeenCalledWith("new-session-1"));

    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 11,
      files: ["C:\\Users\\demo\\Downloads\\b.txt"],
      effect: "copy",
    });
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    fireEvent.click(await screen.findByTestId("desktop-layer-paste"));
    await waitFor(() =>
      expect(fsCopyJobStart).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Downloads\\b.txt"],
        "C:\\Users\\demo\\Desktop",
        "rename",
      ),
    );
  });

  it("空白右键加载 Windows 新建菜单，点击执行创建并消费会话", async () => {
    const onRefresh = vi.fn();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    await waitFor(() => expect(fsWindowsNewMenuList).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop"));
    const newMenu = await screen.findByTestId("desktop-layer-new-menu");
    expect(newMenu.textContent).toContain("新建");
    fireEvent.click(screen.getByRole("menuitem", { name: "文件夹" }));
    await waitFor(() => expect(fsWindowsNewMenuCreate).toHaveBeenCalledWith("new-session-1", 201));
    expect(onRefresh).toHaveBeenCalled();
    expect(screen.queryByTestId("desktop-layer-blank-menu")).toBeNull();
    expect(fsWindowsNewMenuDismiss).not.toHaveBeenCalledWith("new-session-1");
  });

  it("右键移到分区写入 override，同一自动分区则清除 override", async () => {
    const onFiles = vi.fn();
    const withOverride: DesktopFiles = {
      ...FILES,
      zone_overrides: { "c:\\users\\demo\\desktop\\readme.md": "dev" },
      items: [
        FILES.items[0],
        { ...FILES.items[1], auto_zone: "docs", zone: "dev" },
      ],
    };
    zoneReplace.mockResolvedValueOnce(withOverride).mockResolvedValueOnce(FILES);
    render(
      <DesktopIconSurface
        files={FILES}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onFiles={onFiles}
      />,
    );
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    const zoneMenu = await screen.findByTestId("desktop-layer-zone-menu");
    expect(zoneMenu.textContent).toContain("移到分区");
    fireEvent.click(screen.getByRole("menuitem", { name: "开发项目" }));
    await waitFor(() =>
      expect(zoneReplace).toHaveBeenCalledWith({
        "c:\\users\\demo\\desktop\\readme.md": "dev",
      }),
    );
    await waitFor(() => expect(onFiles).toHaveBeenCalledWith(withOverride));

    // 当前 override 为 dev，再移到自动分区 docs → 应清除该条 override。
    cleanup();
    render(
      <DesktopIconSurface
        files={withOverride}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onFiles={onFiles}
      />,
    );
    const moved = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(moved, { clientX: 120, clientY: 140 });
    fireEvent.click(screen.getByRole("menuitem", { name: "文档资料" }));
    await waitFor(() => expect(zoneReplace).toHaveBeenLastCalledWith({}));
  });

  function pointerDrag(source: Element, target: Element | Document, x: number, y: number) {
    fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(target, { buttons: 1, pointerId: 1, clientX: x, clientY: y });
    fireEvent.pointerUp(document, { pointerId: 1, clientX: x, clientY: y });
  }

  it("拖拽图标到分区卡片更新 override，不移动磁盘文件", async () => {
    const inboxFiles: DesktopFiles = {
      ...FILES,
      items: [
        ...FILES.items,
        {
          id: "C:\\Users\\demo\\Desktop\\archive.zip",
          name: "archive.zip",
          path: "C:\\Users\\demo\\Desktop\\archive.zip",
          is_dir: false,
          ext: "zip",
          size: 10,
          modified_ms: 3,
          auto_zone: "inbox",
          zone: "inbox",
        },
      ],
    };
    const onFiles = vi.fn();
    render(
      <DesktopIconSurface
        files={inboxFiles}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onFiles={onFiles}
      />,
    );
    const source = screen
      .getByTestId("desktop-layer-zone-inbox")
      .querySelector('[data-testid="desktop-layer-desktop-item"]')!;
    const targetZone = screen.getByTestId("desktop-layer-zone-docs");
    fireEvent.pointerDown(source, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(targetZone, { buttons: 1, pointerId: 1, clientX: 60, clientY: 60 });
    expect(targetZone.getAttribute("data-drop-target")).toBe("true");
    fireEvent.pointerUp(document, { pointerId: 1 });
    await waitFor(() =>
      expect(zoneReplace).toHaveBeenCalledWith({
        "c:\\users\\demo\\desktop\\archive.zip": "docs",
      }),
    );
    expect(onFiles).toHaveBeenCalled();
  });

  it("拖拽同分区图标到另一图标前/后调用排序持久化并更新视图", async () => {
    const alpha = {
      id: "C:\\Users\\demo\\Desktop\\alpha.ts",
      name: "alpha.ts",
      path: "C:\\Users\\demo\\Desktop\\alpha.ts",
      is_dir: false,
      ext: "ts",
      size: 1,
      modified_ms: 5,
      auto_zone: "dev" as const,
      zone: "dev" as const,
    };
    const beta = { ...alpha, id: "C:\\Users\\demo\\Desktop\\beta.ts", name: "beta.ts", path: "C:\\Users\\demo\\Desktop\\beta.ts" };
    const orderFiles: DesktopFiles = {
      ...FILES,
      items: [alpha, beta, FILES.items[0], FILES.items[1]],
    };
    const updated = { ...orderFiles, item_order: [] };
    orderReplace.mockResolvedValueOnce(updated);
    const onFiles = vi.fn();
    render(
      <DesktopIconSurface files={orderFiles} loading={false} error={null} onRefresh={() => {}} onFiles={onFiles} />,
    );
    const items = screen.getAllByTestId("desktop-layer-desktop-item");
    const alphaEl = items.find((el) => el.textContent?.includes("alpha.ts"))!;
    const betaEl = items.find((el) => el.textContent?.includes("beta.ts"))!;
    alphaEl.getBoundingClientRect = () =>
      ({ left: 100, top: 100, right: 180, bottom: 180, width: 80, height: 80, x: 100, y: 100, toJSON: () => ({}) }) as DOMRect;
    pointerDrag(betaEl, alphaEl, 120, 140);
    await waitFor(() =>
      expect(orderReplace).toHaveBeenCalledWith([
        "c:\\users\\demo\\desktop\\beta.ts",
        "c:\\users\\demo\\desktop\\alpha.ts",
        "c:\\users\\demo\\desktop\\task_dock",
        "c:\\users\\demo\\desktop\\readme.md",
      ]),
    );
    await waitFor(() => expect(onFiles).toHaveBeenCalledWith(updated));
  });

  it("拖拽文件到文件夹图标真实移动并提示结果", async () => {
    const onRefresh = vi.fn();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const items = screen.getAllByTestId("desktop-layer-desktop-item");
    const readme = items.find((el) => el.textContent?.includes("readme.md"))!;
    const folder = items.find((el) => el.textContent?.includes("Task_Dock"))!;
    pointerDrag(readme, folder, 50, 50);
    await waitFor(() =>
      expect(fsMoveJobStart).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Desktop\\readme.md"],
        "C:\\Users\\demo\\Desktop\\Task_Dock",
        "rename",
      ),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已移动 1 项到「Task_Dock」"),
    );
    expect(onRefresh).toHaveBeenCalled();
  });

  it("拖拽时显示暂存架落点，放下后以引用模式添加", async () => {
    shelfAddPaths.mockResolvedValueOnce({ added: [{ id: "shelf-1" }], failed: [] });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const readme = screen
      .getAllByTestId("desktop-layer-desktop-item")
      .find((el) => el.textContent?.includes("readme.md"))!;
    fireEvent.pointerDown(readme, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(readme, { buttons: 1, pointerId: 1, clientX: 20, clientY: 20 });
    const shelfDrop = screen.getByTestId("desktop-layer-shelf-drop");
    fireEvent.pointerMove(shelfDrop, { buttons: 1, pointerId: 1, clientX: 300, clientY: 500 });
    expect(shelfDrop.getAttribute("data-active")).toBe("true");
    fireEvent.pointerUp(document, { pointerId: 1 });
    await waitFor(() =>
      expect(shelfAddPaths).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Desktop\\readme.md"],
        "reference",
        "drag",
      ),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已暂存 1 项到 Task Dock"),
    );
  });

  it("拖出窗口边界调用原生 OLE 拖出", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const readme = screen
      .getAllByTestId("desktop-layer-desktop-item")
      .find((el) => el.textContent?.includes("readme.md"))!;
    fireEvent.pointerDown(readme, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { buttons: 1, pointerId: 1, clientX: -4, clientY: 20 });
    await waitFor(() => expect(fsDragOut).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\readme.md"]));
    expect(screen.queryByTestId("desktop-layer-shelf-drop")).toBeNull();
  });

  it("拖拽中按 Escape 取消拖拽，不触发归类 / 排序 / 暂存 / 拖出", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const readme = screen
      .getAllByTestId("desktop-layer-desktop-item")
      .find((el) => el.textContent?.includes("readme.md"))!;
    const devZone = screen.getByTestId("desktop-layer-zone-dev");
    fireEvent.pointerDown(readme, { button: 0, buttons: 1, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(devZone, { buttons: 1, pointerId: 1, clientX: 60, clientY: 60 });
    expect(devZone.getAttribute("data-drop-target")).toBe("true");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(zoneReplace).not.toHaveBeenCalled();
    expect(orderReplace).not.toHaveBeenCalled();
    expect(shelfAddPaths).not.toHaveBeenCalled();
    expect(fsDragOut).not.toHaveBeenCalled();
    expect(document.querySelector("[data-dragging=true]")).toBeNull();
    expect(devZone.getAttribute("data-drop-target")).toBeNull();
  });

  it("一键整理展示确认面板，确认写入 override 并可撤销恢复", async () => {
    const inboxFiles: DesktopFiles = {
      ...FILES,
      zone_overrides: {},
      items: [
        ...FILES.items,
        {
          id: "C:\\Users\\demo\\Desktop\\archive.zip",
          name: "archive.zip",
          path: "C:\\Users\\demo\\Desktop\\archive.zip",
          is_dir: false,
          ext: "zip",
          size: 10,
          modified_ms: 3,
          auto_zone: "inbox",
          zone: "inbox",
        },
        {
          id: "C:\\Users\\demo\\Desktop\\NewFolder",
          name: "NewFolder",
          path: "C:\\Users\\demo\\Desktop\\NewFolder",
          is_dir: true,
          ext: "",
          size: 0,
          modified_ms: 2,
          auto_zone: "inbox",
          zone: "inbox",
        },
      ],
    };
    const onFiles = vi.fn();
    zoneReplace.mockResolvedValueOnce(inboxFiles).mockResolvedValueOnce(inboxFiles);
    render(
      <DesktopIconSurface
        files={inboxFiles}
        loading={false}
        error={null}
        onRefresh={() => {}}
        onFiles={onFiles}
      />,
    );
    const tidyButton = screen.getByTestId("desktop-layer-tidy-btn");
    expect(tidyButton.textContent).toContain("整理 2 项");
    fireEvent.click(tidyButton);
    const confirm = await screen.findByTestId("desktop-layer-tidy-confirm");
    expect(confirm.textContent).toContain("整理 2 个待整理项");
    expect(screen.getByTestId("desktop-layer-tidy-summary").textContent).toContain("开发项目 1 项");
    expect(screen.getByTestId("desktop-layer-tidy-summary").textContent).toContain("文档资料 1 项");
    fireEvent.click(screen.getByTestId("desktop-layer-tidy-confirm-btn"));
    await waitFor(() =>
      expect(zoneReplace).toHaveBeenCalledWith({
        "c:\\users\\demo\\desktop\\archive.zip": "docs",
        "c:\\users\\demo\\desktop\\newfolder": "dev",
      }),
    );
    const toast = await screen.findByTestId("desktop-layer-toast");
    expect(toast.textContent).toContain("已整理 2 项");
    fireEvent.click(screen.getByTestId("desktop-layer-toast-action"));
    await waitFor(() => expect(zoneReplace).toHaveBeenLastCalledWith({}));
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已撤销整理"),
    );
  });

  it("待整理为空时整理按钮禁用并显示桌面已整理", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const tidy = screen.getByTestId("desktop-layer-tidy-btn");
    expect((tidy as HTMLButtonElement).disabled).toBe(true);
    expect(tidy.textContent).toContain("桌面已整理");
  });

  it("键盘 Ctrl+C / Ctrl+X 操作选中项，空选区与编辑态不拦截", async () => {
    exportPathsToSystemClipboard.mockResolvedValue({ status: "written", copied: 2, requested: 2 });
    clipboardWrite.mockResolvedValue({ status: "written", copied: 2, requested: 2 });
    render(
      <>
        <DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />
        <input data-testid="shortcut-input" />
      </>,
    );
    const items = screen.getAllByTestId("desktop-layer-desktop-item");
    const folder = items.find((el) => el.textContent?.includes("Task_Dock"))!;
    const readme = items.find((el) => el.textContent?.includes("readme.md"))!;
    fireEvent.click(folder);
    fireEvent.click(readme, { ctrlKey: true });

    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() =>
      expect(exportPathsToSystemClipboard).toHaveBeenCalledWith([
        "C:\\Users\\demo\\Desktop\\Task_Dock",
        "C:\\Users\\demo\\Desktop\\readme.md",
      ]),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已复制 2 项"),
    );

    fireEvent.keyDown(window, { key: "X", ctrlKey: true });
    await waitFor(() =>
      expect(clipboardWrite).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Desktop\\Task_Dock", "C:\\Users\\demo\\Desktop\\readme.md"],
        true,
      ),
    );
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已剪切 2 项"),
    );

    exportPathsToSystemClipboard.mockClear();
    clipboardWrite.mockClear();
    fireEvent.keyDown(screen.getByTestId("shortcut-input"), { key: "c", ctrlKey: true });
    fireEvent.keyDown(screen.getByTestId("shortcut-input"), { key: "x", ctrlKey: true });
    expect(exportPathsToSystemClipboard).not.toHaveBeenCalled();
    expect(clipboardWrite).not.toHaveBeenCalled();

    cleanup();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    expect(exportPathsToSystemClipboard).not.toHaveBeenCalled();
    expect(clipboardWrite).not.toHaveBeenCalled();
  });

  it("键盘 Ctrl+V 优先粘贴文件剪贴板，不调用图片粘贴", async () => {
    const onRefresh = vi.fn();
    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 1,
      files: ["C:\\Users\\demo\\Downloads\\a.txt"],
      effect: "copy",
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(fsCopyJobStart).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Downloads\\a.txt"],
        "C:\\Users\\demo\\Desktop",
        "rename",
      ),
    );
    expect(clipboardPasteImage).not.toHaveBeenCalled();
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已粘贴 1 项到桌面"),
    );
    expect(onRefresh).toHaveBeenCalled();

    cleanup();
    fsMoveJobStart.mockClear();
    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 2,
      files: ["C:\\Users\\demo\\Downloads\\b.txt"],
      effect: "cut",
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(fsMoveJobStart).toHaveBeenCalledWith(
        ["C:\\Users\\demo\\Downloads\\b.txt"],
        "C:\\Users\\demo\\Desktop",
        "rename",
      ),
    );
    expect(clipboardPasteImage).not.toHaveBeenCalled();
  });

  it("键盘 Ctrl+V 无文件时粘贴图片，成功刷新并提示，空/占用有明确提示", async () => {
    const onRefresh = vi.fn();
    clipboardPasteImage.mockResolvedValueOnce({
      status: "saved",
      path: "C:\\Users\\demo\\Desktop\\截图 2026-12-20 164501.png",
      name: "截图 2026-12-20 164501.png",
      width: 800,
      height: 600,
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(clipboardPasteImage).toHaveBeenCalledTimes(1));
    expect(onRefresh).toHaveBeenCalled();
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已粘贴图片：截图 2026-12-20 164501.png"),
    );

    clipboardPasteImage.mockResolvedValueOnce({ status: "notImage" });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-toast").textContent).toContain("没有可粘贴"),
    );
    await waitFor(() => expect(clipboardPasteImage).toHaveBeenCalledTimes(2));

    clipboardPasteImage.mockResolvedValueOnce({ status: "busy" });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(screen.getByTestId("desktop-layer-toast").textContent).toContain("剪贴板正忙"),
    );
  });

  it("粘贴进行中再次按下 Ctrl+V 不会重复触发", async () => {
    let resolveClipboard: ((value: null) => void) | null = null;
    clipboardReadFilesForPaste.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveClipboard = resolve;
      }),
    );
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(clipboardReadFilesForPaste).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    expect(clipboardReadFilesForPaste).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveClipboard?.(null);
      await Promise.resolve();
    });
    await waitFor(() => expect(clipboardPasteImage).toHaveBeenCalledTimes(1));
  });

  it("空白右键在剪贴板为图片时显示粘贴图片，点击保存并刷新；文件优先时不探测图片", async () => {
    const onRefresh = vi.fn();
    clipboardImageInfo.mockResolvedValue({ width: 800, height: 600 });
    clipboardPasteImage.mockResolvedValueOnce({
      status: "saved",
      path: "C:\\Users\\demo\\Desktop\\截图 x.png",
      name: "截图 x.png",
      width: 800,
      height: 600,
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(surface, { clientX: 80, clientY: 90 });
    const pasteImage = await screen.findByTestId("desktop-layer-paste-image");
    expect(screen.queryByTestId("desktop-layer-paste")).toBeNull();
    fireEvent.click(pasteImage);
    await waitFor(() => expect(clipboardPasteImage).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onRefresh).toHaveBeenCalled());
    expect(await screen.findByTestId("desktop-layer-toast")).toHaveProperty(
      "textContent",
      expect.stringContaining("已粘贴图片：截图 x.png"),
    );

    cleanup();
    clipboardImageInfo.mockClear();
    clipboardPasteImage.mockClear();
    clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 3,
      files: ["C:\\Users\\demo\\Downloads\\a.txt"],
      effect: "copy",
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const nextSurface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(nextSurface, { clientX: 80, clientY: 90 });
    await screen.findByTestId("desktop-layer-paste");
    expect(screen.queryByTestId("desktop-layer-paste-image")).toBeNull();
    expect(clipboardImageInfo).not.toHaveBeenCalled();
  });

  it("Shift 连选锚点跟随最后一次点击：Ctrl 取消后再 Shift 不漂移", () => {
    const three: DesktopFiles = {
      ...FILES,
      items: [
        { ...FILES.items[0] },
        { ...FILES.items[1] },
        {
          ...FILES.items[1],
          id: "C:\\Users\\demo\\Desktop\\notes.txt",
          name: "notes.txt",
          path: "C:\\Users\\demo\\Desktop\\notes.txt",
        },
      ],
    };
    render(<DesktopIconSurface files={three} loading={false} error={null} onRefresh={() => {}} />);
    const [taskDock, readme, notes] = screen.getAllByTestId("desktop-layer-desktop-item");
    fireEvent.click(taskDock);
    fireEvent.click(notes, { ctrlKey: true });
    fireEvent.click(notes, { ctrlKey: true });
    fireEvent.click(readme, { shiftKey: true });
    for (const item of [taskDock, readme, notes]) {
      expect(item.getAttribute("data-selected")).toBe("true");
    }
  });

  it("Ctrl+A 全选、Esc 先收菜单再清选区，Enter 按视图顺序打开全部选中项", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(fsOpen).toHaveBeenCalledTimes(2));
    expect(fsOpen).toHaveBeenNthCalledWith(1, "C:\\Users\\demo\\Desktop\\Task_Dock");
    expect(fsOpen).toHaveBeenNthCalledWith(2, "C:\\Users\\demo\\Desktop\\readme.md");

    fireEvent.contextMenu(taskDock, { clientX: 120, clientY: 140 });
    await screen.findByTestId("desktop-layer-icon-menu");
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-icon-menu")).toBeNull());
    expect(readme.getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(taskDock.getAttribute("data-selected")).toBeNull();
    expect(readme.getAttribute("data-selected")).toBeNull();
  });

  it("Delete 走现有删除确认条，F2 仅单选打开重命名窗口", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");

    fireEvent.click(readme);
    fireEvent.keyDown(window, { key: "F2" });
    await waitFor(() => expect(promptOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\readme.md"));
    promptOpen.mockClear();
    await act(async () => {});
    fireEvent.click(taskDock, { ctrlKey: true });
    fireEvent.keyDown(window, { key: "F2" });
    expect(promptOpen).not.toHaveBeenCalled();

    fireEvent.click(readme);
    fireEvent.keyDown(window, { key: "Delete" });
    expect(fsDeleteJobStart).not.toHaveBeenCalled();
    const confirm = await screen.findByTestId("desktop-layer-delete-confirm-btn");
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(fsDeleteJobStart).toHaveBeenCalledWith(["C:\\Users\\demo\\Desktop\\readme.md"], false),
    );
  });

  it("Enter / Delete / F2 / 方向键在空选区、输入框与非图标按钮上不误触发", async () => {
    render(
      <>
        <DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />
        <input data-testid="selection-shortcut-input" />
      </>,
    );
    const surface = screen.getByTestId("desktop-layer-icons");
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");

    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "Delete" });
    await act(async () => {});
    expect(fsOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();
    expect(taskDock.getAttribute("data-selected")).toBeNull();

    fireEvent.click(taskDock);
    const input = screen.getByTestId("selection-shortcut-input");
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Delete" });
    fireEvent.keyDown(input, { key: "F2" });
    fireEvent.keyDown(input, { key: "ArrowRight" });
    expect(fsOpen).not.toHaveBeenCalled();
    expect(promptOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();

    const tidyButton = screen.getByTestId("desktop-layer-tidy-btn");
    fireEvent.keyDown(tidyButton, { key: "Enter" });
    fireEvent.keyDown(tidyButton, { key: "Delete" });
    fireEvent.keyDown(tidyButton, { key: "ArrowRight" });
    expect(fsOpen).not.toHaveBeenCalled();
    expect(screen.queryByTestId("desktop-layer-delete-confirm")).toBeNull();
    expect(taskDock.getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(readme, { key: "Enter" });
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\Task_Dock"));
    expect(surface).toBeTruthy();
  });

  it("方向键按图标实际位置移动选择，Shift+方向键追加，无选区按下取首项", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    mockItemRects({
      "C:\\Users\\demo\\Desktop\\Task_Dock": [0, 0, 80, 80],
      "C:\\Users\\demo\\Desktop\\readme.md": [100, 0, 80, 80],
    });
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(readme.getAttribute("data-selected")).toBe("true");
    expect(taskDock.getAttribute("data-selected")).toBeNull();

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBeNull();

    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBe("true");
  });

  it("空白拖拽框选：普通模式替换选区，覆盖层显示并在松手后移除，松手点击不触发双击隐身", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    mockItemRects({
      "C:\\Users\\demo\\Desktop\\Task_Dock": [0, 0, 80, 80],
      "C:\\Users\\demo\\Desktop\\readme.md": [100, 0, 80, 80],
    });
    const surface = screen.getByTestId("desktop-layer-icons");
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");

    fireEvent.pointerDown(surface, { button: 0, buttons: 1, pointerId: 1, clientX: -10, clientY: -10 });
    fireEvent.pointerMove(surface, { buttons: 1, pointerId: 1, clientX: 90, clientY: 90 });
    const overlay = screen.getByTestId("desktop-layer-marquee") as HTMLElement;
    expect(overlay.style.left).toBe("-10px");
    expect(overlay.style.width).toBe("100px");
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBeNull();

    fireEvent.pointerUp(document, { pointerId: 1, clientX: 90, clientY: 90 });
    expect(screen.queryByTestId("desktop-layer-marquee")).toBeNull();
    fireEvent.click(surface);
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(setHidden).not.toHaveBeenCalled();
    fireEvent.click(surface);
    expect(taskDock.getAttribute("data-selected")).toBeNull();
  });

  it("Ctrl+拖拽框选追加已有选区，从标题或按钮按下不进入框选", () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    mockItemRects({
      "C:\\Users\\demo\\Desktop\\Task_Dock": [0, 0, 80, 80],
      "C:\\Users\\demo\\Desktop\\readme.md": [100, 0, 80, 80],
    });
    const surface = screen.getByTestId("desktop-layer-icons");
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");
    const header = screen.getByTestId("desktop-layer-zone-dev").querySelector(".dli-zone-head")!;

    fireEvent.click(taskDock);
    fireEvent.pointerDown(surface, { button: 0, buttons: 1, pointerId: 2, clientX: 95, clientY: -5, ctrlKey: true });
    fireEvent.pointerMove(surface, { buttons: 1, pointerId: 2, clientX: 200, clientY: 90 });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    expect(readme.getAttribute("data-selected")).toBe("true");
    fireEvent.pointerUp(document, { pointerId: 2, clientX: 200, clientY: 90 });

    cleanup();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    mockItemRects({
      "C:\\Users\\demo\\Desktop\\Task_Dock": [0, 0, 80, 80],
      "C:\\Users\\demo\\Desktop\\readme.md": [100, 0, 80, 80],
    });
    const nextSurface = screen.getByTestId("desktop-layer-icons");
    const nextHeader = screen.getByTestId("desktop-layer-zone-dev").querySelector(".dli-zone-head")!;
    fireEvent.pointerDown(nextHeader, { button: 0, buttons: 1, pointerId: 3, clientX: 0, clientY: 0 });
    fireEvent.pointerMove(nextSurface, { buttons: 1, pointerId: 3, clientX: 200, clientY: 200 });
    expect(screen.queryByTestId("desktop-layer-marquee")).toBeNull();
    expect(header).toBeTruthy();
  });

  it("Home/End、PageUp/Down、字母定位、Shift+F10、Alt+Enter、F5 与 Ctrl+Shift+N 可真实操作", async () => {
    const onRefresh = vi.fn();
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={onRefresh} />);
    const [taskDock, readme] = screen.getAllByTestId("desktop-layer-desktop-item");
    mockItemRects({
      "C:\\Users\\demo\\Desktop\\Task_Dock": [0, 0, 80, 80],
      "C:\\Users\\demo\\Desktop\\readme.md": [100, 0, 80, 80],
    });
    fireEvent.click(taskDock);
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(readme.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "End" });
    expect(readme.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "Home" });
    expect(taskDock.getAttribute("data-selected")).toBe("true");
    fireEvent.keyDown(window, { key: "r" });
    expect(readme.getAttribute("data-selected")).toBe("true");

    fireEvent.keyDown(window, { key: "F10", shiftKey: true });
    expect(await screen.findByTestId("desktop-layer-icon-menu")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("desktop-layer-icon-menu")).toBeNull());

    fireEvent.click(readme);
    fireEvent.keyDown(window, { key: "Enter", altKey: true });
    await waitFor(() =>
      expect(fsShowProperties).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\readme.md"),
    );
    fireEvent.keyDown(window, { key: "F5" });
    expect(onRefresh).toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "N", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(fsCreateDir).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop", "新建文件夹"),
    );
    expect(await screen.findByText("已新建文件夹“新建文件夹”")).toBeTruthy();
  });

  it("折叠只隐藏该分区且清理隐藏选中，Ctrl+A 仅作用于展开分区", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const dev = screen.getByTestId("desktop-layer-zone-dev");
    const toggle = dev.querySelector<HTMLButtonElement>(".dli-zone-disclosure")!;
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(dev.querySelector("[data-selected=true]")).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(dev.querySelector("[data-item-id]")).toBeNull();
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(screen.getAllByTestId("desktop-layer-desktop-item").every(item => item.getAttribute("data-selected") === "true")).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(dev.querySelector("[data-item-id]")).not.toBeNull();
    expect(dev.querySelector("[data-selected=true]")).toBeNull();
    expect(zoneReplace).not.toHaveBeenCalled();
    expect(orderReplace).not.toHaveBeenCalled();
  });

  it("待整理头部不再显示重复计数胶囊，其他分区保留计数", () => {
    const inboxFiles: DesktopFiles = {
      ...FILES,
      items: [FILES.items[0], { ...FILES.items[1], zone: "inbox" }],
    };
    render(<DesktopIconSurface files={inboxFiles} loading={false} error={null} onRefresh={() => {}} />);
    const inbox = screen.getByTestId("desktop-layer-zone-inbox");
    expect(inbox.querySelector(".dli-zone-head .dli-zone-count")).toBeNull();
    const dev = screen.getByTestId("desktop-layer-zone-dev");
    expect(dev.querySelector(".dli-zone-head .dli-zone-count")?.textContent).toBe("1");
  });

  it("图标右键「复制路径」写入剪贴板并提示", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const item = screen.getAllByTestId("desktop-layer-desktop-item")[1];
    fireEvent.contextMenu(item, { clientX: 120, clientY: 140 });
    await screen.findByTestId("desktop-layer-icon-menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "复制路径" }));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\readme.md"),
    );
    expect(await screen.findByText("已复制路径：C:\\Users\\demo\\Desktop\\readme.md")).toBeTruthy();
  });

  it("空白右键菜单的显示设置与个性化调用系统动作", async () => {
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    const surface = screen.getByTestId("desktop-layer-icons");
    fireEvent.contextMenu(surface, { clientX: 600, clientY: 400 });
    await screen.findByTestId("desktop-layer-blank-menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "显示设置" }));
    await waitFor(() => expect(systemAction).toHaveBeenCalledWith("open_display_settings"));

    fireEvent.contextMenu(surface, { clientX: 600, clientY: 400 });
    await screen.findByTestId("desktop-layer-blank-menu");
    fireEvent.click(screen.getByRole("menuitem", { name: "个性化" }));
    await waitFor(() => expect(systemAction).toHaveBeenCalledWith("open_personalization_settings"));
  });

  it("新建文件夹成功后打开重命名窗口", async () => {
    fsCreateDir.mockResolvedValue("C:\\Users\\demo\\Desktop\\新建文件夹");
    render(<DesktopIconSurface files={FILES} loading={false} error={null} onRefresh={() => {}} />);
    fireEvent.keyDown(window, { key: "N", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(promptOpen).toHaveBeenCalledWith("C:\\Users\\demo\\Desktop\\新建文件夹"),
    );
  });
});

function mockItemRects(rects: Record<string, [number, number, number, number]>) {
  for (const element of screen.getAllByTestId("desktop-layer-desktop-item")) {
    const id = element.getAttribute("data-item-id");
    const rect = id ? rects[id] : undefined;
    if (!id || !rect) continue;
    element.getBoundingClientRect = () =>
      ({
        left: rect[0],
        top: rect[1],
        width: rect[2],
        height: rect[3],
        right: rect[0] + rect[2],
        bottom: rect[1] + rect[3],
        x: rect[0],
        y: rect[1],
        toJSON: () => ({}),
      }) as DOMRect;
  }
}

describe("shortcut-display R1 real desktop", () => {
  const cases = [
    { name: "中文 快捷方式.LNK", ext: "lnk", is_dir: false, visible: "中文 快捷方式" },
    { name: "重复.lnk.lnk", ext: "lnk", is_dir: false, visible: "重复.lnk" },
    { name: "目录.lnk", ext: "", is_dir: true, visible: "目录.lnk" },
    { name: "Firefox.exe", ext: "exe", is_dir: false, visible: "Firefox.exe" },
    { name: "站点.lnk.url", ext: "url", is_dir: false, visible: "站点.lnk.url" },
    { name: ".lnk", ext: "lnk", is_dir: false, visible: ".lnk" },
  ];
  const items: DesktopFiles["items"] = cases.map((entry, index) => ({
    name: entry.name, ext: entry.ext, is_dir: entry.is_dir, id: `shortcut-${index}`,
    path: `C:/Desktop/${entry.name}`, size: 1, modified_ms: 100-index, zone: "apps",
  }));
  it("真实桌面图标只隐藏快捷方式显示后缀，普通文件和目录保持原名", () => {
    render(<DesktopIconSurface files={{...FILES, items}} loading={false} error={null} onRefresh={() => {}} />);
    const cells = screen.getAllByTestId("desktop-layer-desktop-item");
    expect(cells).toHaveLength(cases.length);
    for (const [index, entry] of cases.entries()) {
      const cell = cells.find((candidate) => candidate.getAttribute("title")?.endsWith(items[index].path));
      expect(cell, entry.name).toBeTruthy();
      expect(cell!.querySelector(".dli-item-name")?.textContent, entry.name).toBe(entry.visible);
      expect(cell!.getAttribute("title")).toBe(`${entry.visible}\n${items[index].path}`);
    }
  });
  it("保留完整真实快捷方式身份：单击仅选中，双击原路径打开", async () => {
    const original = {...items[0]};
    render(<DesktopIconSurface files={{...FILES, items:[items[0]]}} loading={false} error={null} onRefresh={() => {}} />);
    const cell = screen.getByTestId("desktop-layer-desktop-item");
    fireEvent.click(cell);
    expect(fsOpen).not.toHaveBeenCalled();
    expect(cell.getAttribute("data-selected")).toBe("true");
    fireEvent.click(cell);
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith(original.path));
    expect(fsOpen).toHaveBeenCalledTimes(1);
    expect(items[0]).toEqual(original);
  });
  it("快捷方式打开被拒绝时在桌面层显示具体原因并保留原始路径", async () => {
    const original = { ...items[0] };
    const failure = {
      code: "VALIDATION_ERROR",
      category: "validation",
      severity: "warning",
      retryable: true,
      message: "Windows 未能打开该快捷方式，请检查启动目标，必要时重新创建快捷方式。打开失败: No association (os error 1155)",
    };
    fsOpen.mockRejectedValueOnce(failure);
    render(<DesktopIconSurface files={{ ...FILES, items: [original] }} loading={false} error={null} onRefresh={() => {}} />);
    const cell = screen.getByTestId("desktop-layer-desktop-item");
    fireEvent.click(cell);
    expect(fsOpen).not.toHaveBeenCalled();
    fireEvent.click(cell);
    const toast = await screen.findByTestId("desktop-layer-toast");
    expect(toast.getAttribute("data-kind")).toBe("error");
    expect(toast.querySelector(".dli-toast-text")?.textContent).toBe(failure.message);
    expect(fsOpen).toHaveBeenCalledTimes(1);
    expect(fsOpen).toHaveBeenCalledWith(original.path);
    expect(reportError).toHaveBeenCalledWith(failure, { operation: expect.any(String) });
    expect(cell.getAttribute("data-selected")).toBe("true");
    expect(items[0]).toEqual(original);
  });
});
