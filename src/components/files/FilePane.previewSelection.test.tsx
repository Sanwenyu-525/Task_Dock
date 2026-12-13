/**
 * @vitest-environment jsdom
 *
 * R14.1（FW-PREVIEW-002/003）：真实 FilePane 的选择 → 预览上报联动。
 *
 * 与 `FilesWorkspacePanel.previewPane.test.tsx` 互补：那边用假 FilePane 验证面板协调器，
 * 这里用真实 FilePane 验证选择 effect、版本签名、活动窗格、目录切换与筛选后的上报口径。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsStat: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { refreshDir } from "../../lib/filesWorkspace/dirCache";
import type { PreviewSelectionSnapshot } from "../../lib/filesWorkspace/previewSelection";

const DIR = "D:\\pane-preview";
const DIR2 = "D:\\pane-preview-two";
const OTHER = "D:\\pane-preview-other";

function files(dir: string, modifiedMs = 1000) {
  return {
    path: dir,
    truncated: false,
    entries: [
      {
        name: "a.txt",
        kind: "file" as const,
        ext: "txt",
        size: 12,
        modifiedMs,
        hidden: false,
        category: "text" as const,
      },
      {
        name: "b.txt",
        kind: "file" as const,
        ext: "txt",
        size: 20,
        modifiedMs,
        hidden: false,
        category: "text" as const,
      },
      {
        name: "sub",
        kind: "dir" as const,
        ext: "",
        size: null,
        modifiedMs,
        hidden: false,
        category: "folder" as const,
      },
    ],
  };
}

function hydrate(single = true): void {
  useFilesWorkspaceStore.getState().hydrate(
    single
      ? {
          tree: { type: "pane", paneId: "pane-1" },
          panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }],
          activePaneId: "pane-1",
        }
      : {
          tree: {
            type: "split",
            id: "s1",
            direction: "horizontal",
            ratio: 0.5,
            first: { type: "pane", paneId: "pane-1" },
            second: { type: "pane", paneId: "pane-2" },
          },
          panes: [
            { paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" },
            { paneId: "pane-2", tabs: [{ tabId: "t2", path: OTHER }], activeTabId: "t2" },
          ],
          activePaneId: "pane-1",
        },
    "global",
  );
}

let snapshots: { paneId: string; snapshot: PreviewSelectionSnapshot }[] = [];
const onPreview = (snapshot: PreviewSelectionSnapshot) => {
  snapshots.push({ paneId: snapshot.dir + "|" + (snapshot.target?.paneId ?? ""), snapshot });
};

async function renderOne(onPreviewSelectionChange = onPreview): Promise<void> {
  render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
      onHoverZone={() => {}}
      onPreviewSelectionChange={onPreviewSelectionChange}
    />,
  );
  await waitFor(() => expect(screen.getByText("a.txt")).toBeTruthy());
}

function clickRow(name: string, ctrlKey = false): void {
  const row = screen.getByText(name).closest("[data-fw-path]")!;
  fireEvent.pointerDown(row, { button: 0, clientX: 100, clientY: 90, pointerId: 1, ctrlKey });
  fireEvent.pointerUp(window, { pointerId: 1 });
}

function lastSnapshot(): PreviewSelectionSnapshot | undefined {
  return snapshots[snapshots.length - 1]?.snapshot;
}

beforeEach(() => {
  snapshots = [];
  bridgeMocks.fsListDir.mockImplementation(async (dir: string) =>
    dir === OTHER ? files(OTHER) : dir === DIR2 ? files(DIR2) : files(DIR),
  );
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsOpen.mockResolvedValue(undefined);
  hydrate();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("真实 FilePane → 预览选择上报", () => {
  it("选中项不变时排序仍重报；面板快照与直接预览入口使用相同可见顺序", async () => {
    await renderOne();
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.path).toBe(`${DIR}\\a.txt`));
    expect(lastSnapshot()?.entries.map((entry) => entry.name)).toEqual(["sub", "a.txt", "b.txt"]);
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { sortAsc: false }));
    await waitFor(() => expect(lastSnapshot()?.entries.map((entry) => entry.name)).toEqual(["sub", "b.txt", "a.txt"]));
    const receive = vi.fn();
    window.addEventListener("taskdock-fw-preview", receive);
    act(() => window.dispatchEvent(new CustomEvent("taskdock-fw-preview-request", {
      detail: { paneId: "pane-1", path: `${DIR}\\a.txt` },
    })));
    window.removeEventListener("taskdock-fw-preview", receive);
    expect(receive).toHaveBeenCalledTimes(1);
    const request = (receive.mock.calls[0][0] as CustomEvent).detail;
    expect(request.entries).toEqual(lastSnapshot()?.entries);
    expect(request.entries).not.toBe(lastSnapshot()?.entries);
  });

  it("隐藏文件开关改变来源列表时保留目标并重新上报；搜索清空选区后重选恢复", async () => {
    bridgeMocks.fsListDir.mockImplementation(async (dir: string, showHidden: boolean) => {
      const listing = files(dir);
      return { ...listing, entries: [
        ...listing.entries,
        ...(showHidden ? [{ ...listing.entries[0], name: "hidden.txt", hidden: true }] : []),
      ] };
    });
    await renderOne();
    clickRow("a.txt");
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { showHidden: true }));
    await waitFor(() => expect(lastSnapshot()?.entries.map((entry) => entry.name)).toContain("hidden.txt"));
    // 显示隐藏文件只扩大可见集，已选中的 a.txt 仍可见，目标与选区都保留。
    expect(lastSnapshot()?.target?.path).toBe(`${DIR}\\a.txt`);
    act(() => useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { search: "a.txt" }));
    await waitFor(() => expect(lastSnapshot()?.entries.map((entry) => entry.name)).toEqual(["a.txt"]));
    // 搜索按现行口径清空选区（批量操作只作用于可见项），因此目标为空。
    expect(lastSnapshot()?.target).toBeNull();
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.path).toBe(`${DIR}\\a.txt`));
  });

  it("单选文件：上报路径 / 大小 / 版本（size + modifiedMs）", async () => {
    await renderOne();
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.path).toBe(`${DIR}\\a.txt`));
    expect(lastSnapshot()?.target?.revision).toEqual({
      path: `${DIR}\\a.txt`,
      size: 12,
      modifiedMs: 1000,
    });
    expect(lastSnapshot()?.summary).toMatchObject({ count: 1, files: 1, dirs: 0, bytes: 12 });
  });

  it("多选：不上报单个文件目标，只给统计（不在第一个文件上做隐式预览）", async () => {
    await renderOne();
    clickRow("a.txt");
    clickRow("b.txt", true);
    await waitFor(() => expect(lastSnapshot()?.summary.count).toBe(2));
    expect(lastSnapshot()?.target).toBeNull();
    expect(lastSnapshot()?.summary.files).toBe(2);
  });

  it("选中文件夹：上报 folder 摘要但没有文件目标", async () => {
    await renderOne();
    clickRow("sub");
    await waitFor(() => expect(lastSnapshot()?.summary.folder?.path).toBe(`${DIR}\\sub`));
    expect(lastSnapshot()?.target).toBeNull();
    expect(lastSnapshot()?.summary.dirs).toBe(1);
  });

  it("筛选把选中文件隐藏后：目标清空（不预览已隐藏内容）", async () => {
    await renderOne();
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.name).toBe("a.txt"));

    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "t1", { filter: "image" });
    });
    await waitFor(() => expect(lastSnapshot()?.target).toBeNull());
  });

  it("目录切换后重新上报新目录的文件", async () => {
    await renderOne();
    act(() => {
      useFilesWorkspaceStore.getState().clearSelection("pane-1");
      useFilesWorkspaceStore.getState().openInPane("pane-1", DIR2, "replace");
    });
    await waitFor(() => expect(screen.getByText("a.txt")).toBeTruthy());
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.dir).toBe(DIR2));
  });

  it("文件被外部改写（仅 mtime 变化）：签名带版本，重新上报新 revision", async () => {
    await renderOne();
    clickRow("a.txt");
    await waitFor(() => expect(lastSnapshot()?.target?.revision.modifiedMs).toBe(1000));

    bridgeMocks.fsListDir.mockImplementation(async () => files(DIR, 5000));
    await act(async () => {
      await refreshDir(DIR, false, true);
    });
    await waitFor(() => expect(lastSnapshot()?.target?.revision.modifiedMs).toBe(5000));
    expect(lastSnapshot()?.target?.revision.size).toBe(12);

    // 版本没变时，目录刷新不重复上报（避免每 4 秒触发一次正文读取）。
    const count = snapshots.length;
    bridgeMocks.fsListDir.mockImplementation(async () => files(DIR, 5000));
    await act(async () => {
      await refreshDir(DIR, false, true);
    });
    expect(snapshots.length).toBe(count);
  });

  it("非活动窗格的选择不覆盖当前预览", async () => {
    hydrate(false);
    render(
      <>
        <FilePane
          paneId="pane-1"
          active
          pageActive
          dropHint={null}
          layoutEditMode={false}
          projectRoot={null}
          onHoverZone={() => {}}
          onPreviewSelectionChange={onPreview}
        />
        <FilePane
          paneId="pane-2"
          active={false}
          pageActive
          dropHint={null}
          layoutEditMode={false}
          projectRoot={null}
          onHoverZone={() => {}}
          onPreviewSelectionChange={onPreview}
        />
      </>,
    );
    await waitFor(() => expect(screen.getAllByText("a.txt").length).toBe(2));

    const before = snapshots.length;
    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-2", [`${OTHER}\\a.txt`], `${OTHER}\\a.txt`);
    });
    expect(snapshots.length).toBe(before);

    act(() => {
      useFilesWorkspaceStore.getState().setSelection("pane-1", [`${DIR}\\a.txt`], `${DIR}\\a.txt`);
    });
    await waitFor(() => expect(lastSnapshot()?.target?.path).toBe(`${DIR}\\a.txt`));
  });
});
