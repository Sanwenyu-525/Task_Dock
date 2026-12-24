/**
 * @vitest-environment jsdom
 */
//! ClipboardWorkspace / ClipboardPanel 页面活跃门控（导航显隐与资源生命周期）：
//! - 页面级活跃 = 工作台宿主 && 当前页面未被隐藏（WorkbenchPageActiveContext !== false）；
//! - 隐藏期（工作台内已访问但切走的 keep 页面）：不加载、不订阅实时事件、不读监听状态；
//! - 恢复可见：uiActive 依赖变化驱动自动补一次加载（组件保持挂载，状态不丢）；
//! - 抽屉变体同样受页面活跃门控约束（页面隐藏时随工作台一起挂起）。
//!
//! 主窗口（quick 宿主）不再承载完整页面，旧 mode/停靠相位不再影响页面可见性；
//! 宿主契约见 useMainUiVisible.test.tsx，这里只覆盖工作台宿主。
//!
//! 边界：后端采集线程与本组件无关 —— 这里停的是 UI 刷新消费，不是采集。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";

import {
  WorkbenchPageActiveContext,
  __resetWindowHostForTests,
  setWindowHostRole,
} from "../../lib/windowHost";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import { resetClipboardRequestState } from "../../store/useClipboardStore";

const { clipboardView, clipboardStatus, onClipboardChanged } = vi.hoisted(() => ({
  clipboardView: vi.fn(),
  clipboardStatus: vi.fn(),
  onClipboardChanged: vi.fn(),
}));

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return { ...actual, clipboardView, clipboardStatus, onClipboardChanged };
});

import ClipboardWorkspace from "./ClipboardWorkspace";
import ClipboardPanel from "./ClipboardPanel";
import type { Tab } from "../../store/useUiStore";

function emptyView() {
  return {
    items: [],
    groups: [],
    stats: { items: 0, groups: 0, images: 0, files: 0, favorites: 0, bytes: 0, asset_bytes: 0 },
    total_items: 0,
  } as never;
}

function env(opts: { tab?: Tab } = {}) {
  useSettingsStore.setState({ settings: { mode: "full" } as never });
  useUiStore.setState({ tab: opts.tab ?? "clipboard", clipboardOpen: false });
}

/** 包一层「页面是否活跃」上下文：false = 已访问但被隐藏的 keep 页面。 */
function page(active: boolean, node: ReactNode) {
  return <WorkbenchPageActiveContext.Provider value={active}>{node}</WorkbenchPageActiveContext.Provider>;
}

const flush = () => new Promise((r) => setTimeout(r, 20));

describe("ClipboardWorkspace 页面活跃门控", () => {
  beforeEach(() => {
    setWindowHostRole("workbench");
    vi.clearAllMocks();
    clipboardView.mockResolvedValue(emptyView());
    clipboardStatus.mockResolvedValue({ monitoring: true } as never);
    onClipboardChanged.mockResolvedValue(vi.fn());
    resetClipboardRequestState();
  });
  afterEach(() => {
    __resetWindowHostForTests();
    cleanup();
    resetClipboardRequestState();
    useSettingsStore.setState({ settings: null });
    useUiStore.setState({ tab: "tasks", clipboardOpen: false });
  });

  it("工作台页面活跃：挂载即加载并建立实时订阅", async () => {
    env();
    render(<ClipboardWorkspace variant="page" active />);
    await vi.waitFor(() => expect(clipboardView).toHaveBeenCalled());
    expect(clipboardStatus).toHaveBeenCalled();
    expect(onClipboardChanged).toHaveBeenCalledTimes(1);
  });

  it("页面被隐藏（keep 页面切走）：不加载、不订阅、不读状态", async () => {
    env();
    render(page(false, <ClipboardWorkspace variant="page" active />));
    await flush();
    expect(clipboardView).not.toHaveBeenCalled();
    expect(clipboardStatus).not.toHaveBeenCalled();
    expect(onClipboardChanged).not.toHaveBeenCalled();
  });

  it("页面恢复可见：uiActive 依赖变化驱动自动补一次加载", async () => {
    env();
    const view = render(page(false, <ClipboardWorkspace variant="page" active />));
    await flush();
    expect(clipboardView).not.toHaveBeenCalled();
    view.rerender(page(true, <ClipboardWorkspace variant="page" active />));
    await vi.waitFor(() => expect(clipboardView).toHaveBeenCalledTimes(1));
    expect(clipboardStatus).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("抽屉变体：页面隐藏时挂起，恢复后重新订阅实时", async () => {
    env();
    const view = render(
      page(true, <ClipboardWorkspace variant="drawer" active onClose={() => {}} />),
    );
    await vi.waitFor(() => expect(clipboardView).toHaveBeenCalledTimes(1));
    expect(onClipboardChanged).toHaveBeenCalledTimes(1);
    view.rerender(page(false, <ClipboardWorkspace variant="drawer" active onClose={() => {}} />));
    await flush();
    expect(clipboardView).toHaveBeenCalledTimes(1);
    // liveFullRefs 归零（无胶囊消费者）→ 全局监听随消费者计数拆除
    await vi.waitFor(() => expect(onClipboardChanged).toHaveBeenCalledTimes(1));
    view.rerender(page(true, <ClipboardWorkspace variant="drawer" active onClose={() => {}} />));
    await vi.waitFor(() => expect(clipboardView).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(onClipboardChanged).toHaveBeenCalledTimes(2));
    view.unmount();
  });

  it("ClipboardPanel 按路由门控：tab 不是 clipboard 时即使在工作台也不活跃", async () => {
    env({ tab: "tasks" });
    render(<ClipboardPanel />);
    await flush();
    expect(clipboardView).not.toHaveBeenCalled();
    // 切到剪贴板页：面板重新活跃并加载
    act(() => useUiStore.setState({ tab: "clipboard" }));
    await vi.waitFor(() => expect(clipboardView).toHaveBeenCalledTimes(1));
  });
});