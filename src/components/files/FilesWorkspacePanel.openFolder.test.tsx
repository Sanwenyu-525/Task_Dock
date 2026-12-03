/**
 * @vitest-environment jsdom
 *
 * 打开文件夹对话框：不可用 Known Folder 与卷详情的可访问状态。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsCopyJobStart: vi.fn(),
  fsDragOut: vi.fn(async (_paths: string[]) => {}),
  fsMoveJobStart: vi.fn(),
  fsDeleteJobStart: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  fsDeleteVerifiedDuplicates: vi.fn(),
  fsPlaces: vi.fn(),
  fsKnownFoldersList: vi.fn(),
  fsStat: vi.fn(),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobCancel: vi.fn(),
  isFileJobTerminal: vi.fn(() => true),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  clipboardSequenceNow: vi.fn(async () => 1),
  clipboardReadFilesForPaste: vi.fn(async (): Promise<{ sequence: number; files: string[] } | null> => null),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));
vi.mock("./FilePane", () => ({ default: () => <div data-testid="stub-pane" /> }));

import FilesWorkspacePanel from "./FilesWorkspacePanel";
import { messages as zhMessages } from "../../locales/zh-CN/files-navigation";
import { messages as enMessages } from "../../locales/en-US/files-navigation";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { FILE_WORKSPACE_SETTING_KEY, FILE_WORKSPACE_VERSION } from "../../lib/filesWorkspace/persist";
import { cancelFwDrag, clearFwClipboard } from "../../lib/filesWorkspace/interactions";
import { FW_EVENT } from "../../lib/filesWorkspace/events";

const DIR = "D:\\open-folder-test";

function seedState(): void {
  useSettingsStore.setState({
    settings: {
      [FILE_WORKSPACE_SETTING_KEY]: {
        version: FILE_WORKSPACE_VERSION,
        states: {
          global: {
            tree: { type: "pane", paneId: "pane-1" },
            panes: [
              {
                paneId: "pane-1",
                tabs: [{ tabId: "tab-1", path: DIR }],
                activeTabId: "tab-1",
              },
            ],
            activePaneId: "pane-1",
          },
        },
        templates: [],
        recentTemplates: [],
      },
    } as never,
  });
}

beforeEach(() => {
  Object.values(bridgeMocks).forEach((fn) => vi.mocked(fn).mockClear());
  bridgeMocks.fsPlaces.mockResolvedValue([]);
  bridgeMocks.fsKnownFoldersList.mockResolvedValue([]);
  bridgeMocks.fsStat.mockResolvedValue([]);
  clearFwClipboard();
});

afterEach(() => {
  cancelFwDrag();
  clearFwClipboard();
  cleanup();
  vi.restoreAllMocks();
  useSettingsStore.setState({ settings: null });
});

describe("打开文件夹对话框", () => {
  it("展示不可用 Known Folder 的禁用状态和原因", async () => {
    seedState();
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      {
        id: "known-folder.desktop",
        kind: "desktop",
        displayName: "桌面",
        path: "D:\\Desktop",
        exists: true,
        available: true,
        source: "windows_known_folder",
        errorCode: null,
      },
      {
        id: "known-folder.downloads",
        kind: "downloads",
        displayName: "下载",
        path: null,
        exists: false,
        available: false,
        source: "windows_known_folder",
        errorCode: "FS_KNOWN_FOLDER_NOT_FOUND",
      },
    ]);
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: "pane-1" }));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("下载")).toBeTruthy());
    const row = screen.getByText("下载").closest(".fw-dir-row");
    expect(row).toBeTruthy();
    expect((row?.querySelector(".fw-dir-row-main") as HTMLButtonElement | null)?.disabled).toBe(true);
    expect(row?.textContent).toContain("fw.dialog.knownFolderNotFound");
  });

  it("卷行显示卷标、文件系统、类型和状态", async () => {
    seedState();
    bridgeMocks.fsPlaces.mockResolvedValue([
      {
        name: "C: 盘",
        path: "C:\\",
        driveKind: "fixed",
        entryKind: "volume",
        volumeStatus: "ready",
        volumeLabel: "OS",
        volumeFileSystem: "NTFS",
        volumeStale: false,
        totalBytes: 1024,
        availableBytes: 512,
        available: true,
      },
    ]);
    render(<FilesWorkspacePanel project={null} />);
    await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
    window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: "pane-1" }));

    await waitFor(() => expect(screen.getByRole("dialog")).toBeTruthy());
    await waitFor(() => expect(screen.getByText("C: 盘")).toBeTruthy());
    const row = screen.getByText("C: 盘").closest(".fw-dir-row");
    expect(row?.textContent).toContain("OS");
    expect(row?.textContent).toContain("NTFS");
    expect(row?.textContent).toContain("fw.dialog.volumeTypeFixed");
    expect(row?.textContent).toContain("fw.dialog.volumeReady");
    expect(row?.textContent).toContain("fw.dialog.volumeSpace");
  });

  it("路径占位符保留 Windows 反斜杠", () => {
    expect(zhMessages["fw.dialog.folderPlaceholder"]).toBe("例如 D:\\Projects\\MyGame");
    expect(enMessages["fw.dialog.folderPlaceholder"]).toBe("e.g. D:\\Projects\\MyGame");
  });
});
