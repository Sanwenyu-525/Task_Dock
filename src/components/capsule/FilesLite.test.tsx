/**
 * @vitest-environment jsdom
 */
//! 文件工作区面板（胶囊内，只读缩小版资源管理器）：
//! 首页收藏/最近 + 位置与驱动器入口；目录浏览/分页/错误态/切换目录竞态；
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
    fsKnownFoldersList: (...a: unknown[]) => fsKnownFoldersList(...a),
    fsOpenTerminal: (...a: unknown[]) => fsOpenTerminal(...a),
    fsShowProperties: (...a: unknown[]) => fsShowProperties(...a),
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

  it("快速访问读取失败时整条隐藏，不影响收藏/最近列表", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    fsKnownFoldersList.mockRejectedValueOnce(new Error("api down"));
    render(<FilesLite />);
    expect(screen.getByRole("button", { name: "进入「TaskDock」" })).toBeTruthy();
    await waitFor(() => expect(fsKnownFoldersList).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("group", { name: "快速访问" })).toBeNull();
  });

  it("收藏与最近同时存在时分组展示，副文用父目录避免重复目录名", () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: RECENT });
    render(<FilesLite />);
    expect(screen.getByText("收藏")).toBeTruthy();
    expect(screen.getByText("最近")).toBeTruthy();
    // WORK 的父目录作为副文；不再把目录名重复拼进路径副文
    expect(screen.getByText("D:\\Work")).toBeTruthy();
    expect(screen.getByText("C:\\Users\\ASUS")).toBeTruthy();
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

  it("首页收藏/最近目录同样可展开操作条（复制文件名/终端/属性）", async () => {
    useFilesWorkspaceStore.setState({ pinnedDirs: [WORK], recentDirs: [] });
    render(<FilesLite />);
    fireEvent.click(screen.getByRole("button", { name: "「TaskDock」的更多操作" }));
    expect(screen.getByRole("group", { name: "「TaskDock」的操作" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "在终端中打开" }));
    await waitFor(() => expect(fsOpenTerminal).toHaveBeenCalledWith(WORK));
  });
});
