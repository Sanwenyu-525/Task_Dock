/**
 * @vitest-environment jsdom
 */
//! 文件工作区面板（胶囊内，只读缩小版资源管理器）：
//! 首页收藏/最近 + 位置与驱动器入口；目录浏览/分页/错误态/切换目录竞态；
//! 只做只读命令，不写文件工作区 store/设置。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FsDirListing, FsEntry, FsPlace } from "../../lib/contracts/models";

const copyText = vi.fn(async (_text: string) => true);
const fsListDir = vi.fn();
const fsPlaces = vi.fn();
const fsOpen = vi.fn();
const fsReveal = vi.fn();

vi.mock("../../lib/clipboard", () => ({ copyText: (text: string) => copyText(text) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fsListDir: (...a: unknown[]) => fsListDir(...a),
    fsPlaces: (...a: unknown[]) => fsPlaces(...a),
    fsOpen: (...a: unknown[]) => fsOpen(...a),
    fsReveal: (...a: unknown[]) => fsReveal(...a),
  };
});

import FilesLite from "./FilesLite";
import { openWorkbench } from "../../lib/workbenchNav";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { FILE_WORKSPACE_SETTING_KEY, GLOBAL_STATE_KEY } from "../../lib/filesWorkspace/persist";
import { useUiStore } from "../../store/useUiStore";

const PINNED = ["D:\\Work\\TaskDock"];
const RECENT = ["D:\\Work\\TaskDock", "C:\\Users\\ASUS\\Downloads"];
const DOWNLOADS = "C:\\Users\\ASUS\\Downloads";
const WORK = "D:\\Work\\TaskDock";

function entry(name: string, kind: "dir" | "file" = "file", over: Partial<FsEntry> = {}): FsEntry {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : (name.split(".").pop() ?? ""),
    size: kind === "dir" ? null : 2048,
    modifiedMs: new Date(2026, 11, 15, 10, 0).getTime(),
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
    ...over,
  };
}

function listing(path: string, entries: FsEntry[], over: Partial<FsDirListing> = {}): FsDirListing {
  return {
    path,
    entries,
    scanned: entries.length,
    nextOffset: entries.length,
    hasMore: false,
    ...over,
  };
}

function place(name: string, path: string, over: Partial<FsPlace> = {}): FsPlace {
  return { name, path, driveKind: "fixed", entryKind: "volume", available: true, ...over };
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  copyText.mockReset().mockResolvedValue(true);
  fsListDir.mockReset();
  fsPlaces.mockReset();
  fsOpen.mockReset();
  fsReveal.mockReset();
  vi.mocked(openWorkbench).mockClear();
  fsPlaces.mockResolvedValue([]);
  fsListDir.mockResolvedValue(listing("D:\\", []));
  fsOpen.mockResolvedValue(undefined);
  fsReveal.mockResolvedValue(undefined);
  useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [] });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
});

describe("FilesLite 首页", () => {
  it("收藏目录不会在最近目录里重复出现，并提供位置与驱动器入口", () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: PINNED, recentDirs: RECENT });
    render(<FilesLite />);
    expect(screen.getAllByText("TaskDock")).toHaveLength(1);
    expect(screen.getByText("Downloads")).toBeTruthy();
    expect(screen.getByText("收藏 1 · 最近 1")).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开位置与驱动器" })).toBeTruthy();
  });

  it("点目录进入浏览，行尾按钮仍复制路径并给出提示（失败不假装成功）", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [DOWNLOADS] });
    fsListDir.mockResolvedValueOnce(listing(DOWNLOADS, []));
    render(<FilesLite />);

    fireEvent.click(screen.getByRole("button", { name: "进入「Downloads」" }));
    await waitFor(() => expect(fsListDir).toHaveBeenCalledWith(DOWNLOADS, false, 0));
    expect(copyText).not.toHaveBeenCalled();
    await screen.findByText("此文件夹为空");
    // 目录页头部使用目录名 + 路径
    expect(screen.getByText("Downloads")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "返回上一层" }));
    });
    await screen.findByRole("button", { name: "复制「Downloads」的路径" });
    copyText.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制「Downloads」的路径" }));
    });
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(DOWNLOADS));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("复制失败，请重试"));
  });

  it("没有任何目录时保留空态 + 完整页出口（不是一直转圈）", async () => {
    render(<FilesLite />);
    expect(screen.getByText("还没有收藏或打开过目录")).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开位置与驱动器" })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开文件工作区" }));
    });
    expect(vi.mocked(openWorkbench)).toHaveBeenCalledWith({ tab: "files" });
  });

  it("store 为空时用设置快照里的最近目录渲染", () => {
    useSettingsStore.setState({
      settings: {
        [FILE_WORKSPACE_SETTING_KEY]: {
          version: 1,
          templates: [],
          recentTemplates: [],
          states: {
            [GLOBAL_STATE_KEY]: {
              tree: { kind: "pane", paneId: "p1" },
              panes: [],
              activePaneId: "p1",
              pinnedDirs: [],
              recentDirs: ["D:\\Develop\\task_dock", "C:\\Users\\ASUS\\Desktop"],
            },
          },
        },
      } as never,
    });
    render(<FilesLite />);
    expect(screen.getByText("task_dock")).toBeTruthy();
    expect(screen.getByText("Desktop")).toBeTruthy();
    expect(screen.queryByText("还没有收藏或打开过目录")).toBeNull();
  });
});

describe("FilesLite 位置与驱动器", () => {
  it("按需读取位置；不可用位置禁用并展示真实状态；点击进入目录", async () => {
    fsPlaces.mockResolvedValueOnce([
      place("本地磁盘 (C:)", "C:\\", { totalBytes: 1000, availableBytes: 500 }),
      place("离线盘 (Z:)", "Z:\\", { available: false, volumeStatus: "offline" }),
    ]);
    fsListDir.mockResolvedValueOnce(
      listing("C:\\", [entry("Users", "dir"), entry("readme.txt")]),
    );
    render(<FilesLite />);
    expect(fsPlaces).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "打开位置与驱动器" }));
    await screen.findByText("本地磁盘 (C:)");
    expect(fsPlaces).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/离线 · Z:\\/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "「离线盘 (Z:)」当前不可用" })).toHaveProperty(
      "disabled",
      true,
    );

    fireEvent.click(screen.getByRole("button", { name: "进入位置「本地磁盘 (C:)」" }));
    await waitFor(() => expect(fsListDir).toHaveBeenCalledWith("C:\\", false, 0));
    await screen.findByText("Users");
  });

  it("位置读取失败显示错误空态 + 重试，不伪装成没有位置", async () => {
    fsPlaces.mockRejectedValueOnce(new Error("ipc down"));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "打开位置与驱动器" }));
    expect((await screen.findAllByText("位置读取失败")).length).toBeGreaterThan(0);
    expect(screen.queryByText("没有可访问的位置")).toBeNull();

    fsPlaces.mockResolvedValueOnce([place("本地磁盘 (C:)", "C:\\")]);
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("本地磁盘 (C:)");
  });
});

describe("FilesLite 目录浏览", () => {
  it("目录优先排序；点文件调 fsOpen、点目录进入下一层；行尾调 fsReveal", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [
        entry("b.txt"),
        entry("sub", "dir"),
        entry("a.md"),
      ]),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("sub");
    const names = screen
      .getAllByText(/^(sub|a\.md|b\.txt)$/)
      .map((el) => el.textContent);
    expect(names).toEqual(["sub", "a.md", "b.txt"]);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "打开「a.md」" }));
    });
    await waitFor(() => expect(fsOpen).toHaveBeenCalledWith(`${WORK}\\a.md`));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "在资源管理器中打开「b.txt」" }));
    });
    await waitFor(() => expect(fsReveal).toHaveBeenCalledWith(`${WORK}\\b.txt`));

    fsListDir.mockResolvedValueOnce(listing(`${WORK}\\sub`, [entry("inner.txt")]));
    fireEvent.click(screen.getByRole("button", { name: "进入「sub」" }));
    await screen.findByText("inner.txt");
    expect(fsListDir).toHaveBeenLastCalledWith(`${WORK}\\sub`, false, 0);

    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("sub", "dir"), entry("a.md"), entry("b.txt")]),
    );
    fireEvent.click(screen.getByRole("button", { name: "返回上一层" }));
    await screen.findByText("a.md");
  });

  it("打开/显示失败只给内联提示，不伪装成功", async () => {
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("a.md")]));
    fsOpen.mockRejectedValueOnce(new Error("denied"));
    fsReveal.mockRejectedValueOnce(new Error("denied"));
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.md");

    fireEvent.click(screen.getByRole("button", { name: "打开「a.md」" }));
    await screen.findByText("打开失败，请重试");
    fireEvent.click(screen.getByRole("button", { name: "在资源管理器中打开「a.md」" }));
    await screen.findByText("无法打开资源管理器，请重试");
  });

  it("分页用后端 nextOffset 追加并去重；加载更多失败保留行且重试同一偏移", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("one.txt"), entry("two.txt")], {
        nextOffset: 20,
        hasMore: true,
      }),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("one.txt");
    const loadMore = screen.getByRole("button", { name: "加载更多" });

    fsListDir.mockRejectedValueOnce(new Error("timeout"));
    fireEvent.click(loadMore);
    await screen.findByText("加载更多失败");
    expect(screen.getByText("one.txt")).toBeTruthy();

    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("two.txt"), entry("three.txt")], {
        nextOffset: 30,
        hasMore: true,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("three.txt");
    expect(fsListDir).toHaveBeenLastCalledWith(WORK, false, 20);
    expect(screen.getAllByText("two.txt")).toHaveLength(1);
  });

  it("切换目录时旧请求迟到不覆盖新目录", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [DOWNLOADS] });
    render(<FilesLite />);
    let resolveOld!: (value: FsDirListing) => void;
    fsListDir.mockImplementationOnce(
      () => new Promise<FsDirListing>((resolve) => { resolveOld = resolve; }),
    );
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    // 立即返回首页再进入另一个目录
    fireEvent.click(screen.getByRole("button", { name: "返回上一层" }));
    fsListDir.mockResolvedValueOnce(listing(DOWNLOADS, [entry("new.txt")]));
    fireEvent.click(screen.getByRole("button", { name: "进入「Downloads」" }));
    await screen.findByText("new.txt");
    await act(async () => {
      resolveOld(listing(WORK, [entry("stale.txt")]));
    });
    expect(screen.queryByText("stale.txt")).toBeNull();
    expect(screen.getByText("new.txt")).toBeTruthy();
  });

  it("目录读取失败显示错误空态；同路径刷新失败保留旧行并提示", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockRejectedValueOnce(new Error("denied"));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("目录读取失败，可能无权限或路径不可用");
    expect(screen.queryByText("此文件夹为空")).toBeNull();

    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("keep.txt")]));
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("keep.txt");

    fsListDir.mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(screen.getByRole("button", { name: "刷新当前视图" }));
    await screen.findByText("读取失败，显示的是上次结果");
    expect(screen.getByText("keep.txt")).toBeTruthy();
  });

  it("底栏复制当前目录路径并保留完整页显式入口", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("sub", "dir"), entry("a.txt")]));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.txt");
    expect(screen.getByText("1 个文件夹 · 1 个文件")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制路径" }));
    });
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(WORK));

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "在完整页打开" }));
    });
    expect(vi.mocked(openWorkbench)).toHaveBeenCalledWith({ tab: "files" });
  });

  it("不修改文件工作区 store 的收藏/最近列表", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [DOWNLOADS] });
    fsListDir.mockResolvedValue(listing(WORK, [entry("sub", "dir")]));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("sub");
    fireEvent.click(screen.getByRole("button", { name: "返回上一层" }));
    await screen.findByText("Downloads");
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toEqual([WORK]);
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual([DOWNLOADS]);
  });
});
