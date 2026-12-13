/**
 * @vitest-environment jsdom
 *
 * 地址栏命令入口与空白处终端入口（A1/A2）：
 * - Ctrl+L 聚焦并全选路径；鼠标点击进入不强选；
 * - Enter 把输入分流成「路径导航 / 终端命令 / 保持 / 上一级 / 拒绝」，不越权执行；
 * - 建议层只用白名单命令，Escape 先收建议再取消编辑，点击建议不因 blur 丢失；
 * - 目录空白处菜单提供「在此文件夹中打开终端」，目标固定为当前窗格目录。
 *
 * 这里只断言**组件契约**（调用哪个 Bridge、传什么参数、是否导航）；
 * 真实终端窗口与工作目录由 Windows Dev 原生验收覆盖。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const copyText = vi.hoisted(() => vi.fn(async (_text: string) => true));
vi.mock("../../lib/clipboard", () => ({ copyText }));

const bridgeMocks = vi.hoisted(() => ({
  fsDeleteJobStart: vi.fn(),
  fsOpen: vi.fn(),
  fsOpenTerminal: vi.fn(async () => {}),
  fsOpenWith: vi.fn(),
  fsReveal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsStat: vi.fn(),
  fsProbeDirectory: vi.fn(),
  fsCreateDir: vi.fn(),
  fsCreateFile: vi.fn(),
  fsRename: vi.fn(),
  shelfAddPaths: vi.fn(),
  clipboardReadFilesForPaste: vi.fn(async () => null),
  fsListDir: vi.fn(),
  fsDirSignature: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(async () => null) }));
vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";
import { __resetDirCacheForTests } from "../../lib/filesWorkspace/dirCache";
import { FW_EVENT } from "../../lib/filesWorkspace/events";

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

const DIR = "D:\\work\\alpha";
const OTHER = "D:\\work\\beta";

function hydrateDirTab(path = DIR, tabId = "t1"): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId, path }], activeTabId: tabId }],
      activePaneId: "pane-1",
    },
    "global",
  );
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

function pathInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(".fw-path-input");
  expect(input).not.toBeNull();
  return input!;
}

/** Ctrl+L：面板派发事件 → 本窗格进入编辑态。 */
function openViaCtrlL(): HTMLInputElement {
  act(() => {
    window.dispatchEvent(new CustomEvent(FW_EVENT.focusPath, { detail: "pane-1" }));
  });
  return pathInput();
}

beforeEach(() => {
  __resetDirCacheForTests();
  memSettings.settings = {};
  copyText.mockClear();
  for (const mock of Object.values(bridgeMocks)) mock.mockClear();
  bridgeMocks.fsOpenTerminal.mockResolvedValue(undefined);
  bridgeMocks.fsProbeDirectory.mockImplementation(async (path: string) => ({
    path,
    status: "ok",
  }));
  bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, entries: [] });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  hydrateDirTab();
});

afterEach(async () => {
  cleanup();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("地址栏最近目录导航", () => {
  it("最近目录已不存在时保留当前路径、前进历史和最近目录", async () => {
    const missing = "D:\\work\\missing-recent";
    const state = useFilesWorkspaceStore.getState();
    state.openInPane("pane-1", OTHER, "replace");
    state.navigate("pane-1", "back");
    useFilesWorkspaceStore.setState({ recentDirs: [missing] });
    const before = useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0];
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ path: missing, status: "notFound" });

    renderPane();
    fireEvent.click(screen.getByRole("button", { name: "fw.pane.recentDirs" }));
    const recentEntry = await screen.findByText("missing-recent");
    await act(async () => {
      recentEntry.click();
    });

    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(missing);
    const after = useFilesWorkspaceStore.getState();
    expect(after.panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(after.panes["pane-1"].tabs[0].history).toEqual(before.history);
    expect(after.panes["pane-1"].tabs[0].historyIndex).toBe(before.historyIndex);
    expect(after.recentDirs).toEqual([missing]);
  });

  it("验证最近目录期间切换路径后，忽略迟到的成功结果", async () => {
    const recentPath = "D:\\work\\late-recent";
    let finishProbe!: (result: { path: string; status: string }) => void;
    const probe = new Promise<{ path: string; status: string }>((resolve) => {
      finishProbe = resolve;
    });
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(probe);
    useFilesWorkspaceStore.setState({ recentDirs: [recentPath] });

    renderPane();
    fireEvent.click(screen.getByRole("button", { name: "fw.pane.recentDirs" }));
    fireEvent.click(await screen.findByText("late-recent"));
    await waitFor(() => expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledWith(recentPath));

    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", OTHER, "replace");
    });
    const snapshot = useFilesWorkspaceStore.getState();
    const current = snapshot.panes["pane-1"].tabs[0];
    expect(current.path).toBe(OTHER);

    await act(async () => {
      finishProbe({ path: recentPath, status: "ok" });
      await probe;
    });

    const after = useFilesWorkspaceStore.getState();
    expect(after.panes["pane-1"].tabs[0]).toEqual(current);
    expect(after.recentDirs).toEqual(snapshot.recentDirs);
  });
});

describe("地址栏复制当前目录路径", () => {
  it("位于路径输入框和最近目录之间，复制当前目录而不是未提交的输入", async () => {
    useFilesWorkspaceStore.setState({ recentDirs: [OTHER] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    const copy = screen.getByRole("button", { name: "fw.menu.copyCurrentPath" });
    const recent = screen.getByRole("button", { name: "fw.pane.recentDirs" });
    expect(input.closest(".fw-crumbs")?.nextElementSibling).toBe(copy);
    expect(copy.nextElementSibling).toBe(recent);
    fireEvent.click(copy);
    await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith(DIR));
    expect(bridgeMocks.fsProbeDirectory).not.toHaveBeenCalled();
  });

  it("最近目录为空时仍可复制路径", async () => {
    useFilesWorkspaceStore.setState({ recentDirs: [] });
    renderPane();
    expect(screen.queryByRole("button", { name: "fw.pane.recentDirs" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "fw.menu.copyCurrentPath" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledExactlyOnceWith(DIR));
  });
});

describe("文件拖入路径栏", () => {
  it("切到窗口外取文件不清空路径，窗口内离开输入框仍按原行为关闭", () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    expect(input.closest("[data-fw-address-drop]")).not.toBeNull();
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    try {
      fireEvent.focusOut(input, { relatedTarget: null });
      expect(pathInput().value).toBe(OTHER);
      hasFocus.mockReturnValue(true);
      fireEvent.focusOut(input, { relatedTarget: screen.getByRole("button", { name: "fw.pane.refresh" }) });
      expect(document.querySelector(".fw-path-input")).toBeNull();
      expect(bridgeMocks.fsProbeDirectory).not.toHaveBeenCalled();
    } finally { hasFocus.mockRestore(); }
  });
});

describe("Ctrl+L 进入编辑态", () => {
  it("聚焦并全选当前路径", async () => {
    renderPane();
    const input = openViaCtrlL();
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.value).toBe(DIR);
    expect(input.selectionStart).toBe(0);
    expect(input.selectionEnd).toBe(DIR.length);
  });

  it("点击面包屑进入编辑态时不全选（保留光标习惯）", async () => {
    renderPane();
    const crumbs = document.querySelector(".fw-crumbs-inner");
    expect(crumbs).not.toBeNull();
    fireEvent.click(crumbs!);
    const input = pathInput();
    expect(input.value).toBe(DIR);
    expect(input.selectionStart).toBe(input.selectionEnd);
  });
});

describe("Enter 分流", () => {
  it("cmd → 在当前目录开 CMD，且不导航", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "cmd" } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledTimes(1));
    expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "cmd");
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(document.querySelector(".fw-path-input")).toBeNull();
  });

  it("pwsh / wt 分别传受限枚举", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "pwsh" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "pwsh"));

    const again = openViaCtrlL();
    fireEvent.change(again, { target: { value: "wt.exe" } });
    fireEvent.keyDown(again, { key: "Enter" });
    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "wt"));
  });

  it("绝对路径 → 先探测成功、再导航，不调用终端", async () => {
    bridgeMocks.fsListDir.mockResolvedValue({ path: OTHER, truncated: false, entries: [] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(OTHER),
    );
    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledExactlyOnceWith(OTHER);
    expect(bridgeMocks.fsOpenTerminal).not.toHaveBeenCalled();
  });

  it(".. → 上一级，不调用终端", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: ".." } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe("D:\\work"),
    );
    expect(bridgeMocks.fsOpenTerminal).not.toHaveBeenCalled();
  });

  it("未知程序名 → 行内错误，不执行也不导航", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "notepad" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("fw.address.error.invalidPath")).toBeTruthy();
    expect(bridgeMocks.fsOpenTerminal).not.toHaveBeenCalled();
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
    // 输入保留，允许继续编辑。
    expect(pathInput().value).toBe("notepad");
  });

  it("cmd /c dir → 拒绝参数，不执行", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "cmd /c dir" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("fw.address.error.unsupportedCommand")).toBeTruthy();
    expect(bridgeMocks.fsOpenTerminal).not.toHaveBeenCalled();
    expect(pathInput().value).toBe("cmd /c dir");
  });
});

describe("建议层", () => {
  it("输入命令前缀展示白名单候选，方向键移动，Enter 执行高亮项", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "p" } });

    const pop = await screen.findByTestId("fw-path-pop");
    expect(pop.getAttribute("role")).toBe("listbox");
    expect(screen.getByText("fw.address.powershell")).toBeTruthy();
    expect(screen.getByText("fw.address.pwsh")).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "pwsh"));
  });

  it("Escape 先收建议，再次 Escape 取消编辑", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "cmd" } });
    expect(screen.getByTestId("fw-path-pop")).toBeTruthy();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByTestId("fw-path-pop")).toBeNull();
    expect(document.querySelector(".fw-path-input")).not.toBeNull();

    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".fw-path-input")).toBeNull();
    // 取消编辑不改变目录。
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
  });

  it("点击建议项启动对应终端（mousedown 阻止失焦卸载）", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "c" } });
    const item = await screen.findByText("fw.address.cmd");
    fireEvent.mouseDown(item);
    fireEvent.click(item);

    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, "cmd"));
  });

  it("路径输入不出现建议层", async () => {
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "D:\\" } });
    expect(screen.queryByTestId("fw-path-pop")).toBeNull();
  });
});

describe("地址栏提交事务（R2 / NAV-R2）", () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }

  it("不存在的目录：不导航、不改历史/最近目录、保留输入并显示原因", async () => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({
      path: "D:\\work\\missing",
      status: "notFound",
    });
    const before = useFilesWorkspaceStore.getState();
    const tabBefore = before.panes["pane-1"].tabs[0];
    const recentBefore = [...before.recentDirs];
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "D:\\work\\missing" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("fw.address.error.notFound")).toBeTruthy();
    const after = useFilesWorkspaceStore.getState();
    expect(after.panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(after.panes["pane-1"].tabs[0].history).toEqual(tabBefore.history);
    expect(after.panes["pane-1"].tabs[0].historyIndex).toBe(tabBefore.historyIndex);
    expect(after.recentDirs).toEqual(recentBefore);
    expect(pathInput().value).toBe("D:\\work\\missing");
  });

  it.each([
    ["notDir", "fw.address.error.notDir"],
    ["denied", "fw.address.error.denied"],
    ["unreachable", "fw.address.error.unreachable"],
    ["unreadable", "fw.address.error.unreadable"],
    ["invalid", "fw.address.error.invalidPath"],
  ])("探测 %s：不导航并显示 %s", async (status, key) => {
    bridgeMocks.fsProbeDirectory.mockResolvedValueOnce({ path: OTHER, status });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText(key)).toBeTruthy();
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(pathInput().value).toBe(OTHER);
  });

  it("探测 IPC 抛错：保留输入与状态，不伪装成功", async () => {
    bridgeMocks.fsProbeDirectory.mockRejectedValueOnce(new Error("ipc failed"));
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(await screen.findByText("fw.address.error.unreadable")).toBeTruthy();
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(pathInput().value).toBe(OTHER);
  });

  it("探测期间再次 Enter 只提交一次", async () => {
    const pending = deferred<{ path: string; status: string }>();
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(pending.promise);
    bridgeMocks.fsListDir.mockResolvedValue({ path: OTHER, truncated: false, entries: [] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ path: OTHER, status: "ok" });
    });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(OTHER),
    );
    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledTimes(1);
  });

  it("探测期间显示处理中", async () => {
    const pending = deferred<{ path: string; status: string }>();
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(pending.promise);
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });

    const pop = await screen.findByTestId("fw-path-pop");
    expect(pop.getAttribute("role")).toBe("status");
    expect(pop.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByText("fw.address.checking")).toBeTruthy();
    await act(async () => {
      pending.resolve({ path: OTHER, status: "notFound" });
    });
  });

  it("探测期间 Escape：探测成功后也不导航", async () => {
    const pending = deferred<{ path: string; status: string }>();
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(pending.promise);
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(document.querySelector(".fw-path-input")).toBeNull();

    await act(async () => {
      pending.resolve({ path: OTHER, status: "ok" });
    });
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(DIR);
    expect(useFilesWorkspaceStore.getState().recentDirs).toEqual([]);
  });

  it("探测期间切换标签：旧结果不落到新标签", async () => {
    const pending = deferred<{ path: string; status: string }>();
    bridgeMocks.fsProbeDirectory.mockReturnValueOnce(pending.promise);
    bridgeMocks.fsListDir.mockResolvedValue({ path: OTHER, truncated: false, entries: [] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: "D:\\work\\stale" } });
    fireEvent.keyDown(input, { key: "Enter" });

    // 新标签：新目录（activeTabId 变化 → 事务身份作废）
    act(() => {
      useFilesWorkspaceStore.getState().openInPane("pane-1", OTHER, "newTab");
    });
    const activePath = () => {
      const pane = useFilesWorkspaceStore.getState().panes["pane-1"];
      return pane.tabs.find((item) => item.tabId === pane.activeTabId)?.path;
    };
    expect(activePath()).toBe(OTHER);

    await act(async () => {
      pending.resolve({ path: "D:\\work\\stale", status: "ok" });
    });
    expect(activePath()).toBe(OTHER);
    expect(
      useFilesWorkspaceStore.getState().panes["pane-1"].tabs.some(
        (item) => item.path === "D:\\work\\stale",
      ),
    ).toBe(false);
  });

  it("失败后可直接改成正确路径重试成功", async () => {
    bridgeMocks.fsProbeDirectory
      .mockResolvedValueOnce({ path: OTHER, status: "notFound" })
      .mockResolvedValueOnce({ path: OTHER, status: "ok" });
    bridgeMocks.fsListDir.mockResolvedValue({ path: OTHER, truncated: false, entries: [] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(await screen.findByText("fw.address.error.notFound")).toBeTruthy();

    fireEvent.change(pathInput(), { target: { value: OTHER } });
    fireEvent.keyDown(pathInput(), { key: "Enter" });
    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(OTHER),
    );
    expect(bridgeMocks.fsProbeDirectory).toHaveBeenCalledTimes(2);
  });
});

describe("目录空白处终端入口（A2）", () => {
  it("空白处菜单提供「在此文件夹中打开终端」，目标为当前目录", async () => {
    renderPane();
    // 目录内容区在首次列目录完成后才渲染（loading → empty）。
    const body = await waitFor(() => {
      const node = document.querySelector(".fw-body-empty");
      expect(node).not.toBeNull();
      return node as HTMLElement;
    });
    fireEvent.contextMenu(body);

    const item = await screen.findByText("fw.menu.openTerminalHere");
    fireEvent.click(item);
    fireEvent.click(await screen.findByRole("menuitem", { name: "fw.menu.defaultTerminal" }));
    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR));
  });
});
