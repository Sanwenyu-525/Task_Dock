/**
 * @vitest-environment jsdom
 *
 * R14.2 目录内嵌检查器插槽（`renderInspector`）：
 * - 提供插槽时，检查器渲染在 `.fw-pane-body` 内 —— 目录窗格的一部分，
 *   而不是工作区右侧的独立列（同一个 `.fw-pane` 卡片之内）；
 * - 不提供插槽时，主体里只有 `.fw-pane-content`，不留空占位；
 * - 主体实测宽度经 ResizeObserver 上报给插槽，作为内联宽度钳制的依据。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";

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
import { bindSettingsStore, __flushFilesWorkspaceWrites } from "../../lib/filesWorkspace/persist";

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

const DIR = "D:\\demo";

/** ResizeObserver 桩：记录回调，便于用受控宽度触发「主体尺寸变化」。 */
let observerCallbacks: ResizeObserverCallback[] = [];

function hydrateSinglePane(): void {
  useFilesWorkspaceStore.getState().hydrate(
    {
      tree: { type: "pane", paneId: "pane-1" },
      panes: [{ paneId: "pane-1", tabs: [{ tabId: "t1", path: DIR }], activeTabId: "t1" }],
      activePaneId: "pane-1",
    } as never,
    "global",
  );
}

function renderPane(renderInspector?: (availableWidth: number) => ReactNode) {
  return render(
    <FilePane
      paneId="pane-1"
      active
      pageActive
      onHoverZone={() => {}}
      dropHint={null}
      layoutEditMode={false}
      projectRoot={null}
      renderInspector={renderInspector}
    />,
  );
}

beforeEach(() => {
  memSettings.settings = {};
  observerCallbacks = [];
  bridgeMocks.fsListDir.mockResolvedValue({ path: DIR, truncated: false, entries: [] });
  bridgeMocks.fsDirSignature.mockResolvedValue({ exists: true, isDir: true, modifiedMs: 1 });
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
    constructor(callback: ResizeObserverCallback) {
      observerCallbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as unknown as { ResizeObserver?: unknown }).ResizeObserver;
  await useFilesWorkspaceStore.getState().flushPending();
  await __flushFilesWorkspaceWrites();
});

describe("目录内嵌检查器", () => {
  it("插槽渲染在窗格主体内，而不是工作区右侧的独立列", () => {
    hydrateSinglePane();
    const { container } = renderPane((width) => (
      <aside data-testid="inspector-slot" data-width={width} />
    ));

    const pane = container.querySelector(".fw-pane") as HTMLElement;
    const body = pane.querySelector(".fw-pane-body") as HTMLElement;
    const slot = body.querySelector('[data-testid="inspector-slot"]') as HTMLElement;

    expect(slot).toBeTruthy();
    // 主体直接子节点顺序：内容列 → 检查器插槽（列表在左、检查器在右）。
    expect(body.children[0].classList.contains("fw-pane-content")).toBe(true);
    expect(body.children[1]).toBe(slot);
    // 检查器不再是 .fw-pane 的同级节点。
    expect(container.querySelector('.fw-pane > [data-testid="inspector-slot"]')).toBeNull();
  });

  it("不提供插槽时主体只有内容列", () => {
    hydrateSinglePane();
    const { container } = renderPane();

    const body = container.querySelector(".fw-pane-body") as HTMLElement;
    expect(body.children).toHaveLength(1);
    expect(body.children[0].classList.contains("fw-pane-content")).toBe(true);
  });

  it("底栏计数在左，文件摘要紧随右侧", () => {
    hydrateSinglePane();
    const { container } = renderPane();

    const footer = container.querySelector(".fw-pane-footer") as HTMLElement;
    expect(footer.children).toHaveLength(2);
    expect(footer.children[0].classList.contains("fw-pane-status")).toBe(true);
    expect(footer.children[0].querySelector(".fw-status-count")).toBeTruthy();
    expect(footer.children[1].classList.contains("fw-details-summary")).toBe(true);
  });

  it("主体宽度经 ResizeObserver 上报给插槽（内联钳制依据）", () => {
    hydrateSinglePane();
    const { container } = renderPane((width) => (
      <aside data-testid="inspector-slot" data-width={width} />
    ));

    const body = container.querySelector(".fw-pane-body") as HTMLElement;
    expect(observerCallbacks.length).toBeGreaterThan(0);

    // jsdom 没有布局：直接给受控宽度，模拟分栏拖拽后的主体尺寸。
    Object.defineProperty(body, "getBoundingClientRect", {
      value: () => ({ width: 1180, height: 640, top: 0, left: 0, right: 1180, bottom: 640, x: 0, y: 0 }),
      configurable: true,
    });
    act(() => {
      for (const callback of observerCallbacks) {
        callback([{ target: body }] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
      }
    });

    const slot = body.querySelector('[data-testid="inspector-slot"]') as HTMLElement;
    expect(slot.getAttribute("data-width")).toBe("1180");
  });

  it("320/400/527px 窄窗格切到 is-inspector-stacked，620px 保持并排", () => {
    hydrateSinglePane();
    const { container } = renderPane((width) => (
      <aside data-testid="inspector-slot" data-width={width} />
    ));
    const body = container.querySelector(".fw-pane-body") as HTMLElement;
    let width = 320;
    Object.defineProperty(body, "getBoundingClientRect", {
      value: () => ({ width, height: 640, top: 0, left: 0, right: width, bottom: 640, x: 0, y: 0 }),
      configurable: true,
    });
    const measure = () => {
      act(() => {
        for (const callback of observerCallbacks) {
          callback([{ target: body }] as unknown as ResizeObserverEntry[], {} as ResizeObserver);
        }
      });
    };
    for (const narrow of [320, 400, 527]) {
      width = narrow;
      measure();
      expect(body.classList.contains("is-inspector-stacked")).toBe(true);
    }
    width = 620;
    measure();
    expect(body.classList.contains("is-inspector-stacked")).toBe(false);
  });
});
