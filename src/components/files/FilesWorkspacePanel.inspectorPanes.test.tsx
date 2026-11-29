/**
 * @vitest-environment jsdom
 *
 * R14.2.1 P2-04：内嵌检查器多窗格验证。
 *
 * 真实 `FilesWorkspacePanel` + 真实 `FilePreviewPane` + 真实媒体组件；只有目录窗格外壳
 * 用桩件，并复刻 `FilePane` 的契约：只有拿到 `renderInspector`（即活动窗格）才渲染插槽，
 * 点击文件时先 `setActivePane` 再上报选择。
 *
 * 覆盖：活动窗格切换时插槽只跟随一个窗格、旧检查器卸载并释放媒体 token、
 * 新窗格显示自己的文件、切回不产生重复实例、宽度仍取 store、拖拽态不残留。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import type { FsEntry } from "../../lib/bridge";

const stub = vi.hoisted(() => ({
  selections: {} as Record<string, unknown>,
  setActive: (_paneId: string) => undefined as void,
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
// 目录窗格外壳：复刻 FilePane 的「活动窗格才拿到检查器插槽」契约。
vi.mock("./FilePane", () => ({
  default: (props: {
    paneId: string;
    onPreviewSelectionChange?: (snapshot: unknown) => void;
    renderInspector?: (availableWidth: number) => ReactNode;
  }) => (
    <div data-testid={`stub-pane-${props.paneId}`}>
      <button
        type="button"
        data-testid={`select-${props.paneId}`}
        onClick={() => {
          stub.setActive(props.paneId);
          props.onPreviewSelectionChange?.(stub.selections[props.paneId]);
        }}
      >
        select
      </button>
      <button type="button" data-testid={`activate-${props.paneId}`} onClick={() => stub.setActive(props.paneId)}>
        activate
      </button>
      {props.renderInspector?.(1200)}
    </div>
  ),
}));

import FilesWorkspacePanel from "./FilesWorkspacePanel";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { FILE_WORKSPACE_SETTING_KEY } from "../../lib/filesWorkspace/persist";
import type { FilePreviewTarget, PreviewSelectionSummary } from "../../lib/filesWorkspace/previewSelection";

const DIR_A = "D:\\demo";
const DIR_B = "D:\\demo2";

const audioEntry: FsEntry = {
  name: "a.mp3",
  kind: "file",
  ext: "mp3",
  size: 100,
  modifiedMs: 1_700_000_000_000,
  hidden: false,
  category: "audio",
};
const textEntry: FsEntry = {
  name: "b.ts",
  kind: "file",
  ext: "ts",
  size: 12,
  modifiedMs: 1_700_000_000_000,
  hidden: false,
  category: "code",
};

const audioTarget: FilePreviewTarget = {
  paneId: "pane-1",
  path: `${DIR_A}\\a.mp3`,
  dir: DIR_A,
  name: "a.mp3",
  size: 100,
  revision: { path: `${DIR_A}\\a.mp3`, size: 100, modifiedMs: 1_700_000_000_000 },
  entry: audioEntry,
};
const textTarget: FilePreviewTarget = {
  paneId: "pane-2",
  path: `${DIR_B}\\b.ts`,
  dir: DIR_B,
  name: "b.ts",
  size: 12,
  revision: { path: `${DIR_B}\\b.ts`, size: 12, modifiedMs: 1_700_000_000_000 },
  entry: textEntry,
};
const single: PreviewSelectionSummary = { count: 1, files: 1, dirs: 0, bytes: 100, unknownSizeCount: 0, folder: null };

const SPLIT_TREE = {
  type: "split" as const,
  id: "split-1",
  direction: "horizontal" as const,
  ratio: 0.5,
  first: { type: "pane" as const, paneId: "pane-1" },
  second: { type: "pane" as const, paneId: "pane-2" },
};

function seed(width = 360): void {
  useSettingsStore.setState({
    settings: {
      [FILE_WORKSPACE_SETTING_KEY]: {
        version: 1,
        states: {
          global: {
            tree: SPLIT_TREE,
            panes: [
              { paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR_A }], activeTabId: "t1" },
              { paneId: "pane-2", tabs: [{ tabId: "t2", path: DIR_B }], activeTabId: "t2" },
            ],
            activePaneId: "pane-1",
            previewPane: { open: true, width },
          },
        },
        templates: [],
        recentTemplates: [],
      },
    },
  } as never);
}

const inspector = () => document.querySelectorAll("#fw-preview-pane");
const inspectorIn = (paneId: string) => screen.getByTestId(`stub-pane-${paneId}`).querySelector("#fw-preview-pane");
const paneWidth = () => {
  const aside = document.querySelector("#fw-preview-pane") as HTMLElement | null;
  return aside ? Math.round(aside.getBoundingClientRect().width) || parseInt(aside.style.width || "0", 10) : 0;
};

let pauseSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  stub.selections = {
    "pane-1": { paneId: "pane-1", dir: DIR_A, target: audioTarget, summary: single },
    "pane-2": { paneId: "pane-2", dir: DIR_B, target: textTarget, summary: single },
  };
  stub.setActive = (paneId: string) => {
    useFilesWorkspaceStore.getState().setActivePane(paneId);
  };
  bridgeMocks.fsReadText.mockReset().mockImplementation(async (path: string) => ({
    path,
    size: 12,
    truncated: false,
    encoding: "UTF-8",
    content: `READ:${path}`,
  }));
  bridgeMocks.fsPreviewMediaUrl.mockReset().mockResolvedValue("media://pane-1-audio");
  bridgeMocks.fsReleasePreviewUrl.mockReset().mockResolvedValue(undefined);
  bridgeMocks.fsStat.mockReset().mockResolvedValue([]);
  pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => undefined);
  seed();
  useFilesWorkspaceStore.setState({ previewPaneOpen: true, previewPaneWidth: 360, hydrated: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("双窗格内嵌检查器", () => {
  it("检查器只出现在活动窗格，切到右窗格后旧实例卸载、旧媒体释放，右侧显示自己的文件", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByTestId("stub-pane-pane-1")).toBeTruthy());

    // 左窗格选中音频 → 检查器在 pane-1，且真的取了媒体 token。
    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(document.querySelector("#fw-preview-pane .fw-preview-audio")).toBeTruthy());
    expect(bridgeMocks.fsPreviewMediaUrl).toHaveBeenCalledTimes(1);
    expect(inspector()).toHaveLength(1);
    expect(inspectorIn("pane-1")).toBeTruthy();
    expect(inspectorIn("pane-2")).toBeNull();

    // 切到右窗格：插槽只跟随 pane-2，pane-1 的检查器卸载。
    fireEvent.click(screen.getByTestId("select-pane-2"));
    await waitFor(() => expect(inspectorIn("pane-2")).toBeTruthy());
    expect(inspector()).toHaveLength(1);
    expect(inspectorIn("pane-1")).toBeNull();
    expect(document.querySelectorAll(".fw-preview-audio")).toHaveLength(0);
    // 旧媒体元素真的被 pause，token 恰好释放一次。
    await waitFor(() => expect(bridgeMocks.fsReleasePreviewUrl).toHaveBeenCalledWith("media://pane-1-audio"));
    expect(bridgeMocks.fsReleasePreviewUrl).toHaveBeenCalledTimes(1);
    expect(pauseSpy).toHaveBeenCalled();
    // 右窗格显示自己的选择，而不是沿用左窗格的音频。
    await waitFor(() => expect(document.querySelector("#fw-preview-pane")?.textContent).toContain("b.ts"));
    await waitFor(() => expect(document.querySelector("#fw-preview-pane")?.textContent).toContain(`READ:${DIR_B}\\b.ts`));
  });

  it("切回左窗格：重新显示左窗格文件，播放器与检查器数量仍为 1", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByTestId("stub-pane-pane-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(document.querySelector("#fw-preview-pane .fw-preview-audio")).toBeTruthy());
    fireEvent.click(screen.getByTestId("select-pane-2"));
    await waitFor(() => expect(inspectorIn("pane-2")).toBeTruthy());

    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(inspectorIn("pane-1")).toBeTruthy());
    expect(inspector()).toHaveLength(1);
    expect(document.querySelectorAll(".fw-preview-audio")).toHaveLength(1);
    expect(document.querySelectorAll("#fw-preview-pane")).toHaveLength(1);
    expect(document.querySelectorAll("#fw-preview-tab-preview")).toHaveLength(1);
    // 第二次进入左窗格：重新申请媒体 URL，旧 token 不会被复用。
    await waitFor(() => expect(bridgeMocks.fsPreviewMediaUrl).toHaveBeenCalledTimes(2));
    expect(bridgeMocks.fsReleasePreviewUrl).toHaveBeenCalledWith("media://pane-1-audio");
  });

  it("仅切换活动窗格（不重新选择）：插槽跟随新窗格并显示该窗格空选择", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByTestId("stub-pane-pane-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(inspectorIn("pane-1")).toBeTruthy());

    fireEvent.click(screen.getByTestId("activate-pane-2"));
    await waitFor(() => expect(inspectorIn("pane-2")).toBeTruthy());
    expect(inspectorIn("pane-1")).toBeNull();
    expect(inspector()).toHaveLength(1);
    expect(document.querySelector("#fw-preview-pane")?.textContent).toContain("fw.inspector.empty");
  });

  it("宽度仍从 store 读取，切换活动窗格后保持不变", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByTestId("stub-pane-pane-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(inspectorIn("pane-1")).toBeTruthy());
    expect(paneWidth()).toBe(360);

    act(() => useFilesWorkspaceStore.getState().setPreviewPaneWidth(520));
    await waitFor(() => expect(paneWidth()).toBe(520));

    fireEvent.click(screen.getByTestId("select-pane-2"));
    await waitFor(() => expect(inspectorIn("pane-2")).toBeTruthy());
    expect(paneWidth()).toBe(520);
  });

  it("拖拽中切换活动窗格：卸载即结束会话，不残留整窗拖拽态", async () => {
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(screen.getByTestId("stub-pane-pane-1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("select-pane-1"));
    await waitFor(() => expect(inspectorIn("pane-1")).toBeTruthy());

    const resizer = document.querySelector(".fw-preview-resizer") as HTMLElement;
    expect(resizer).toBeTruthy();
    fireEvent.pointerDown(resizer, { button: 0, pointerId: 11 });
    expect(document.body.classList.contains("ui-resizer-dragging")).toBe(true);
    expect(document.body.dataset.resizeAxis).toBe("x");

    fireEvent.click(screen.getByTestId("select-pane-2"));
    await waitFor(() => expect(inspectorIn("pane-2")).toBeTruthy());
    expect(document.body.classList.contains("ui-resizer-dragging")).toBe(false);
    expect(document.body.dataset.resizeAxis).toBeUndefined();
  });
});
