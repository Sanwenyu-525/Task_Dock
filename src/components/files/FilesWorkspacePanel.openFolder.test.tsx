/**
 * @vitest-environment jsdom
 *
 * 打开文件夹对话框：不可用 Known Folder 与卷详情的可访问状态。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mockLanguage = vi.hoisted(() => ({ locale: "en-US" as "en-US" | "zh-CN" }));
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
  fsVolumeCatalogGet: vi.fn(),
  fsVolumeCatalogRefresh: vi.fn(),
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsProbeDirectory: vi.fn(),
  fsJobs: vi.fn(async () => []),
  fsJobStatus: vi.fn(),
  fsJobReport: vi.fn(),
  fsJobCancel: vi.fn(),
  isFileJobTerminal: vi.fn(() => true),
  onRecycleJobProgress: vi.fn(async () => () => {}),
  clipboardSequenceNow: vi.fn(async () => 1),
  clipboardReadFilesForPaste: vi.fn(async (): Promise<{ sequence: number; files: string[] } | null> => null),
  // homeDirs 内核立即写盘会走 settings.update → bridge.updateSettings；回显合并后的快照。
  updateSettings: vi.fn(async (patch: Record<string, unknown>) => patch),
}));

vi.mock("../../lib/bridge", () => bridgeMocks);
const nativeOpenFolder = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/plugin-dialog", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/plugin-dialog")>(),
  open: nativeOpenFolder,
}));
vi.mock("../../hooks/useLocale", async () => {
  const { translate } = await import("../../i18n");
  return { useLocale: () => ({
    t: (key: Parameters<typeof translate>[1], params?: Parameters<typeof translate>[2]) =>
      translate(mockLanguage.locale, key, params),
    locale: mockLanguage.locale,
  }) };
});
vi.mock("./FilePane", () => ({ default: () => <div data-testid="stub-pane" /> }));

import FilesWorkspacePanel from "./FilesWorkspacePanel";
import { filesCssSource as filesCss } from "../../test/filesCssSource";
import type { FsVolumeCatalogResult, FsVolumeSnapshot } from "../../lib/contracts/models/file-workspace";
import { messages as zhMessages } from "../../locales/zh-CN/files-navigation";
import { messages as enMessages } from "../../locales/en-US/files-navigation";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { togglePinnedDir } from "../../services/filesWorkspace/homeDirs";
import { FILE_WORKSPACE_SETTING_KEY, FILE_WORKSPACE_VERSION } from "../../lib/filesWorkspace/persist";
import { cancelFwDrag, clearFwClipboard } from "../../lib/filesWorkspace/interactions";
import { FW_EVENT } from "../../lib/filesWorkspace/events";
import { MAX_PANES, paneIds } from "../../lib/filesWorkspace/model";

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
  mockLanguage.locale = "en-US";
  Object.values(bridgeMocks).forEach((fn) => vi.mocked(fn).mockClear());
  bridgeMocks.fsPlaces.mockResolvedValue([]);
  bridgeMocks.fsKnownFoldersList.mockReset().mockResolvedValue([]);
  bridgeMocks.fsVolumeCatalogGet.mockReset().mockResolvedValue(catalog([]));
  bridgeMocks.fsVolumeCatalogRefresh.mockReset().mockResolvedValue(catalog([]));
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

const fullDesktop = {
  id: "known-folder.desktop",
  kind: "desktop",
  displayName: "后端桌面",
  path: "D:\\OneDrive - 测试\\Desktop",
  exists: true,
  available: true,
  source: "windows_known_folder",
  errorCode: null,
};

const drive: FsVolumeSnapshot = {
  id: "volume-test",
  label: "SYSTEM",
  fileSystem: "NTFS",
  driveType: "fixed",
  status: "ready",
  driveLetters: ["C:"],
  mountPaths: ["C:\\"],
  totalBytes: 1024,
  availableBytes: 512,
  capabilities: { canRead: true, canWrite: true, canEject: null, isRemovable: false, isRemote: false },
  capturedAt: 120,
  stale: false,
};

function catalog(items: FsVolumeSnapshot[], errorCode: string | null = null): FsVolumeCatalogResult {
  return { items, partial: errorCode !== null, errorCode, capturedAt: 120 };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { resolve, promise };
}

async function openDialog() {
  act(() => window.dispatchEvent(new CustomEvent(FW_EVENT.openFolder, { detail: "pane-1" })));
  return screen.findByRole("dialog");
}

async function renderPanel() {
  seedState();
  render(<FilesWorkspacePanel project={null} />);
  await waitFor(() => expect(useFilesWorkspaceStore.getState().hydrated).toBe(true));
}

describe("打开文件夹对话框", () => {
  it("手输路径验证期间取消对话框，迟到的验证不打开标签", async () => {
    const path = "D:\\late-open-folder";
    const probe = deferred<{ status: "ok"; path: string }>();
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(probe.promise);
    await renderPanel();
    const modal = await openDialog();
    const input = within(modal).getByRole("textbox", { name: enMessages["fw.dialog.folderPath"] });
    fireEvent.change(input, { target: { value: path } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(path);

    fireEvent.click(within(modal).getByRole("button", { name: /^Cancel$/ }));
    await act(async () => { probe.resolve({ status: "ok", path }); });

    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs.map((tab) => tab.path)).toEqual([DIR]);
  });

  it("系统选目录返回前取消对话框，不打开旧目录", async () => {
    const path = "D:\\late-native-folder";
    const picked = deferred<string>();
    nativeOpenFolder.mockReturnValueOnce(picked.promise);
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok", path });
    await renderPanel();
    const modal = await openDialog();
    fireEvent.click(within(modal).getByRole("button", { name: enMessages["fw.dialog.browse"] }));
    expect(nativeOpenFolder).toHaveBeenCalledTimes(1);

    fireEvent.click(within(modal).getByRole("button", { name: /^Cancel$/ }));
    await act(async () => { picked.resolve(path); });

    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(path);
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs.map((tab) => tab.path)).toEqual([DIR]);
  });

  it("工具栏选目录期间切换工作区，迟到的结果不打开标签", async () => {
    const path = "D:\\late-toolbar-folder";
    const picked = deferred<string>();
    nativeOpenFolder.mockReturnValueOnce(picked.promise);
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok", path });
    await renderPanel();

    fireEvent.click(screen.getByRole("button", { name: enMessages["fw.toolbar.addFolder"] }));
    expect(nativeOpenFolder).toHaveBeenCalledTimes(1);
    act(() => useFilesWorkspaceStore.getState().setStateKey("project:other"));
    await act(async () => { picked.resolve(path); });

    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(path);
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs.map((tab) => tab.path)).toEqual([DIR]);
  });

  it("焦点在按钮上时，空格让按钮处理而不预览所选文件", async () => {
    await renderPanel();
    const button = screen.getByRole("button", { name: enMessages["fw.toolbar.addFolder"] });
    act(() => useFilesWorkspaceStore.getState().setSelection("pane-1", [`${DIR}\\sample.txt`]));
    const onPreview = vi.fn();
    window.addEventListener(FW_EVENT.previewRequest, onPreview);
    try {
      button.focus();
      expect(fireEvent.keyDown(button, { key: " ", code: "Space" })).toBe(true);
      expect(onPreview).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener(FW_EVENT.previewRequest, onPreview);
    }
  });

  it("按照 kind 本地化所有 Known Folder，保留重定向路径与不可用状态", async () => {
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      fullDesktop,
      { ...fullDesktop, id: "known-folder.downloads", kind: "downloads", displayName: "后端下载", path: null,
        exists: false, available: false, errorCode: "FS_KNOWN_FOLDER_NOT_FOUND" },
    ]);
    await renderPanel();
    await openDialog();
    const desktop = await screen.findByRole("button", { name: /^Desktop/ });
    expect(desktop.textContent).toContain(fullDesktop.path);
    expect((desktop as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText("后端桌面")).toBeNull();

    const downloads = screen.getByRole("button", { name: /Downloads.*Folder not found/ });
    expect((downloads as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("后端下载")).toBeNull();
    expect(bridgeMocks.fsPlaces).not.toHaveBeenCalled();
  });

  it.each([
    ["Split left", "horizontal", "before"],
    ["Split right", "horizontal", "after"],
    ["Split above", "vertical", "before"],
    ["Split below", "vertical", "after"],
  ] as const)("%s 打开下载目录时新建独立会话并保留原窗格", async (label, direction, side) => {
    const target = "C:\\Users\\Tester\\Downloads";
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      { ...fullDesktop, id: "downloads", kind: "downloads", path: target },
    ]);
    await renderPanel();
    act(() => {
      const state = useFilesWorkspaceStore.getState();
      state.openInPane("pane-1", `${DIR}\\nested`, "replace");
      state.patchTab("pane-1", state.panes["pane-1"].activeTabId!, {
        search: "old-filter", viewMode: "grid", showHidden: true,
      });
    });
    const source = useFilesWorkspaceStore.getState().panes["pane-1"];
    const modal = await openDialog();
    fireEvent.click(within(modal).getByRole("radio", { name: label }));
    fireEvent.click(await within(modal).findByRole("button", { name: /^Downloads/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

    const state = useFilesWorkspaceStore.getState();
    const newPaneId = state.activePaneId;
    expect(newPaneId).not.toBe("pane-1");
    expect(state.panes["pane-1"]).toEqual(source);
    expect(state.tree).toMatchObject({
      type: "split", direction,
      first: { paneId: side === "before" ? newPaneId : "pane-1" },
      second: { paneId: side === "before" ? "pane-1" : newPaneId },
    });
    expect(state.panes[newPaneId].tabs).toHaveLength(1);
    expect(state.panes[newPaneId].tabs[0]).toMatchObject({
      openedPath: target, path: target, history: [target], historyIndex: 0,
      search: "", viewMode: "list", showHidden: false,
    });
    expect(state.panes[newPaneId].tabs[0].tabId).not.toBe(source.activeTabId);
  });

  it("分栏已满时保留打开弹窗并显示失败，不把未打开目录记入最近目录", async () => {
    const target = "C:\\Users\\Tester\\Downloads";
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      { ...fullDesktop, id: "downloads", kind: "downloads", path: target },
    ]);
    await renderPanel();
    act(() => {
      const queue = ["pane-1"];
      while (paneIds(useFilesWorkspaceStore.getState().tree).length < MAX_PANES) {
        const paneId = queue.shift()!;
        const newPaneId = useFilesWorkspaceStore.getState().splitPane(paneId, "horizontal");
        expect(newPaneId).not.toBeNull();
        queue.push(paneId, newPaneId!);
      }
    });
    const before = useFilesWorkspaceStore.getState();
    const modal = await openDialog();
    fireEvent.click(within(modal).getByRole("radio", { name: "Split right" }));
    fireEvent.click(await within(modal).findByRole("button", { name: /^Downloads/ }));

    expect(screen.getByRole("dialog")).toBe(modal);
    expect(within(modal).getByRole("alert").textContent).toBe(
      "Could not open a new pane. The layout may be full or the source pane may have closed.",
    );
    const after = useFilesWorkspaceStore.getState();
    expect(after.tree).toEqual(before.tree);
    expect(after.panes).toEqual(before.panes);
    expect(after.recentDirs).toEqual(before.recentDirs);
    expect(after.recentDirs).not.toContain(target);
  });

  it("卷行用前端语言显示盘名保留卷标、格式、类型、状态、容量；缓存和临时身份不掩盖离线", async () => {
    bridgeMocks.fsVolumeCatalogGet.mockResolvedValue(catalog([
      drive,
      { ...drive, id: "remote:temporary:Z:", label: "NETWORK", fileSystem: null,
        identityKind: "temporary", status: "offline", driveType: "remote",
        driveLetters: ["Z:"], mountPaths: ["Z:\\"], stale: true },
      { ...drive, id: "mounted-no-letter", label: null, driveLetters: [],
        mountPaths: ["C:\\mounts\\data"], totalBytes: null, availableBytes: null },
    ]));
    await renderPanel();
    await openDialog();
    const system = await screen.findByRole("button", { name: /^Drive C:/ });
    for (const detail of ["SYSTEM", "NTFS", "Fixed drive", "Ready", "512 B free of 1.0 KB"]) {
      expect(system.textContent).toContain(detail);
    }
    expect((system as HTMLButtonElement).disabled).toBe(false);
    const remote = screen.getByRole("button", { name: /^Drive Z:/ });
    for (const detail of ["Network drive", "Offline", "Cached details; refresh failed", "Temporary identity", "512 B free of 1.0 KB"]) {
      expect(remote.textContent).toContain(detail);
    }
    expect((remote as HTMLButtonElement).disabled).toBe(true);
    const mounted = screen.getByRole("button", { name: /^Mounted volume/ });
    expect(mounted.textContent).toContain("C:\\mounts\\data");
    expect(mounted.textContent).toContain("Capacity unavailable");
  });

  it("加载、错误、重试按来源独立；错误不会误报为空且仍能输入目录", async () => {
    const pending = deferred<unknown[]>();
    bridgeMocks.fsKnownFoldersList.mockReturnValueOnce(pending.promise);
    bridgeMocks.fsVolumeCatalogGet.mockRejectedValueOnce(new Error("internal IPC detail"));
    bridgeMocks.fsVolumeCatalogRefresh.mockResolvedValueOnce(catalog([drive]));
    await renderPanel();
    const modal = await openDialog();
    const folders = within(modal).getByRole("region", { name: "Quick places" });
    const volumes = within(modal).getByRole("region", { name: "Volumes" });
    expect(within(folders).getByRole("status").textContent).toBe("Loading system folders…");
    expect((await within(volumes).findByRole("alert")).textContent).toContain("Could not load volumes.");
    expect(within(volumes).queryByText("No volumes found.")).toBeNull();
    expect(within(modal).getByRole("textbox", { name: "Folder path (absolute)" })).toBeTruthy();
    fireEvent.click(within(volumes).getByRole("button", { name: "Retry volumes" }));
    expect(await within(volumes).findByRole("button", { name: /^Drive C:/ })).toBeTruthy();
    expect(bridgeMocks.fsKnownFoldersList).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsVolumeCatalogGet).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsVolumeCatalogRefresh).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve([fullDesktop]));
    expect(await within(folders).findByRole("button", { name: /^Desktop/ })).toBeTruthy();
  });

  it("系统目录请求失败显示可理解错误，重试后的真实空列表有独立空态", async () => {
    bridgeMocks.fsKnownFoldersList.mockRejectedValueOnce(new Error("unavailable system IPC"));
    await renderPanel();
    const modal = await openDialog();
    const folders = within(modal).getByRole("region", { name: "Quick places" });
    expect((await within(folders).findByRole("alert")).textContent?.startsWith("Could not load system folders.")).toBe(true);
    expect(within(folders).queryByText("No system folders available on this device.")).toBeNull();
    fireEvent.click(within(folders).getByRole("button", { name: "Retry system folders" }));
    expect(await within(folders).findByText("No system folders available on this device.")).toBeTruthy();
    expect(bridgeMocks.fsVolumeCatalogGet).toHaveBeenCalledTimes(1);
  });

  it("关闭后重开忽略旧请求，改变打开模式不重复读取系统位置", async () => {
    const previousFolders = deferred<unknown[]>();
    const previousVolumes = deferred<FsVolumeCatalogResult>();
    bridgeMocks.fsKnownFoldersList.mockReturnValueOnce(previousFolders.promise).mockResolvedValueOnce([fullDesktop]);
    bridgeMocks.fsVolumeCatalogGet.mockReturnValueOnce(previousVolumes.promise).mockResolvedValueOnce(catalog([drive]));
    await renderPanel();
    let modal = await openDialog();
    await waitFor(() => expect(bridgeMocks.fsVolumeCatalogGet).toHaveBeenCalledTimes(1));
    fireEvent.click(within(modal).getAllByRole("radio")[1]!);
    expect(bridgeMocks.fsKnownFoldersList).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsVolumeCatalogGet).toHaveBeenCalledTimes(1);

    fireEvent.click(within(modal).getByRole("button", { name: /^Cancel$/ }));
    modal = await openDialog();
    expect(await within(modal).findByRole("button", { name: /^Drive C:/ })).toBeTruthy();
    await act(async () => {
      previousFolders.resolve([{ ...fullDesktop, path: "\\\\old-share\\Desktop" }]);
      previousVolumes.resolve(catalog([{ ...drive, driveLetters: ["Z:"], mountPaths: [] }]));
    });
    expect(within(modal).getByText(fullDesktop.path)).toBeTruthy();
    expect(within(modal).queryByText("\\\\old-share\\Desktop")).toBeNull();
    expect(within(modal).queryByRole("button", { name: /^Drive Z:/ })).toBeNull();
  });

  it("磁盘详情和路径采用可收缩的文本列，并允许长文本折行", async () => {
    bridgeMocks.fsVolumeCatalogGet.mockResolvedValue(catalog([{ ...drive, label: "LONG_VOLUME_LABEL".repeat(10) }]));
    await renderPanel();
    await openDialog();
    const row = await screen.findByRole("button", { name: /^Drive C:/ });
    expect(row.classList.contains("fw-dir-row-main-wrap")).toBe(true);
    expect(row.querySelector(":scope > svg + .fw-dir-row-line > .fw-dir-row-name + .fw-dir-row-path")).toBeTruthy();
    expect(row.querySelector(":scope > .fw-dir-row-line + .fw-dir-row-detail")).toBeTruthy();
    expect(row.querySelector(".fw-dir-row-detail")?.textContent).toContain("LONG_VOLUME_LABEL".repeat(10));
    expect(filesCss).toMatch(/\.fw-dir-row-main-wrap\s*\{[^}]*grid-template-columns:\s*auto minmax\(0, 1fr\)/s);
    expect(filesCss).toMatch(/\.fw-dir-row-main-wrap\s*\{[^}]*align-items:\s*center;/s);
    expect(filesCss).toMatch(/\.fw-dir-row-main-wrap\s*>\s*\.fw-dir-row-detail\s*\{[^}]*grid-column:\s*2;[^}]*white-space:\s*normal;[^}]*overflow-wrap:\s*anywhere/s);
    expect(filesCss).toMatch(/\.fw-open-folder \.fw-dir-row:has\(> button\.fw-dir-row-main:enabled\):hover\s*\{[^}]*background:\s*var\(--surface-hover\)/s);
  });

  it.each([
    ["en-US", ["Desktop", "Documents", "Downloads", "Pictures", "Music", "Videos", "Links", "Saved Games"]],
    ["zh-CN", ["桌面", "文档", "下载", "图片", "音乐", "视频", "链接", "保存的游戏"]],
  ] as const)("渲染全部八种系统目录的 %s 名字，不使用 Rust displayName", async (locale, names) => {
    mockLanguage.locale = locale;
    const kinds = ["desktop", "documents", "downloads", "pictures", "music", "videos", "links", "saved_games"] as const;
    bridgeMocks.fsKnownFoldersList.mockResolvedValue(kinds.map((kind, index) => ({
      ...fullDesktop, id: kind, kind, displayName: "wrong-name", path: "D:\\folder-" + index,
    })));
    await renderPanel();
    await openDialog();
    for (const name of names) expect(await screen.findByText(name, { selector: ".fw-dir-row-name" })).toBeTruthy();
    expect(screen.queryByText("wrong-name")).toBeNull();
  });

  it("最近目录带尾部斜杠时，收藏按钮仍能正确取消收藏", async () => {
    const storedPath = "D:\\Cloud\\mru-alias";
    await renderPanel();
    act(() => {
      void togglePinnedDir(storedPath);
      useFilesWorkspaceStore.setState({ recentDirs: ["d:/Cloud/mru-alias/"] });
    });
    const dialog = await openDialog();
    const recent = within(dialog).getByText("d:/Cloud/mru-alias/", { selector: ".fw-dir-row-path" });
    const row = recent.closest<HTMLElement>(".fw-dir-row");
    expect(row).not.toBeNull();
    fireEvent.click(within(row!).getByRole("button", { name: /^Unpin$/ }));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).not.toContain(storedPath);
    expect(within(row!).getByRole("button", { name: /^Pin this folder$/ })).toBeTruthy();
  });

  it("系统目录和收藏使用不同分隔符时仍显示取消收藏", async () => {
    const storedPath = "D:\\Cloud\\Desktop";
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([{ ...fullDesktop, path: "d:/Cloud/Desktop/" }]);
    await renderPanel();
    act(() => void togglePinnedDir(storedPath));
    const dialog = await openDialog();
    const places = within(dialog).getByRole("region", { name: "Quick places" });
    const desktop = await within(places).findByRole("button", { name: /^Desktop/ });
    const row = within(desktop.parentElement!);

    fireEvent.click(row.getByRole("button", { name: /^Unpin$/ }));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).not.toContain(storedPath);
    expect(row.getByRole("button", { name: /^Pin this folder$/ })).toBeTruthy();
  });

  it("使用最长有效挂载点显示目录所属卷，不发第二次探测；可收藏、取消、打开真实路径", async () => {
    const target = "D:\\Cloud\\Mount\\写作资料";
    const adjacent = "D:\\Cloud\\Mountain\\Doc";
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      { ...fullDesktop, path: target },
      { ...fullDesktop, id: "documents", kind: "documents", path: adjacent },
      { ...fullDesktop, id: "downloads", kind: "downloads", path: "\\\\other\\share\\Down" },
      { ...fullDesktop, id: "music", kind: "music", path: "F:\\Music" },
    ]);
    bridgeMocks.fsVolumeCatalogGet.mockResolvedValue(catalog([
      { ...drive, id: "root", driveLetters: ["D:"], mountPaths: ["D:\\"], availableBytes: 750 },
      { ...drive, id: "nested", label: "MEDIA", fileSystem: "ReFS", driveLetters: ["F:"],
        mountPaths: ["X:\\other", "d:/Cloud/Mount/"], availableBytes: 600 },
    ]));
    await renderPanel();
    const dlg = await openDialog();
    const places = within(dlg).getByRole("region", { name: "Quick places" });
    const desktop = await within(places).findByRole("button", { name: /^Desktop/ });
    expect(desktop.querySelector(".fw-dir-row-path")?.textContent).toBe(target);
    expect(desktop.querySelector(".fw-dir-row-detail")?.textContent).toBe("d:/Cloud/Mount/ · ReFS · 600 B free");
    const doc = within(places).getByRole("button", { name: /^Documents/ });
    expect(doc.querySelector(".fw-dir-row-detail")?.textContent).toBe("D: · NTFS · 750 B free");
    expect(within(places).getByRole("button", { name: /^Downloads/ }).querySelector(".fw-dir-row-detail")).toBeNull();
    expect(within(places).getByRole("button", { name: /^Music/ }).querySelector(".fw-dir-row-detail")?.textContent)
      .toBe("F: · ReFS · 600 B free");
    const row = desktop.parentElement!;
    const pin = within(row).getByRole("button", { name: /^Pin this folder$/ });
    expect(row.matches(".fw-dir-row")).toBe(true);
    expect(pin.parentElement).toBe(row);
    desktop.focus();
    expect(document.activeElement).toBe(desktop);
    pin.focus();
    expect(document.activeElement).toBe(pin);
    fireEvent.click(pin);
    expect(screen.getByRole("dialog")).toBe(dlg);
    expect(useFilesWorkspaceStore.getState().pinnedDirs).toContain(target);
    fireEvent.click(within(row).getByRole("button", { name: /^Unpin$/ }));
    expect(useFilesWorkspaceStore.getState().pinnedDirs).not.toContain(target);
    expect(bridgeMocks.fsVolumeCatalogGet).toHaveBeenCalledTimes(1);
    expect(bridgeMocks.fsVolumeCatalogRefresh).not.toHaveBeenCalled();
    fireEvent.click(desktop);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    const pane = useFilesWorkspaceStore.getState().panes["pane-1"];
    expect(pane?.tabs.find((tab) => tab.tabId === pane.activeTabId)?.path).toBe(target);
  });

  it("未挂载或非普通文件系统路径卷只显示原因，不渲染普通磁盘按钮", async () => {
    bridgeMocks.fsVolumeCatalogGet.mockResolvedValue(catalog([
      { ...drive, id: "unmounted", label: "NO-MOUNT", mountPaths: [], driveLetters: [] },
      { ...drive, id: "unknown", label: null, driveType: "unknown",
        mountPaths: ["\\\\?\\Volume{test}\\","Q:relative"], driveLetters: [] },
    ]));
    await renderPanel();
    const dlg = await openDialog();
    const volumes = within(dlg).getByRole("region", { name: "Volumes" });
    await within(volumes).findByText("NO-MOUNT");
    expect(within(volumes).getByText("Unmounted volume")).toBeTruthy();
    expect(within(volumes).getAllByText(/No mounted path or drive letter/)).toHaveLength(2);
    expect(volumes.querySelector("button.fw-dir-row-main")).toBeNull();
    expect(within(volumes).getAllByRole("button", { name: /^Details and actions for/ })).toHaveLength(2);
    expect(within(volumes).queryByText(/· Ready/)).toBeNull();
  });

  it("卷目录从加载到部分成功、缓存回落、完整空结果；部分失败始终有解释并保留读到的卷", async () => {
    const pending = deferred<FsVolumeCatalogResult>();
    bridgeMocks.fsVolumeCatalogGet.mockReturnValueOnce(pending.promise);
    bridgeMocks.fsVolumeCatalogRefresh
      .mockResolvedValueOnce(catalog([{ ...drive, stale: true, status: "unknown" }], "FS_VOLUME_PROBE_TIMEOUT"))
      .mockResolvedValueOnce(catalog([], "FS_VOLUME_ENUM_FAILED"))
      .mockResolvedValueOnce(catalog([]));
    await renderPanel();
    const dlg = await openDialog();
    const volumes = within(dlg).getByRole("region", { name: "Volumes" });
    expect(within(volumes).getByRole("status").textContent).toBe("Loading volumes…");

    await act(async () => pending.resolve(catalog([drive], "FS_VOLUME_ENUM_FAILED")));
    expect(within(volumes).getByRole("status").textContent).toMatch(/volume list is incomplete/i);
    expect((within(volumes).getByRole("button", { name: /^Drive C:/ }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(within(volumes).getByRole("button", { name: "Refresh volumes" }));
    const stale = await within(volumes).findByRole("button", { name: /Drive C:.*Cached details; refresh failed/ });
    expect((stale as HTMLButtonElement).disabled).toBe(true);
    expect(stale.textContent).toContain("512 B free of 1.0 KB");

    fireEvent.click(within(volumes).getByRole("button", { name: "Refresh volumes" }));
    expect(await within(volumes).findByText(/volume list is incomplete/i)).toBeTruthy();
    expect(within(volumes).queryByText("No volumes found.")).toBeNull();
    fireEvent.click(within(volumes).getByRole("button", { name: "Refresh volumes" }));
    expect(await within(volumes).findByText("No volumes found.")).toBeTruthy();
    expect(within(volumes).queryByText(/volume list is incomplete/i)).toBeNull();
  });

  it("过期系统目录只保留路径供参考，不可打开或收藏", async () => {
    bridgeMocks.fsKnownFoldersList.mockResolvedValue([
      { ...fullDesktop, stale: true, available: false, errorCode: "FS_KNOWN_FOLDER_TIMEOUT" },
    ]);
    await renderPanel();
    await openDialog();
    const row = await screen.findByRole("button", { name: /^Desktop/ }) as HTMLButtonElement;
    expect(row.disabled).toBe(true);
    expect(row.textContent).toContain(fullDesktop.path);
    expect(row.textContent).toContain("Cached path; system folder not verified");
    expect(within(row.parentElement!).queryByRole("button", { name: "Pin this folder" })).toBeNull();
  });



  it("路径占位符保留 Windows 反斜杠", () => {
    expect(zhMessages["fw.dialog.folderPlaceholder"]).toBe("例如 D:\\Projects\\MyGame");
    expect(enMessages["fw.dialog.folderPlaceholder"]).toBe("e.g. D:\\Projects\\MyGame");
  });

  it("逐级选择只回填路径；不调原生选择器，确认时才按所选模式校验并打开", async () => {
    const target = DIR + "\\Target";
    nativeOpenFolder.mockClear();
    bridgeMocks.fsListDir.mockResolvedValueOnce({
      entries: [{ name: "Target", kind: "dir" }], nextOffset: 1, hasMore: false,
    }).mockResolvedValueOnce({ entries: [], nextOffset: 0, hasMore: false });
    bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ status: "ok", path: target });
    await renderPanel();
    const modal = within(await openDialog());
    const source = useFilesWorkspaceStore.getState().panes["pane-1"];
    fireEvent.click(modal.getByRole("radio", { name: "Split right" }));
    fireEvent.click(modal.getByRole("button", { name: "Browse subfolders" }));
    fireEvent.click(await modal.findByRole("button", { name: "Target" }));
    expect((modal.getByRole("textbox", { name: enMessages["fw.dialog.folderPath"] }) as HTMLInputElement).value).toBe(target);
    expect(nativeOpenFolder).not.toHaveBeenCalled();
    expect(bridgeMocks.fsProbeDirectory).not.toHaveBeenCalled();
    expect(useFilesWorkspaceStore.getState().tree.type).toBe("pane");
    fireEvent.click(modal.getByRole("button", { name: "Open this path" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(target);
    const next = useFilesWorkspaceStore.getState();
    expect(next.tree).toMatchObject({ type: "split", direction: "horizontal", first: { paneId: "pane-1" } });
    expect(next.panes["pane-1"]).toEqual(source);
    expect(next.panes[next.activePaneId].tabs[0].path).toBe(target);
  });
});
