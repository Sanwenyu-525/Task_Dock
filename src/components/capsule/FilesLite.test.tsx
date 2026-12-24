/**
 * @vitest-environment jsdom
 */
//! 文件工作区面板（胶囊内，只读缩小版资源管理器）：
//! 首页目录 chips / 最近 / 位置与驱动器入口；目录浏览/分页/错误态/切换目录竞态；
//! 只做只读命令，不写文件工作区 store/设置。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  FsDirListing,
  FsEntry,
  FsKnownFolder,
  FsKnownFolderKind,
  FsPlace,
} from "../../lib/contracts/models";

const copyText = vi.fn(async (_text: string) => true);
const fsListDir = vi.fn();
const fsPlaces = vi.fn();
const fsOpen = vi.fn();
const fsReveal = vi.fn();
const fsKnownFoldersList = vi.fn();
const fsOpenTerminal = vi.fn();
const fsShowProperties = vi.fn();
const fsDeletePaths = vi.fn();
const fsDeleteJobStart = vi.fn();
const pickFolder = vi.fn();

vi.mock("../../lib/clipboard", () => ({ copyText: (text: string) => copyText(text) }));
vi.mock("../../lib/workbenchNav", () => ({
  openWorkbench: vi.fn(async () => ({ ok: true, status: "succeeded" })),
  openWorkbenchHome: vi.fn(async () => ({ ok: true, status: "succeeded" })),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({
  pickFolder: (...a: unknown[]) => pickFolder(...a),
}));
vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    fsListDir: (...a: unknown[]) => fsListDir(...a),
    fsPlaces: (...a: unknown[]) => fsPlaces(...a),
    fsOpen: (...a: unknown[]) => fsOpen(...a),
    fsReveal: (...a: unknown[]) => fsReveal(...a),
    fsKnownFoldersList: (...a: unknown[]) => fsKnownFoldersList(...a),
    fsOpenTerminal: (...a: unknown[]) => fsOpenTerminal(...a),
    fsShowProperties: (...a: unknown[]) => fsShowProperties(...a),
    fsDeletePaths: (...a: unknown[]) => fsDeletePaths(...a),
    fsDeleteJobStart: (...a: unknown[]) => fsDeleteJobStart(...a),
  };
});

import FilesLite from "./FilesLite";
import { openWorkbench } from "../../lib/workbenchNav";
import {
  __resetDirCacheForTests,
  resetDirEventBridgeForTests,
} from "../../lib/filesWorkspace/dirCache";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import {
  bindSettingsStore,
  FILE_WORKSPACE_SETTING_KEY,
  GLOBAL_STATE_KEY,
  readFilesWorkspacePersisted,
} from "../../lib/filesWorkspace/persist";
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

function known(
  kind: FsKnownFolderKind,
  name: string,
  path: string | null,
  over: Partial<FsKnownFolder> = {},
): FsKnownFolder {
  return {
    id: kind,
    kind,
    displayName: name,
    path,
    exists: path !== null,
    available: path !== null,
    source: "windows_known_folder",
    ...over,
  };
}

function place(name: string, path: string, over: Partial<FsPlace> = {}): FsPlace {
  return { name, path, driveKind: "fixed", entryKind: "volume", available: true, ...over };
}

beforeEach(() => {
  cleanup();
  __resetDirCacheForTests();
  resetDirEventBridgeForTests();
  localStorage.clear();
  copyText.mockReset().mockResolvedValue(true);
  fsListDir.mockReset();
  fsPlaces.mockReset();
  fsOpen.mockReset();
  fsReveal.mockReset();
  fsKnownFoldersList.mockReset().mockResolvedValue([]);
  fsOpenTerminal.mockReset().mockResolvedValue(undefined);
  fsShowProperties.mockReset().mockResolvedValue(undefined);
  vi.mocked(openWorkbench).mockClear();
  fsPlaces.mockResolvedValue([]);
  fsListDir.mockResolvedValue(listing("D:\\", []));
  fsOpen.mockResolvedValue(undefined);
  fsReveal.mockResolvedValue(undefined);
  useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [], dirSections: [] });
  fsKnownFoldersList.mockResolvedValue([]);
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ toasts: [] });
});

describe("FilesLite 首页", () => {
  it("首页目录以顶部 chip 呈现且不在最近目录里重复出现，并提供位置与驱动器入口", () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: PINNED, recentDirs: RECENT });
    render(<FilesLite />);
    expect(screen.getAllByText("TaskDock")).toHaveLength(1);
    expect(screen.getByText("Downloads")).toBeTruthy();
    expect(screen.getByText("目录 1 · 最近 1")).toBeTruthy();
    // 不再有「收藏」分组标题；首页目录（TaskDock）在快速访问 chip 行内可点击进入。
    expect(screen.queryByText("收藏")).toBeNull();
    const quick = screen.getByRole("group", { name: "快速访问" });
    expect(within(quick).getByRole("button", { name: "进入「TaskDock」" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "打开位置与驱动器" })).toBeTruthy();
  });

  it("点目录进入浏览，行尾按钮复制目录名而不是整条路径（失败不假装成功）", async () => {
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
    await screen.findByRole("button", { name: "复制「Downloads」的目录名" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制「Downloads」的目录名" }));
    });
    await waitFor(() => expect(copyText).toHaveBeenCalledWith("Downloads"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制目录名"));

    copyText.mockResolvedValueOnce(false);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制「Downloads」的目录名" }));
    });
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("复制失败，请重试"));
  });

  it("没有任何目录时保留空态 + 完整页出口（不是一直转圈）", async () => {
    render(<FilesLite />);
    expect(screen.getByText("还没有目录，点「新增目录」添加一个或打开文件夹")).toBeTruthy();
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
    expect(screen.queryByText("还没有目录，点「新增目录」添加一个或打开文件夹")).toBeNull();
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
      listing(WORK, [entry("three.txt")], {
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

describe("FilesLite 首页精修与新增能力", () => {
  it("快速访问：只展示可用系统目录；点击直接进入对应目录", async () => {
    fsKnownFoldersList.mockResolvedValueOnce([
      known("desktop", "Desktop", "C:\\Users\\ASUS\\Desktop"),
      known("downloads", "Downloads", "C:\\Users\\ASUS\\Downloads"),
      known("documents", "Documents", "C:\\Users\\ASUS\\Documents", { available: false }),
      known("pictures", "Pictures", "C:\\Users\\ASUS\\Pictures"),
      known("music", "Music", "C:\\Users\\ASUS\\Music"),
    ]);
    fsListDir.mockResolvedValueOnce(listing("C:\\Users\\ASUS\\Downloads", [entry("a.txt")]));
    render(<FilesLite />);

    expect(await screen.findByRole("button", { name: "快速打开「桌面」" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "快速打开「下载」" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "快速打开「图片」" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "快速打开「文档」" })).toBeNull();
    expect(screen.queryByRole("button", { name: "快速打开「音乐」" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "快速打开「下载」" }));
    await waitFor(() =>
      expect(fsListDir).toHaveBeenCalledWith("C:\\Users\\ASUS\\Downloads", false, 0),
    );
    await screen.findByText("a.txt");
  });

  it("系统目录读取失败只隐藏系统项，不隐藏首页目录 chips", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsKnownFoldersList.mockRejectedValueOnce(new Error("api down"));
    render(<FilesLite />);
    await waitFor(() => expect(fsKnownFoldersList).toHaveBeenCalledTimes(1));
    const quick = await screen.findByRole("group", { name: "快速访问" });
    expect(within(quick).getByRole("button", { name: "进入「TaskDock」" })).toBeTruthy();
    expect(within(quick).queryByRole("button", { name: /快速打开/ })).toBeNull();
  });

  it("顶部快捷访问 chips 行：纵向滚轮横向滚动，滚到头不拦外层", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsKnownFoldersList.mockResolvedValueOnce([]);
    render(<FilesLite />);
    const quick = await screen.findByRole("group", { name: "快速访问" });
    Object.defineProperty(quick, "scrollWidth", { configurable: true, value: 600 });
    Object.defineProperty(quick, "clientWidth", { configurable: true, value: 300 });
    quick.scrollLeft = 0;

    const consumed = fireEvent.wheel(quick, { deltaY: 60 });
    expect(consumed).toBe(false); // preventDefault：纵向滚轮不带着外层列表滚
    expect(quick.scrollLeft).toBe(60);

    // line 模式：deltaY=2 行 → 32px
    const lineMode = fireEvent.wheel(quick, { deltaY: 2, deltaMode: 1 });
    expect(lineMode).toBe(false);
    expect(quick.scrollLeft).toBe(60 + 2 * 16);

    // 滚到右端后继续向下滚：不再 preventDefault，外层滚动可以接管
    quick.scrollLeft = 300;
    const atEdge = fireEvent.wheel(quick, { deltaY: 60 });
    expect(atEdge).toBe(true);
    expect(quick.scrollLeft).toBe(300);
  });

  it("首页目录在顶部 chip 行，列表区只保留最近分组（不再有收藏标题）", () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: RECENT });
    render(<FilesLite />);
    expect(screen.queryByText("收藏")).toBeNull();
    expect(screen.getByText("最近")).toBeTruthy();
    // 最近卡片副文用目录自己的完整路径（不再是父目录）；TaskDock 已在首页目录，不会重复出现在最近里
    expect(screen.queryByText("C:\\Users\\ASUS")).toBeNull();
    expect(screen.getByText("C:\\Users\\ASUS\\Downloads")).toBeTruthy();
  });

  it("首页目录卡片（最近 / 分区）副文显示自身路径，不显示父目录", () => {
    const EXTRACTED = "D:\\one drive\\OneDrive\\桌面\\下载\\解压缩测试";
    useFilesWorkspaceStore.setState({
      pinnedDirs: [],
      recentDirs: [EXTRACTED],
      dirSections: [
        {
          id: "sec-work",
          name: "工作",
          collapsed: false,
          dirs: ["D:\\Work\\TaskDock"],
        },
      ],
    });
    const { container } = render(<FilesLite />);
    const cards = [...container.querySelectorAll(".cap-fs-item .cap-file-path")].map(
      (node) => node.textContent,
    );
    expect(cards).toContain(EXTRACTED);
    expect(cards).toContain("D:\\Work\\TaskDock");
    // 父目录绝不能再冒充副文
    expect(cards).not.toContain("D:\\one drive\\OneDrive\\桌面\\下载");
    expect(cards).not.toContain("D:\\Work");
  });
});

describe("FilesLite 位置视图精修", () => {
  it("区分常用位置与磁盘分区，可用卷展示容量副文与占用条", async () => {
    const GB = 1024 ** 3;
    fsPlaces.mockResolvedValueOnce([
      place("桌面", "C:\\Users\\ASUS\\Desktop", {
        entryKind: "folder",
        driveKind: "fixed",
        volumeId: undefined,
        available: true,
      }),
      place("本地磁盘 (C:)", "C:\\", {
        entryKind: "volume",
        totalBytes: 10 * GB,
        availableBytes: 1 * GB,
      }),
    ]);
    const { container } = render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "打开位置与驱动器" }));
    await screen.findByText("本地磁盘 (C:)");
    expect(screen.getByText("常用位置")).toBeTruthy();
    expect(screen.getByText("磁盘")).toBeTruthy();
    expect(screen.getByText("可用 1.0 GB / 共 10.0 GB")).toBeTruthy();
    const fill = container.querySelector(".cap-fs-cap-fill") as HTMLElement | null;
    expect(fill).toBeTruthy();
    expect(fill?.style.width).toBe("90%");
  });
});

describe("FilesLite 目录工具栏", () => {
  it("本地筛选按名称忽略大小写；无匹配显示清空筛选空态并恢复", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("Alpha.txt"), entry("beta.md"), entry("gamma.md")]),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("Alpha.txt");

    const filter = screen.getByLabelText("筛选当前目录条目");
    fireEvent.change(filter, { target: { value: "A.TXT" } });
    expect(screen.getByText("Alpha.txt")).toBeTruthy();
    expect(screen.queryByText("beta.md")).toBeNull();
    expect(screen.getByText("匹配 1 项")).toBeTruthy();

    fireEvent.change(filter, { target: { value: "zzz" } });
    expect(screen.getByText("没有匹配的条目")).toBeTruthy();
    expect(screen.queryByText("此文件夹为空")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect((filter as HTMLInputElement).value).toBe("");
    expect(screen.getByText("beta.md")).toBeTruthy();
  });

  it("筛选且还有下一页时页脚标明匹配/已载入，不冒充全目录结果", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("a.txt"), entry("b.txt")], { nextOffset: 2, hasMore: true }),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.txt");
    fireEvent.change(screen.getByLabelText("筛选当前目录条目"), {
      target: { value: "a" },
    });
    expect(screen.getByText("匹配 1 / 已载入 2")).toBeTruthy();
  });

  it("排序按钮在名称/时间/大小间循环切换，目录始终优先", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [
        entry("a-old.txt", "file", { size: 10, modifiedMs: 3000 }),
        entry("sub", "dir", { size: null, modifiedMs: 500 }),
        entry("b-new.txt", "file", { size: 999, modifiedMs: 1000 }),
        entry("c-mid.txt", "file", { size: 50, modifiedMs: 2000 }),
      ]),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a-old.txt");
    const fileNames = () =>
      screen
        .getAllByText(/^(a-old|b-new|c-mid|sub)/)
        .map((el) => el.textContent)
        .filter((name) => ["a-old.txt", "b-new.txt", "c-mid.txt", "sub"].includes(name ?? ""));

    // 名称升序
    expect(fileNames()).toEqual(["sub", "a-old.txt", "b-new.txt", "c-mid.txt"]);

    // 时间降序：a-old(3000) → c-mid(2000) → b-new(1000)，目录仍在最前
    fireEvent.click(screen.getByRole("button", { name: "排序：名称，点击切换" }));
    expect(fileNames()).toEqual(["sub", "a-old.txt", "c-mid.txt", "b-new.txt"]);

    // 大小降序：b-new(999) → c-mid(50) → a-old(10)
    fireEvent.click(screen.getByRole("button", { name: "排序：时间，点击切换" }));
    expect(fileNames()).toEqual(["sub", "b-new.txt", "c-mid.txt", "a-old.txt"]);

    // 回到名称升序
    fireEvent.click(screen.getByRole("button", { name: "排序：大小，点击切换" }));
    expect(fileNames()).toEqual(["sub", "a-old.txt", "b-new.txt", "c-mid.txt"]);
    expect(screen.getByRole("button", { name: "排序：名称，点击切换" })).toBeTruthy();
  });

  it("隐藏文件开关带按下态与可访问名称，切换后以 showHidden=true 重新读取目录", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("visible.txt")]));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("visible.txt");

    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("visible.txt"), entry("secret.txt", "file", { hidden: true })]),
    );
    const toggle = screen.getByRole("button", { name: "显示隐藏文件" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(fsListDir).toHaveBeenLastCalledWith(WORK, true, 0));
    expect(await screen.findByText("secret.txt")).toBeTruthy();
    const pressed = screen.getByRole("button", { name: "不显示隐藏文件" });
    expect(pressed.getAttribute("aria-pressed")).toBe("true");

    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("visible.txt")]));
    fireEvent.click(pressed);
    await waitFor(() => expect(fsListDir).toHaveBeenLastCalledWith(WORK, false, 0));
  });

  it("进入子目录后清空筛选词", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("sub", "dir"), entry("a.txt")]),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.txt");
    fireEvent.change(screen.getByLabelText("筛选当前目录条目"), {
      target: { value: "sub" },
    });
    expect(screen.queryByText("a.txt")).toBeNull();

    fsListDir.mockResolvedValueOnce(listing(`${WORK}\\sub`, [entry("inner.txt")]));
    fireEvent.click(screen.getByRole("button", { name: "进入「sub」" }));
    await screen.findByText("inner.txt");
    const filter = screen.getByLabelText("筛选当前目录条目") as HTMLInputElement;
    expect(filter.value).toBe("");
  });
});

describe("FilesLite 上一级导航", () => {
  it("目录头部提供上一级：进入父目录后仍可返回原目录", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("sub", "dir")]));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("sub");

    const up = screen.getByRole("button", { name: "返回上一级目录" });
    expect(up).toHaveProperty("disabled", false);
    fsListDir.mockResolvedValueOnce(listing("D:\\Work", [entry("TaskDock", "dir")]));
    fireEvent.click(up);
    await waitFor(() => expect(fsListDir).toHaveBeenLastCalledWith("D:\\Work", false, 0));
    await screen.findByRole("button", { name: "进入「TaskDock」" });

    // 返回栈保留原子目录
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("sub", "dir")]));
    fireEvent.click(screen.getByRole("button", { name: "返回上一层" }));
    await waitFor(() => expect(fsListDir).toHaveBeenLastCalledWith(WORK, false, 0));
    await screen.findByText("sub");
  });

  it("盘符根目录没有父目录，上一级按钮禁用", async () => {
    fsPlaces.mockResolvedValueOnce([place("本地磁盘 (C:)", "C:\\")]);
    fsListDir.mockResolvedValueOnce(listing("C:\\", [entry("Users", "dir")]));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "打开位置与驱动器" }));
    await screen.findByText("本地磁盘 (C:)");
    fireEvent.click(screen.getByRole("button", { name: "进入位置「本地磁盘 (C:)」" }));
    await screen.findByText("Users");
    expect(screen.getByRole("button", { name: "返回上一级目录" })).toHaveProperty(
      "disabled",
      true,
    );
  });
});

describe("FilesLite 行下操作条", () => {
  it("目录条目「更多」展开复制路径/复制文件名/在终端中打开/属性，并可再次点击收起", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(
      listing(WORK, [entry("a.txt"), entry("sub", "dir")]),
    );
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.txt");

    const more = screen.getByRole("button", { name: "「a.txt」的更多操作" });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("group", { name: "「a.txt」的操作" })).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("group", { name: "「a.txt」的操作" })).toBeTruthy();

    // 同时只展开一条：点另一个条目的「更多」会切换过去
    fireEvent.click(screen.getByRole("button", { name: "「sub」的更多操作" }));
    expect(screen.queryByRole("group", { name: "「a.txt」的操作" })).toBeNull();
    expect(screen.getByRole("group", { name: "「sub」的操作" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    await act(async () => {
      fireEvent.click(
        within(screen.getByRole("group", { name: "「a.txt」的操作" })).getByRole("button", {
          name: "复制路径",
        }),
      );
    });
    await waitFor(() => expect(copyText).toHaveBeenLastCalledWith(`${WORK}\\a.txt`));
    expect(screen.queryByRole("group", { name: "「a.txt」的操作" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "复制文件名" }));
    });
    await waitFor(() => expect(copyText).toHaveBeenLastCalledWith("a.txt"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制文件名"));

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "在终端中打开" }));
    });
    await waitFor(() => expect(fsOpenTerminal).toHaveBeenCalledWith(`${WORK}\\a.txt`));

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "属性" }));
    });
    await waitFor(() => expect(fsShowProperties).toHaveBeenCalledWith(`${WORK}\\a.txt`));
  });

  it("终端/属性失败只给内联提示，不伪装成功", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsListDir.mockResolvedValueOnce(listing(WORK, [entry("a.txt")]));
    fsOpenTerminal.mockRejectedValueOnce(new Error("no terminal"));
    fsShowProperties.mockRejectedValueOnce(new Error("shell failed"));
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "进入「TaskDock」" }));
    await screen.findByText("a.txt");

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "在终端中打开" }));
    await screen.findByText("无法打开终端，请重试");

    fireEvent.click(screen.getByRole("button", { name: "「a.txt」的更多操作" }));
    fireEvent.click(screen.getByRole("button", { name: "属性" }));
    await screen.findByText("无法打开属性，请重试");
  });

  it("首页最近目录卡片同样可展开操作条（复制文件名/终端/属性）", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [WORK] });
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "「TaskDock」的更多操作" }));
    expect(screen.getByRole("group", { name: "「TaskDock」的操作" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "在终端中打开" }));
    await waitFor(() => expect(fsOpenTerminal).toHaveBeenCalledWith(WORK));
  });

  it("首页最近目录条目的名称复制叫「复制目录名」，复制的是目录名而不是路径", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [], recentDirs: [WORK] });
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "「TaskDock」的更多操作" }));
    const group = screen.getByRole("group", { name: "「TaskDock」的操作" });
    expect(within(group).queryByRole("button", { name: "复制文件名" })).toBeNull();

    await act(async () => {
      fireEvent.click(within(group).getByRole("button", { name: "复制目录名" }));
    });
    await waitFor(() => expect(copyText).toHaveBeenLastCalledWith("TaskDock"));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("已复制目录名"));
  });
});

describe("FilesLite 首页增删目录（设置快照，不碰磁盘）", () => {
  // 内存假设置库：绕过真实设置 IPC，直接核对写进 `file_workspace_layouts` 的内容。
  const fakeSettings: { current: Record<string, unknown> | null; writes: number } = {
    current: null,
    writes: 0,
  };

  const seedGlobal = (pinned: string[], recent: string[]) => {
    fakeSettings.current = {
      [FILE_WORKSPACE_SETTING_KEY]: {
        version: 1,
        templates: [],
        recentTemplates: [],
        states: {
          [GLOBAL_STATE_KEY]: {
            tree: { type: "pane", paneId: "p1" },
            panes: [],
            activePaneId: "p1",
            pinnedDirs: pinned,
            recentDirs: recent,
          },
        },
      },
    };
  };

  beforeEach(() => {
    fakeSettings.current = {};
    fakeSettings.writes = 0;
    bindSettingsStore(() => ({
      settings: fakeSettings.current,
      update: async (patch: Record<string, unknown>) => {
        fakeSettings.current = { ...fakeSettings.current, ...patch };
        // 对齐真实 writeBatch：写回后推一份新快照进设置 store，触发设置快照 memo 重算。
        useSettingsStore.setState({ settings: { ...fakeSettings.current } as never });
        fakeSettings.writes += 1;
      },
    }));
    // 非空标记走通「设置快照」分支；真值来自上面的假设置库。
    useSettingsStore.setState({ settings: { marker: true } as never });
  });

  it("选目录成功后写入首页目录并渲染新 chip，不触发任何删除类 IPC", async () => {
    pickFolder.mockResolvedValue({ status: "ok", path: WORK });
    render(<FilesLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新增目录" }));
    });

    await waitFor(() => {
      const persisted = readFilesWorkspacePersisted();
      expect(persisted?.states.global?.pinnedDirs).toEqual([WORK]);
    });
    expect(screen.getByRole("button", { name: "进入「TaskDock」" })).toBeTruthy();
    expect(fsDeletePaths).not.toHaveBeenCalled();
    expect(fsDeleteJobStart).not.toHaveBeenCalled();
  });

  it("取消选择：设置与列表都不变，给出内联提示", async () => {
    pickFolder.mockResolvedValue({ status: "cancelled" });
    render(<FilesLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新增目录" }));
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已取消新增目录"),
    );
    const persisted = readFilesWorkspacePersisted();
    expect(persisted?.states.global?.pinnedDirs ?? []).toEqual([]);
    expect(persisted?.states.global?.recentDirs ?? []).toEqual([]);
  });

  it("目录无效/无权限：不写入，给出内联提示", async () => {
    pickFolder.mockResolvedValue({ status: "invalid", reason: "denied", path: WORK });
    render(<FilesLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "新增目录" }));
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("目录不可用或无权限，未添加"),
    );
    const persisted = readFilesWorkspacePersisted();
    expect(persisted?.states.global?.pinnedDirs ?? []).toEqual([]);
    expect(fsDeletePaths).not.toHaveBeenCalled();
  });

  it("从首页移除目录：只摘除列表数据（chip 操作面板），不调用删除类命令", async () => {
    seedGlobal([WORK], []);
    render(<FilesLite />);

    fireEvent.click(screen.getByRole("button", { name: "目录操作「TaskDock」" }));
    const actions = screen.getByRole("group", { name: "目录「TaskDock」的操作" });
    await act(async () => {
      fireEvent.click(within(actions).getByRole("button", { name: "从首页移除" }));
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已从首页移除"),
    );
    const persisted = readFilesWorkspacePersisted();
    expect(persisted?.states.global?.pinnedDirs ?? []).toEqual([]);
    expect(fsDeletePaths).not.toHaveBeenCalled();
    expect(fsDeleteJobStart).not.toHaveBeenCalled();
  });

  it("移除仅最近行：从 recentDirs 摘除", async () => {
    seedGlobal([], [DOWNLOADS]);
    render(<FilesLite />);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "从最近移除「Downloads」" }));
    });

    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("已从最近移除"),
    );
    const persisted = readFilesWorkspacePersisted();
    expect(persisted?.states.global?.recentDirs ?? []).toEqual([]);
    expect(fsDeletePaths).not.toHaveBeenCalled();
  });

  it("0 条目录时添加目录入口仍可见", () => {
    render(<FilesLite />);
    expect(screen.getByRole("button", { name: "新增目录" })).toBeTruthy();
  });
});

describe("FilesLite 真实运行边界回归（旧数据 / 畸形数据 / 未 hydrate / 重复 key）", () => {
  const baseTree = { type: "pane" as const, paneId: "p1" };

  beforeEach(() => {
    bindSettingsStore(() => useSettingsStore.getState());
    useFilesWorkspaceStore.setState({
      hydrated: false,
      pinnedDirs: [],
      recentDirs: [],
      dirSections: [],
    });
    useSettingsStore.setState({ settings: null });
  });

  it("旧版设置快照（没有 dirSections）+ 未 hydrate：胶囊首页正常显示，且无 React 重复 key 报错", () => {
    useSettingsStore.setState({
      settings: {
        [FILE_WORKSPACE_SETTING_KEY]: {
          version: 1,
          templates: [],
          recentTemplates: [],
          states: {
            global: {
              tree: baseTree,
              panes: [],
              activePaneId: "p1",
              pinnedDirs: [WORK],
              recentDirs: [DOWNLOADS],
            },
          },
        },
      } as never,
    });
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<FilesLite />);
      expect(screen.getByText("目录 1 · 最近 1")).toBeTruthy();
      expect(
        within(screen.getByRole("group", { name: "快速访问" })).getByRole("button", {
          name: "进入「TaskDock」",
        }),
      ).toBeTruthy();
      expect(screen.getByText("Downloads")).toBeTruthy();
      // 头部与列表都真实挂载（重复 key 曾会让 React 在更新时复用/遗漏其中一个）。
      expect(document.querySelector(".cap-fs-motion-slot")).toBeTruthy();
      expect(document.querySelector(".cap-fs-list")).toBeTruthy();
      const keyWarnings = errSpy.mock.calls.filter((args) =>
        args.some((arg) => typeof arg === "string" && arg.includes("same key")),
      );
      expect(keyWarnings).toEqual([]);
    } finally {
      errSpy.mockRestore();
    }
  });

  it("设置快照里的 dirSections 畸形/分区成员非法/重复路径：归一化兜底，不抛错且首页可渲染", () => {
    useSettingsStore.setState({
      settings: {
        [FILE_WORKSPACE_SETTING_KEY]: {
          version: 1,
          templates: [],
          recentTemplates: [],
          states: {
            global: {
              tree: baseTree,
              panes: [],
              activePaneId: "p1",
              pinnedDirs: [WORK, WORK.toLowerCase(), DOWNLOADS],
              dirSections: [
                null,
                { id: "bad id", name: "非法ID", dirs: [WORK] },
                { id: "empty-name", name: "   ", dirs: [WORK] },
                { id: "s1", name: "工作", collapsed: false, dirs: [WORK, "D:\\Not\\Pinned"] },
                { id: "s2", name: "重复分区", collapsed: true, dirs: [WORK], dirsBad: true },
              ],
              recentDirs: [DOWNLOADS],
            },
          },
        },
      } as never,
    });
    expect(() => render(<FilesLite />)).not.toThrow();
    expect(screen.getByRole("button", { name: "折叠分区「工作」" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "展开分区「重复分区」" })).toBeTruthy();
    // 分区内目录仍在卡片里；重复路径只保留一份 canonical 成员。
    expect(screen.getByText("TaskDock")).toBeTruthy();
    expect(screen.getByText("目录 2 · 最近 0")).toBeTruthy();
  });

  it("store.hydrate 收到旧/畸形 dirSections（缺 dirs / 非数组）不抛错，snapshot 也不炸", () => {
    expect(() =>
      act(() => {
        useFilesWorkspaceStore.getState().hydrate(
          {
            tree: baseTree,
            panes: [],
            activePaneId: "p1",
            pinnedDirs: [WORK],
            recentDirs: [],
            dirSections: [
              { id: "s1", name: "空分区", collapsed: false },
              null,
              { id: "s2", name: "坏成员", collapsed: false, dirs: "not-an-array" },
              { id: "s3", name: "正常分区", collapsed: false, dirs: [WORK] },
            ] as never,
          } as never,
          "global",
        );
      }),
    ).not.toThrow();
    expect(useFilesWorkspaceStore.getState().dirSections).toEqual([
      { id: "s1", name: "空分区", collapsed: false, dirs: [] },
      { id: "s2", name: "坏成员", collapsed: false, dirs: [] },
      { id: "s3", name: "正常分区", collapsed: false, dirs: [WORK] },
    ]);
    expect(() => useFilesWorkspaceStore.getState().snapshot()).not.toThrow();
    expect(() =>
      act(() => {
        useFilesWorkspaceStore.setState({ dirSections: "garbage" as never });
      }),
    ).not.toThrow();
    // store 镜像被脏值污染时，snapshot/读取路径也不抛错，首页退化为未分区 chip 正常显示。
    expect(() => useFilesWorkspaceStore.getState().snapshot()).not.toThrow();
    render(<FilesLite />);
    expect(
      within(screen.getByRole("group", { name: "快速访问" })).getByRole("button", {
        name: "进入「TaskDock」",
      }),
    ).toBeTruthy();
    expect(screen.getByText("目录 1 · 最近 0")).toBeTruthy();
  });
});
