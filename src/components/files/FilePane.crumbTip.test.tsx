/**
 * @vitest-environment jsdom
 *
 * 地址栏面包屑提示契约：
 * - 整条地址栏的完整路径只走全局提示条（data-tip），不挂原生 title；
 * - 段按钮的提示路径不带尾部分隔符。
 *
 * 与 `FilePane.addressBar.test.tsx` 共用同一套 Bridge mock 与渲染脚手架，
 * 单独成文件是为了让「提示条」契约有独立的失败定位。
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

describe("面包屑提示", () => {
  it("整条地址栏的完整路径走全局提示条，不挂原生 title", async () => {
    renderPane();
    const crumbs = await waitFor(() => {
      const el = document.querySelector(".fw-crumbs-inner");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(crumbs.getAttribute("data-tip")).toBe(DIR);
    // 原生 title 会与全局气泡同时出现（系统提示叠在下方），必须不挂。
    expect(crumbs.hasAttribute("title")).toBe(false);
  });

  it("段提示的路径不带尾部分隔符（`D:\\work\\alpha\\` 会多出一个反斜杠）", async () => {
    renderPane();
    const last = await waitFor(() => {
      const el = Array.from(document.querySelectorAll<HTMLElement>(".fw-crumb")).find(
        (crumb) => crumb.textContent === "alpha",
      );
      expect(el).toBeTruthy();
      return el as HTMLElement;
    });
    expect(last.getAttribute("data-tip")).toBe(DIR);
  });
});
