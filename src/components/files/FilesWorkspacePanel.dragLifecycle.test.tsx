/**
 * @vitest-environment jsdom
 *
 * 文件工作区：应用内拖拽会话生命周期（第六轮 P1，任务 A，面板级）。
 *
 * 挂载真实 FilesWorkspacePanel（FilePane 用桩替代，行内 pointerdown 由协调器直接
 * 建立会话），走面板真实注册的 window/document 监听（onUp / onCancel / onKey /
 * onLeaveDoc），直接断言任务服务 `fsCopyJobStart` / `fsMoveJobStart` 调用次数：
 * - 取消通道（Escape / pointercancel / blur / 指针离开文档 / 卸载 / 连续拖动）：
 *   会话清空且 copy/move 任务启动为 0；
 * - 正常释放：默认安全复制 → `fsCopyJobStart` 恰一次；Shift 按住 → `fsMoveJobStart` 恰一次。
 *
 * 说明：本文件只做挂载与事件驱动，不修改面板源码；FilePane 候选指针层的回归见
 * FilePane.cancel.test.tsx。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsCopyJobStart: vi.fn(),
  fsDragOut: vi.fn(async (_paths: string[]) => {}),
  fsMoveJobStart: vi.fn(),
  fsListDir: vi.fn(),
  fsPreviewOperation: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  fsDeleteJobStart: vi.fn(),
  fsDeleteVerifiedDuplicates: vi.fn(),
  fsPlaces: vi.fn(),
  fsStat: vi.fn(),
  fsProbeDirectory: vi.fn(),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobCancel: vi.fn(),
  isFileJobTerminal: vi.fn(() => true),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  // FW-FILE-005 双剪贴板：默认无系统文件载荷、序列号恒为 1（用例可按需覆盖）。
  clipboardSequenceNow: vi.fn(async () => 1),
  clipboardReadFilesForPaste: vi.fn(async (): Promise<{ sequence: number; files: string[] } | null> => null),
  // 外部 OS 拖入的通用载荷通道（浏览器图片/虚拟文件）。
  dragPayloadCommitFolder: vi.fn(),
  dragPayloadDiscard: vi.fn(async () => true),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

/** 捕获面板注册的外部拖入消费者，直接驱动 onPayload（物理 OLE 无法在 jsdom 复现）。 */
const dropConsumer = vi.hoisted(() => ({ current: null as unknown, dispatch: false }));
const nativeDropBridge = vi.hoisted(() => ({ handlers: new Map<string, (event: { payload: unknown }) => void>() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async () => () => {},
    listen: async (name: string, handler: (event: { payload: unknown }) => void) => {
      nativeDropBridge.handlers.set(name, handler);
      return () => { nativeDropBridge.handlers.delete(name); };
    },
  }),
}));
vi.mock("../../lib/fileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/fileDrop")>();
  return {
    ...actual,
    registerFileDropConsumer: (consumer: unknown) => {
      dropConsumer.current = consumer;
      const off = dropConsumer.dispatch ? actual.registerFileDropConsumer(consumer as Parameters<typeof actual.registerFileDropConsumer>[0]) : null;
      return () => {
        off?.();
        dropConsumer.current = null;
      };
    },
  };
});
const translate = vi.hoisted(() => vi.fn((key: string, _values?: Record<string, string | number>) => key));
vi.mock("../../hooks/useLocale", () => {
  // `t` 必须是稳定引用：面板里多个 effect 把它放进依赖数组，
  // 每次渲染换新函数会让 effect 重跑并清空落点提示（真实 hook 用 useCallback）。
  return { useLocale: () => ({ t: translate, locale: "zh-CN" }) };
});
// 行内 pointerdown/hover 计算由协调器直接驱动，面板 UI 用桩即可。
// 同时记录属性：外部拖入的落点提示（dropHint）必须在松手前传到对应窗格。
const paneProps = vi.hoisted(() => ({ current: [] as Record<string, unknown>[] }));
vi.mock("./FilePane", () => ({
  default: (props: Record<string, unknown>) => {
    paneProps.current.push(props);
    return <div data-testid="stub-pane" />;
  },
}));

import FilesWorkspacePanel from "./FilesWorkspacePanel";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { FILE_WORKSPACE_SETTING_KEY } from "../../lib/filesWorkspace/persist";
import {
  cancelFwDrag,
  clearFwClipboard,
  getFwClipboard,
  getFwDragState,
  isFwDragging,
  moveFwDrag,
  startFwDrag,
  updateFwHover,
} from "../../lib/filesWorkspace/interactions";
import { registerFileJob } from "../../lib/filesWorkspace/fileJobs";
import { __resetFileDrop, fileDropPendingCount } from "../../lib/fileDrop";
import type { FileJobSnapshot } from "../../lib/bridge";

import { FW_EVENT } from "../../lib/filesWorkspace/events";

const SRC = "D:\\src";
const DST = "D:\\dst";
const SOURCE_FILE = `${SRC}\\a.txt`;
// 与 Rust `trace::validate_external_id` / 前端 `isValidTraceId` 同一契约：16 位小写 hex。
const TRACE_ID_PATTERN = /^[0-9a-f]{16}$/;

const report = {
  operationId: "test-op",
  attempted: 1,
  ok: 1,
  failed: 0,
  skipped: 0,
  partial: 0,
  entries: [{ source: SOURCE_FILE, target: `${DST}\\a.txt`, status: "ok", reason: null }],
};
const jobSnapshot = (kind: string) => ({
  id: "job-1",
  kind,
  status: "completed",
  phase: "done",
  total: 1,
  done: 1,
  ok: 1,
  failed: 0,
  skipped: 0,
  partial: 0,
  bytesTotal: 0,
  bytesDone: 0,
  // 后端 finishedMs 是 epoch 毫秒；fixture 必须给「刚刚结束」的真实量级，
  // 否则 fileJobs.pruneCache 会把它当作过期终态任务立即清出缓存，
  // waitForFileJob 永远等不到（r9 剪切收尾测试踩到的夹具缺陷）。
  startedMs: Date.now() - 1,
  finishedMs: Date.now(),
  cancelable: false,
  cancelRequested: false,
  failures: [],
  message: null,
});

function seedTwoPaneLayout(): void {
  useSettingsStore.setState({
    settings: {
      [FILE_WORKSPACE_SETTING_KEY]: persistedLayout(),
    } as never,
  });
}

function listing(path: string, names: string[], hasMore = false, nextOffset = names.length) {
  return {
    path,
    truncated: hasMore,
    hasMore,
    nextOffset,
    entries: names.map((name) => ({
      name,
      kind: "file" as const,
      ext: "txt",
      size: 10,
      modifiedMs: 1,
      hidden: false,
      category: "text",
    })),
  };
}

function deleteSnapshot(total: number, ok: number, failed: number) {
  return {
    ...jobSnapshot("delete"),
    total,
    done: total,
    ok,
    failed,
    status: failed > 0 ? ("partial" as const) : ("completed" as const),
  } as FileJobSnapshot;
}

function operationPreview(items: number, complete = true) {
  return {
    effect: "copy" as const,
    items,
    files: Math.max(0, items - 1),
    dirs: 1,
    bytes: 1024 * 1024,
    conflicts: [],
    inaccessible: [],
    duplicates: [],
    warnings: [],
    complete,
  };
}

function persistedLayout() {
  return {
    version: 1,
    states: {
      global: {
        tree: {
          type: "split",
          id: "s1",
          direction: "horizontal",
          ratio: 0.5,
          first: { type: "pane", paneId: "pane-1" },
          second: { type: "pane", paneId: "pane-2" },
        },
        panes: [
          { paneId: "pane-1", tabs: [{ tabId: "t1", path: SRC }], activeTabId: "t1" },
          { paneId: "pane-2", tabs: [{ tabId: "t2", path: DST }], activeTabId: "t2" },
        ],
        activePaneId: "pane-1",
      },
    },
    templates: [],
    recentTemplates: [],
  };
}

/** 建立 files 会话并把落点登记到 pane-2 中心（等价目标窗格订阅上报）。 */
function startFilesDrag(): void {
  act(() => {
    startFwDrag({ kind: "files", paths: [SOURCE_FILE], fromPaneId: "pane-1" }, 100, 100);
  });
  act(() => {
    updateFwHover({ type: "center", paneId: "pane-2", dir: DST }, "pane-2");
  });
}

function expectNoFileIpc(): void {
  expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
  expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  expect(bridgeMocks.fsCopyPaths).not.toHaveBeenCalled();
  expect(bridgeMocks.fsMovePaths).not.toHaveBeenCalled();
  expect(bridgeMocks.fsDeletePaths).not.toHaveBeenCalled();
  expect(bridgeMocks.fsDeleteJobStart).not.toHaveBeenCalled();
}

beforeEach(() => {
  __resetFileDrop();
  nativeDropBridge.handlers.clear();
  dropConsumer.dispatch = false;
  Object.values(bridgeMocks).forEach((fn) => vi.mocked(fn).mockClear());
  paneProps.current.length = 0;
  bridgeMocks.fsCopyJobStart.mockResolvedValue(jobSnapshot("copy"));
  bridgeMocks.fsMoveJobStart.mockResolvedValue(jobSnapshot("move"));
  bridgeMocks.fsJobReport.mockResolvedValue(report);
  bridgeMocks.fsListDir.mockResolvedValue(listing(SRC, []));
  bridgeMocks.fsProbeDirectory.mockReset();
  bridgeMocks.fsPreviewOperation.mockReset().mockResolvedValue(operationPreview(2));
  bridgeMocks.fsPlaces.mockResolvedValue([]);
  // Normal source probes see existing files; conflict probes see empty destinations.
  bridgeMocks.fsStat.mockImplementation(async (paths: string[], includeTransferIdentity?: boolean) =>
    paths.map((path) => ({ path, exists: !includeTransferIdentity, kind: "file", modifiedMs: 1, size: 1 })),
  );
  seedTwoPaneLayout();
});

afterEach(() => {
  cancelFwDrag();
  clearFwClipboard();
  cleanup();
  __resetFileDrop();
  nativeDropBridge.handlers.clear();
  useSettingsStore.setState({ settings: null });
});

describe("面板级键盘导航", () => {
  it("Alt+Left/Right/Up 在活动窗格前进/后退/上一级", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    const pathOf = (paneId: string) => {
      const s = useFilesWorkspaceStore.getState();
      const pane = s.panes[paneId];
      return pane?.tabs.find((tab) => tab.tabId === pane.activeTabId)?.path;
    };
    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", `${SRC}\\sub`, "replace");
    });
    expect(pathOf("pane-1")).toBe(`${SRC}\\sub`);

    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    expect(pathOf("pane-1")).toBe(SRC);
    fireEvent.keyDown(window, { key: "ArrowRight", altKey: true });
    expect(pathOf("pane-1")).toBe(`${SRC}\\sub`);
    fireEvent.keyDown(window, { key: "ArrowUp", altKey: true });
    expect(pathOf("pane-1")).toBe(SRC);
  });
});

describe("面板级拖拽取消通道：不执行真实文件操作", () => {
  it("Escape 取消：会话清空，copy/move/delete IPC 0", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();
    expect(isFwDragging()).toBe(true);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(isFwDragging()).toBe(false);
    expect(getFwDragState().payload).toBeNull();
    expect(getFwDragState().hover).toBeNull();
    expectNoFileIpc();
  });

  it("pointercancel 取消：会话清空，IPC 0", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();

    fireEvent.pointerCancel(window, { pointerId: 1 });

    expect(isFwDragging()).toBe(false);
    expectNoFileIpc();
  });

  it("窗口失焦(blur)取消：会话清空，IPC 0", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();

    fireEvent.blur(window);

    expect(isFwDragging()).toBe(false);
    expectNoFileIpc();
  });

  it("指针离开文档（relatedTarget 为空）取消：会话清空，IPC 0", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();

    document.dispatchEvent(new PointerEvent("pointerleave", { relatedTarget: null }));

    expect(isFwDragging()).toBe(false);
    expect(bridgeMocks.fsDragOut).not.toHaveBeenCalled();
    expectNoFileIpc();
  });

  it("按住鼠标拖着文件越过窗口边界时只交给系统拖出", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();
    const paths = getFwDragState().payload;
    expect(paths?.kind).toBe("files");
    fireEvent.pointerMove(window, { pointerType: "mouse", buttons: 1, clientX: -8, clientY: 40 });
    const leave = new PointerEvent("pointerleave", { pointerType: "mouse", buttons: 1 });
    document.dispatchEvent(leave);
    document.dispatchEvent(leave);
    fireEvent.pointerUp(window);

    await waitFor(() => expect(bridgeMocks.fsDragOut).toHaveBeenCalledTimes(1));
    if (paths?.kind === "files") expect(bridgeMocks.fsDragOut).toHaveBeenCalledWith(paths.paths);
    expect(isFwDragging()).toBe(false);
    expectNoFileIpc();
  });

  it("拖动中卸载面板：监听回收并取消会话，IPC 0", async () => {
    const { unmount } = render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();

    unmount();

    expect(isFwDragging()).toBe(false);
    expectNoFileIpc();
  });

  it("快速连续两次拖动后均取消：无残留会话，IPC 0", async () => {
    render(<FilesWorkspacePanel project={null} />);
    for (let cycle = 0; cycle < 2; cycle += 1) {
      startFilesDrag();
      expect(isFwDragging()).toBe(true);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(isFwDragging()).toBe(false);
    }
    expectNoFileIpc();
  });
});

describe("面板级正常释放：IPC 恰为预期", () => {
  it("默认安全复制：pointerup 后 fsCopyJobStart 恰一次，目标目录与路径正确", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();

    fireEvent.pointerUp(window, { pointerId: 1 });

    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    const [paths, targetDir, strategy, operationId, traceId] = bridgeMocks.fsCopyJobStart.mock.calls[0];
    expect(paths).toEqual([SOURCE_FILE]);
    expect(targetDir).toBe(DST);
    expect(strategy).toBe("rename");
    expect(operationId).toBeTruthy();
    expect(traceId).toMatch(TRACE_ID_PATTERN);
  });

  it("文件夹对比通过真实确认入口发起 skip 复制，未确认时不发起", async () => {
    bridgeMocks.fsListDir.mockImplementation(async (path: string) => ({ ...listing(path, path.toLowerCase() === SRC.toLowerCase() ? ["a.txt"] : []), scanned: path.toLowerCase() === SRC.toLowerCase() ? 1 : 0 }));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getAllByTestId("stub-pane")).toHaveLength(2));
    act(() => {
      window.dispatchEvent(new CustomEvent(FW_EVENT.compare, { detail: { paneId: "pane-1", paths: [] } }));
    });

    fireEvent.click(await screen.findByRole("checkbox", { name: "fw.compare.selectItem" }));
    fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 3)).toEqual([[SOURCE_FILE], DST, "skip"]);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  });

  it("文件夹对比复制任务取消后，保留缺回执项但不重试已成功项", async () => {
    let destination: string[] = [];
    bridgeMocks.fsListDir.mockImplementation(async (path: string) => {
      const names = path.toLowerCase() === SRC.toLowerCase() ? ["a.txt", "b.txt"] : destination;
      return { ...listing(path, names), scanned: names.length };
    });
    bridgeMocks.fsCopyJobStart.mockResolvedValueOnce({
      ...jobSnapshot("copy"), status: "cancelled", total: 2, done: 1, cancelRequested: true,
    });
    bridgeMocks.fsJobReport.mockImplementationOnce(async () => {
      destination = ["a.txt"];
      return report;
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getAllByTestId("stub-pane")).toHaveLength(2));
    act(() => {
      window.dispatchEvent(new CustomEvent(FW_EVENT.compare, { detail: { paneId: "pane-1", paths: [] } }));
    });

    const table = await screen.findByRole("table", { name: "fw.compare.tableAria" });
    const checkbox = (name: string) => within(within(table).getByRole("row", { name: new RegExp(name) }))
      .getByRole<HTMLInputElement>("checkbox");
    fireEvent.click(checkbox("a\\.txt"));
    fireEvent.click(checkbox("b\\.txt"));
    fireEvent.click(screen.getByRole("button", { name: /fw.compare.copySelected/ }));
    fireEvent.click(screen.getByRole("button", { name: "fw.compare.confirmCopy" }));

    await waitFor(() => {
      expect(bridgeMocks.fsJobReport).toHaveBeenCalledWith("job-1");
      expect(screen.getAllByRole("checkbox", { name: "fw.compare.selectItem" })).toHaveLength(1);
      expect(checkbox("b\\.txt").checked).toBe(true);
      expect(screen.getByRole<HTMLButtonElement>("button", { name: "fw.compare.confirmCopy" }).disabled).toBe(false);
    });
    expect(screen.queryByText("fw.compare.copySelectionChanged")).toBeNull();
    expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 3)).toEqual([[SOURCE_FILE, `${SRC}\\b.txt`], DST, "skip"]);
  });

  it("Shift 按住：解析为移动，pointerup 后 fsMoveJobStart 恰一次", async () => {
    render(<FilesWorkspacePanel project={null} />);
    startFilesDrag();
    act(() => moveFwDrag(undefined, undefined, { shiftKey: true }));

    fireEvent.pointerUp(window, { pointerId: 1 });

    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    const [paths, targetDir, , operationId, traceId] = bridgeMocks.fsMoveJobStart.mock.calls[0];
    expect(paths).toEqual([SOURCE_FILE]);
    expect(targetDir).toBe(DST);
    expect(operationId).toBeTruthy();
    expect(traceId).toMatch(TRACE_ID_PATTERN);
  });

  it("无合法落点（hover 为空）时 pointerup 早退，不产生 IPC", async () => {
    render(<FilesWorkspacePanel project={null} />);
    act(() => {
      startFwDrag({ kind: "files", paths: [SOURCE_FILE], fromPaneId: "pane-1" }, 100, 100);
    });
    // 不登记 hover。

    fireEvent.pointerUp(window, { pointerId: 1 });

    expectNoFileIpc();
  });

  it("拖到顶栏垃圾桶：pointerup 后按「移入回收站」启动删除任务（permanent=false）", async () => {
    const deleteJob: FileJobSnapshot = jobSnapshot("delete") as FileJobSnapshot;
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteJob);
    registerFileJob(deleteJob);
    render(<FilesWorkspacePanel project={null} />);
    const target = document.querySelector<HTMLElement>("[data-fw-trash-drop]");
    expect(target).not.toBeNull();
    vi.spyOn(target as HTMLElement, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 30,
      bottom: 30,
      width: 30,
      height: 30,
      x: 0,
      y: 0,
      toJSON: () => {},
    } as DOMRect);

    act(() => {
      startFwDrag({ kind: "files", paths: [SOURCE_FILE], fromPaneId: "pane-1" }, 15, 15);
    });
    await waitFor(() => expect(getFwDragState().hover?.type).toBe("trash"));
    expect(screen.getByText("fw.drag.trashCount")).toBeTruthy();
    expect(screen.queryByText("fw.drag.fileDenied")).toBeNull();

    fireEvent.pointerUp(window, { pointerId: 1 });

    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledWith([SOURCE_FILE], false, expect.any(String));
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  });
});

// ── 剪切链路（FW-FILE-004，r9）──────────────────────────────────────────

describe("剪切链路（FW-FILE-004）", () => {
  it("Ctrl+X 建立剪切 payload（含来源窗格），不产生文件 IPC；剪切横幅出现", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });

    fireEvent.keyDown(window, { key: "x", ctrlKey: true });

    // Ctrl+X 现在先补记复制时刻序列号（FW-FILE-005）再写剪贴板：等待异步写入完成。
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
    const clip = getFwClipboard();
    expect(clip?.paths).toEqual([SOURCE_FILE]);
    expect(clip?.sourcePaneId).toBe("pane-1");
    expectNoFileIpc();
    // 全局剪切横幅（只清内部剪贴板的一键入口）。
    expect(screen.getByText("fw.cut.banner")).toBeTruthy();
  });

  it("Ctrl+C 覆盖之前的剪切状态", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("copy"));
    expectNoFileIpc();
  });

  it("Ctrl+V 粘贴剪切内容到另一窗格：fsMoveJobStart 恰一次；全部成功后剪贴板自动清空", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));

    // 活动窗格切到目标（DST）：粘贴目标必须不同于源目录。
    act(() => {
      useFilesWorkspaceStore.getState().setActivePane("pane-2");
    });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });

    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    const [paths, targetDir, , operationId, traceId] = bridgeMocks.fsMoveJobStart.mock.calls[0];
    expect(paths).toEqual([SOURCE_FILE]);
    expect(targetDir).toBe(DST);
    expect(operationId).toBeTruthy();
    expect(traceId).toMatch(TRACE_ID_PATTERN);
    // 报告 ok → 剪切收尾清空内部剪贴板。
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("旧剪切移动报告晚于新复制时不清除新剪贴板", async () => {
    let finishReport!: (value: typeof report) => void;
    bridgeMocks.fsJobReport.mockReturnValueOnce(new Promise((resolve) => {
      finishReport = resolve;
    }));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE));
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));

    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));

    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-1"));
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("copy"));
    const newClipboard = getFwClipboard();

    await act(async () => {
      finishReport(report);
    });
    expect(getFwClipboard()).toBe(newClipboard);
  });


  it("任务取消：未处理项保留在剪切剪贴板，不静默清空", async () => {
    bridgeMocks.fsMoveJobStart.mockResolvedValueOnce({
      ...jobSnapshot("move"),
      status: "cancelled",
      done: 0,
      ok: 0,
    });
    bridgeMocks.fsJobReport.mockResolvedValueOnce({
      ...report,
      ok: 0,
      entries: [],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
    act(() => {
      useFilesWorkspaceStore.getState().setActivePane("pane-2");
    });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });

    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const clip = getFwClipboard();
      expect(clip?.mode).toBe("cut");
      expect(clip?.paths).toEqual([SOURCE_FILE]);
    });
  });

  it("部分失败：只有失败项留在剪切剪贴板", async () => {
    bridgeMocks.fsJobReport.mockResolvedValueOnce({
      ...report,
      ok: 1,
      entries: [{ source: SOURCE_FILE, target: `${DST}\\a.txt`, status: "ok", reason: null }],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore
        .getState()
        .setSelection("pane-1", [SOURCE_FILE, `${SRC}\\b.txt`], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
    act(() => {
      useFilesWorkspaceStore.getState().setActivePane("pane-2");
    });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });

    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() => {
      const clip = getFwClipboard();
      // 报告只确认 SOURCE_FILE 成功：b.txt 未确认，必须保留。
      expect(clip?.paths).toEqual([`${SRC}\\b.txt`]);
    });
  });
});

describe("外部拖入载荷：网页图片与暂存字节都能写进窗格目录", () => {
  function mountPaneHit(): { restore: () => void } {
    const el = document.createElement("div");
    el.dataset.fwPaneId = "pane-2";
    document.body.appendChild(el);
    const original = document.elementFromPoint;
    document.elementFromPoint = () => el;
    return {
      restore: () => {
        document.elementFromPoint = original;
        el.remove();
      },
    };
  }

  it.each(["same", "changed", "returned"] as const)("空分栏拖入文件夹只在原项目未切换时打开：%s", async (scope) => {
    const folder = "D:\\dropped-directory";
    const originalScope = useFilesWorkspaceStore.getState().stateKey;
    const view = render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const stateKey = useFilesWorkspaceStore.getState().stateKey;
    act(() => useFilesWorkspaceStore.getState().closeTab("pane-2", "t2"));
    expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs).toHaveLength(0);
    let finish!: (entries: { path: string; kind: string; exists: boolean }[]) => void;
    bridgeMocks.fsStat.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const hit = mountPaneHit();
    try {
      act(() => (dropConsumer.current as DropConsumer).onPayload(
        { kind: "local-files", paths: [folder] }, { x: 10, y: 10 }, { operationId: "drop-empty" },
      ));
      await waitFor(() => expect(bridgeMocks.fsStat).toHaveBeenCalledWith([folder]));
      if (scope !== "same") act(() => useFilesWorkspaceStore.setState({ stateKey: "other-project" }));
      if (scope === "returned") act(() => useFilesWorkspaceStore.setState({ stateKey }));
      await act(async () => finish([{ path: folder, kind: "dir", exists: true }]));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("drop-empty"));
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs.map((tab) => tab.path))
        .toEqual(scope === "same" ? [folder] : []);
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    } finally {
      hit.restore();
      view.unmount();
      useFilesWorkspaceStore.setState({ stateKey: originalScope });
    }
  });

  it("网页图片（无扩展名 CDN 地址）→ 下载到当前目录，不按链接拒绝", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    bridgeMocks.shelfDownloadImageToFolder.mockResolvedValue({
      ...report, success: 1,
      entries: [...report.entries, { ...report.entries[0], target: DST + "\\skipped.txt", status: "skipped" }],
    });
    const onSaved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, onSaved);

    const hit = mountPaneHit();
    const url = "https://files.oaiusercontent.com/file-abc123?se=2026";
    try {
      act(() => {
        (
          dropConsumer.current as {
            onPayload: (
              payload: Record<string, unknown>,
              point: { x: number; y: number },
              meta: Record<string, unknown>,
            ) => void;
          }
        ).onPayload(
          { kind: "url", url, isImage: true },
          { x: 10, y: 10 },
          { operationId: "op-img-url", failures: [], skipped: 0 },
        );
      });

      await waitFor(() =>
        expect(bridgeMocks.shelfDownloadImageToFolder).toHaveBeenCalledWith(DST, url),
      );
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
      expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalled();
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
      await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
      expect(onSaved.mock.calls[0][0].detail).toMatchObject({ paneId: "pane-2", dir: DST, paths: [report.entries[0].target] });
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, onSaved);
      hit.restore();
    }
  });

  it("图片字节 → 只传 operationId 提交到当前目录", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    bridgeMocks.dragPayloadCommitFolder.mockResolvedValue(report);

    const hit = mountPaneHit();
    try {
      act(() => {
        (
          dropConsumer.current as {
            onPayload: (
              payload: Record<string, unknown>,
              point: { x: number; y: number },
              meta: Record<string, unknown>,
            ) => void;
          }
        ).onPayload(
          { kind: "image", count: 1, items: [{ name: "a.png", size: 1, itemKind: "image" }] },
          { x: 10, y: 10 },
          { operationId: "op-img", failures: [], skipped: 0 },
        );
      });

      await waitFor(() =>
        expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledWith("op-img", DST),
      );
      expect(bridgeMocks.shelfDownloadImageToFolder).not.toHaveBeenCalled();
      // 会话被提交命令消费，不能再 discard（否则会丢内容/重复释放）。
      expect(bridgeMocks.dragPayloadDiscard).not.toHaveBeenCalled();
    } finally {
      hit.restore();
    }
  });
});

const FOLDER = "D:\\dst\\子目录";

/** 让 elementFromPoint 返回「窗格里的一个目录行」（与真实 DOM 标记一致）。 */
function mountFolderRow(): { restore: () => void } {
  const pane = document.createElement("div");
  pane.dataset.fwPaneId = "pane-2";
  const row = document.createElement("div");
  row.dataset.fwPath = FOLDER;
  row.dataset.fwKind = "dir";
  pane.appendChild(row);
  document.body.appendChild(pane);
  const original = document.elementFromPoint;
  document.elementFromPoint = () => row;
  return {
    restore: () => {
      document.elementFromPoint = original;
      pane.remove();
    },
  };
}

type DropConsumer = {
  onEnter: (p: { x: number; y: number }) => void;
  onOver: (p: { x: number; y: number }) => void;
  onDrop: (paths: string[], p: { x: number; y: number }) => void;
  onPayload: (
    payload: Record<string, unknown>,
    point: { x: number; y: number },
    meta: Record<string, unknown>,
  ) => void;
};

function lastPaneProps(paneId: string): Record<string, unknown> | undefined {
  const hits = paneProps.current.filter((p) => p.paneId === paneId);
  return hits[hits.length - 1];
}

describe("外部拖入路径栏", () => {
  const point = { x: 10, y: 10 };
  const dest = "D:\\typed-target";
  async function fixture(draft?: string) {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const pane = document.createElement("div");
    pane.dataset.fwPaneId = "pane-2";
    const address = document.createElement("div");
    address.dataset.fwAddressDrop = "";
    const input = document.createElement("input");
    input.className = "fw-path-input";
    input.value = draft ?? "";
    if (draft !== undefined) address.appendChild(input);
    pane.appendChild(address);
    document.body.appendChild(pane);
    const previous = document.elementFromPoint;
    document.elementFromPoint = () => draft === undefined ? address : input;
    const consumer = dropConsumer.current as DropConsumer;
    return { consumer, input, cleanupHit: () => { document.elementFromPoint = previous; pane.remove(); } };
  }
  it("面包屑高亮地址栏并复制到命中窗格当前目录", async () => {
    const { consumer, cleanupHit } = await fixture();
    try {
      act(() => consumer.onOver(point));
      expect(lastPaneProps("pane-2")?.dropHint).toMatchObject({ type: "center", addressBar: true, dir: DST });
      act(() => consumer.onDrop([SOURCE_FILE], point));
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(DST);
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    } finally { cleanupHit(); }
  });
  it("编辑态支持未按回车的有效目录，保留外部复制语义", async () => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    const { consumer, cleanupHit } = await fixture(dest);
    const copied = dest + "\\a.txt";
    bridgeMocks.fsJobReport.mockResolvedValueOnce({ ...report, entries: [{ ...report.entries[0], target: copied }] });
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => consumer.onPayload({ kind: "local-files", paths: [SOURCE_FILE] }, point, { operationId: "typed" }));
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith(dest);
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(dest);
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("typed"));
      expect(saved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ detail: { paneId: "pane-2", tabId: "t2", dir: dest, paths: [copied] } }));
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(dest);
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it("地址草稿指向不存在的目录时，不向草稿或当前窗格落地", async () => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ path: dest, status: "notFound" });
    const { consumer, cleanupHit } = await fixture(dest);
    useUiStore.getState().dismissToast();
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => consumer.onPayload(
        { kind: "local-files", paths: [SOURCE_FILE] },
        point,
        { operationId: "address-missing-draft" },
      ));

      await waitFor(() =>
        expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("address-missing-draft"));
      expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith(dest);
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
      expect(useUiStore.getState().toast).toMatchObject({ kind: "warning" });
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(DST);
      expect(saved).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it.each([false, true])("地址栏拖放没有成功回执时不提示成功（终态先到：%s）", async (earlyTerminal) => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    const { consumer, cleanupHit } = await fixture(dest);
    bridgeMocks.fsJobReport.mockResolvedValueOnce({ ...report, ok: 0, entries: [] });
    const serverJob = { ...jobSnapshot("copy"), id: "server-assigned-copy-id" } as FileJobSnapshot;
    let resolveStart: (job: FileJobSnapshot) => void = () => { throw new Error("start not issued") };
    if (earlyTerminal) {
      bridgeMocks.fsCopyJobStart.mockImplementationOnce(() => new Promise<FileJobSnapshot>((resolve) => {
        resolveStart = resolve;
      }));
    }
    const saved = vi.fn();
    const notices: string[] = [];
    const stopNotices = useUiStore.subscribe((next, previous) => {
      if (next.toast && next.toast.id !== previous.toast?.id) notices.push(next.toast.message);
    });
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => consumer.onPayload(
        { kind: "local-files", paths: [SOURCE_FILE] },
        point,
        { operationId: "address-empty-receipt" },
      ));
      if (earlyTerminal) {
        await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
        expect(bridgeMocks.fsCopyJobStart.mock.calls[0][3]).not.toBe(serverJob.id);
        await act(async () => { registerFileJob(serverJob); });
        expect(notices).not.toContain("fw.queue.toastDone");
        await act(async () => { resolveStart(serverJob); });
      }
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("address-empty-receipt"));
      expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
      expect(useUiStore.getState().toast).toMatchObject({ message: "fw.report.noConfirmedResult", kind: "warning" });
      expect(notices).not.toContain("fw.queue.toastDone");
      expect(saved).not.toHaveBeenCalled();
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(DST);
    } finally {
      stopNotices();
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it("首次拖入成功后，第二批全跳过不再发布定位回执", async () => {
    const { consumer, cleanupHit } = await fixture();
    // Isolate the notice from earlier tests: this fixture does not mount the toast consumer.
    useUiStore.getState().dismissToast();
    bridgeMocks.dragPayloadCommitFolder.mockResolvedValueOnce({
      batch_id: "mixed-all-skipped", target_id: "shelf-folder", target_path: DST, op: "copy",
      total: 1, success: 0, skipped: 1, failed: 0, partial: 0,
      entries: [{ status: "skipped", source: DST + "\\a.txt", target: null }],
    });
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      const savedPath = DST + "\\a.txt";
      bridgeMocks.fsJobReport.mockResolvedValueOnce({ ...report, entries: [{ ...report.entries[0], target: savedPath }] });
      act(() => consumer.onPayload(
        { kind: "local-files", paths: [SOURCE_FILE] },
        point,
        { operationId: "address-first-success" },
      ));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("address-first-success"));
      expect(saved).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        detail: { paneId: "pane-2", tabId: "t2", dir: DST, paths: [savedPath] },
      }));
      bridgeMocks.fsCopyJobStart.mockClear();
      bridgeMocks.dragPayloadDiscard.mockClear();
      useUiStore.getState().dismissToast();

      act(() => consumer.onPayload(
        { kind: "mixed", parts: [{ kind: "local-files", count: 1, label: "1 个本地文件" }] },
        point,
        { operationId: "mixed-all-skipped" },
      ));
      await waitFor(() => expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledExactlyOnceWith("mixed-all-skipped", DST));
      await waitFor(() => expect(useUiStore.getState().toast)
        .toMatchObject({ message: "fw.report.withSkipped", kind: "info" }));
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
      expect(bridgeMocks.dragPayloadDiscard).not.toHaveBeenCalled();
      expect(saved).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it("原生混合载荷部分未读到时，提示未落盘，只定位真实回执", async () => {
    const { consumer, cleanupHit } = await fixture();
    useUiStore.getState().dismissToast();
    translate.mockClear();
    const savedPath = DST + "\\a.txt";
    bridgeMocks.dragPayloadCommitFolder.mockResolvedValueOnce({
      batch_id: "mixed-partial-stage", target_id: "shelf-folder", target_path: DST, op: "copy",
      total: 2, success: 1, skipped: 1, failed: 0, partial: 0,
      entries: [
        { status: "ok", source: SOURCE_FILE, target: savedPath },
        { status: "skipped", source: DST + "\\b.txt", target: null },
      ],
    });
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => consumer.onPayload(
        { kind: "mixed", parts: [{ kind: "local-files", count: 2, label: "2 个本地文件" }] },
        point,
        { operationId: "mixed-partial-stage", skipped: 1,
          failures: [{ code: "DRAG_VIRTUAL_FILE_READ_FAILED", scope: "virtual-file", reason: "来源详情" }] },
      ));
      await waitFor(() => expect(useUiStore.getState().toast)
        .toMatchObject({ message: "fw.report.dragStagingPartial", kind: "warning" }));
      expect(translate).toHaveBeenCalledWith("fw.report.dragStagingPartial",
        { count: 1, stagingSkipped: 1, failed: 0, partial: 0, skipped: 1 });
      expect(useUiStore.getState().toasts).not.toContainEqual(expect.objectContaining({ kind: "success" }));
      expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledExactlyOnceWith("mixed-partial-stage", DST);
      expect(bridgeMocks.dragPayloadDiscard).not.toHaveBeenCalled();
      expect(saved).toHaveBeenCalledTimes(1);
      expect(saved.mock.calls[0][0].detail).toMatchObject({ dir: DST, paths: [savedPath] });
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });

  it("原生暂存载荷延迟到达时使用释放瞬间的地址，重复载荷不重复复制", async () => {
    dropConsumer.dispatch = true;
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    const { input, cleanupHit } = await fixture(dest);
    const operationId = "address-accepted";
    const probe = { kind: "local-files", canDirectory: true };
    const emit = (name: string, data: unknown) =>
      nativeDropBridge.handlers.get("taskdock://drag-" + name)?.({ payload: data });
    try {
      await waitFor(() => expect(nativeDropBridge.handlers.has("taskdock://drag-payload")).toBe(true));
      act(() => {
        emit("probe", { phase: "enter", point, probe });
        emit("accepted", { operationId, point, probe });
      });
      expect(fileDropPendingCount()).toBe(1);
      input.value = "D:\\different-draft";
      const payload = { kind: "local-files", paths: [SOURCE_FILE], count: 1 };
      act(() => {
        emit("payload", { operationId, point, payload, failures: [], skipped: 0 });
        emit("payload", { operationId, point, payload, failures: [], skipped: 0 });
      });
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith(operationId));
      expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith(dest);
      expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(dest);
      expect(fileDropPendingCount()).toBe(0);
    } finally { cleanupHit(); }
  });
  it("路径栏投递遇到重名时等待决策，取消不复制也不跳目录", async () => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    const targetFile = dest + "\\a.txt";
    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((path) => ({ path, exists: path === SOURCE_FILE || path === targetFile, kind: "file", modifiedMs: 1, size: 1 })),
    );
    const { consumer, cleanupHit } = await fixture(dest);
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => consumer.onDrop([SOURCE_FILE], point));
      expect(await screen.findByRole("dialog", { name: "fw.conflict.aria" })).toBeTruthy();
      expect(screen.getByLabelText("fw.conflict.itemChoice").getAttribute("title")).toBe(targetFile);
      expectNoFileIpc();
      expect(saved).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.conflict.aria" })).toBeNull());
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(DST);
      expectNoFileIpc();
      expect(saved).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it.each(["不切换", "确认前离开目标", "只切换另一窗格", "复制启动后离开目标"] as const)("路径栏重名确认按目标目录生命周期处理：%s", async (change) => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    const targetFile = dest + "\\a.txt";
    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((path) => ({ path, exists: path === SOURCE_FILE || path === targetFile, kind: "file", modifiedMs: 1, size: 1, transferDecisionVersion: 1 })),
    );
    const { consumer, cleanupHit } = await fixture(dest);
    const reportResult = { ...report, success: 1, entries: [{ ...report.entries[0], target: targetFile }] };
    let finish!: (value: typeof reportResult) => void;
    const pending = new Promise<typeof reportResult>((resolve) => { finish = resolve; });
    if (change !== "确认前离开目标") bridgeMocks.fsJobReport.mockReturnValueOnce(pending);
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    const leaveAndReturn = () => act(() => {
      const state = useFilesWorkspaceStore.getState();
      expect(state.openInPane("pane-2", "D:\\elsewhere", "replace")).toBe(true);
      expect(state.openInPane("pane-2", DST, "replace")).toBe(true);
    });
    try {
      act(() => consumer.onDrop([SOURCE_FILE], point));
      await screen.findByRole("dialog", { name: "fw.conflict.aria" });
      if (change === "确认前离开目标") leaveAndReturn();
      if (change === "只切换另一窗格") {
        act(() => { expect(useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\unrelated", "replace")).toBe(true); });
      }
      fireEvent.click(screen.getByRole("button", { name: "fw.conflict.confirm" }));
      await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.conflict.aria" })).toBeNull());
      if (change === "确认前离开目标") {
        expectNoFileIpc();
        expect(saved).not.toHaveBeenCalled();
        expect(useUiStore.getState().toast).toMatchObject({ message: "fw.menu.transferContextChanged", kind: "warning" });
        return;
      }
      await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], dest]);
      if (change === "复制启动后离开目标") leaveAndReturn();
      await act(async () => { finish(reportResult); await pending; });
      expect(saved).toHaveBeenCalledTimes(change === "复制启动后离开目标" ? 0 : 1);
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(change === "复制启动后离开目标" ? DST : dest);
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      cleanupHit();
    }
  });
  it("路径栏递归预演过期后在文件探测前提示并停止", async () => {
    const sourceDir = SRC + "\\preview-stale-dir";
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok" });
    bridgeMocks.fsPreviewOperation.mockResolvedValue(operationPreview(1000));
    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((path) => ({ path, exists: path === sourceDir || path === dest, kind: "dir", modifiedMs: 1, size: null })),
    );
    const { consumer, cleanupHit } = await fixture(dest);
    try {
      act(() => consumer.onDrop([sourceDir], point));
      const confirm = await screen.findByRole("button", { name: "fw.opPreview.confirm" });
      act(() => {
        const state = useFilesWorkspaceStore.getState();
        expect(state.openInPane("pane-2", "D:\\preview-stale-away", "replace")).toBe(true);
        expect(state.openInPane("pane-2", DST, "replace")).toBe(true);
      });
      const targetStatCount = () => bridgeMocks.fsStat.mock.calls.filter(([paths]) => paths.length === 1 && paths[0] === dest).length;
      const before = targetStatCount();
      fireEvent.click(confirm);
      await waitFor(() => expect(screen.queryByRole("button", { name: "fw.opPreview.confirm" })).toBeNull());
      expect(targetStatCount()).toBe(before);
      expectNoFileIpc();
      expect(useUiStore.getState().toast).toMatchObject({ message: "fw.menu.transferContextChanged", kind: "warning" });
    } finally { cleanupHit(); }
  });
  it.each(["pwsh", "", dest])("不可投递的输入 %s 不回退到当前目录", async (draft) => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "notDir" });
    const { consumer, cleanupHit } = await fixture(draft);
    try {
      act(() => consumer.onPayload({ kind: "local-files", paths: [SOURCE_FILE] }, point, { operationId: "invalid" }));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("invalid"));
      expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledTimes(draft === dest ? 1 : 0);
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    } finally { cleanupHit(); }
  });
  it.each([false, true])("探测期间切换目录后不提交旧拖入（返回原目录：%s）", async (returnToOriginal) => {
    let finish!: (value: { status: string }) => void;
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const { consumer, cleanupHit } = await fixture(dest);
    try {
      act(() => consumer.onPayload({ kind: "local-files", paths: [SOURCE_FILE] }, point, { operationId: "stale" }));
      await waitFor(() => expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(dest));
      act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", "D:\\changed-dir", "replace"); });
      if (returnToOriginal) act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", DST, "replace"); });
      await act(async () => { finish({ status: "ok" }); });
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("stale"));
      expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    } finally { cleanupHit(); }
  });
});

describe("外部拖入：鼠标下的子文件夹是独立落点", () => {
  it("悬停目录行即高亮该行（dropHint.path），不是整片窗格", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const hit = mountFolderRow();
    try {
      act(() => {
        (dropConsumer.current as DropConsumer).onEnter({ x: 10, y: 10 });
      });
      const props = lastPaneProps("pane-2");
      expect(props?.dropHint).toMatchObject({ type: "folder", path: FOLDER });
    } finally {
      hit.restore();
    }
  });

  it("本地文件落到目录行：目标目录就是该子目录，不是窗格当前目录", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const hit = mountFolderRow();
    try {
      act(() => {
        (dropConsumer.current as DropConsumer).onDrop([SOURCE_FILE], { x: 10, y: 10 });
      });
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      const [, targetDir] = bridgeMocks.fsCopyJobStart.mock.calls[0];
      expect(targetDir).toBe(FOLDER);
    } finally {
      hit.restore();
    }
  });

  it.each([false, true])("本地文件复制成功仅在未离开原目录时定位（中途离开又返回：%s）", async (changed) => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const hit = mountFolderRow();
    const result = { ...report, success: 1, entries: [{ ...report.entries[0], target: FOLDER + "\\a.txt" }] };
    let finish!: (value: typeof result) => void;
    bridgeMocks.fsJobReport.mockReturnValueOnce(new Promise<typeof result>((resolve) => { finish = resolve; }));
    const saved = vi.fn();
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => (dropConsumer.current as DropConsumer).onPayload(
        { kind: "local-files", paths: [SOURCE_FILE] }, { x: 10, y: 10 }, { operationId: "local-aba" },
      ));
      await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], FOLDER]);
      if (changed) {
        act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", "D:\\away", "replace"); });
        act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", DST, "replace"); });
      }
      await act(async () => { finish(result); });
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("local-aba"));
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(changed ? DST : FOLDER);
      expect(saved).toHaveBeenCalledTimes(changed ? 0 : 1);
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      hit.restore();
    }
  });

  it.each(["image", "file"] as const)("网页 %s 下载期间离开后再回来，不被迟到结果跳进子目录", async (kind) => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    const hit = mountFolderRow();
    const saved = vi.fn();
    const result = { ...report, success: 1, entries: [{ ...report.entries[0], target: FOLDER + "\\a.txt" }] };
    let finish!: (value: typeof result) => void;
    const pending = new Promise<typeof result>((resolve) => { finish = resolve; });
    const download = kind === "image" ? bridgeMocks.shelfDownloadImageToFolder : bridgeMocks.shelfDownloadFileToFolder;
    download.mockReturnValueOnce(pending);
    const url = kind === "image" ? "https://example.com/art" : "https://example.com/file.pdf";
    window.addEventListener(FW_EVENT.dropSaved, saved);
    try {
      act(() => (dropConsumer.current as DropConsumer).onPayload(
        { kind: "url", url, isImage: kind === "image", isFile: kind === "file" }, { x: 10, y: 10 }, { operationId: "remote-aba" },
      ));
      expect(download).toHaveBeenCalledExactlyOnceWith(FOLDER, url);
      act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", "D:\\away", "replace"); });
      act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", DST, "replace"); });
      await act(async () => { finish(result); await pending; });
      expect(useFilesWorkspaceStore.getState().panes["pane-2"].tabs[0].path).toBe(DST);
      expect(saved).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, saved);
      hit.restore();
    }
  });

  it("明确文件链接落到目录行：下载到该子目录（不走图片下载器）", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    bridgeMocks.shelfDownloadFileToFolder.mockResolvedValue(report);
    const hit = mountFolderRow();
    const url = "https://files.example/季度报告.pdf?token=1";
    try {
      act(() => {
        (dropConsumer.current as DropConsumer).onPayload(
          { kind: "url", url, isImage: false, isFile: true },
          { x: 10, y: 10 },
          { operationId: "op-file-url", failures: [], skipped: 0 },
        );
      });
      await waitFor(() =>
        expect(bridgeMocks.shelfDownloadFileToFolder).toHaveBeenCalledWith(FOLDER, url),
      );
      expect(bridgeMocks.shelfDownloadImageToFolder).not.toHaveBeenCalled();
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
      expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalled();
    } finally {
      hit.restore();
    }
  });

  it("网页图片落到目录行：保存进该子目录", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    bridgeMocks.shelfDownloadImageToFolder.mockResolvedValue(report);
    const hit = mountFolderRow();
    const url = "https://files.oaiusercontent.com/file-abc?se=1";
    try {
      act(() => {
        (dropConsumer.current as DropConsumer).onPayload(
          { kind: "url", url, isImage: true, isFile: false },
          { x: 10, y: 10 },
          { operationId: "op-img-url", failures: [], skipped: 0 },
        );
      });
      await waitFor(() =>
        expect(bridgeMocks.shelfDownloadImageToFolder).toHaveBeenCalledWith(FOLDER, url),
      );
      expect(bridgeMocks.shelfDownloadFileToFolder).not.toHaveBeenCalled();
    } finally {
      hit.restore();
    }
  });
});

// ── P0 修复：删除终态后的选择清理 / Ctrl+A 全目录 / 垃圾桶 ───────────────
describe("P0：删除只清理明确成功的路径", () => {
  const OK = `${SRC}\\ok.txt`;
  const FAILED = `${SRC}\\failed.txt`;

  it.each([false, true])("键盘删除分派活动窗格，永久删除=%s", async (permanent) => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [OK, FAILED], OK));

    const request = vi.fn();
    window.addEventListener(FW_EVENT.requestDelete, request);
    try {
      fireEvent.keyDown(window, { key: "Delete", shiftKey: permanent });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].detail).toEqual({
        paneId: "pane-1", paths: [OK, FAILED], permanent,
      });
      // The actual FilePane owns confirmation; keyboard dispatch must never start the job on its own.
      expect(bridgeMocks.fsDeleteJobStart).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.requestDelete, request);
    }
  });

  it("垃圾桶拖放部分完成：失败项保留选择；取消则不发起删除", async () => {
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteSnapshot(2, 1, 1));
    bridgeMocks.fsJobReport.mockResolvedValue({
      operationId: "trash-partial",
      attempted: 2,
      ok: 1,
      failed: 1,
      skipped: 0,
      partial: 0,
      entries: [
        { source: OK, target: null, status: "ok", reason: null },
        { source: FAILED, target: null, status: "failed", reason: "locked" },
      ],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [OK, FAILED], OK));
    const target = document.querySelector<HTMLElement>("[data-fw-trash-drop]")!;
    vi.spyOn(target, "getBoundingClientRect").mockReturnValue({
      left: 0, top: 0, right: 30, bottom: 30, width: 30, height: 30, x: 0, y: 0,
      toJSON: () => {},
    } as DOMRect);

    act(() => {
      startFwDrag({ kind: "files", paths: [OK, FAILED], fromPaneId: "pane-1" }, 15, 15);
    });
    await waitFor(() => expect(getFwDragState().hover?.type).toBe("trash"));
    fireEvent.pointerUp(window, { pointerId: 1 });

    await waitFor(() =>
      expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledWith([OK, FAILED], false, expect.any(String)),
    );
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([FAILED]),
    );

    // 取消通道：同一垃圾桶目标上按 Escape，不发起新删除且选择不变。
    vi.mocked(bridgeMocks.fsDeleteJobStart).mockClear();
    act(() => {
      startFwDrag({ kind: "files", paths: [FAILED], fromPaneId: "pane-1" }, 15, 15);
    });
    await waitFor(() => expect(getFwDragState().hover?.type).toBe("trash"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(bridgeMocks.fsDeleteJobStart).not.toHaveBeenCalled();
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([FAILED]);
  });
});

describe("P0：Ctrl+A 选择整个目录（含未加载分页）", () => {
  const SELECT_DIR = "D:\\select-all-panel";
  const NAMES = ["a.txt", "b.txt", "c.txt"];

  it("有搜索词时将 Ctrl+A 交给活动结果窗格，不读未加载的普通目录分页", async () => {
    bridgeMocks.fsListDir.mockResolvedValue(listing(SELECT_DIR, ["a.txt"], true, 1));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      const state = useFilesWorkspaceStore.getState();
      state.openInPane("pane-1", SELECT_DIR, "replace");
      const tabId = useFilesWorkspaceStore.getState().panes["pane-1"].activeTabId!;
      state.patchTab("pane-1", tabId, { search: "a" });
    });
    const select = vi.fn();
    window.addEventListener(FW_EVENT.selectAllVisible, select);
    try {
      const tabId = useFilesWorkspaceStore.getState().panes["pane-1"].activeTabId;
      fireEvent.keyDown(window, { key: "a", ctrlKey: true });
      expect(select).toHaveBeenCalledTimes(1);
      expect(select.mock.calls[0][0].detail).toEqual({ paneId: "pane-1", tabId, dir: SELECT_DIR });
      expect(bridgeMocks.fsListDir.mock.calls.some(([, , offset]) => offset > 0)).toBe(false);
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths ?? []).toEqual([]);
    } finally {
      window.removeEventListener(FW_EVENT.selectAllVisible, select);
    }
  });

  it("多页全部加载后，Ctrl+A → Ctrl+C → Delete 都使用真实完整路径", async () => {
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) => {
      if (offset === 0) return listing(SELECT_DIR, ["a.txt", "b.txt"], true, 2);
      return listing(SELECT_DIR, ["c.txt"], false, 3);
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", SELECT_DIR, "replace");
    });
    await waitFor(() => expect(document.querySelector("[data-fw-trash-drop]")).toBeTruthy());

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual(
        NAMES.map((name) => `${SELECT_DIR}\\${name}`),
      ),
    );

    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    // Ctrl+C 先补记序列号再写剪贴板（FW-FILE-005）：等待异步写入完成。
    await waitFor(() =>
      expect(getFwClipboard()?.paths).toEqual(NAMES.map((name) => `${SELECT_DIR}\\${name}`)),
    );

    const request = vi.fn();
    window.addEventListener(FW_EVENT.requestDelete, request);
    try {
      fireEvent.keyDown(window, { key: "Delete" });
      expect(request).toHaveBeenCalledTimes(1);
      expect(request.mock.calls[0][0].detail).toEqual({
        paneId: "pane-1",
        paths: NAMES.map((name) => `${SELECT_DIR}\\${name}`),
        permanent: false,
      });
      expect(bridgeMocks.fsDeleteJobStart).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.requestDelete, request);
    }
  });

  it("加载中取消：不把已加载分页冒充完整选择，原选择保持不变", async () => {
    const CANCEL_DIR = "D:\\select-all-cancel";
    let resolveSecond!: () => void;
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) => {
      if (offset === 0) return listing(CANCEL_DIR, ["a.txt"], true, 1);
      return new Promise((resolve) => {
        resolveSecond = () => resolve(listing(CANCEL_DIR, ["b.txt"], false, 2));
      });
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", CANCEL_DIR, "replace");
      useFilesWorkspaceStore.getState().setSelection("pane-1", ["D:\\keep.txt"], "D:\\keep.txt");
    });

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    const cancel = await screen.findByRole("button", { name: "fw.selectAll.cancel" });
    fireEvent.click(cancel);

    // IPC 无法真正中断已发出的分页；放行后页边界检查到 abort，不得改选择。
    resolveSecond();
    await waitFor(() => expect(screen.queryByRole("button", { name: "fw.selectAll.cancel" })).toBeNull());
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual(["D:\\keep.txt"]);
  });
});

describe("P0：目录递归规模进入预演门禁", () => {
  const BIG_DIR = `${SRC}\\big-dir`;
  const TARGET = `${DST}\\big-dir`;

  function startDirectoryDrag() {
    act(() => {
      startFwDrag({ kind: "files", paths: [BIG_DIR], fromPaneId: "pane-1" }, 100, 100);
    });
    act(() => {
      updateFwHover({ type: "center", paneId: "pane-2", dir: DST }, "pane-2");
    });
  }

  it("单个包含大量文件的目录不能按 paths.length=1 绕过预演", async () => {
    bridgeMocks.fsStat.mockResolvedValue([
      { path: BIG_DIR, exists: true, kind: "dir", modifiedMs: 1, size: null },
    ]);
    bridgeMocks.fsPreviewOperation.mockResolvedValue(operationPreview(1000));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    startDirectoryDrag();
    fireEvent.pointerUp(window, { pointerId: 1 });

    await waitFor(() =>
      expect(bridgeMocks.fsPreviewOperation).toHaveBeenCalledWith([BIG_DIR], DST, "copy"),
    );
    expect(document.querySelector(".fw-preview-summary")).toBeTruthy();
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeNull());
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("目标探测不完整时，确认后只把已知可访问的源加入复制队列", async () => {
    const sources = [BIG_DIR, SOURCE_FILE];
    bridgeMocks.fsStat.mockImplementation(async (paths: string[], includeTransferIdentity?: boolean) =>
      paths.map((path) => ({
        path, exists: !includeTransferIdentity, kind: path === BIG_DIR || path === DST ? "dir" : "file",
        modifiedMs: 1, size: 1,
      })),
    );
    bridgeMocks.fsPreviewOperation.mockResolvedValue({
      ...operationPreview(1, false),
      inaccessible: [BIG_DIR],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      startFwDrag({ kind: "files", paths: sources, fromPaneId: "pane-1" }, 100, 100);
    });
    act(() => {
      updateFwHover({ type: "center", paneId: "pane-2", dir: DST }, "pane-2");
    });
    fireEvent.pointerUp(window, { pointerId: 1 });

    const proceed = await screen.findByRole("button", { name: "fw.opPreview.gateContinue" });
    expect(bridgeMocks.fsPreviewOperation).toHaveBeenCalledWith(sources, DST, "copy");
    expect((proceed as HTMLButtonElement).disabled).toBe(true);
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "fw.opPreview.gateAck" }));
    fireEvent.click(proceed);

    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  });

  it("预演后源目录消失：确认时中止，不执行复制", async () => {
    bridgeMocks.fsStat.mockResolvedValue([
      { path: BIG_DIR, exists: true, kind: "dir", modifiedMs: 1, size: null },
    ]);
    bridgeMocks.fsPreviewOperation.mockResolvedValue(operationPreview(1000));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    startDirectoryDrag();
    fireEvent.pointerUp(window, { pointerId: 1 });
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeTruthy());

    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) => {
      if (paths.includes(DST)) {
        return [{ path: DST, exists: true, kind: "dir", modifiedMs: 1, size: null }];
      }
      return [{ path: BIG_DIR, exists: false, kind: "file", modifiedMs: 1, size: null }];
    });
    fireEvent.click(screen.getByRole("button", { name: "fw.opPreview.confirm" }));

    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeNull());
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
  });

  it("预演后目标出现同名项：重新检测冲突，不静默覆盖", async () => {
    bridgeMocks.fsStat.mockResolvedValue([
      { path: BIG_DIR, exists: true, kind: "dir", modifiedMs: 1, size: null },
    ]);
    bridgeMocks.fsPreviewOperation.mockResolvedValue(operationPreview(1000));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    startDirectoryDrag();
    fireEvent.pointerUp(window, { pointerId: 1 });
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeTruthy());

    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) => {
      if (paths.includes(DST)) {
        return [{ path: DST, exists: true, kind: "dir", modifiedMs: 1, size: null }];
      }
      if (paths.includes(BIG_DIR)) {
        return [{ path: BIG_DIR, exists: true, kind: "dir", modifiedMs: 1, size: null }];
      }
      return [{ path: TARGET, exists: true, kind: "dir", modifiedMs: 1, size: null }];
    });
    fireEvent.click(screen.getByRole("button", { name: "fw.opPreview.confirm" }));

    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeNull());
    // 冲突对话框仍需存在，且不得启动复制任务。
    expect(screen.getByText("fw.conflict.title")).toBeTruthy();
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
  });
});

describe("双窗格直接快速传输的目标上下文", () => {
  it.each(["不切换", "切走又返回", "目标窗格换目录", "非活动目标换目录再回来"])("F6 等预检时复核目标：%s", async (change) => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE));

    const originalStat = bridgeMocks.fsStat.getMockImplementation();
    const sourceStat = [{ path: SOURCE_FILE, exists: true, kind: "file", modifiedMs: 1, size: 1 }];
    let releaseStat!: (value: typeof sourceStat) => void;
    let sourceChecked = false;
    bridgeMocks.fsStat.mockImplementation((paths: string[], withIdentity?: boolean) => {
      if (!sourceChecked && !withIdentity && paths.length === 1 && paths[0] === SOURCE_FILE) {
        sourceChecked = true;
        return new Promise((resolve) => { releaseStat = resolve; });
      }
      return originalStat!(paths, withIdentity);
    });
    fireEvent.keyDown(window, { key: "F6" });
    await waitFor(() => expect(sourceChecked).toBe(true));
    act(() => {
      const state = useFilesWorkspaceStore.getState();
      if (change === "切走又返回") {
        state.setStateKey("quick-direct-other-project");
        state.setStateKey(state.stateKey);
      } else if (change === "目标窗格换目录") {
        expect(state.openInPane("pane-2", `${DST}\\other`, "replace")).toBe(true);
      } else if (change === "非活动目标换目录再回来") {
        const tabId = state.panes["pane-2"].activeTabId!;
        state.patchTab("pane-2", tabId, { path: `${DST}\\other` });
        state.patchTab("pane-2", tabId, { path: DST });
        expect(useFilesWorkspaceStore.getState().activePaneId).toBe("pane-1");
      }
    });
    await act(async () => { releaseStat(sourceStat); });
    if (change === "不切换") {
      await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
    } else {
      expectNoFileIpc();
      expect(screen.queryByText("fw.conflict.title")).toBeNull();
    }
  });
});

describe("快速传输选择器的目标上下文", () => {
  it.each(["不切换", "切换项目", "切走又返回"])("F5 选择目标：%s", async (change) => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    const thirdDir = `${DST}\\third`;
    act(() => {
      const state = useFilesWorkspaceStore.getState();
      expect(state.splitPane("pane-2", "vertical", thirdDir)).toBeTruthy();
      state.setActivePane("pane-1");
      state.setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "F5" });
    const option = await screen.findByText(thirdDir);
    if (change !== "不切换") {
      act(() => {
        const state = useFilesWorkspaceStore.getState();
        state.setStateKey("quick-transfer-other-project");
        if (change === "切走又返回") state.setStateKey(state.stateKey);
      });
    }
    await act(async () => { fireEvent.click(option); });
    if (change === "不切换") {
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], thirdDir]);
    } else {
      expectNoFileIpc();
      expect(screen.queryByText("fw.conflict.title")).toBeNull();
    }
  });
});

// ── 双剪贴板互通（FW-FILE-005，testing §24.1 12 类用例）───────────────────

describe("双剪贴板互通（FW-FILE-005）", () => {
  const SYS_FILE = "C:\\outside\\capture.png";
  const SYS_FOLDER = "D:\\dst\\sub";

  async function setupPanel(): Promise<void> {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
  }

  async function copySelection(paths: string[]): Promise<void> {
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", paths, paths[0]));
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("copy"));
  }

  async function cutSelection(paths: string[]): Promise<void> {
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", paths, paths[0]));
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });
    await waitFor(() => expect(getFwClipboard()?.mode).toBe("cut"));
  }

  /** 切到 pane-2（目标窗格 DST）后按 Ctrl+V。 */
  async function pasteInPane2(): Promise<void> {
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() =>
      expect(
        bridgeMocks.fsCopyJobStart.mock.calls.length + bridgeMocks.fsMoveJobStart.mock.calls.length,
      ).toBeGreaterThan(0),
    );
  }

  beforeEach(() => {
    // 每个用例默认序列号=1、无系统文件载荷；按需在本用例内覆盖。
    vi.mocked(bridgeMocks.clipboardSequenceNow).mockResolvedValue(1);
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue(null);
  });

  it("① 内部 Ctrl+C → Ctrl+V：复制语义落目标窗格，且拦截默认行为", async () => {
    await setupPanel();
    await copySelection([SOURCE_FILE]);
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    const ev = new KeyboardEvent("keydown", { key: "v", ctrlKey: true, cancelable: true, bubbles: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SOURCE_FILE]);
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(DST);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  });

  it("② 内部 Ctrl+X → Ctrl+V：移动语义；全部成功后剪切载荷清空", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    await pasteInPane2();
    expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsMoveJobStart.mock.calls[0][1]).toBe(DST);
    expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：首个move提交回包在途，重复Ctrl+V不能再次派发", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    let release!: (value: ReturnType<typeof jobSnapshot>) => void;
    const held = new Promise<ReturnType<typeof jobSnapshot>>(resolve => { release = resolve; });
    bridgeMocks.fsMoveJobStart.mockReturnValue(held);
    await pasteInPane2();
    const cohort = getFwClipboard()?.paths;
    try {
      await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
      await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(2));
      expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
      expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
      expect(getFwClipboard()?.paths).toBe(cohort);
    } finally {
      await act(async () => { release(jobSnapshot("move")); });
    }
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：move已经接受但逐项报告未回，重复Ctrl+V和菜单粘贴均不能重发", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    let release!: (value: typeof report) => void;
    bridgeMocks.fsJobReport.mockReturnValue(new Promise(resolve => { release = resolve; }));
    await pasteInPane2();
    await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));
    try {
      await act(async () => {
        fireEvent.keyDown(window, { key: "v", ctrlKey: true });
        window.dispatchEvent(new CustomEvent(FW_EVENT.transferTo, { detail: { targetDir: SYS_FOLDER } }));
      });
      await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(3));
      expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
      expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
      expect(getFwClipboard()?.paths).toEqual([SOURCE_FILE]);
    } finally {
      await act(async () => { release(report); });
    }
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：未知提交结果阻止原批次再粘贴，明确重新剪切是新动作", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsMoveJobStart.mockRejectedValueOnce(new Error("transport timeout"));
    await pasteInPane2();
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("fw.queue.outcomeUnconfirmedReason"));
    expect(getFwClipboard()?.paths).toEqual([SOURCE_FILE]);
    await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
    expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
    expect(useUiStore.getState().toast?.message).toBe("fw.paste.cutUnconfirmed");
    // 核对后由用户明确重新选择/剪切，不能用旧批次假装重试。
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-1"));
    await cutSelection([SOURCE_FILE]);
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：终态报告不可读时不能再移动同一批次", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsJobReport.mockRejectedValueOnce(new Error("report gone"));
    await pasteInPane2();
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("fw.queue.reportUnavailable"));
    await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
    expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
    expect(getFwClipboard()?.paths).toEqual([SOURCE_FILE]);
    expect(useUiStore.getState().toast?.message).toBe("fw.paste.cutUnconfirmed");
  });

  it("剪切载荷一次性：部分落盘移除明确ok项，但剩余partial旧载荷不直接重放", async () => {
    await setupPanel();
    const second = SOURCE_FILE.replace("a.txt", "b.txt");
    await cutSelection([SOURCE_FILE, second]);
    bridgeMocks.fsMoveJobStart.mockResolvedValueOnce({
      ...jobSnapshot("move"), status: "partial", total: 2, done: 2, ok: 1, partial: 1,
    });
    bridgeMocks.fsJobReport.mockResolvedValueOnce({
      ...report, attempted: 2, ok: 1, partial: 1,
      entries: [...report.entries, { source: second, target: DST + "/" + "b.txt",
        status: "partial", reason: "已复制但未删源", code: "FS_OP_IO" }],
    });
    await pasteInPane2();
    await waitFor(() => expect(getFwClipboard()?.paths).toEqual([second]));
    await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
    expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
    expect(getFwClipboard()?.paths).toEqual([second]);
    expect(useUiStore.getState().toast?.message).toBe("fw.paste.cutUnconfirmed");
  });

  it("剪切载荷一次性：明确队列拒绝未入队、真实失败报告都允许原批次再次处理", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsMoveJobStart.mockRejectedValueOnce({
      code: "VALIDATION_ERROR", category: "validation", severity: "warning", retryable: true,
      message: "文件操作任务过多（排队上限 32），请等待已有任务完成",
    });
    await pasteInPane2();
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("文件操作任务过多（排队上限 32），请等待已有任务完成"));
    bridgeMocks.fsMoveJobStart.mockResolvedValueOnce({
      ...jobSnapshot("move"), status: "failed", done: 1, ok: 0, failed: 1,
    });
    bridgeMocks.fsJobReport.mockResolvedValueOnce({
      ...report, ok: 0, failed: 1,
      entries: [{ source: SOURCE_FILE, target: null, status: "failed", reason: "目标不可访问", code: "FS_OP_ACCESS_DENIED" }],
    });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("fw.report.partialMove"));
    expect(getFwClipboard()?.paths).toEqual([SOURCE_FILE]);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：取消冲突确认不入队，再粘贴同一批次可正常确认", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsStat.mockImplementation(async (paths: string[], includeTransferIdentity?: boolean) =>
      paths.map(path => ({ path, exists: true, kind: "file", modifiedMs: 1, size: 1,
        ...(includeTransferIdentity ? { transferDecisionVersion: 1, transferIdentity: "1:2:3:4" } : {}) })));
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await screen.findByRole("dialog", { name: "fw.conflict.aria" });
    expectNoFileIpc();
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.conflict.aria" })).toBeNull());
    expectNoFileIpc();
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await screen.findByRole("dialog", { name: "fw.conflict.aria" });
    fireEvent.click(screen.getByRole("button", { name: "fw.conflict.confirm" }));
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：取消递归预演不入队，原批次允许再次预演", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsStat.mockImplementation(async (paths: string[], includeTransferIdentity?: boolean) =>
      paths.map(path => ({ path, exists: !includeTransferIdentity, kind: "dir", modifiedMs: 1, size: null })));
    bridgeMocks.fsPreviewOperation.mockResolvedValue({ ...operationPreview(1000), effect: "move" });
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeNull());
    expectNoFileIpc();
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsPreviewOperation).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    await waitFor(() => expect(document.querySelector(".fw-preview-summary")).toBeNull());
    expectNoFileIpc();
  });

  it("剪切载荷一次性：旧预检在途切换目标目录，新操作可执行且迟到旧请求不能抢占", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    let release!: (value: { path: string; exists: boolean; kind: string; modifiedMs: number; size: number }[]) => void;
    bridgeMocks.fsStat.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsStat).toHaveBeenCalledTimes(1));
    try {
      act(() => { expect(useFilesWorkspaceStore.getState().openInPane("pane-2", SYS_FOLDER, "replace")).toBe(true); });
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
      await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], SYS_FOLDER]);
    } finally {
      await act(async () => { release([{ path: SOURCE_FILE, exists: true, kind: "file", modifiedMs: 1, size: 1 }]); });
    }
    expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
  });

  it("剪切载荷一次性：普通copy不共享剪切锁，明确的两次复制各自派发", async () => {
    await setupPanel();
    await copySelection([SOURCE_FILE]);
    let release!: (value: ReturnType<typeof jobSnapshot>) => void;
    bridgeMocks.fsCopyJobStart.mockReturnValue(new Promise(resolve => { release = resolve; }));
    await pasteInPane2();
    try {
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(2));
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
      expect(getFwClipboard()?.mode).toBe("copy");
    } finally {
      await act(async () => { release(jobSnapshot("copy")); });
    }
  });

  it("剪切载荷一次性：两次剪贴板读取逆序返回也保留先发Ctrl+V的原目标", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    let releaseFirst!: (value: null) => void, releaseSecond!: (value: null) => void;
    bridgeMocks.clipboardReadFilesForPaste
      .mockReturnValueOnce(new Promise(resolve => { releaseFirst = resolve; }))
      .mockReturnValueOnce(new Promise(resolve => { releaseSecond = resolve; }));
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(1));
    act(() => window.dispatchEvent(new CustomEvent(FW_EVENT.transferTo, { detail: { targetDir: SYS_FOLDER } })));
    await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(2));
    try {
      await act(async () => { releaseSecond(null); });
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    } finally {
      await act(async () => { releaseFirst(null); });
    }
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：真实取消且逐项回执证明无已处理条目，允许原批次重新粘贴", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    bridgeMocks.fsMoveJobStart.mockResolvedValueOnce({
      ...jobSnapshot("move"), status: "cancelled", done: 0, ok: 0, cancelRequested: true,
    });
    bridgeMocks.fsJobReport.mockResolvedValueOnce({ ...report, attempted: 0, ok: 0, entries: [] });
    await pasteInPane2();
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("fw.queue.cancelledResult"));
    expect(getFwClipboard()?.paths).toEqual([SOURCE_FILE]);
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：旧cut在途时系统新文件仍独立复制且不清旧/新剪切板", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    let release!: (value: typeof report) => void;
    bridgeMocks.fsJobReport.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    await pasteInPane2();
    await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));
    const cohort = getFwClipboard()?.paths;
    try {
      bridgeMocks.clipboardReadFilesForPaste.mockResolvedValue({ sequence: 9, files: [SYS_FILE] });
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SYS_FILE], DST]);
      expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
      expect(getFwClipboard()?.paths).toBe(cohort);
    } finally {
      await act(async () => { release(report); });
    }
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("剪切载荷一次性：晚到系统序列号只补记同一批次，已接受move仍不能重发", async () => {
    await setupPanel();
    let stamp!: (value: number) => void;
    bridgeMocks.clipboardSequenceNow.mockReturnValueOnce(new Promise(resolve => { stamp = resolve; }));
    await cutSelection([SOURCE_FILE]);
    const first = getFwClipboard();
    expect(first?.sysSeqAtSet).toBeUndefined();
    expect(bridgeMocks.clipboardSequenceNow).toHaveBeenCalledTimes(1);

    let finish!: (value: typeof report) => void;
    bridgeMocks.fsJobReport.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    try {
      await pasteInPane2();
      await waitFor(() => expect(bridgeMocks.fsJobReport).toHaveBeenCalledTimes(1));
      await act(async () => { stamp(42); });
      const stamped = getFwClipboard();
      expect(stamped).not.toBe(first);
      expect(stamped?.paths).toBe(first?.paths);
      expect(stamped?.sysSeqAtSet).toBe(42);
      expect(stamped?.mode).toBe("cut");

      await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
      await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(2));
      expect(bridgeMocks.fsMoveJobStart).toHaveBeenCalledTimes(1);
      expect(bridgeMocks.fsMoveJobStart.mock.calls[0].slice(0, 2)).toEqual([[SOURCE_FILE], DST]);
      expect(getFwClipboard()).toBe(stamped);
    } finally {
      await act(async () => { stamp(42); finish(report); });
    }
    await waitFor(() => expect(getFwClipboard()).toBeNull());
  });

  it("③ 智能剪贴板「复制为文件」→ Ctrl+V：系统文件按复制粘贴，内部剪贴板不受影响", async () => {
    await setupPanel();
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 5,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SYS_FILE]);
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(DST);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    expect(getFwClipboard()).toBeNull();
  });

  it("④ 右键空白粘贴系统文件：transfer-to 事件以当前目录为目标执行复制", async () => {
    await setupPanel();
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 5,
      files: [SYS_FILE],
    });
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    window.dispatchEvent(
      new CustomEvent("taskdock-fw-transfer-to", { detail: { targetDir: DST } }),
    );
    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SYS_FILE]);
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(DST);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
  });

  it("⑤ 右键文件夹「粘贴到此文件夹」：transfer-to 以文件夹完整路径为目标", async () => {
    await setupPanel();
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 5,
      files: [SYS_FILE],
    });
    window.dispatchEvent(
      new CustomEvent("taskdock-fw-transfer-to", { detail: { targetDir: SYS_FOLDER } }),
    );
    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(SYS_FOLDER);
  });

  it("⑥ 选中单个文件夹 Ctrl+V：以该文件夹为目标，而不是当前目录", async () => {
    await setupPanel();
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 5,
      files: [SYS_FILE],
    });
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
    act(() =>
      useFilesWorkspaceStore.getState().setSelection("pane-2", [SYS_FOLDER], SYS_FOLDER),
    );
    // fsStat 按路径分流：选中项是目录；其余查询（冲突预检）按不存在处理。
    bridgeMocks.fsStat.mockImplementation(async (paths: string[]) =>
      paths.map((p) =>
        p === SYS_FOLDER
          ? { path: p, exists: true, kind: "dir", modifiedMs: 1, size: null }
          : { path: p, exists: false, kind: "file", modifiedMs: 1, size: 1 },
      ),
    );
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][1]).toBe(SYS_FOLDER);
  });

  it("已选目标失效时 Ctrl+V 不回退到当前目录，也不消耗剪切来源", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    act(() => {
      const state = useFilesWorkspaceStore.getState();
      state.setActivePane("pane-2");
      state.setSelection("pane-2", [SYS_FOLDER], SYS_FOLDER);
    });
    bridgeMocks.fsStat.mockResolvedValue([{ path: SYS_FOLDER, exists: false }]);
    await act(async () => { fireEvent.keyDown(window, { key: "v", ctrlKey: true }); });
    expect(bridgeMocks.fsStat).toHaveBeenCalledWith([SYS_FOLDER]);
    expectNoFileIpc();
    expect(getFwClipboard()?.mode).toBe("cut");
  });

  it("⑦ 序列号相同 → 内部优先；序列号变化且系统为文件 → 系统优先", async () => {
    await setupPanel();
    await copySelection([SOURCE_FILE]);
    // 复制后系统序列号未变（都为 1）：内部载荷优先。
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 1,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SOURCE_FILE]);

    // 清理后重试：系统序列号已变化 → 系统新内容优先，内部载荷不参与。
    bridgeMocks.fsCopyJobStart.mockClear();
    clearFwClipboard();
    act(() => useFilesWorkspaceStore.getState().setActivePane("pane-1"));
    await copySelection([SOURCE_FILE]);
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 9,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SYS_FILE]);
  });

  it("⑧ 序列号变化但系统为文本/HTML → 无可粘贴来源：不产生文件 IPC 且不拦截默认行为", async () => {
    await setupPanel();
    // 系统读不到文件载荷（文本/图片等）：read 返回 null → 回落逻辑下无可粘贴。
    const ev = new KeyboardEvent("keydown", { key: "v", ctrlKey: true, cancelable: true, bubbles: true });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expectNoFileIpc();
  });

  it("⑨ 旧内部状态不覆盖新系统内容：系统优先时内部剪切载荷原样保留", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE]);
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 9,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    // 粘贴的是系统文件（复制），内部剪切载荷不被消费/清理。
    expect(bridgeMocks.fsCopyJobStart.mock.calls[0][0]).toEqual([SYS_FILE]);
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    const clip = getFwClipboard();
    expect(clip?.mode).toBe("cut");
    expect(clip?.paths).toEqual([SOURCE_FILE]);
  });

  it("⑩ 系统来源恒为复制语义：无 move IPC", async () => {
    await setupPanel();
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 5,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1);
  });

  it("⑪ 剪切成功项清理仅对内部载荷：系统粘贴完成后内部剪切载荷一字不动", async () => {
    await setupPanel();
    await cutSelection([SOURCE_FILE, `${SRC}\\b.txt`]);
    vi.mocked(bridgeMocks.clipboardReadFilesForPaste).mockResolvedValue({
      sequence: 9,
      files: [SYS_FILE],
    });
    await pasteInPane2();
    // 系统粘贴走复制且不带 after 收尾：内部两项目原样保留。
    await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
    const clip = getFwClipboard();
    expect(clip?.mode).toBe("cut");
    expect(clip?.paths).toEqual([SOURCE_FILE, `${SRC}\\b.txt`]);
    expect(clip?.sysSeqAtSet).toBe(1);
  });

  it.each(["不切换", "切换项目", "切换项目后返回", "切换同窗格目录"])(
    "等待系统剪贴板时复核键盘粘贴目标：%s",
    async (change) => {
      await setupPanel();
      act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
      let resolveClipboard!: (value: { sequence: number; files: string[] }) => void;
      bridgeMocks.clipboardReadFilesForPaste.mockReturnValueOnce(
        new Promise((resolve) => { resolveClipboard = resolve; }),
      );
      fireEvent.keyDown(window, { key: "v", ctrlKey: true });
      await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(1));

      act(() => {
        const state = useFilesWorkspaceStore.getState();
        if (change === "切换同窗格目录") {
          expect(state.openPathInActive(SYS_FOLDER, "replace")).toBe(true);
        } else if (change !== "不切换") {
          state.setStateKey("paste-test-other-project");
          expect(useFilesWorkspaceStore.getState().stateKey).toBe("paste-test-other-project");
          if (change === "切换项目后返回") state.setStateKey(state.stateKey);
        }
      });
      await act(async () => { resolveClipboard({ sequence: 2, files: [SYS_FILE] }); });
      if (change === "不切换") {
        await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
        expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SYS_FILE], DST]);
      } else {
        expect(bridgeMocks.fsCopyJobStart).not.toHaveBeenCalled();
        expect(screen.queryByText("fw.conflict.title")).toBeNull();
        expect(document.querySelector(".fw-preview-summary")).toBeNull();
      }
      expect(bridgeMocks.fsMoveJobStart).not.toHaveBeenCalled();
    },
  );

  it.each([false, true])("菜单粘贴等待剪贴板时复核目标（切走又返回：%s）", async (roundTrip) => {
    await setupPanel();
    let resolveClipboard!: (value: { sequence: number; files: string[] }) => void;
    bridgeMocks.clipboardReadFilesForPaste.mockReturnValueOnce(
      new Promise((resolve) => { resolveClipboard = resolve; }),
    );
    act(() => window.dispatchEvent(new CustomEvent(FW_EVENT.transferTo, {
      detail: { targetDir: SYS_FOLDER },
    })));
    await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalledTimes(1));
    if (roundTrip) {
      act(() => {
        const state = useFilesWorkspaceStore.getState();
        state.setStateKey("menu-paste-other-project");
        state.setStateKey(state.stateKey);
      });
    }
    await act(async () => { resolveClipboard({ sequence: 2, files: [SYS_FILE] }); });
    if (roundTrip) {
      expectNoFileIpc();
      expect(screen.queryByText("fw.conflict.title")).toBeNull();
    } else {
      await waitFor(() => expect(bridgeMocks.fsCopyJobStart).toHaveBeenCalledTimes(1));
      expect(bridgeMocks.fsCopyJobStart.mock.calls[0].slice(0, 2)).toEqual([[SYS_FILE], SYS_FOLDER]);
    }
  });

  it("⑫ 无任何载荷时 Ctrl+V：不 preventDefault、不产生文件 IPC", async () => {
    await setupPanel();
    const ev = new KeyboardEvent("keydown", {
      key: "v",
      ctrlKey: true,
      cancelable: true,
      bubbles: true,
    });
    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    // 让异步 resolve 链跑完再断言无 IPC。
    await waitFor(() => expect(bridgeMocks.clipboardReadFilesForPaste).toHaveBeenCalled());
    expectNoFileIpc();
  });
});


describe("AC-03 原生事件分发冻结目标", () => {
  const point = { x: 10, y: 10 };
  const probe = { kind: "image", canShelf: true, canDirectory: true };
  const payload = { kind: "image", count: 1, items: [{ name: "a.png", size: 1, itemKind: "image" }] };
  const emitNative = (name: string, data: unknown) => nativeDropBridge.handlers.get("taskdock://drag-" + name)?.({ payload: data });
  const accept = (operationId: string) => {
    emitNative("probe", { phase: "enter", point, probe });
    emitNative("accepted", { operationId, point, probe });
  };
  const deliver = (operationId: string) => emitNative("payload", { operationId, point, payload, failures: [], skipped: 0 });
  async function fixture() {
    dropConsumer.dispatch = true;
    const view = render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(nativeDropBridge.handlers.has("taskdock://drag-payload")).toBe(true));
    bridgeMocks.dragPayloadCommitFolder.mockResolvedValue(report);
    return { view, hit: mountFolderRow() };
  }

  it("DOM行变化仍使用accepted目标，重复事件不改快照或重复提交", async () => {
    const { hit } = await fixture();
    try {
      act(() => accept("simple-dom"));
      document.querySelector<HTMLElement>("[data-fw-kind='dir']")!.dataset.fwPath = "D:\\dst\\new-row";
      act(() => emitNative("accepted", { operationId: "simple-dom", point, probe }));
      act(() => { deliver("simple-dom"); deliver("simple-dom"); });
      await waitFor(() => expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledExactlyOnceWith("simple-dom", FOLDER));
      expect(fileDropPendingCount()).toBe(0);
    } finally { hit.restore(); }
  });

  it("窗格切换目录后拒绝载荷，不误投新目录", async () => {
    const { hit } = await fixture();
    try {
      act(() => accept("simple-context"));
      act(() => useFilesWorkspaceStore.getState().openInPane("pane-2", "D:\\new-dir", "replace"));
      act(() => deliver("simple-context"));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("simple-context"));
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
      expect(fileDropPendingCount()).toBe(0);
    } finally { hit.restore(); }
  });

  it("已接受的拖入在载荷到达前离开目标目录再返回时仍拒绝", async () => {
    const { hit } = await fixture();
    try {
      act(() => accept("accepted-pane-aba"));
      act(() => {
        const state = useFilesWorkspaceStore.getState();
        state.openInPane("pane-2", "D:\\new-dir", "replace");
        state.openInPane("pane-2", DST, "replace");
      });
      act(() => deliver("accepted-pane-aba"));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("accepted-pane-aba"));
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
      expect(fileDropPendingCount()).toBe(0);
    } finally { hit.restore(); }
  });

  it.each([false, true])("切换活动窗格不改变已接受落点（导航另一窗格：%s）", async (navigateOtherPane) => {
    const { hit } = await fixture();
    try {
      act(() => useFilesWorkspaceStore.getState().setActivePane("pane-2"));
      act(() => accept("accepted-other-pane"));
      act(() => {
        const state = useFilesWorkspaceStore.getState();
        state.setActivePane("pane-1");
        if (navigateOtherPane) state.openInPane("pane-1", "D:\\other-dir", "replace");
      });
      act(() => deliver("accepted-other-pane"));
      await waitFor(() => expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledExactlyOnceWith("accepted-other-pane", FOLDER));
      expect(bridgeMocks.dragPayloadDiscard).not.toHaveBeenCalled();
      expect(fileDropPendingCount()).toBe(0);
    } finally { hit.restore(); }
  });

  it.each([false, true])("保存处理中离开窗格目录：迟到成功不跳回、不高亮（返回原目录：%s）", async (returnToOriginal) => {
    const { hit } = await fixture();
    const onSaved = vi.fn();
    const result = {
      ...report, success: 1,
      entries: [{ ...report.entries[0], target: FOLDER + "\\a.txt" }],
    };
    let finish!: (report: typeof result) => void;
    const completion = new Promise<typeof result>((resolve) => { finish = resolve; });
    bridgeMocks.dragPayloadCommitFolder.mockReturnValueOnce(completion);
    window.addEventListener(FW_EVENT.dropSaved, onSaved);
    try {
      act(() => accept("late-success"));
      act(() => deliver("late-success"));
      await waitFor(() => expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledExactlyOnceWith("late-success", FOLDER));
      const newDir = "D:\\new-dir";
      act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", newDir, "replace"); });
      if (returnToOriginal) act(() => { useFilesWorkspaceStore.getState().openInPane("pane-2", DST, "replace"); });
      await act(async () => {
        finish(result);
        await completion;
      });
      const pane = useFilesWorkspaceStore.getState().panes["pane-2"];
      expect(pane.tabs.find((tab) => tab.tabId === pane.activeTabId)?.path).toBe(returnToOriginal ? DST : newDir);
      expect(onSaved).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.dropSaved, onSaved);
      hit.restore();
    }
  });

  it("卸载由会话释放，已排队的迟到原生事件不能调用捕获闭包", async () => {
    const { view, hit } = await fixture();
    try {
      act(() => accept("simple-unmounted"));
      const queued = nativeDropBridge.handlers.get("taskdock://drag-payload")!;
      view.unmount();
      expect(fileDropPendingCount()).toBe(0);
      act(() => queued({ payload: { operationId: "simple-unmounted", point, payload } }));
      await waitFor(() => expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("simple-unmounted"));
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
    } finally { hit.restore(); }
  });

  it("既有10分钟TTL释放闭包，迟到payload不回退到旧onPayload", async () => {
    const { hit } = await fixture();
    vi.useFakeTimers();
    try {
      act(() => accept("simple-expired"));
      expect(fileDropPendingCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
      expect(fileDropPendingCount()).toBe(0);
      act(() => deliver("simple-expired"));
      expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("simple-expired");
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
    } finally { hit.restore(); vi.useRealTimers(); }
  });

  it("既有8槽上限释放最旧回调，保留其他会话的冻结目标", async () => {
    const { hit } = await fixture();
    try {
      for (let i = 0; i < 9; i++) act(() => accept("simple-limit-" + i));
      expect(fileDropPendingCount()).toBe(8);
      act(() => deliver("simple-limit-0"));
      expect(bridgeMocks.dragPayloadDiscard).toHaveBeenCalledWith("simple-limit-0");
      expect(bridgeMocks.dragPayloadCommitFolder).not.toHaveBeenCalled();
      act(() => deliver("simple-limit-8"));
      await waitFor(() => expect(bridgeMocks.dragPayloadCommitFolder).toHaveBeenCalledWith("simple-limit-8", FOLDER));
      expect(fileDropPendingCount()).toBe(7);
    } finally { hit.restore(); }
  });
});
