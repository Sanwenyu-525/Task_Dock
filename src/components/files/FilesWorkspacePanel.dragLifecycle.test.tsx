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
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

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
vi.mock("../../hooks/useLocale", () => {
  // `t` 必须是稳定引用：面板里多个 effect 把它放进依赖数组，
  // 每次渲染换新函数会让 effect 重跑并清空落点提示（真实 hook 用 useCallback）。
  const t = (k: string) => k;
  return { useLocale: () => ({ t, locale: "zh-CN" }) };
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
  bridgeMocks.fsPreviewOperation.mockReset();
  bridgeMocks.fsPlaces.mockResolvedValue([]);
  bridgeMocks.fsStat.mockResolvedValue([
    { path: `${DST}\\a.txt`, exists: false, kind: "file", modifiedMs: 1, size: 1 },
  ]);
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
    const [paths, targetDir, , operationId, traceId] = bridgeMocks.fsCopyJobStart.mock.calls[0];
    expect(paths).toEqual([SOURCE_FILE]);
    expect(targetDir).toBe(DST);
    expect(operationId).toBeTruthy();
    expect(traceId).toMatch(TRACE_ID_PATTERN);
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
      entries: [{ source: SOURCE_FILE, target: `${DST}\a.txt`, status: "ok", reason: null }],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore
        .getState()
        .setSelection("pane-1", [SOURCE_FILE, `${SRC}\b.txt`], SOURCE_FILE);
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
      expect(clip?.paths).toEqual([`${SRC}\b.txt`]);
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

  it("网页图片（无扩展名 CDN 地址）→ 下载到当前目录，不按链接拒绝", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    await waitFor(() => expect(dropConsumer.current).toBeTruthy());
    bridgeMocks.shelfDownloadImageToFolder.mockResolvedValue(report);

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
    } finally {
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

  it("键盘 Delete 部分失败：只移除成功项，失败项保留选择", async () => {
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteSnapshot(2, 1, 1));
    bridgeMocks.fsJobReport.mockResolvedValue({
      operationId: "delete-op",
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

    fireEvent.keyDown(window, { key: "Delete" });
    const confirm = await screen.findByRole("button", { name: "fw.dialog.deleteConfirm" });
    fireEvent.click(confirm);

    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledWith([OK, FAILED], false, expect.any(String)));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([FAILED]),
    );
  });

  it("键盘 Delete 全部失败：不清空任何选择", async () => {
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteSnapshot(2, 0, 2));
    bridgeMocks.fsJobReport.mockResolvedValue({
      operationId: "delete-all-failed",
      attempted: 2,
      ok: 0,
      failed: 2,
      skipped: 0,
      partial: 0,
      entries: [
        { source: OK, target: null, status: "failed", reason: "locked" },
        { source: FAILED, target: null, status: "failed", reason: "locked" },
      ],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [OK, FAILED], OK));

    fireEvent.keyDown(window, { key: "Delete" });
    fireEvent.click(await screen.findByRole("button", { name: "fw.dialog.deleteConfirm" }));

    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([OK, FAILED]),
    );
  });

  it("键盘 Delete 报告不可读或任务取消：保留未确认项目", async () => {
    bridgeMocks.fsDeleteJobStart.mockResolvedValue({
      ...deleteSnapshot(2, 0, 0),
      status: "cancelled" as const,
      done: 0,
      finishedMs: 2,
    });
    bridgeMocks.fsJobReport.mockRejectedValue(new Error("report expired"));
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [OK, FAILED], OK));

    fireEvent.keyDown(window, { key: "Delete" });
    fireEvent.click(await screen.findByRole("button", { name: "fw.dialog.deleteConfirm" }));

    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([OK, FAILED]),
    );
  });

  it("键盘 Shift+Delete 永久删除语义独立；全部成功后才清空选择", async () => {
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteSnapshot(1, 1, 0));
    bridgeMocks.fsJobReport.mockResolvedValue({
      operationId: "delete-perm-op",
      attempted: 1,
      ok: 1,
      failed: 0,
      skipped: 0,
      partial: 0,
      entries: [{ source: OK, target: null, status: "ok", reason: null }],
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [OK], OK));

    fireEvent.keyDown(window, { key: "Delete", shiftKey: true });
    const confirm = await screen.findByRole("button", { name: "fw.dialog.deletePermanentConfirm" });
    fireEvent.click(confirm);

    await waitFor(() => expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledWith([OK], true, expect.any(String)));
    await waitFor(() => expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([]));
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

  it("多页全部加载后，Ctrl+A → Ctrl+C → Delete 都使用真实完整路径", async () => {
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) => {
      if (offset === 0) return listing(SELECT_DIR, ["a.txt", "b.txt"], true, 2);
      return listing(SELECT_DIR, ["c.txt"], false, 3);
    });
    bridgeMocks.fsDeleteJobStart.mockResolvedValue(deleteSnapshot(3, 3, 0));
    bridgeMocks.fsJobReport.mockResolvedValue({
      operationId: "delete-select-all",
      attempted: 3,
      ok: 3,
      failed: 0,
      skipped: 0,
      partial: 0,
      entries: NAMES.map((name) => ({
        source: `${SELECT_DIR}\\${name}`,
        target: null,
        status: "ok" as const,
        reason: null,
      })),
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

    fireEvent.keyDown(window, { key: "Delete" });
    const confirm = await screen.findByRole("button", { name: "fw.dialog.deleteConfirm" });
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(bridgeMocks.fsDeleteJobStart).toHaveBeenCalledWith(
        NAMES.map((name) => `${SELECT_DIR}\\${name}`),
        false,
        expect.any(String),
      ),
    );
  });

  it("加载中取消：不把已加载分页冒充完整选择，原选择保持不变", async () => {
    let resolveSecond!: () => void;
    bridgeMocks.fsListDir.mockImplementation(async (_path: string, _hidden: boolean, offset: number) => {
      if (offset === 0) return listing(SELECT_DIR, ["a.txt"], true, 1);
      return new Promise((resolve) => {
        resolveSecond = () => resolve(listing(SELECT_DIR, ["b.txt"], false, 2));
      });
    });
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", SELECT_DIR, "replace");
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
