/**
 * @vitest-environment jsdom
 *
 * 完整页行内新建文件夹 / 重命名（与胶囊共用 useEntryNameEdit + EntryNameInput +
 * useBrowseWriteOps + entryName 校验内核）：
 * - F2 事件 / 菜单入口进入行内输入，不弹对话框；Enter 确认、Esc 取消；
 * - 空名 / 重名 / 非法名 / IPC 失败都在行内提示（role=alert），不产生 IPC、不刷新、保留输入；
 * - 成功后刷新目录 + 完整页既有成功提示（toast）；重命名成功后 remapTabPaths / clearSelection；
 * - 切换目录后丢弃未提交编辑，不写到新目录。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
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
  useLocale: () => ({
    t: (key: string, params?: Record<string, string | number>) =>
      params && params.name !== undefined ? `${key}:${params.name}` : key,
    locale: "zh-CN",
  }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import { __resetDirCacheForTests, invalidateDirs } from "../../lib/filesWorkspace/dirCache";
import {
  bindSettingsStore,
  __flushFilesWorkspaceWrites,
} from "../../lib/filesWorkspace/persist";

const memSettings: {
  settings: Record<string, unknown>;
  update: (patch: Record<string, unknown>) => Promise<void>;
} = {
  settings: {},
  async update(patch) {
    Object.assign(memSettings.settings, patch);
  },
};
bindSettingsStore(() => memSettings);

const DIR = "D:\\inline-lab";
const NOTE_PATH = `${DIR}\\notes.md`;

function listing(entries: { name: string; kind: "dir" | "file"; ext?: string }[]) {
  return {
    path: DIR,
    truncated: false,
    hasMore: false,
    nextOffset: 0,
    entries: entries.map((entry) => ({
      name: entry.name,
      kind: entry.kind,
      ext: entry.ext ?? (entry.kind === "file" ? entry.name.split(".").pop() ?? "" : ""),
      size: entry.kind === "dir" ? null : 10,
      modifiedMs: 1,
      hidden: false,
      category: entry.kind === "dir" ? "folder" : "document",
    })),
  };
}

function renderPane() {
  return render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
    />,
  );
}

function dispatchRename(path: string) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent(FW_EVENT.rename, { detail: { paneId: "pane-1", path } }),
    );
  });
}

function dispatchNewFolder() {
  act(() => {
    window.dispatchEvent(new CustomEvent(FW_EVENT.newFolder, { detail: "pane-1" }));
  });
}

beforeEach(() => {
  memSettings.settings = {};
  __resetDirCacheForTests?.();
  invalidateDirs([DIR, "D:\\other-dir"]);
  bridgeMocks.fsListDir.mockResolvedValue(
    listing([
      { name: "old", kind: "dir" },
      { name: "notes.md", kind: "file", ext: "md" },
    ]),
  );
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridgeMocks.fsCreateDir.mockResolvedValue(undefined);
  bridgeMocks.fsRename.mockResolvedValue(undefined);
  useUiStore.setState({ toasts: [], toast: null });
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }],
      activePaneId: "pane-1",
    },
    "global",
  );
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("完整页行内重命名（共享内核）", () => {
  it("F2 事件进入行内输入（不弹对话框、选中主文件名）；Enter 成功写盘并刷新，Esc 取消无 IPC", async () => {
    renderPane();
    await screen.findByText("notes.md");

    dispatchRename(NOTE_PATH);
    const input = (await screen.findByDisplayValue("notes.md")) as HTMLInputElement;
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe("notes.md".lastIndexOf("."));

    // Esc 取消：不产生 IPC、不刷新。
    const callsBefore = bridgeMocks.fsListDir.mock.calls.length;
    fireEvent.change(input, { target: { value: "draft.md" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByDisplayValue("draft.md")).toBeNull();
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(callsBefore);

    // 再次进入重命名并 Enter 提交。
    dispatchRename(NOTE_PATH);
    const input2 = (await screen.findByDisplayValue("notes.md")) as HTMLInputElement;
    fireEvent.change(input2, { target: { value: "renamed.md" } });
    const remap = vi.spyOn(useFilesWorkspaceStore.getState(), "remapTabPaths").mockReturnValue(1);
    const clear = vi.spyOn(useFilesWorkspaceStore.getState(), "clearSelection");
    bridgeMocks.fsListDir.mockResolvedValue(
      listing([
        { name: "old", kind: "dir" },
        { name: "renamed.md", kind: "file", ext: "md" },
      ]),
    );
    await act(async () => {
      fireEvent.keyDown(input2, { key: "Enter" });
    });
    await waitFor(() => expect(bridgeMocks.fsRename).toHaveBeenCalledWith(NOTE_PATH, "renamed.md"));
    await screen.findByText("renamed.md");
    expect(screen.queryByDisplayValue("renamed.md")).toBeNull();
    expect(remap).toHaveBeenCalledWith(NOTE_PATH, `${DIR}\\renamed.md`);
    expect(clear).toHaveBeenCalledWith("pane-1");
    expect(bridgeMocks.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(callsBefore + 1);
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "fw.report.renamed:renamed.md")).toBe(true),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("空名 / 重名 / 非法名在行内提示且不产生 IPC；IPC 失败保留输入可改名重试", async () => {
    renderPane();
    await screen.findByText("notes.md");
    dispatchRename(NOTE_PATH);
    const input = (await screen.findByDisplayValue("notes.md")) as HTMLInputElement;

    // 空名。
    fireEvent.change(input, { target: { value: "   " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameEmpty");
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();

    // 重名（同目录已有 old 目录；大小写不敏感）。
    fireEvent.change(input, { target: { value: "OLD" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameDuplicate");
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();

    // 非法字符。
    fireEvent.change(input, { target: { value: "a/b.md" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameInvalid");
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();

    // IPC 失败：就地显示原因、保留编辑态与输入、不刷新、不 remap。
    bridgeMocks.fsRename.mockRejectedValueOnce(new Error("拒绝访问"));
    const remap = vi.spyOn(useFilesWorkspaceStore.getState(), "remapTabPaths").mockReturnValue(0);
    const callsBefore = bridgeMocks.fsListDir.mock.calls.length;
    fireEvent.change(input, { target: { value: "b.md" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("拒绝访问");
    expect((screen.getByDisplayValue("b.md") as HTMLInputElement).disabled).toBe(false);
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(callsBefore);
    expect(remap).not.toHaveBeenCalled();

    // 改名重试成功。
    bridgeMocks.fsListDir.mockResolvedValue(
      listing([
        { name: "old", kind: "dir" },
        { name: "b.md", kind: "file", ext: "md" },
      ]),
    );
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(bridgeMocks.fsRename).toHaveBeenLastCalledWith(NOTE_PATH, "b.md"));
    await screen.findByText("b.md");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("重命名期间切换目录（标签离开原目录）自动丢弃编辑，不写到新目录", async () => {
    renderPane();
    await screen.findByText("notes.md");
    dispatchRename(NOTE_PATH);
    const input = (await screen.findByDisplayValue("notes.md")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "leak.md" } });

    const OTHER = "D:\\other-dir";
    bridgeMocks.fsListDir.mockResolvedValue({ ...listing([]), path: OTHER });
    act(() => useFilesWorkspaceStore.getState().openInPane("pane-1", OTHER, "replace"));
    await waitFor(() => expect(screen.queryByDisplayValue("leak.md")).toBeNull());
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect(bridgeMocks.fsRename).not.toHaveBeenCalled();
  });
});

describe("完整页行内新建文件夹（共享内核）", () => {
  it("快捷键事件进入行内新建（不弹对话框，默认全选）；空名/重名/非法名提示；Enter 成功后刷新并提示", async () => {
    renderPane();
    await screen.findByText("notes.md");

    dispatchNewFolder();
    const input = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(input);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    expect(document.querySelectorAll(".fw-newfolder-row")).toHaveLength(1);

    // 空名。
    fireEvent.change(input, { target: { value: "  " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameEmpty");
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();

    // 重名。
    fireEvent.change(input, { target: { value: "OLD" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameDuplicate");
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();

    // 非法名。
    fireEvent.change(input, { target: { value: "a\\b" } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("capsule.files.nameInvalid");
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();

    // 成功写入并刷新。
    bridgeMocks.fsListDir.mockResolvedValue(
      listing([
        { name: "old", kind: "dir" },
        { name: "notes.md", kind: "file", ext: "md" },
        { name: "新目录", kind: "dir" },
      ]),
    );
    fireEvent.change(input, { target: { value: "  新目录  " } });
    await act(async () => {
      fireEvent.keyDown(input, { key: "Enter" });
    });
    await waitFor(() => expect(bridgeMocks.fsCreateDir).toHaveBeenCalledWith(DIR, "新目录"));
    await screen.findByText("新目录");
    expect(screen.queryByDisplayValue("新目录")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() =>
      expect(useUiStore.getState().toasts.some((toast) => toast.message === "fw.report.created:新目录")).toBe(true),
    );
  });

  it("Esc 取消不写盘；IPC 失败就地显示错误、保留输入、不刷新、不提示成功", async () => {
    renderPane();
    await screen.findByText("notes.md");

    dispatchNewFolder();
    const input = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "tmp" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByDisplayValue("tmp")).toBeNull();
    expect(bridgeMocks.fsCreateDir).not.toHaveBeenCalled();

    bridgeMocks.fsCreateDir.mockRejectedValueOnce(new Error("权限不足"));
    dispatchNewFolder();
    const input2 = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    const callsBefore = bridgeMocks.fsListDir.mock.calls.length;
    fireEvent.change(input2, { target: { value: "失败目录" } });
    await act(async () => {
      fireEvent.keyDown(input2, { key: "Enter" });
    });
    expect((await screen.findByRole("alert")).textContent).toBe("权限不足");
    expect((screen.getByDisplayValue("失败目录") as HTMLInputElement).value).toBe("失败目录");
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(callsBefore);
    expect(
      useUiStore.getState().toasts.some((toast) => toast.message.startsWith("fw.report.created")),
    ).toBe(false);
  });
});