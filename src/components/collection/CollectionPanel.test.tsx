/**
 * @vitest-environment jsdom
 */
//! CollectionPanel 合并入口行为测试（jsdom）：
//! - 双子页签切换渲染对应子页面，且**同一时刻只挂载一个**（切换卸载另一个）；
//! - 子页选择来自 useUiStore.collectionSub（setTab 幂等映射）；
//! - 点击子页签 = setTab 对应逻辑 Tab（快捷键与旧调用方语义一致）。
//! 两个子页面 mock，业务测试分别在各自文件与 store 测试中覆盖。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { act } from "react";
import userEvent from "@testing-library/user-event";

const bridge = vi.hoisted(() => ({
  lifecycleStatus: vi.fn(async () => [] as unknown[]),
  // CollectionRail 挂载时经 useDropTargetsStore.load 拉取投递目标；
  // jsdom 下真实 Tauri invoke 不返回，必须 mock 为空列表，否则 worker 挂起。
  shelfDropTargets: vi.fn(async () => [] as unknown[]),
}));

vi.mock("../../lib/bridge", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/bridge")>()),
  ...bridge,
}));

vi.mock("../inbox/CaptureInboxPanel", () => ({ default: () => <div>inbox-panel</div> }));
vi.mock("../shelf/ShelfPanel", () => ({ default: () => <div>shelf-panel</div> }));
vi.mock("../notes/NotesPanel", () => ({ default: () => <div>notes-panel</div> }));

import CollectionPanel from "./CollectionPanel";
import { useUiStore } from "../../store/useUiStore";
import { resetLifecycleStoreForTest } from "../../store/useLifecycleStore";

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  bridge.lifecycleStatus.mockResolvedValue([]);
  bridge.shelfDropTargets.mockResolvedValue([]);
  resetLifecycleStoreForTest();
  useUiStore.setState({ tab: "inbox", collectionSub: "inbox" });
});

describe("CollectionPanel", () => {
  it("默认显示快速收集子页，页签 aria-selected 正确", () => {
    render(<CollectionPanel />);
    expect(screen.getByText("inbox-panel")).toBeTruthy();
    expect(screen.queryByText("shelf-panel")).toBeNull();
    expect(screen.getByRole("tab", { name: "快速收集" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "文件暂存" }).getAttribute("aria-selected")).toBe("false");
  });

  it("切到文件暂存：卸载收集箱、渲染暂存架，同步 tab 逻辑位", async () => {
    const user = userEvent.setup();
    render(<CollectionPanel />);
    await user.click(screen.getByRole("tab", { name: "文件暂存" }));
    expect(screen.getByText("shelf-panel")).toBeTruthy();
    expect(screen.queryByText("inbox-panel")).toBeNull();
    expect(useUiStore.getState().tab).toBe("shelf");
    expect(useUiStore.getState().collectionSub).toBe("shelf");
    expect(screen.getByRole("tab", { name: "文件暂存" }).getAttribute("aria-selected")).toBe("true");
  });

  it("setTab(inbox)（如 Ctrl+5 或旧调用方）驱动子页回到快速收集", () => {
    useUiStore.setState({ tab: "shelf", collectionSub: "shelf" });
    render(<CollectionPanel />);
    expect(screen.getByText("shelf-panel")).toBeTruthy();
    act(() => {
      useUiStore.getState().setTab("inbox");
    });
    // collectionSub 由 setTab 幂等同步 → 重渲染为收集箱
    expect(screen.getByText("inbox-panel")).toBeTruthy();
  });

  it("文件暂存左栏允许收窄到箭头位置的最小宽度", () => {
    useUiStore.setState({ tab: "shelf", collectionSub: "shelf" });
    render(<CollectionPanel />);
    const separator = screen.getByRole("separator", { name: /分类与筛选/ });
    expect(separator.getAttribute("aria-valuemin")).toBe("120");
  });

  it("「笔记」子页只切换 collectionSub，不占用逻辑 Tab", async () => {
    const user = userEvent.setup();
    render(<CollectionPanel />);
    await user.click(screen.getByRole("tab", { name: "笔记" }));
    expect(screen.getByText("notes-panel")).toBeTruthy();
    expect(screen.queryByText("inbox-panel")).toBeNull();
    expect(useUiStore.getState().collectionSub).toBe("notes");
    // 逻辑 Tab 不变：笔记不是顶级导航，也不占用 Ctrl+数字
    expect(useUiStore.getState().tab).toBe("inbox");
    expect(screen.getByRole("tab", { name: "笔记" }).getAttribute("aria-selected")).toBe("true");
  });

  it("方向键切换关联面板，保留逻辑 Tab 与单页挂载", async () => {
    const user = userEvent.setup();
    render(<CollectionPanel />);
    const inbox = screen.getByRole("tab", { name: "快速收集" });
    inbox.focus();
    await user.keyboard("{ArrowRight}");

    const shelf = screen.getByRole("tab", { name: "文件暂存" });
    const panel = screen.getByRole("tabpanel", { name: "文件暂存" });
    expect(document.activeElement).toBe(shelf);
    expect(shelf.getAttribute("aria-controls")).toBe(panel.id);
    expect(screen.queryByText("inbox-panel")).toBeNull();
    expect(useUiStore.getState().tab).toBe("shelf");

    await user.keyboard("{End}");
    expect(screen.getByRole("tabpanel", { name: "笔记" }).textContent).toBe("notes-panel");
    expect(screen.queryByText("shelf-panel")).toBeNull();
    expect(useUiStore.getState().tab).toBe("shelf");
    expect(screen.getAllByRole("tabpanel")).toHaveLength(1);

    await user.keyboard("{Home}");
    expect(screen.getByRole("tabpanel", { name: "快速收集" }).textContent).toBe("inbox-panel");
    expect(screen.queryByText("notes-panel")).toBeNull();
    expect(useUiStore.getState().tab).toBe("inbox");
  });
});
