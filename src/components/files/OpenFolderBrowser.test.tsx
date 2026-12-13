/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FsVolumeSnapshot } from "../../lib/contracts/models/file-workspace";

const bridge = vi.hoisted(() => ({
  fsKnownFoldersList: vi.fn(), fsVolumeCatalogGet: vi.fn(), fsVolumeCatalogRefresh: vi.fn(),
  fsListDir: vi.fn(), fsDirSignature: vi.fn(),
}));
vi.mock("../../lib/bridge", () => bridge);
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock("../../hooks/useLocale", async () => {
  const { translate } = await import("../../i18n");
  return { useLocale: () => ({
    locale: "zh-CN",
    t: (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) => translate("zh-CN", key, params),
  }) };
});
import OpenFolderLocations from "./OpenFolderLocations";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";

const drive: FsVolumeSnapshot = {
  id: "data", label: "DATA", fileSystem: "NTFS", driveType: "fixed", status: "ready",
  driveLetters: ["D:"], mountPaths: ["C:\\Mounts\\Data", "D:\\"],
  totalBytes: 2048, availableBytes: 512,
  capabilities: { canRead: true, canWrite: true, canEject: null, isRemovable: false, isRemote: false },
  capturedAt: 1000, stale: false,
};
const volumes = {
  items: [drive, { ...drive, id: "offline", driveLetters: ["Z:"], mountPaths: [], status: "offline" }],
  partial: false, errorCode: null, capturedAt: 1000,
};
function listing(names: string[], moreOffset?: number) {
  const entries = names.map((name) => ({ name, kind: name.endsWith(".txt") ? "file" : "dir" }));
  return { entries, hasMore: moreOffset !== undefined, nextOffset: moreOffset ?? entries.length };
}

beforeEach(() => {
  vi.clearAllMocks();
  bridge.fsListDir.mockReset().mockResolvedValue(listing([]));
  bridge.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  bridge.fsKnownFoldersList.mockResolvedValue([]);
  bridge.fsVolumeCatalogGet.mockResolvedValue(volumes);
  bridge.fsVolumeCatalogRefresh.mockResolvedValue(volumes);
});
afterEach(() => {
  cleanup();
  __resetDirCacheForTests();
});

function setup(initialPath = "", draftPath = "", showHidden = false) {
  const onPick = vi.fn();
  const onOpen = vi.fn();
  render(<OpenFolderLocations pinnedDirs={[]} onPin={vi.fn()} onOpen={onOpen}
    browser={{ initialPath, draftPath, showHidden, onPick }} />);
  const toggle = screen.getByRole("button", { name: "逐级选择目录" });
  const browser = within(document.getElementById(toggle.getAttribute("aria-controls")!)!);
  return { toggle, browser, onPick, onOpen };
}

describe("内嵌目录浏览器", () => {
  it("收起时不列目录；与下方磁盘区共用一份卷快照，包含挂载点并且不探测离线卷", async () => {
    const { toggle, browser, onPick, onOpen } = setup();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    const mount = await browser.findByRole("button", { name: "C:\\Mounts\\Data" });
    expect(browser.queryByRole("button", { name: "Z:" })).toBeNull();
    expect(browser.getAllByRole("button", { name: "D:" })).toHaveLength(1);
    expect(bridge.fsVolumeCatalogGet).toHaveBeenCalledTimes(1);
    expect(bridge.fsListDir).not.toHaveBeenCalled();
    fireEvent.click(mount);
    expect(onPick).toHaveBeenCalledWith("C:\\Mounts\\Data");
    expect(bridge.fsListDir).toHaveBeenCalledWith("C:\\Mounts\\Data", false, 0);
    expect(await browser.findByText("此处没有可见的子目录。")).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("只读输入路径对应的一层，遵循显示隐藏项设置；UNC 共享根不导航到裸服务器", async () => {
    bridge.fsListDir.mockResolvedValueOnce(listing(["子目录", "说明.txt"]));
    const { browser, toggle, onPick, onOpen } = setup("C:\\", "\\\\host\\share", true);
    fireEvent.click(toggle);
    const row = await browser.findByRole("button", { name: "子目录" });
    expect(bridge.fsListDir).toHaveBeenCalledTimes(1);
    expect(bridge.fsListDir).toHaveBeenCalledWith("\\\\host\\share", true, 0);
    expect(browser.queryByText("说明.txt")).toBeNull();
    expect(browser.queryByRole("button", { name: "返回上级目录" })).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(row);
    expect(onPick).toHaveBeenLastCalledWith("\\\\host\\share\\子目录");
    fireEvent.click(browser.getByRole("button", { name: "返回上级目录" }));
    expect(onPick).toHaveBeenLastCalledWith("\\\\host\\share");
    expect(await browser.findByRole("button", { name: "子目录" })).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("首批只有文件也能续页，使用真实游标；加载失败可重试且不误报空目录", async () => {
    bridge.fsListDir.mockResolvedValueOnce(listing(["x.txt"], 21))
      .mockRejectedValueOnce(new Error("denied"))
      .mockResolvedValueOnce(listing(["后续目录"]));
    const { browser, toggle } = setup("D:\\");
    fireEvent.click(toggle);
    fireEvent.click(await browser.findByRole("button", { name: /加载更多/ }));
    expect(await browser.findByRole("alert")).toBeTruthy();
    expect(browser.queryByText("此处没有可见的子目录。")).toBeNull();
    fireEvent.click(browser.getByRole("button", { name: "重试" }));
    expect(await browser.findByRole("button", { name: "后续目录" })).toBeTruthy();
    expect(bridge.fsListDir.mock.calls).toEqual([["D:\\", false, 0], ["D:\\", false, 21], ["D:\\", false, 21]]);
  });

  it("首次失败允许重读；部分条目不可读时不谎报空目录", async () => {
    bridge.fsListDir.mockRejectedValueOnce(new Error("unreachable"))
      .mockResolvedValueOnce({ ...listing([]), skippedUnreadable: 3 });
    const { browser, toggle } = setup("D:\\Work");
    fireEvent.click(toggle);
    expect(await browser.findByRole("alert")).toBeTruthy();
    fireEvent.click(browser.getByRole("button", { name: "重试" }));
    expect(await browser.findByText("部分条目无法读取")).toBeTruthy();
    expect(browser.queryByText("此处没有可见的子目录。")).toBeNull();
  });

  it("切至磁盘列表再进入其他目录，旧请求晚到和收起都不改选中路径", async () => {
    let resolve!: (value: ReturnType<typeof listing>) => void;
    bridge.fsListDir.mockReturnValueOnce(new Promise((done) => { resolve = done; }))
      .mockResolvedValueOnce(listing(["新目录"]));
    const { browser, toggle, onPick } = setup("C:\\old");
    fireEvent.click(toggle);
    fireEvent.click(browser.getByRole("button", { name: "所有磁盘" }));
    fireEvent.click(await browser.findByRole("button", { name: "D:" }));
    expect(await browser.findByRole("button", { name: "新目录" })).toBeTruthy();
    await act(async () => resolve(listing(["旧目录"])));
    expect(browser.queryByText("旧目录")).toBeNull();
    expect(browser.getByText("新目录")).toBeTruthy();
    fireEvent.click(toggle);
    expect(browser.queryByText("新目录")).toBeNull();
    expect(onPick.mock.calls).toEqual([["D:\\"]]);
  });

  it("大量子目录分批呈现，展开下一批不重复请求磁盘", async () => {
    bridge.fsListDir.mockResolvedValueOnce(listing(Array.from({ length: 120 }, (_, i) => "目录" + i)));
    const { browser, toggle } = setup("D:\\");
    fireEvent.click(toggle);
    const more = await browser.findByRole("button", { name: /加载更多/ });
    expect(browser.queryByText("目录119")).toBeNull();
    fireEvent.click(more);
    expect(browser.getByText("目录119")).toBeTruthy();
    expect(bridge.fsListDir).toHaveBeenCalledTimes(1);
  });
});
