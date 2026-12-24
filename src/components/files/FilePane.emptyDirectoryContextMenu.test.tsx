/**
 * @vitest-environment jsdom
 *
 * R11 P1：**真实空目录**的内容区右键必须走 TaskDock 空白菜单，不能漏到 WebView2 原生菜单。
 *
 * 根因（已通过代码审查定位）：`FilePane.tsx` 的内容区有三种渲染分支，只有 `FileList` 的
 * `.fw-body` 绑定了 `onBodyContextMenu`；`visibleEntries.length === 0` 的 `.fw-body-empty`
 * 分支没有绑定任何右键事件，于是空目录（以及搜索无结果）直接落到浏览器默认菜单。
 *
 * 本文件锁定四种情况互不串味：
 * A 正常目录 + 文件条目 → `onEntryContextMenu`（条目菜单）；
 * B 正常目录 + 列表空白 → `onBodyContextMenu`（目录空白菜单）；
 * C 空目录 / 搜索无结果 + 内容区空白 → `onBodyContextMenu`（目录空白菜单）；
 * D 真·空窗格（tabs=[]）→ `onEmptyContextMenu`（空窗格专用菜单），不能被当成 C。
 *
 * 断言必须落在真实渲染出的 `role="menu"` 与菜单项上，而不是只 spy `setMenu`。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));
const nativeRuntime = vi.hoisted(() => vi.fn(() => false));
const bridgeMocks = vi.hoisted(() => ({
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
  fsStat: vi.fn(),
  fsOpen: vi.fn(),
  fsReveal: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsWindowsNewMenuList: vi.fn(),
  fsWindowsNewMenuCreate: vi.fn(),
  fsWindowsNewMenuDismiss: vi.fn(),
  fsRename: vi.fn(),
  fsCopyPaths: vi.fn(),
  fsMovePaths: vi.fn(),
  fsDeletePaths: vi.fn(),
  fsOpenWith: vi.fn(),
  fsOpenTerminal: vi.fn(),
  fsShowProperties: vi.fn(),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async (): Promise<{ sequence: number; files: string[] } | null> => null),
}));

vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...await importOriginal<typeof import("@tauri-apps/api/core")>(),
  isTauri: nativeRuntime,
}));
vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", async () => {
  const { messages } = await import("../../locales/zh-CN/files-navigation");
  const defaultFileNames: Record<string, string> = {
    "fw.menu.newMarkdownName": messages["fw.menu.newMarkdownName"],
    "fw.menu.newFileName": messages["fw.menu.newFileName"],
  };
  return { useLocale: () => ({ t: (key: string) => defaultFileNames[key] ?? key, locale: "zh-CN" }) };
});

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { useUiStore } from "../../store/useUiStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { clearFwClipboard } from "../../lib/filesWorkspace/interactions";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";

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

/** 测试 mock 的 t(key)=key，因此菜单断言直接用 locale key。 */
const NEW_FOLDER = "fw.menu.newFolder";
const NEW_GROUP = "fw.menu.new";
const PASTE = "fw.menu.paste";
const REFRESH = "fw.menu.refresh";
const VIEW = "fw.menu.view";
const ENTER = "fw.menu.enter";
const EMPTY_DIR_TEXT = "fw.pane.emptyDir";
const NO_MATCH_TEXT = "当前搜索或筛选无匹配，目录中仍有 2 项";
const BROWSE_FOLDER = "fw.pane.browseFolder";

function entry(name: string, kind: "file" | "dir") {
  return {
    name,
    kind,
    ext: kind === "dir" ? "" : name.split(".").pop() ?? "",
    size: kind === "dir" ? null : 128,
    modifiedMs: 1700000000000,
    hidden: false,
    category: kind === "dir" ? "folder" : "text",
  };
}

function hydrateDir(path: string, tabId = "tab-1"): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId, path }], activeTabId: tabId }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function hydrateEmptyPane(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [], activeTabId: null }],
      activePaneId: "pane-1",
    },
    "global",
  );
}

function renderPane(): ReturnType<typeof render> {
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

function menuLabels(): string[] {
  return screen.getAllByRole("menuitem").map((el) => el.textContent ?? "");
}

beforeEach(() => {
  __resetDirCacheForTests();
  memSettings.settings = {};
  clearFwClipboard();
  bridgeMocks.fsListDir.mockReset();
  bridgeMocks.fsDirSignature.mockReset();
  bridgeMocks.fsCreateDir.mockReset();
  bridgeMocks.fsCreateDir.mockResolvedValue(undefined);
  bridgeMocks.fsCreateFile.mockReset();
  bridgeMocks.fsCreateFile.mockResolvedValue(undefined);
  nativeRuntime.mockReturnValue(false);
  bridgeMocks.fsWindowsNewMenuList.mockReset();
  bridgeMocks.fsWindowsNewMenuCreate.mockReset().mockResolvedValue(undefined);
  bridgeMocks.fsWindowsNewMenuDismiss.mockReset().mockResolvedValue(undefined);
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("C 真实空目录（0 项）内容区右键", () => {
  it("阻止 WebView2 默认菜单，并弹出真实 TaskDock 空白菜单", async () => {
    const DIR = "D:\\r11-empty";
    bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    hydrateDir(DIR);
    renderPane();

    const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty") as HTMLElement;
    expect(emptyBody).toBeTruthy();

    const ev = createEvent.contextMenu(emptyBody, { clientX: 200, clientY: 200 });
    fireEvent(emptyBody, ev);

    // 默认行为（WebView2 原生菜单）必须被阻止，而不是"稍后再拦"。
    expect(ev.defaultPrevented).toBe(true);

    // 真实组件菜单出现（FreeMenu → DropdownMenu role="menu"）。
    const menu = await screen.findByRole("menu");
    expect(menu).toBeTruthy();
    const labels = menuLabels();
    expect(labels).toContain(NEW_GROUP);
    expect(labels).toContain(VIEW);
    expect(labels).toContain(PASTE);
    expect(labels).toContain(REFRESH);
    expect(labels).toContain("fw.sort.menu");
    // 不能是真空窗格菜单。
    expect(labels).not.toContain(BROWSE_FOLDER);
  });

  it("空目录新建文件夹：菜单 → 对话框 → 真实创建目录入口", async () => {
    const DIR = "D:\\r11-empty-newdir";
    bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    hydrateDir(DIR);
    renderPane();

    const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty") as HTMLElement;
    fireEvent.contextMenu(emptyBody, { clientX: 80, clientY: 90 });
    const menu = await screen.findByRole("menu");
    // 空态操作行也带同名入口（§15.6），必须限定在右键菜单内点击菜单项。
    fireEvent.click(within(menu).getByRole("menuitem", { name: NEW_GROUP }));
    fireEvent.click(await screen.findByRole("menuitem", { name: NEW_FOLDER }));

    // 行内新建（与胶囊共用）：不再弹 dialog，输入直接出现在列表顶部。
    expect(screen.queryByRole("dialog")).toBeNull();
    const input = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    expect(document.querySelectorAll(".fw-newfolder-row")).toHaveLength(1);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(input.value.length);
    fireEvent.change(input, { target: { value: "新建目录" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(bridgeMocks.fsCreateDir).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsCreateDir).toHaveBeenCalledWith(DIR, "新建目录");
    // 创建成功后按既有逻辑刷新目录（仍由 dirCache 拉取，不改业务入口）。
    await waitFor(() => expect(bridgeMocks.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it.each([
    { item: "fw.menu.newMarkdown", extension: ".md" },
    { item: "fw.menu.newText", extension: ".txt" },
  ])("新建 $extension 时键入文件名保留默认扩展名", async ({ item, extension }) => {
    const dir = "D:\\r11-empty-new-file";
    bridgeMocks.fsListDir.mockResolvedValue({ path: dir, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    hydrateDir(dir);
    renderPane();

    const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty")!;
    fireEvent.contextMenu(emptyBody, { clientX: 80, clientY: 90 });
    fireEvent.click(await screen.findByRole("menuitem", { name: NEW_GROUP }));
    fireEvent.click(await screen.findByRole("menuitem", { name: item }));
    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByRole<HTMLInputElement>("textbox");
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value.slice(input.selectionEnd ?? 0)).toBe(extension);
    expect(input.selectionStart).toBe(0);

    await userEvent.setup().keyboard("draft{Enter}");
    await waitFor(() => expect(bridgeMocks.fsCreateFile).toHaveBeenCalledExactlyOnceWith(dir, `draft${extension}`));
  });

  it.each(["ready", "collision", "late", "round-trip"] as const)(
    "新建文件按成功的实际回执短亮，不误用输入或过期窗格（%s）", async (outcome) => {
      const dir = "D:\\create-reveal-" + outcome;
      const file = (name: string) => entry(name, "file");
      const requested = "draft.txt";
      const actual = "created.txt";
      const resultPath = dir + "\\" + actual;
      let afterCreate = false;
      bridgeMocks.fsListDir.mockImplementation(async (path: string) => ({
        path, truncated: false, hasMore: false, nextOffset: 0,
        entries: path === dir && afterCreate ? [file(requested), file(actual)] : [],
      }));
      let complete!: (path: string) => void;
      const pending = new Promise<string>((resolve) => { complete = resolve; });
      if (outcome === "collision") bridgeMocks.fsCreateFile.mockRejectedValueOnce(new Error("重名，不覆盖"));
      else bridgeMocks.fsCreateFile.mockReturnValueOnce(pending);
      hydrateDir(dir);
      const view = renderPane();
      const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty")!;
      fireEvent.contextMenu(emptyBody, { clientX: 80, clientY: 90 });
      fireEvent.click(await screen.findByRole("menuitem", { name: NEW_GROUP }));
      fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu.newText" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: requested } });
      fireEvent.click(within(dialog).getByText("common.confirm"));
      await waitFor(() => expect(bridgeMocks.fsCreateFile).toHaveBeenCalledExactlyOnceWith(dir, requested));
      const highlighted = () => Array.from(view.container.querySelectorAll<HTMLElement>('[data-fw-drop-saved="true"]'))
        .map((row) => row.dataset.fwPath);
      if (outcome === "collision") {
        expect((await screen.findByRole("alert")).textContent).toBe("重名，不覆盖");
        expect(highlighted()).toEqual([]);
        expect((within(dialog).getByRole("textbox") as HTMLInputElement).value).toBe(requested);
        return;
      }
      const away = "D:\\create-reveal-away-" + outcome;
      if (outcome === "late" || outcome === "round-trip") {
        act(() => {
          const state = useFilesWorkspaceStore.getState();
          state.openInPane("pane-1", away, "replace");
          if (outcome === "round-trip") state.openInPane("pane-1", dir, "replace");
        });
      }
      afterCreate = true;
      await act(async () => { complete(resultPath); await pending; });
      if (outcome === "late") {
        expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(away);
        act(() => { useFilesWorkspaceStore.getState().openInPane("pane-1", dir, "replace"); });
      }
      expect(await screen.findByText(actual)).toBeTruthy();
      await waitFor(() => expect(highlighted()).toEqual(outcome === "ready" ? [resultPath] : []));
      expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths ?? []).toEqual([]);
    },
  );

  it("在新建子菜单显示 Windows 文件格式及其图标，并按该次菜单会话创建", async () => {
    const dir = "D:\\r11-windows-new";
    const docxIcon = "data:image/png;base64,DOCX";
    const xlsxIcon = "data:image/png;base64,XLSX";
    nativeRuntime.mockReturnValue(true);
    bridgeMocks.fsListDir.mockResolvedValue({ path: dir, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    bridgeMocks.fsWindowsNewMenuList.mockResolvedValue({
      session: "native-1",
      items: [
        { id: 2, label: "文件夹", disabled: false },
        { id: null, label: "", disabled: true },
        { id: 7, label: "DOCX 文档", disabled: false, iconDataUrl: docxIcon },
        { id: 10, label: "XLSX 工作表", disabled: true, iconDataUrl: xlsxIcon },
      ],
    });
    hydrateDir(dir);
    renderPane();

    fireEvent.contextMenu((await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: NEW_GROUP }));
    const docx = await screen.findByRole("menuitem", { name: "DOCX 文档" });
    const xlsx = screen.getByRole("menuitem", { name: "XLSX 工作表" });
    expect(docx.querySelector(".ui-menu-icon img")?.getAttribute("src")).toBe(docxIcon);
    expect(xlsx.querySelector(".ui-menu-icon img")?.getAttribute("src")).toBe(xlsxIcon);
    expect(xlsx.hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("menuitem", { name: "文件夹" }).querySelector(".ui-menu-icon svg")).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "fw.menu.newMarkdown" }).querySelector(".ui-menu-icon svg")).toBeTruthy();
    expect(bridgeMocks.fsWindowsNewMenuList).toHaveBeenCalledExactlyOnceWith(dir);
    fireEvent.click(docx);

    await waitFor(() => expect(bridgeMocks.fsWindowsNewMenuCreate).toHaveBeenCalledExactlyOnceWith("native-1", 7));
    await waitFor(() => expect(bridgeMocks.fsListDir.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(bridgeMocks.fsCreateFile).not.toHaveBeenCalled();
    expect(bridgeMocks.fsWindowsNewMenuDismiss).not.toHaveBeenCalled();
  });

  it("关闭菜单后释放晚到的 Windows 会话", async () => {
    const dir = "D:\\r11-windows-new-close";
    nativeRuntime.mockReturnValue(true);
    bridgeMocks.fsListDir.mockResolvedValue({ path: dir, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    let complete: ((listing: { session: string; items: [] }) => void) | undefined;
    bridgeMocks.fsWindowsNewMenuList.mockImplementation(() => new Promise((resolve) => { complete = resolve; }));
    hydrateDir(dir);
    renderPane();

    fireEvent.contextMenu((await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty")!);
    await screen.findByRole("menu");
    await waitFor(() => expect(bridgeMocks.fsWindowsNewMenuList).toHaveBeenCalledExactlyOnceWith(dir));
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await act(async () => { complete?.({ session: "late", items: [] }); });

    expect(bridgeMocks.fsWindowsNewMenuDismiss).toHaveBeenCalledExactlyOnceWith("late");
    expect(bridgeMocks.fsWindowsNewMenuCreate).not.toHaveBeenCalled();
  });

  it("入口不重复：空态行与右键菜单各只有一个新建文件夹，点击都进同一对话框", async () => {
    const DIR = "D:\\r11-empty-single-entry";
    bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    hydrateDir(DIR);
    renderPane();

    const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty") as HTMLElement;
    // 空态操作行里同名按钮只能出现一次（不允许重复入口）。
    expect(within(emptyBody).getAllByRole("button", { name: NEW_FOLDER })).toHaveLength(1);

    fireEvent.contextMenu(emptyBody, { clientX: 60, clientY: 70 });
    const menu = await screen.findByRole("menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: NEW_GROUP }));
    expect(await screen.findAllByRole("menuitem", { name: NEW_FOLDER })).toHaveLength(1);

    // 空态行入口打开的是同一个行内新建（只有一处编辑行、不弹 dialog）。
    fireEvent.click(within(emptyBody).getByRole("button", { name: NEW_FOLDER }));
    const input = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.querySelectorAll(".fw-inline-edit-row")).toHaveLength(1);
    expect(input.value).toBe("fw.menu.newFolderName");
  });

  it("创建目录失败：给出错误反馈，不显示成功、不刷新目录", async () => {
    const DIR = "D:\\r11-empty-create-fail";
    bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, hasMore: false, nextOffset: 0, entries: [] });
    bridgeMocks.fsCreateDir.mockRejectedValueOnce(new Error("拒绝访问"));
    hydrateDir(DIR);
    renderPane();

    const emptyBody = (await screen.findByText(EMPTY_DIR_TEXT)).closest(".fw-body-empty") as HTMLElement;
    const listCallsAfterRender = bridgeMocks.fsListDir.mock.calls.length;

    fireEvent.click(within(emptyBody).getByRole("button", { name: NEW_FOLDER }));
    const input = (await screen.findByDisplayValue("fw.menu.newFolderName")) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "失败目录" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(bridgeMocks.fsCreateDir).toHaveBeenCalledWith(DIR, "失败目录"));
    expect((await screen.findByRole("alert")).textContent).toBe("拒绝访问");
    expect((screen.getByDisplayValue("失败目录") as HTMLInputElement).value).toBe("失败目录");
    // 失败不得伪装成功，也不触发目录刷新。
    expect(useUiStore.getState().toast?.message).not.toBe("fw.report.created:失败目录");
    expect(bridgeMocks.fsListDir.mock.calls.length).toBe(listCallsAfterRender);
  });

  it("搜索无结果：同样走空白菜单，且不清搜索、不伪造选择", async () => {
    const DIR = "D:\\r11-search";
    bridgeMocks.fsListDir.mockResolvedValue({
      path: DIR,
      truncated: false,
      hasMore: false,
      nextOffset: 0,
      entries: [entry("alpha.txt", "file"), entry("beta.txt", "file")],
    });
    hydrateDir(DIR);
    renderPane();

    await screen.findByText("alpha.txt");
    act(() => {
      useFilesWorkspaceStore.getState().patchTab("pane-1", "tab-1", { search: "没有这个文件" });
    });
    const emptyBody = (await screen.findByText(NO_MATCH_TEXT)).closest(".fw-body-empty") as HTMLElement;

    // 搜索按现行口径清空选区（批量操作不得作用于不可见文件）；右键空白不能再造出选择。
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]).toBeUndefined();

    const ev = createEvent.contextMenu(emptyBody, { clientX: 150, clientY: 160 });
    fireEvent(emptyBody, ev);
    expect(ev.defaultPrevented).toBe(true);

    await screen.findByRole("menu");
    const labels = menuLabels();
    expect(labels).toContain(NEW_GROUP);
    expect(labels).toContain(REFRESH);

    const tab = useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0];
    expect(tab.search).toBe("没有这个文件");
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]).toBeUndefined();
  });
});

describe("B 正常目录列表空白处右键（原行为回归）", () => {
  it("从目录右键设置按类型分组，可折叠组并切换网格", async () => {
    const DIR = "D:\\r11-groups";
    bridgeMocks.fsListDir.mockResolvedValue({
      path: DIR, hasMore: false, entries: [
        { ...entry("readme.md", "file"), ext: "md" },
        { ...entry("program.exe", "file"), ext: "exe" },
        entry("sub", "dir"),
      ],
    });
    hydrateDir(DIR);
    const { container } = renderPane();
    await screen.findByText("readme.md");
    fireEvent.contextMenu(container.querySelector(".fw-body")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.group.menu" }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "fw.sort.type" }));
    await waitFor(() => expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].groupField).toBe("type"));
    const markdownGroup = await screen.findByRole("button", { name: /^MD / });
    expect(markdownGroup.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(markdownGroup);
    expect(markdownGroup.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("readme.md")).toBeNull();
    expect(screen.getByText("program.exe")).toBeTruthy();

    fireEvent.contextMenu(container.querySelector(".fw-body")!);
    fireEvent.click(await screen.findByRole("menuitem", { name: VIEW }));
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "fw.pane.viewGridLarge" }));
    await waitFor(() => expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0]).toMatchObject({
      viewMode: "grid", gridSize: "large", groupField: "type",
    }));
    expect(container.querySelector(".fw-grid .fw-group-heading")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^MD / }));
    expect(await screen.findByText("readme.md")).toBeTruthy();
  });

  it("仍使用目录空白菜单，不因空态修复而改变", async () => {
    const DIR = "D:\\r11-normal";
    bridgeMocks.fsListDir.mockResolvedValue({
      path: DIR,
      truncated: false,
      hasMore: false,
      nextOffset: 0,
      entries: [entry("readme.md", "file"), entry("sub", "dir")],
    });
    hydrateDir(DIR);
    const { container } = renderPane();

    await screen.findByText("readme.md");
    const body = container.querySelector(".fw-body") as HTMLElement;
    expect(body).toBeTruthy();

    const ev = createEvent.contextMenu(body, { clientX: 300, clientY: 320 });
    fireEvent(body, ev);
    expect(ev.defaultPrevented).toBe(true);

    await screen.findByRole("menu");
    const labels = menuLabels();
    expect(labels).toContain(NEW_GROUP);
    expect(labels).toContain(VIEW);
    expect(labels).toContain(REFRESH);
    expect(labels).not.toContain(ENTER);
  });
});

describe("A 文件夹条目右键", () => {
  it("仍走 onEntryContextMenu：识别为文件夹并给出条目菜单", async () => {
    const DIR = "D:\\r11-entries";
    bridgeMocks.fsListDir.mockResolvedValue({
      path: DIR,
      truncated: false,
      hasMore: false,
      nextOffset: 0,
      entries: [entry("empty-sub", "dir"), entry("note.txt", "file")],
    });
    hydrateDir(DIR);
    renderPane();

    const row = (await screen.findByText("empty-sub")).closest("[data-fw-path]") as HTMLElement;
    expect(row).toBeTruthy();
    const ev = createEvent.contextMenu(row, { clientX: 40, clientY: 60 });
    fireEvent(row, ev);
    expect(ev.defaultPrevented).toBe(true);

    await screen.findByRole("menu");
    const labels = menuLabels();
    expect(labels).toContain(ENTER);
    expect(labels).toContain("fw.menu.copy");
    expect(labels).toContain("fw.menu.cut");
    expect(labels).toContain("fw.menu.rename");
    expect(labels).toContain("fw.menu.delete");
    // 条目菜单不能退化成目录内容区菜单。
    expect(labels).not.toContain(NEW_FOLDER);
    expect(labels).not.toContain(NEW_GROUP);
    // 右键未选项会把该项设为唯一选择（既有行为）。
    expect(useFilesWorkspaceStore.getState().selection["pane-1"]?.paths).toEqual([`${DIR}\\empty-sub`]);
    // 不复制真正空窗格菜单。
    expect(labels).not.toContain(BROWSE_FOLDER);
  });
});

describe("D 真·空窗格（tabs=[]）不被误当成空目录", () => {
  it("不渲染 .fw-body-empty，右键仍走空窗格专用菜单", async () => {
    hydrateEmptyPane();
    const { container } = renderPane();

    const blank = (await screen.findByText("fw.pane.noDir")).closest(".fw-empty-pane") as HTMLElement;
    expect(blank).toBeTruthy();
    expect(container.querySelector(".fw-body-empty")).toBeNull();

    const ev = createEvent.contextMenu(blank, { clientX: 20, clientY: 30 });
    fireEvent(blank, ev);
    expect(ev.defaultPrevented).toBe(true);

    await screen.findByRole("menu");
    const labels = menuLabels();
    expect(labels).toContain(BROWSE_FOLDER);
    expect(labels).toContain("fw.pane.inputPath");
    // 空窗格没有目录内容区，不能出现新建文件夹。
    expect(labels).not.toContain(NEW_FOLDER);
  });
});

describe("行尾空白带等同目录空白（2026-11-29 验收补充）", () => {
  const TRAIL_DIR = "D:\\r11-trail";

  it("行右预留带右键打开目录空白菜单，而不是行菜单", async () => {
    bridgeMocks.fsListDir.mockResolvedValue({
      path: TRAIL_DIR,
      truncated: false,
      hasMore: false,
      nextOffset: 1,
      entries: [entry("alpha.txt", "file")],
    });
    hydrateDir(TRAIL_DIR);
    renderPane();

    const row = (await screen.findAllByText("alpha.txt"))
      .find((node) => node.closest("[data-fw-path]"))!
      .closest("[data-fw-path]") as HTMLElement;
    vi.spyOn(row, "getBoundingClientRect").mockReturnValue({
      left: 0,
      top: 0,
      right: 300,
      bottom: 26,
      width: 300,
      height: 26,
      x: 0,
      y: 0,
      toJSON: () => {},
    } as DOMRect);

    // 右预留带内（右缘 10px）右键：与内容区空白共用同一套目录空白菜单。
    fireEvent.contextMenu(row, { clientX: 290, clientY: 13 });
    await screen.findByRole("menu");
    const labels = menuLabels();
    expect(labels).toContain(NEW_GROUP);
    expect(labels).toContain("fw.menu.refresh");
    // 不是行菜单（文件行的「打开」类条目不出现）。
    expect(labels).not.toContain("fw.menu.open");
  });

  it("文件夹右键菜单提供「粘贴到此文件夹」，点击派发目标目录事件（FW-FILE-003）", async () => {
    // 系统侧有文件载荷：粘贴菜单项保持可用（双来源可用性）。
    bridgeMocks.clipboardReadFilesForPaste.mockResolvedValue({
      sequence: 1,
      files: ["C:\\outside\\capture.png"],
    });
    bridgeMocks.fsListDir.mockResolvedValue({
      path: TRAIL_DIR,
      truncated: false,
      hasMore: false,
      nextOffset: 2,
      entries: [entry("alpha.txt", "file"), entry("beta", "dir")],
    });
    hydrateDir(TRAIL_DIR);
    renderPane();

    const row = (await screen.findAllByText("beta"))
      .find((node) => node.closest("[data-fw-path]"))!
      .closest("[data-fw-path]") as HTMLElement;
    fireEvent.contextMenu(row, { clientX: 20, clientY: 20 });
    const menu = await screen.findByRole("menu");
    const pasteTo = within(menu)
      .getAllByRole("menuitem")
      .find((el) => el.textContent === "fw.menu.pasteToFolder") as HTMLElement;
    expect(pasteTo).toBeTruthy();

    const dispatched: Array<CustomEvent<{ targetDir?: string }>> = [];
    const listener = (e: Event) => dispatched.push(e as CustomEvent<{ targetDir?: string }>);
    window.addEventListener("taskdock-fw-transfer-to", listener);
    try {
      fireEvent.click(pasteTo);
      await waitFor(() => expect(dispatched).toHaveLength(1));
      expect(dispatched[0].detail?.targetDir).toBe(`${TRAIL_DIR}\\beta`);
    } finally {
      window.removeEventListener("taskdock-fw-transfer-to", listener);
    }
  });
});
