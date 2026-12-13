/**
 * @vitest-environment jsdom
 *
 * 空窗格、空白标签和打开目录时的窗格关闭行为。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

const dialogMock = vi.hoisted(() => ({ open: vi.fn() }));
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

vi.mock("@tauri-apps/plugin-dialog", () => dialogMock);
vi.mock("../../lib/bridge", () => bridgeMocks);
vi.mock("../../hooks/useLocale", () => ({
  useLocale: () => ({ t: (key: string) => key, locale: "zh-CN" }),
}));

import FilePane from "./FilePane";
import { useFilesWorkspaceStore } from "../../store/useFilesWorkspaceStore";
import { MAX_TABS_PER_PANE } from "../../lib/filesWorkspace/model";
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

// 测试 mock 的 useLocale 为 identity（t(key)=key），断言直接用 locale key。
const CLOSE_LABEL = "fw.pane.close";
const CLOSE_EMPTY_LABEL = "fw.pane.closeEmptyPane";
const START = "D:\\origin\\Proj";

type SeedTab = { tabId: string; path: string; openedPath?: string; history?: string[] };
type SeedPane = { paneId: string; tabs: SeedTab[]; activeTabId: string | null };

/** 用最小持久化状态建立单窗格 / 双窗格布局。 */
function hydrateLayout(panes: SeedPane[], activePaneId = "pane-1"): void {
  const tree =
    panes.length === 1
      ? { type: "pane", paneId: panes[0].paneId }
      : {
          type: "split",
          id: "s1",
          direction: "horizontal",
          ratio: 0.5,
          first: { type: "pane", paneId: panes[0].paneId },
          second: { type: "pane", paneId: panes[1].paneId },
        };
  useFilesWorkspaceStore.getState().hydrate({ tree, panes, activePaneId } as never, "global");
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

const emptyPane = (paneId: string): SeedPane => ({ paneId, tabs: [], activeTabId: null });
const dirPane = (paneId: string, tabId: string, path: string): SeedPane => ({
  paneId,
  tabs: [{ tabId, path }],
  activeTabId: tabId,
});

beforeEach(() => {
  memSettings.settings = {};
  bridgeMocks.fsListDir.mockResolvedValue({ path: START, truncated: false, entries: [] });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("A 真·空窗格（tabs=[]）", () => {
  it("点击顶部关闭后移除空窗格", async () => {
    hydrateLayout([
      emptyPane("pane-1"),
      dirPane("pane-2", "t2", "D:\\other"),
    ]);
    renderPane();

    const button = (await screen.findByLabelText(CLOSE_LABEL)) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("data-tip")).toBe(CLOSE_LABEL);
    fireEvent.click(button);
    expect(useFilesWorkspaceStore.getState().panes["pane-1"]).toBeUndefined();
    expect(useFilesWorkspaceStore.getState().activePaneId).toBe("pane-2");
  });

  it("只有一个窗格时关闭按钮禁用，提示至少保留一个区域", async () => {
    hydrateLayout([emptyPane("pane-1")]);
    renderPane();

    const button = (await screen.findByLabelText(CLOSE_LABEL)) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("data-tip")).toBe("fw.pane.closeLast");
  });

  it("右键菜单含打开文件夹 / 输入路径 / 关闭空窗格", async () => {
    hydrateLayout([
      emptyPane("pane-1"),
      dirPane("pane-2", "t2", "D:\\other"),
    ]);
    const { container } = renderPane();

    const blank = container.querySelector(".fw-empty-pane") as HTMLElement;
    expect(blank).toBeTruthy();
    fireEvent.contextMenu(blank, { clientX: 12, clientY: 24 });

    await screen.findByRole("menu");
    const labels = screen.getAllByRole("menuitem").map((el) => el.textContent ?? "");
    expect(labels).toContain("fw.pane.browseFolder");
    expect(labels).toContain("fw.pane.inputPath");
    expect(labels).toContain(CLOSE_EMPTY_LABEL);
  });

  it("只有一个窗格时右键菜单的关闭项禁用", async () => {
    hydrateLayout([emptyPane("pane-1")]);
    const { container } = renderPane();

    fireEvent.contextMenu(container.querySelector(".fw-empty-pane") as HTMLElement, {
      clientX: 12,
      clientY: 24,
    });
    await screen.findByRole("menu");
    const closeItem = screen
      .getAllByRole("menuitem")
      .find((el) => el.textContent === CLOSE_EMPTY_LABEL) as HTMLElement;
    expect(closeItem).toBeTruthy();
    expect(closeItem.getAttribute("aria-disabled")).toBe("true");
  });
});

describe("B 空白标签（tabs>0 但无有效 dirPath）", () => {
  it("同时显示窗格关闭与标签关闭按钮，最后一个窗格的关闭入口禁用", async () => {
    hydrateLayout([
      {
        paneId: "pane-1",
        tabs: [{ tabId: "t1", path: "", openedPath: START, history: [] }],
        activeTabId: "t1",
      },
    ]);
    renderPane();

    expect(await screen.findByText("Proj")).toBeTruthy();
    expect((screen.getByRole("button", { name: CLOSE_LABEL }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole("tab").querySelector(".fw-tab-close")).toBeTruthy();
  });

  it("标签提示为「名称 + 完整起始路径」两行，且只走全局提示条", async () => {
    hydrateLayout([
      {
        paneId: "pane-1",
        tabs: [{ tabId: "t1", path: "", openedPath: START, history: [] }],
        activeTabId: "t1",
      },
    ]);
    renderPane();

    const label = await screen.findByText("Proj");
    expect(label.getAttribute("data-tip")).toBe(`Proj\n${START}`);
    // 原生 title 会与全局提示条同时出现（浏览器默认气泡叠在下方），必须不挂。
    expect(label.hasAttribute("title")).toBe(false);
  });

  it("空白标签无法转移时显示容量对话框，取消保留窗格和标签", async () => {
    hydrateLayout([
      dirPane("pane-1", "t1", ""),
      {
        paneId: "pane-2",
        tabs: Array.from({ length: MAX_TABS_PER_PANE }, (_, index) => ({
          tabId: `full-${index}`,
          path: `D:\\other\\${index}`,
        })),
        activeTabId: "full-0",
      },
    ]);
    renderPane();

    fireEvent.click(screen.getByRole("button", { name: CLOSE_LABEL }));
    await screen.findByRole("dialog", { name: "fw.dialog.closePaneTitle" });
    fireEvent.click(screen.getByRole("button", { name: "common.cancel" }));
    expect(useFilesWorkspaceStore.getState().panes["pane-1"].tabs[0].tabId).toBe("t1");
  });
});

describe("C 已打开目录", () => {
  it("窗格关闭按钮位于滚动标签栏之外，关闭后将标签转移到剩余窗格", async () => {
    hydrateLayout([
      dirPane("pane-1", "t1", START),
      dirPane("pane-2", "t2", "C:\\Downloads"),
    ]);
    bridgeMocks.fsListDir.mockResolvedValue({
      path: START,
      truncated: false,
      entries: [{ name: "visible.txt", kind: "file", sizeBytes: 1, modifiedMs: 1 }],
    });
    renderPane();
    await screen.findByText("visible.txt");

    const button = screen.getByRole("button", { name: CLOSE_LABEL });
    expect(screen.getByRole("tablist").contains(button)).toBe(false);
    button.focus();
    expect(fireEvent.keyDown(button, { key: "Enter", code: "Enter" })).toBe(true);
    expect(bridgeMocks.fsOpen).not.toHaveBeenCalled();
    fireEvent.click(button);

    const state = useFilesWorkspaceStore.getState();
    expect(state.panes["pane-1"]).toBeUndefined();
    expect(state.panes["pane-2"].tabs.map((tab) => tab.path)).toEqual(["C:\\Downloads", START]);
    expect(state.activePaneId).toBe("pane-2");
  });
});
