//! 跨模块「在文件工作区打开 / 定位」的唯一入口：只做导航，不改目录内容。

import { beforeEach, describe, expect, it, vi } from "vitest";

const filesStore = vi.hoisted(() => ({
  openPathInActive: vi.fn(),
  setSelection: vi.fn(),
  activePaneId: "pane-1",
  hydrated: true,
}));

const uiStore = vi.hoisted(() => ({
  setTab: vi.fn(),
  tab: "files",
  showToast: vi.fn(),
}));

const listeners = vi.hoisted(() => ({
  files: new Set<(state: { hydrated: boolean }) => void>(),
  ui: new Set<(state: { tab: string }) => void>(),
}));

vi.mock("../../store/useFilesWorkspaceStore", () => ({
  useFilesWorkspaceStore: {
    getState: () => filesStore,
    subscribe: (fn: (state: { hydrated: boolean }) => void) => {
      listeners.files.add(fn);
      return () => { listeners.files.delete(fn); };
    },
  },
}));
vi.mock("../../store/useUiStore", () => ({
  useUiStore: {
    getState: () => uiStore,
    subscribe: (fn: (state: { tab: string }) => void) => {
      listeners.ui.add(fn);
      return () => { listeners.ui.delete(fn); };
    },
  },
}));

import { openDirInFilesWorkspace, revealFileInFilesWorkspace } from "./reveal";

beforeEach(() => {
  listeners.files.clear();
  listeners.ui.clear();
  filesStore.hydrated = true;
  filesStore.activePaneId = "pane-1";
  uiStore.tab = "files";
  filesStore.openPathInActive.mockReset();
  filesStore.openPathInActive.mockReturnValue(true);
  filesStore.setSelection.mockReset();
  uiStore.setTab.mockReset();
  uiStore.setTab.mockImplementation((tab, options) => {
    uiStore.tab = tab;
    options?.after?.();
    return "switched";
  });
});

describe("reveal 导航入口", () => {
  it("打开目录：新标签 + 切到文件页", () => {
    uiStore.tab = "workspace";
    const result = openDirInFilesWorkspace("D:\\Work\\Docs");
    expect(result.ok).toBe(true);
    expect(filesStore.openPathInActive).toHaveBeenCalledWith("D:\\Work\\Docs", "newTab");
    expect(uiStore.setTab).toHaveBeenCalledWith("files", expect.objectContaining({ after: expect.any(Function) }));
    expect(filesStore.setSelection).not.toHaveBeenCalled();
  });

  it("定位文件：打开父目录并选中该文件", () => {
    const result = revealFileInFilesWorkspace("D:\\Work\\Docs\\a.txt");
    expect(result.ok).toBe(true);
    expect(filesStore.openPathInActive).toHaveBeenCalledWith("D:\\Work\\Docs", "newTab");
    expect(filesStore.setSelection).toHaveBeenCalledWith("pane-1", ["D:\\Work\\Docs\\a.txt"]);
  });

  it("目录打不开时不切页（不假装已打开）", () => {
    filesStore.openPathInActive.mockReturnValue(false);
    const result = openDirInFilesWorkspace("D:\\Missing");
    expect(result).toEqual({ ok: false, reason: "open-failed" });
    expect(uiStore.setTab).not.toHaveBeenCalled();
  });

  it.each([
    ["pending", "tab-pending"],
    ["blocked", "tab-blocked"],
  ])("切页 %s 时，不在后台改变已恢复的标签或选中项", (status, reason) => {
    uiStore.tab = "workspace";
    uiStore.setTab.mockReturnValueOnce(status);
    expect(revealFileInFilesWorkspace("D:\\Work\\a.txt")).toEqual({ ok: false, reason });
    expect(filesStore.openPathInActive).not.toHaveBeenCalled();
    expect(filesStore.setSelection).not.toHaveBeenCalled();
  });

  it("确认离开有草稿的页面后，才打开父目录并选中文件", () => {
    uiStore.tab = "workspace";
    uiStore.setTab.mockReturnValueOnce("pending");
    const file = "D:\\Work\\a.txt";
    expect(revealFileInFilesWorkspace(file).reason).toBe("tab-pending");
    expect(filesStore.openPathInActive).not.toHaveBeenCalled();
    const [, nav] = uiStore.setTab.mock.lastCall!;
    uiStore.tab = "files";
    nav.after();
    expect(filesStore.openPathInActive).toHaveBeenCalledExactlyOnceWith("D:\\Work", "newTab");
    expect(filesStore.setSelection).toHaveBeenCalledExactlyOnceWith("pane-1", [file]);
  });

  it("不切页模式（其他模块/Agent 调用）", () => {
    const result = openDirInFilesWorkspace("D:\\Work", false);
    expect(result.ok).toBe(true);
    expect(uiStore.setTab).not.toHaveBeenCalled();
  });

  it("首次切到文件页后在恢复出的活动窗格定位，而不是写入初始现场", async () => {
    filesStore.hydrated = false;
    uiStore.setTab.mockImplementation((_tab, options: { after: () => void }) => {
      options.after();
      return "switched";
    });
    const result = revealFileInFilesWorkspace("D:\\Work\\Docs\\a.txt");
    expect(result).toEqual({ ok: true });
    expect(filesStore.openPathInActive).not.toHaveBeenCalled();
    filesStore.activePaneId = "project-pane";
    filesStore.hydrated = true;
    for (const notify of listeners.files) notify(filesStore);
    await Promise.resolve();
    expect(filesStore.openPathInActive).toHaveBeenCalledOnce();
    expect(filesStore.setSelection).toHaveBeenCalledWith("project-pane", ["D:\\Work\\Docs\\a.txt"]);
    expect(listeners.ui.size + listeners.files.size).toBe(0);
  });

  it("首次进入时的草稿拦截和离开页面都不会留下待打开目录", async () => {
    filesStore.hydrated = false;
    uiStore.setTab.mockReturnValueOnce("pending");
    expect(openDirInFilesWorkspace("D:\\Work").reason).toBe("tab-pending");
    expect(listeners.files.size).toBe(0);
    const [, nav] = uiStore.setTab.mock.lastCall!;
    nav.after(); // 已确认离开原页面，文件页仍在加载。
    expect(listeners.files.size).toBe(1);
    uiStore.tab = "workspace";
    for (const notify of listeners.ui) notify(uiStore);
    filesStore.hydrated = true;
    for (const notify of listeners.files) notify(filesStore);
    await Promise.resolve();
    expect(filesStore.openPathInActive).not.toHaveBeenCalled();
    expect(listeners.ui.size + listeners.files.size).toBe(0);
  });
});
