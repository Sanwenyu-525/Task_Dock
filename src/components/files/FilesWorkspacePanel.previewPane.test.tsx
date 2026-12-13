/**
 * @vitest-environment jsdom
 *
 * 文件工作区 × 右侧检查器联动：
 * - 工具栏按钮与 Alt+P 同一开关语义；
 * - 活动窗格发布选择 → 检查器显示目标；多选 → 统计；非活动窗格晚到 → 忽略；
 * - 关闭检查器卸载内容；
 * - 预览弹窗打开期间挂起侧栏内容（不创建第二份播放器/文档）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { FsEntry, FsStat } from "../../lib/bridge";

const previewMock = vi.hoisted(() => ({
  snapshot: null as unknown,
}));

const bridgeMocks = vi.hoisted(() => ({
  fsReadText: vi.fn(),
  fsReadBinary: vi.fn(),
  fsPreviewImage: vi.fn(),
  fsPreviewMediaUrl: vi.fn(),
  fsReleasePreviewUrl: vi.fn(),
  fsOpen: vi.fn(async () => undefined),
  fsReveal: vi.fn(async () => undefined),
  fsStat: vi.fn(),
  fsPlaces: vi.fn(async () => []),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  shelfAddPaths: vi.fn(async () => ({ added: [], skipped: [], failed: [] })),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  // FW-FILE-005 双剪贴板：默认无系统文件载荷、序列号恒为 1（用例可按需覆盖）。
  clipboardSequenceNow: vi.fn(async () => 1),
  clipboardReadFilesForPaste: vi.fn(async (): Promise<{ sequence: number; files: string[] } | null> => null),
  isFileJobTerminal: vi.fn(() => true),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({
    locale: "zh-CN",
    preference: "zh-CN",
    setPreference: vi.fn(),
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  }),
}));
// FilePane 懒加载：联动测试只关心「选择变化如何进入检查器」。
// 检查器是嵌在目录窗格里的插槽（renderInspector），桩件按 1200px 窗格宽度渲染它。
vi.mock("./FilePane", () => ({
  default: (props: {
    paneId: string;
    onPreviewSelectionChange?: (snapshot: unknown) => void;
    renderInspector?: (availableWidth: number) => ReactNode;
  }) => (
    <div data-testid={`stub-pane-${props.paneId}`}>
      <button
        type="button"
        data-testid={`publish-${props.paneId}`}
        onClick={() =>
          props.onPreviewSelectionChange?.({
            ...(previewMock.snapshot as Record<string, unknown>),
            paneId: props.paneId,
          })
        }
      >
        publish
      </button>
      {props.renderInspector?.(1200)}
    </div>
  ),
}));

import FilesWorkspacePanel, { fitPreviewPaneWidth, previewPaneMaxWidth } from "./FilesWorkspacePanel";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { FILE_WORKSPACE_SETTING_KEY } from "../../lib/filesWorkspace/persist";
import type { FilePreviewTarget, PreviewSelectionSummary } from "../../lib/filesWorkspace/previewSelection";
import { useUiStore } from "../../store/useUiStore";
import { FW_EVENT, type FwEventDetailMap } from "../../lib/filesWorkspace/events";

const DIR = "D:\\demo";
const PATH = "D:\\demo\\a.ts";

const entry: FsEntry = {
  name: "a.ts",
  kind: "file",
  ext: "ts",
  size: 12,
  modifiedMs: 1_700_000_000_000,
  hidden: false,
  category: "code",
};

const target: FilePreviewTarget = {
  paneId: "pane-1",
  path: PATH,
  dir: DIR,
  name: "a.ts",
  size: 12,
  revision: { path: PATH, size: 12, modifiedMs: 1_700_000_000_000 },
  entry,
};
const entryB: FsEntry = {
  ...entry,
  name: "b.ts",
};
const targetB: FilePreviewTarget = {
  ...target,
  path: "D:\\demo\\b.ts",
  name: "b.ts",
  revision: { path: "D:\\demo\\b.ts", size: 12, modifiedMs: 1_700_000_000_000 },
  entry: entryB,
};
const singleSummary: PreviewSelectionSummary = { count: 1, files: 1, dirs: 0, bytes: 12, unknownSizeCount: 0, folder: null };
const multiSummary: PreviewSelectionSummary = { count: 2, files: 2, dirs: 0, bytes: 24, unknownSizeCount: 0, folder: null };

const SPLIT_TREE = {
  type: "split" as const,
  id: "split-1",
  direction: "horizontal" as const,
  ratio: 0.5,
  first: { type: "pane" as const, paneId: "pane-1" },
  second: { type: "pane" as const, paneId: "pane-2" },
};

function seed(): void {
  useSettingsStore.setState({
    settings: {
      [FILE_WORKSPACE_SETTING_KEY]: {
        version: 1,
        states: {
          global: {
            tree: SPLIT_TREE,
            panes: [
              { paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" },
              { paneId: "pane-2", tabs: [{ tabId: "t2", path: DIR }], activeTabId: "t2" },
            ],
            activePaneId: "pane-1",
            previewPane: { open: false, width: 360 },
          },
        },
        templates: [],
        recentTemplates: [],
      },
    },
  } as never);
}

function publish(snapshot: { target: FilePreviewTarget | null; summary: PreviewSelectionSummary; entries?: FsEntry[] }, paneId = "pane-1") {
  previewMock.snapshot = { dir: DIR, entries: [entry], ...snapshot };
  fireEvent.click(screen.getByTestId(`publish-${paneId}`));
}

function statFor(path: string, exists = true, kind: FsStat["kind"] = "file"): FsStat {
  return {
    path, exists, kind, size: 12, createdMs: null, modifiedMs: entry.modifiedMs,
    accessedMs: null, attributes: [], readonly: false, hidden: false,
    childCount: null, childTruncated: false,
  };
}

function deferredStats() {
  let resolve!: (stats: FsStat[]) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<FsStat[]>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const toast = vi.fn();

async function openPanelPreview(entries = [entry, entryB]): Promise<void> {
  render(<FilesWorkspacePanel project={null} />);
  await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
  fireEvent.click(screen.getByText("fw.inspector.toggle"));
  act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [PATH], PATH));
  publish({ target, summary: singleSummary, entries });
  await waitFor(() => expect(document.querySelector(".fw-preview-code")).toBeTruthy());
  fireEvent.click(screen.getByLabelText("fw.inspector.openWindow"));
  await waitFor(() => expect(screen.getByText("fw.inspector.suspended")).toBeTruthy());
}

function previewPath(): string | null {
  return document.querySelector(".fw-preview-stage")?.getAttribute("data-preview-path") ?? null;
}

describe("快速预览交接内置编辑器", () => {
  const received = vi.fn();
  const accept = (event: Event) => {
    received((event as CustomEvent<FwEventDetailMap["requestEdit"]>).detail);
    event.preventDefault();
  };
  beforeEach(() => {
    received.mockReset();
    window.addEventListener(FW_EVENT.requestEdit, accept);
  });
  afterEach(() => window.removeEventListener(FW_EVENT.requestEdit, accept));

  it("编辑预览的 B，传递当前有序快照且不改变列表原选区 A", async () => {
    const docx: FsEntry = { ...entry, name: "z.docx", ext: "docx" };
    const image: FsEntry = { ...entry, name: "image.png", ext: "png" };
    await openPanelPreview([docx, entry, entryB, image]);
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.next(?:：|$)/ }));
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.preview.title" })).toBeNull());
    expect(bridgeMocks.fsStat).toHaveBeenCalledWith([targetB.path]);
    expect(received).toHaveBeenCalledExactlyOnceWith({
      paneId: "pane-1", dir: DIR, path: targetB.path, kind: "text",
      files: [{ path: `${DIR}\\z.docx`, kind: "docx" }, { path: PATH, kind: "text" }, { path: targetB.path, kind: "text" }],
    });
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([PATH]);
  });

  it.each(["closed", "changed", "inactive"])("来源%s时保留预览，停止编辑交接", async (reason) => {
    await openPanelPreview();
    act(() => {
      if (reason === "closed") useFilesWorkspaceStore.getState().closePane("pane-1");
      else if (reason === "changed") useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\other", "replace");
      else useFilesWorkspaceStore.getState().setActivePane("pane-2");
    });
    bridgeMocks.fsStat.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    expect(bridgeMocks.fsStat).not.toHaveBeenCalled();
    expect(received).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
    expect(toast).toHaveBeenCalledWith("fw.menu.transferContextChanged", { kind: "warning" });
  });

  it.each(["deleted", "directory", "wrongPath"])("目标%s时保留预览和选区", async (reason) => {
    await openPanelPreview();
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.next(?:：|$)/ }));
    bridgeMocks.fsStat.mockResolvedValueOnce([reason === "wrongPath" ? statFor(PATH)
      : statFor(targetB.path, reason !== "deleted", reason === "directory" ? "dir" : "missing")]);
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("fw.preview.refreshMissing", { kind: "error" }));
    expect(received).not.toHaveBeenCalled();
    expect(previewPath()).toBe(targetB.path);
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([PATH]);
  });

  it("校验 IPC 错误可见，编辑器不接收请求", async () => {
    await openPanelPreview();
    bridgeMocks.fsStat.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("denied", { kind: "error" }));
    expect(received).not.toHaveBeenCalled();
    expect(previewPath()).toBe(PATH);
  });

  it("异步校验结束前来源目录改变，拒绝旧请求", async () => {
    await openPanelPreview();
    const pending = deferredStats();
    bridgeMocks.fsStat.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    act(() => useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\other", "replace"));
    await act(async () => pending.resolve([statFor(PATH)]));
    expect(received).not.toHaveBeenCalled();
    expect(previewPath()).toBe(PATH);
    expect(toast).toHaveBeenCalledWith("fw.menu.transferContextChanged", { kind: "warning" });
  });

  it("来源窗格没有接受请求时保留预览", async () => {
    window.removeEventListener(FW_EVENT.requestEdit, accept);
    await openPanelPreview();
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("fw.menu.transferContextChanged", { kind: "warning" }));
    expect(previewPath()).toBe(PATH);
  });

  it.each(["resolved", "rejected"])("关闭后旧校验%s晚到，不影响新预览", async (result) => {
    await openPanelPreview();
    const pending = deferredStats();
    bridgeMocks.fsStat.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "fw.action.edit" }));
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => window.dispatchEvent(new CustomEvent(FW_EVENT.preview, {
      detail: { paneId: "pane-1", path: targetB.path, dir: DIR, entries: [entry, entryB] },
    })));
    await act(async () => {
      if (result === "resolved") pending.resolve([statFor(PATH)]);
      else pending.reject(new Error("old error"));
    });
    expect(received).not.toHaveBeenCalled();
    expect(previewPath()).toBe(targetB.path);
    expect(toast).not.toHaveBeenCalled();
  });
});

beforeEach(() => {
  previewMock.snapshot = null;
  bridgeMocks.fsReadText.mockReset().mockResolvedValue({
    path: PATH,
    size: 12,
    truncated: false,
    encoding: "UTF-8",
    content: "const a = 1;",
  });
  bridgeMocks.fsStat.mockReset().mockImplementation(async (paths: string[]) => paths.map((path) => statFor(path)));
  toast.mockReset();
  useUiStore.setState({ showToast: toast });
  seed();
  useFilesWorkspaceStore.setState({ previewPaneOpen: false, previewPaneWidth: 360, hydrated: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("检查器开关", () => {
  it("工具栏按钮打开 → 显示检查器；再次点击关闭并卸载内容", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());

    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(true);
    expect(screen.getByLabelText("fw.inspector.aria")).toBeTruthy();
    expect(screen.getByText("fw.inspector.empty")).toBeTruthy();

    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(false);
    expect(screen.queryByLabelText("fw.inspector.aria")).toBeNull();
  });

  it("Alt+P 与按钮同一动作", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());

    fireEvent.keyDown(window, { key: "p", altKey: true });
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(true);
    fireEvent.keyDown(window, { key: "p", altKey: true });
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(false);
  });

  it("关闭按钮写入 store（面板因此卸载）", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    fireEvent.click(screen.getByLabelText("fw.inspector.close"));
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(false);
    expect(screen.queryByLabelText("fw.inspector.aria")).toBeNull();
  });
});

describe("选择联动", () => {
  it("活动窗格单选 → 检查器显示该文件并读取一次内容", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));

    publish({ target, summary: singleSummary });
    await waitFor(() => expect(document.querySelector(".fw-preview-code")?.textContent).toContain("a = 1;"));
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(bridgeMocks.fsReadText).toHaveBeenCalledTimes(1);
  });

  it("多选显示统计，不显示第一个文件", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));

    publish({ target: null, summary: multiSummary });
    expect(screen.getByText(/fw\.inspector\.multiTitle/)).toBeTruthy();
    expect(document.querySelector(".fw-preview-code")).toBeNull();
    expect(bridgeMocks.fsReadText).not.toHaveBeenCalled();
  });

  it("非活动窗格的晚到选择被忽略，不覆盖当前目标", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));

    publish({ target, summary: singleSummary }, "pane-1");
    await waitFor(() => expect(screen.getByText("a.ts")).toBeTruthy());

    // pane-2 不是活动窗格：它上报的目标不得覆盖 pane-1 的选择。
    publish({ target: { ...target, paneId: "pane-2", name: "b.ts", path: "D:\\demo\\b.ts" }, summary: singleSummary }, "pane-2");
    expect(screen.getByText("a.ts")).toBeTruthy();
    expect(screen.queryByText("b.ts")).toBeNull();
  });
});

describe("预览 Tab 行合并文档工具", () => {
  it("文本预览的工具栏并入 Tab 行，搜索与编码/大小同一行", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    publish({ target, summary: singleSummary });
    await waitFor(() => expect(document.querySelector(".fw-preview-code")?.textContent).toContain("a = 1;"));

    // 工具栏挂在 Tab 行右端的宿主里，内容区首行不再有工具栏。
    const tabsRow = document.querySelector(".fw-preview-pane-tabs");
    expect(tabsRow?.querySelector(".fw-preview-pane-tabs-tools [role='toolbar']")).toBeTruthy();
    expect(document.querySelector(".fw-preview-pane-body [role='toolbar']")).toBeNull();

    // Tab 语义保持独立 tablist：工具栏不是 tab 项。
    const tablist = screen.getByRole("tablist", { name: "fw.inspector.tabsAria" });
    expect(tablist.querySelector("[role='toolbar']")).toBeNull();

    // 搜索与编码/大小合并进同一行（状态行），元信息不再自带一行边界。
    const status = document.querySelector(".fw-preview-pane .fw-preview-text-status");
    expect(status?.querySelector(".fw-preview-search")).toBeTruthy();
    expect(status?.querySelector(".fw-preview-text-meta")?.textContent).toContain("fw.preview.encodingLabel");

    // 方向键循环仍只走两个 Tab（工具栏混进来也不会改变 roving tabindex）。
    fireEvent.keyDown(tablist.querySelector("[role='tab']") as HTMLElement, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "fw.inspector.tabDetails" }).getAttribute("aria-selected")).toBe("true");
  });
});

describe("内嵌位置与宽度", () => {
  it("检查器渲染在活动目录窗格内，不进入非活动窗格", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));

    const activePane = screen.getByTestId("stub-pane-pane-1");
    expect(activePane.querySelector('[aria-label="fw.inspector.aria"]')).toBeTruthy();
    expect(screen.getByTestId("stub-pane-pane-2").querySelector('[aria-label="fw.inspector.aria"]')).toBeNull();
  });

  it("`fitPreviewPaneWidth`：未实测 / 窄窗格 / 宽裕窗格按 45% 比例与列表保底收敛", () => {
    // 尚未实测（首帧、jsdom）：按持久化值渲染，不假装成窄窗格。
    expect(fitPreviewPaneWidth(360, 0)).toBe(360);
    // 窗格 700px：列表保底 340 与 45% 比例同时生效，检查器最多 315。
    expect(fitPreviewPaneWidth(520, 700)).toBe(315);
    // 窗格窄到连 340px 列表都留不出：退回检查器最小宽度 280。
    expect(fitPreviewPaneWidth(520, 380)).toBe(280);
    // 窗格宽裕：先按持久化宽度，再受「列表 340px」与 45% 比例约束。
    expect(fitPreviewPaneWidth(360, 1200)).toBe(360);
    expect(fitPreviewPaneWidth(600, 1200)).toBe(540);
    expect(fitPreviewPaneWidth(800, 1200)).toBe(540);
    expect(previewPaneMaxWidth(1200)).toBe(540);
    expect(previewPaneMaxWidth(900)).toBe(405);
    expect(previewPaneMaxWidth(700)).toBe(315);
    expect(previewPaneMaxWidth(620)).toBe(280);
    expect(previewPaneMaxWidth(0)).toBe(720);
  });

  it("没有浮层分支：检查器始终走内联宽度收敛", () => {
    // 无论窗格多窄，宽度函数都返回内联列宽，不再返回「浮层」状态。
    expect(fitPreviewPaneWidth(360, 320)).toBe(280);
    expect(fitPreviewPaneWidth(360, 400)).toBe(280);
    expect(fitPreviewPaneWidth(360, 527)).toBe(280);
    expect(fitPreviewPaneWidth(360, 700)).toBe(315);
  });
});

describe("与快速预览弹窗互斥", () => {
  it("弹窗打开时侧栏挂起，不创建第二份预览内容", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    publish({ target, summary: singleSummary });
    await waitFor(() => expect(document.querySelector(".fw-preview-code")?.textContent).toContain("a = 1;"));
    bridgeMocks.fsReadText.mockClear();

    act(() => {
      window.dispatchEvent(
        new CustomEvent("taskdock-fw-preview", {
          detail: { paneId: "pane-1", path: PATH, dir: DIR, entries: [entry] },
        }),
      );
    });

    await waitFor(() => expect(screen.getByText("fw.inspector.suspended")).toBeTruthy());
    // 侧栏内容已卸载；读取由弹窗自己发起，不会出现两份内容。
    expect(document.querySelectorAll(".fw-preview-text")).toHaveLength(1);
  });
});

describe("面板 → 独立预览窗口", () => {
  it("多文件切到 B 后普通关闭：面板与选择仍恢复 A", async () => {
    await openPanelPreview();
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.next(?:：|$)/ }));
    expect(previewPath()).toBe(targetB.path);
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.preview.title" })).toBeNull());
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([PATH]);
    expect(document.querySelector(".fw-preview-pane .fw-file-head-path")?.textContent).toBe(PATH);
  });

  it("主动交接当前 B：校验目标后选择 B，保留完整来源快照", async () => {
    await openPanelPreview();
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.next(?:：|$)/ }));
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.preview.title" })).toBeNull());
    expect(bridgeMocks.fsStat).toHaveBeenCalledWith([targetB.path]);
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([targetB.path]);
    expect(document.querySelector(".fw-preview-pane .fw-file-head-path")?.textContent).toBe(targetB.path);
    fireEvent.click(screen.getByLabelText("fw.inspector.openWindow"));
    expect(previewPath()).toBe(targetB.path);
    expect(screen.getByText('fw.preview.fileIndex {"index":2,"total":2}')).toBeTruthy();
  });

  it("返回原 A 后不再上报选择，重新放大仍保留全部有序文件", async () => {
    await openPanelPreview([entryB, entry]);
    expect(screen.getByText('fw.preview.fileIndex {"index":2,"total":2}')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "fw.preview.title" })).toBeNull());
    fireEvent.click(screen.getByLabelText("fw.inspector.openWindow"));
    expect(screen.getByText('fw.preview.fileIndex {"index":2,"total":2}')).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.previous(?:：|$)/ }));
    expect(previewPath()).toBe(targetB.path);
  });

  it("目标不在面板来源快照时保留诊断，单文件回退仍指向目标 A", async () => {
    await openPanelPreview([entryB]);
    expect(previewPath()).toBe(PATH);
    expect(screen.queryByRole("button", { name: /^fw\.preview\.next(?:：|$)/ })).toBeNull();
    expect(toast).toHaveBeenCalledWith("fw.preview.targetMissing", { kind: "warning" });
  });

  it.each(["closed", "changed"])("来源窗格失效（%s）保留弹窗且不修改选择", async (reason) => {
    await openPanelPreview();
    act(() => {
      if (reason === "closed") useFilesWorkspaceStore.getState().closePane("pane-1");
      else useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\other", "replace");
    });
    bridgeMocks.fsStat.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
    expect(bridgeMocks.fsStat).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("fw.preview.returnFailed", { kind: "warning" });
  });

  it.each(["deleted", "directory", "wrongPath"])("交接目标校验失败（%s）保留弹窗与原选择", async (reason) => {
    await openPanelPreview();
    fireEvent.click(screen.getByRole("button", { name: /^fw\.preview\.next(?:：|$)/ }));
    bridgeMocks.fsStat.mockResolvedValueOnce([
      reason === "wrongPath" ? statFor(PATH)
        : statFor(targetB.path, reason !== "deleted", reason === "directory" ? "dir" : "missing"),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith("fw.preview.refreshMissing", { kind: "error" }));
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([PATH]);
  });

  it("校验 IPC 失败给出可读反馈并保留弹窗", async () => {
    await openPanelPreview();
    bridgeMocks.fsStat.mockRejectedValueOnce(new Error("denied"));
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(
      'fw.preview.returnCheckFailed {"error":"denied"}', { kind: "error" },
    ));
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
  });

  it("异步校验期间目录切换：完成后重新校验来源并保留弹窗", async () => {
    await openPanelPreview();
    const pending = deferredStats();
    bridgeMocks.fsStat.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    act(() => useFilesWorkspaceStore.getState().openInPane("pane-1", "D:\\other", "replace"));
    await act(async () => pending.resolve([statFor(PATH)]));
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
    expect(toast).toHaveBeenCalledWith("fw.preview.returnFailed", { kind: "warning" });
  });

  it.each(["resolved", "rejected"])("旧交接校验%s晚到不关闭新请求或反馈旧错误", async (result) => {
    await openPanelPreview();
    const pending = deferredStats();
    bridgeMocks.fsStat.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    fireEvent.keyDown(window, { key: "Escape" });
    act(() => window.dispatchEvent(new CustomEvent("taskdock-fw-preview", {
      detail: { paneId: "pane-1", path: targetB.path, dir: DIR, entries: [entry, entryB] },
    })));
    await act(async () => {
      if (result === "resolved") pending.resolve([statFor(PATH)]);
      else pending.reject(new Error("old error"));
    });
    expect(previewPath()).toBe(targetB.path);
    expect(screen.getByRole("dialog", { name: "fw.preview.title" })).toBeTruthy();
    expect(useFilesWorkspaceStore.getState().selection["pane-1"].paths).toEqual([PATH]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("交接等待与成功期间只有一个活动媒体实例，并释放旧 token", async () => {
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => undefined);
    const urls = ["media://panel-a", "media://dialog-a", "media://returned-a"];
    const activeTokens = new Set<string>();
    let maxActiveTokens = 0;
    bridgeMocks.fsPreviewMediaUrl.mockReset().mockImplementation(async () => {
      const url = urls.shift()!;
      activeTokens.add(url);
      maxActiveTokens = Math.max(maxActiveTokens, activeTokens.size);
      return url;
    });
    bridgeMocks.fsReleasePreviewUrl.mockReset().mockImplementation(async (url: string) => {
      activeTokens.delete(url);
    });
    const audioEntry: FsEntry = { ...entry, name: "a.mp3", ext: "mp3", category: "audio" };
    const audioPath = `${DIR}\\a.mp3`;
    const audioTarget = { ...target, name: "a.mp3", path: audioPath, entry: audioEntry,
      revision: { ...target.revision, path: audioPath } };
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    publish({ target: audioTarget, summary: singleSummary, entries: [audioEntry] });
    await waitFor(() => expect(document.querySelectorAll("audio")).toHaveLength(1));
    fireEvent.click(screen.getByLabelText("fw.inspector.openWindow"));
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://dialog-a"));
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    const pending = deferredStats();
    bridgeMocks.fsStat.mockReturnValueOnce(pending.promise);
    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(document.querySelector(".fw-preview-pane audio")).toBeNull();
    await act(async () => pending.resolve([statFor(audioPath)]));
    await waitFor(() => expect(document.querySelector("audio")?.getAttribute("src")).toBe("media://returned-a"));
    expect(document.querySelectorAll("audio")).toHaveLength(1);
    expect(bridgeMocks.fsReleasePreviewUrl).toHaveBeenCalledWith("media://panel-a");
    expect(bridgeMocks.fsReleasePreviewUrl).toHaveBeenCalledWith("media://dialog-a");
    expect(activeTokens.size).toBe(1);
    expect(maxActiveTokens).toBe(1);
  });

  it("面板有目标时提供入口；打开弹窗后挂起，返回面板恢复同一文件", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    publish({ target, summary: singleSummary });
    await waitFor(() =>
      expect(document.querySelector(".fw-preview-code")?.textContent).toContain("a = 1;"),
    );

    fireEvent.click(screen.getByLabelText("fw.inspector.openWindow"));
    await waitFor(() => expect(screen.getByText("fw.inspector.suspended")).toBeTruthy());
    // 面板内容卸载，弹窗成为唯一活动实例（不出现两个播放器/文本）。
    expect(document.querySelectorAll(".fw-preview-text")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "fw.preview.backToPanel" }));
    await waitFor(() => expect(screen.queryByText("fw.inspector.suspended")).toBeNull());
    await waitFor(() =>
      expect(document.querySelector(".fw-preview-code")?.textContent).toContain("a = 1;"),
    );
    expect(useFilesWorkspaceStore.getState().previewPaneOpen).toBe(true);
  });

  it("多选/无目标时不渲染放大入口", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByText("fw.inspector.toggle")).toBeTruthy());
    fireEvent.click(screen.getByText("fw.inspector.toggle"));
    publish({ target: null, summary: multiSummary });
    expect(screen.queryByLabelText("fw.inspector.openWindow")).toBeNull();
  });
});
