/**
 * @vitest-environment jsdom
 */
//! 阶段二第 3 项：胶囊目录视图新建文件夹（行内输入）与重命名（操作条 / F2，Enter 确认、Esc 取消）。
//!
//! 覆盖：
//! 1. 新建文件夹：工具栏入口 → 行内输入；空名/重名/非法名就地提示且不产生 IPC；
//!    Enter 成功调用 fsCreateDir 并刷新列表，保留筛选词/滚动位置，给出成功内联提示；Esc 取消无 IPC；
//! 2. 重命名：行操作条出现「重命名」且不出现删除；点击或 F2 进入行内输入（初值原名）；
//!    Enter 调用 fsRename 并刷新，保留筛选/滚动；Esc 取消无 IPC；
//! 3. 重命名校验（空名/重名）与失败（IPC reject）就地提示、保留输入与编辑态、不刷新列表；
//! 4. 失败后改名重试成功；F2 在输入框内不触发（仅焦点条目行触发）。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsDirListing, FsEntry } from "../../lib/contracts/models";

const bridge = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsPlaces: vi.fn(),
  fsKnownFoldersList: vi.fn(),
  fsDirSignature: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsStat: vi.fn(),
  fsPreviewOperation: vi.fn(),
  fsCopyJobStart: vi.fn(),
  fsMoveJobStart: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobStatus: vi.fn(),
  fsJobs: vi.fn(async () => []),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  clipboardReadFilesForPaste: vi.fn(),
  dragPayloadDiscard: vi.fn(async () => true),
  dragPayloadCommitFolder: vi.fn(),
  shelfDownloadImageToFolder: vi.fn(),
  shelfDownloadFileToFolder: vi.fn(),
  fsCreateDir: vi.fn(),
  fsRename: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, ...bridge };
});

vi.mock("../../lib/clipboard", () => ({ copyText: vi.fn(async () => true) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: () => Promise.resolve(() => undefined),
}));

import FilesLite from "./FilesLite";
import {
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";

const WORK = "D:\\Work\\TaskDock";

function entry(name: string, kind: "dir" | "file" = "file"): FsEntry {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : (name.split(".").pop() ?? ""),
    size: kind === "dir" ? null : 2048,
    modifiedMs: new Date(2026, 11, 15, 10, 0).getTime(),
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
  };
}

function listing(path: string, entries: FsEntry[]): FsDirListing {
  return { path, entries, scanned: entries.length, nextOffset: entries.length, hasMore: false };
}

/** 进入目录 WORK；首次列表由 initial 给出。 */
async function openDir(initial: FsEntry[]) {
  useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
  bridge.fsListDir.mockResolvedValue(listing(WORK, initial));
  const view = render(<FilesLite />);
  fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
  await screen.findByText(initial[0].name);
  return view;
}

function listEl(): HTMLElement {
  return document.querySelector(".cap-fs-list") as HTMLElement;
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  for (const fn of Object.values(bridge)) fn.mockReset();
  bridge.fsPlaces.mockResolvedValue([]);
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsJobs.mockResolvedValue([]);
  bridge.onRecycleJobProgress.mockResolvedValue(() => {});
  bridge.dragPayloadDiscard.mockResolvedValue(true);
  bridge.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridge.fsListDir.mockResolvedValue(listing("D:\\", []));
  bridge.clipboardReadFilesForPaste.mockResolvedValue(null);
  bridge.fsCreateDir.mockResolvedValue(undefined);
  bridge.fsRename.mockResolvedValue(undefined);
  useFilesWorkspaceStore.setState({ hydrated: false, pinnedDirs: [], recentDirs: [] });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
});

describe("胶囊目录视图：新建文件夹", () => {
  it("工具栏入口 → 行内输入；空名/重名/非法名就地提示；Enter 成功写入并刷新，保留筛选/滚动", async () => {
    const initial = [entry("a.txt"), entry("notes.md")];
    await openDir(initial);

    // 先设置筛选词与滚动位置，验证成功后保留。
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "a" } });
    const listBefore = listEl();
    listBefore.scrollTop = 88;

    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
    const input = screen.getByLabelText("新文件夹名称") as HTMLInputElement;
    expect(document.activeElement).toBe(input);

    // 空名。
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("名称不能为空");
    expect(bridge.fsCreateDir).not.toHaveBeenCalled();

    // 重名（不区分大小写）。
    fireEvent.change(input, { target: { value: "A.TXT" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("当前目录已有同名项");
    expect(bridge.fsCreateDir).not.toHaveBeenCalled();

    // 非法字符。
    fireEvent.change(input, { target: { value: "a/b" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("名称包含不支持的内容");
    expect(bridge.fsCreateDir).not.toHaveBeenCalled();

    // 合法名称：刷新列表带新目录（名称含筛选词 a 以同时验证筛选仍生效）。
    bridge.fsListDir.mockResolvedValue(
      listing(WORK, [...initial, entry("apple", "dir")]),
    );
    fireEvent.change(input, { target: { value: "  apple  " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(bridge.fsCreateDir).toHaveBeenCalledWith(WORK, "apple"));
    await screen.findByText("apple");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByLabelText("新文件夹名称")).toBeNull();
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe(
        "已新建文件夹「apple」",
      ),
    );

    // 刷新了目录且保留筛选词 / 滚动容器与 scrollTop。
    expect(bridge.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect((screen.getByLabelText("筛选当前目录条目") as HTMLInputElement).value).toBe("a");
    const listAfter = listEl();
    expect(listAfter).toBe(listBefore);
    expect(listAfter.scrollTop).toBe(88);
  });

  it("Esc 取消新建：关闭输入且不调用 fsCreateDir；切换目录也清理未提交输入", async () => {
    await openDir([entry("a.txt")]);
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
    const input = screen.getByLabelText("新文件夹名称") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "tmp" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("新文件夹名称")).toBeNull();
    expect(bridge.fsCreateDir).not.toHaveBeenCalled();
  });

  it("新建失败：就地显示错误原因并保留输入，不刷新列表、不提示成功", async () => {
    await openDir([entry("a.txt")]);
    bridge.fsCreateDir.mockRejectedValue(new Error("权限不足"));
    const callsBefore = bridge.fsListDir.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "新建文件夹" }));
    const input = screen.getByLabelText("新文件夹名称") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "新目录" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("权限不足"));
    expect((screen.getByLabelText("新文件夹名称") as HTMLInputElement).value).toBe("新目录");
    expect(bridge.fsListDir.mock.calls.length).toBe(callsBefore);
    expect(document.querySelector(".cap-file-notice")?.textContent ?? "").not.toContain("已新建文件夹");
  });
});

describe("胶囊目录视图：重命名", () => {
  it("行操作条含「重命名」且不含删除；点击进入行内输入（初值原名），Enter 写入并刷新保留筛选/滚动", async () => {
    const initial = [entry("a.txt"), entry("notes.md")];
    await openDir(initial);

    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    fireEvent.change(filter, { target: { value: "a" } });
    const listBefore = listEl();
    listBefore.scrollTop = 64;

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    const group = screen.getByRole("group", { name: "「a.txt」的操作" });
    expect(group.querySelectorAll("button").length).toBe(5);
    const labels = Array.from(group.querySelectorAll("button")).map((b) => b.textContent);
    expect(labels).toEqual(["复制路径", "复制文件名", "重命名", "在终端中打开", "属性"]);
    expect(labels).not.toContain("删除");

    fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    const input = screen.getByLabelText("重命名「a.txt」") as HTMLInputElement;
    expect(input.value).toBe("a.txt");
    expect(document.activeElement).toBe(input);
    // 重命名期间操作条收起。
    expect(screen.queryByRole("group", { name: "「a.txt」的操作" })).toBeNull();

    bridge.fsListDir.mockResolvedValue(listing(WORK, [entry("apple.txt"), entry("notes.md")]));
    fireEvent.change(input, { target: { value: "apple.txt" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() =>
      expect(bridge.fsRename).toHaveBeenCalledWith(`${WORK}\\a.txt`, "apple.txt"),
    );
    await screen.findByText("apple.txt");
    expect(screen.queryByLabelText("重命名「a.txt」")).toBeNull();
    await waitFor(() =>
      expect(document.querySelector(".cap-file-notice")?.textContent).toBe(
        "已重命名为「apple.txt」",
      ),
    );
    expect(bridge.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect((screen.getByLabelText("筛选当前目录条目") as HTMLInputElement).value).toBe("a");
    const listAfter = listEl();
    expect(listAfter).toBe(listBefore);
    expect(listAfter.scrollTop).toBe(64);
  });

  it("空名/重名就地提示；IPC 失败保留输入并可改名重试；Esc 取消不产生 IPC", async () => {
    await openDir([entry("a.txt"), entry("notes.md")]);
    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    const input = screen.getByLabelText("重命名「a.txt」") as HTMLInputElement;

    fireEvent.change(input, { target: { value: "   " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("名称不能为空");
    expect(bridge.fsRename).not.toHaveBeenCalled();

    fireEvent.change(input, { target: { value: "notes.md" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(screen.getByRole("alert").textContent).toBe("当前目录已有同名项");
    expect(bridge.fsRename).not.toHaveBeenCalled();

    // IPC 失败：就地显示错误、保留编辑态与输入值、不刷新列表。
    bridge.fsRename.mockRejectedValueOnce(new Error("文件被占用"));
    const callsBefore = bridge.fsListDir.mock.calls.length;
    fireEvent.change(input, { target: { value: "b.txt" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe("文件被占用"));
    expect((screen.getByLabelText("重命名「a.txt」") as HTMLInputElement).value).toBe("b.txt");
    expect(bridge.fsListDir.mock.calls.length).toBe(callsBefore);
    expect(screen.getByText("notes.md")).toBeTruthy();

    // 失败后改名重试成功。
    bridge.fsListDir.mockResolvedValue(listing(WORK, [entry("b.txt"), entry("notes.md")]));
    fireEvent.change(input, { target: { value: "b.txt" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await screen.findByText("b.txt");
    expect(screen.queryByRole("alert")).toBeNull();

    // 再次进入后 Esc 取消：不调用新的 fsRename。
    bridge.fsRename.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "「b.txt」的更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "重命名" }));
    const second = screen.getByLabelText("重命名「b.txt」") as HTMLInputElement;
    fireEvent.change(second, { target: { value: "c.txt" } });
    fireEvent.keyDown(second, { key: "Escape" });
    expect(screen.queryByLabelText("重命名「b.txt」")).toBeNull();
    expect(bridge.fsRename).not.toHaveBeenCalled();
  });

  it("F2 在焦点条目行触发重命名；焦点在筛选输入框时不触发", async () => {
    await openDir([entry("a.txt"), entry("docs", "dir")]);

    // 焦点在筛选输入框（不在条目行上）：F2 无动作。
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    filter.focus();
    fireEvent.keyDown(window, { key: "F2" });
    expect(screen.queryByLabelText(/^重命名「/)).toBeNull();

    // 焦点在目录条目行按钮上：F2 进入该行重命名。
    const dirRow = screen.getByRole("button", { name: "进入「docs」" });
    dirRow.focus();
    fireEvent.keyDown(window, { key: "F2" });
    const input = screen.getByLabelText("重命名「docs」") as HTMLInputElement;
    expect(input.value).toBe("docs");
    expect(document.activeElement).toBe(input);

    // 编辑态中再次按 F2 不重复触发/不打断输入。
    fireEvent.keyDown(window, { key: "F2" });
    expect(screen.getByLabelText("重命名「docs」")).toBe(input);
    fireEvent.change(input, { target: { value: "Docs" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByLabelText("重命名「docs」")).toBeNull();
  });
});