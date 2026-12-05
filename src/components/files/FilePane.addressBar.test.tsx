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

const bridgeMocks = vi.hoisted(() => ({
  fsDeleteJobStart: vi.fn(),
  fsOpen: vi.fn(),
  fsOpenTerminal: vi.fn(async () => {}),
  fsOpenWith: vi.fn(),
  fsReveal: vi.fn(),
  fsShowProperties: vi.fn(),
  fsStat: vi.fn(),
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
  for (const mock of Object.values(bridgeMocks)) mock.mockClear();
  bridgeMocks.fsOpenTerminal.mockResolvedValue(undefined);
  bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, entries: [] });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  hydrateDirTab();
});

afterEach(async () => {
  cleanup();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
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

  it("绝对路径 → 只导航，不调用终端", async () => {
    bridgeMocks.fsListDir.mockResolvedValue({ path: OTHER, truncated: false, entries: [] });
    renderPane();
    const input = openViaCtrlL();
    fireEvent.change(input, { target: { value: OTHER } });
    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].path).toBe(OTHER),
    );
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
    await waitFor(() => expect(bridgeMocks.fsOpenTerminal).toHaveBeenCalledWith(DIR, undefined));
  });
});
