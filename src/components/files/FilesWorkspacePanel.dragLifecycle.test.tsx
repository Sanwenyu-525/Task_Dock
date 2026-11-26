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
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  fsDeleteVerifiedDuplicates: vi.fn(),
  fsPlaces: vi.fn(),
  fsStat: vi.fn(),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobCancel: vi.fn(),
  isFileJobTerminal: vi.fn(() => true),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  // 外部 OS 拖入的通用载荷通道（浏览器图片/虚拟文件）。
  dragPayloadCommitFolder: vi.fn(),
  dragPayloadDiscard: vi.fn(async () => true),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);

/** 捕获面板注册的外部拖入消费者，直接驱动 onPayload（物理 OLE 无法在 jsdom 复现）。 */
const dropConsumer = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../lib/fileDrop", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/fileDrop")>();
  return {
    ...actual,
    registerFileDropConsumer: (consumer: unknown) => {
      dropConsumer.current = consumer;
      return () => {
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
}

beforeEach(() => {
  Object.values(bridgeMocks).forEach((fn) => vi.mocked(fn).mockClear());
  paneProps.current.length = 0;
  bridgeMocks.fsCopyJobStart.mockResolvedValue(jobSnapshot("copy"));
  bridgeMocks.fsMoveJobStart.mockResolvedValue(jobSnapshot("move"));
  bridgeMocks.fsJobReport.mockResolvedValue(report);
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

    const clip = getFwClipboard();
    expect(clip?.mode).toBe("cut");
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
    expect(getFwClipboard()?.mode).toBe("cut");
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    expect(getFwClipboard()?.mode).toBe("copy");
    expectNoFileIpc();
  });

  it("Ctrl+V 粘贴剪切内容到另一窗格：fsMoveJobStart 恰一次；全部成功后剪贴板自动清空", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [SOURCE_FILE], SOURCE_FILE);
    });
    fireEvent.keyDown(window, { key: "x", ctrlKey: true });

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
