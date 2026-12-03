/**
 * @vitest-environment jsdom
 */
//! ShelfPanel 预览安全隔离专项（V3.1.2）：
//! 预览的全部业务入口只走内存依赖；真实 Store、生产业务 IPC、文件桥、系统剪贴板、
//! 目标目录、全局定位与快捷键监听均零调用。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as bridge from "../../../../lib/bridge";
import { useDropTargetsStore } from "../../../../store/useDropTargetsStore";
import { useGlobalSearchStore } from "../../../../store/useGlobalSearchStore";
import { useShelfStore } from "../../../../store/useShelfStore";
import { useUiStore } from "../../../../store/useUiStore";
import ShelfPanelAdapter from "./ShelfPanelAdapter";

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(async () => null),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async () => vi.fn()),
}));

/** 生产业务通道：预览期间必须全部为零。 */
const PRODUCTION_CALLS = vi.hoisted(
  () =>
    [
      "shelfReadImage",
      "shelfDragOut",
      "shelfDropTargets",
      "shelfDropToDirectory",
      "shelfDropTargetOpen",
      "shelfBatchLink",
      "shelfTagItems",
      "shelfRecentTags",
      "shelfDuplicateScan",
      "workspaceProjectList",
      "listTasks",
      "clipboardView",
      "clipboardCopyText",
      "shelfRecycleExecute",
      "shelfRecyclePreview",
      "shelfRecentDirs",
      "shelfRecentDirPin",
      "shelfRecentDirRemove",
      "shelfCopyFiles",
      "shelfCopyPaths",
      "shelfCopyTo",
      "shelfMoveItems",
      "shelfOpenItem",
      "shelfRevealItem",
      "shelfDownloadImageToFolder",
      "shelfDownloadFileToFolder",
      "shelfDropPathsToFolder",
      "dragPayloadCommitFolder",
      "shelfSendToStatus",
      "shelfSendToEnable",
      "shelfSendToDisable",
      "getSettings",
      "updateSettings",
      "shelfList",
      "shelfGetItem",
      "shelfTrashDelete",
      "shelfClear",
      "shelfAddPaths",
    ] as const,
);

vi.mock("../../../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../lib/bridge")>();
  return {
    ...actual,
    ...Object.fromEntries(PRODUCTION_CALLS.map((name) => [name, vi.fn()])),
  };
});

function mockedBridgeCall(name: keyof typeof bridge) {
  return vi.mocked(bridge[name] as unknown as (...args: unknown[]) => unknown);
}

function snapshot() {
  const state = useShelfStore.getState();
  return {
    items: state.items,
    total: state.total,
    groups: state.groups,
    stats: state.stats,
    filter: state.filter,
    selectedIds: state.selectedIds,
    detailId: state.detailId,
    loading: state.loading,
    error: state.error,
  };
}

function resetGlobalStores() {
  useShelfStore.setState({
    items: [],
    total: 0,
    groups: [],
    stats: null,
    filter: { search: "", kind: "all", group_id: "all", favorite_only: false },
    selectedIds: [],
    detailId: null,
    loading: false,
    error: null,
  });
  useDropTargetsStore.setState({
    targets: [],
    loading: false,
    loaded: false,
    lastProbeAt: null,
    error: null,
    ops: {},
    reports: {},
    reportNames: {},
    lastTargetId: null,
    manageRequest: 0,
  });
  useGlobalSearchStore.setState({ pendingLocate: null });
  useUiStore.setState({ toast: null, toasts: [] });
}

function renderPreview(mode: "empty" | "filled" = "filled") {
  return render(
    <ShelfPanelAdapter props={{ mode }} log={vi.fn()} setProp={vi.fn()} />,
  );
}

async function selectItem(name: string) {
  fireEvent.click(await screen.findByLabelText(`选择 ${name}`));
  await waitFor(() => expect(screen.getByLabelText(`取消选择 ${name}`)).toBeTruthy());
}

function expectZeroProductionCalls() {
  for (const name of PRODUCTION_CALLS) {
    expect(mockedBridgeCall(name), `${name} 不应被预览调用`).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  resetGlobalStores();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ShelfPanel 预览安全隔离（V3.1.2）", () => {
  it("空态与填充态：条目、筛选、添加、粘贴、删除、清空都只改预览 Store", async () => {
    const realBefore = snapshot();
    const dropTargetsBefore = useDropTargetsStore.getState().targets;

    const emptyView = renderPreview("empty");
    await screen.findByText(/把文件、图片拖进窗口/);
    fireEvent.click(screen.getByLabelText("添加文件到暂存架"));
    await waitFor(() => expect(screen.getByText("新文件.txt")).toBeTruthy());
    expect(snapshot()).toEqual(realBefore);
    emptyView.unmount();

    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");
    await selectItem("Task Dock 组件库规范");
    fireEvent.click(screen.getByLabelText("删除所选"));
    fireEvent.click(screen.getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.getByText(/移入预览回收站/)).toBeTruthy());

    fireEvent.click(screen.getByLabelText("粘贴当前剪贴板"));
    await waitFor(() => expect(screen.getByText(/粘贴演示内容/)).toBeTruthy());

    fireEvent.click(screen.getByLabelText("更多暂存架操作"));
    fireEvent.click(screen.getByRole("menuitem", { name: "清空暂存架" }));
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    await waitFor(() => expect(screen.getByText(/清空 .* 项/)).toBeTruthy());

    fireEvent.change(screen.getByLabelText("搜索暂存条目"), { target: { value: "组件库证据" } });
    await waitFor(() =>
      expect(screen.getByText(/最近预览事件：预览事件 · 筛选/)).toBeTruthy(),
    );
    expect(useShelfStore.getState().filter.search).toBe("");

    expect(snapshot()).toEqual(realBefore);
    expect(useDropTargetsStore.getState().targets).toEqual(dropTargetsBefore);
    expectZeroProductionCalls();
  });

  it("图片卡片与灯箱只使用演示图片，不读取真实文件桥", async () => {
    renderPreview("filled");
    await screen.findByText("专注模式三栏截图.png");

    // 图片卡片首次挂载：DemoImageProvider 返回内联图片，shelfReadImage 零调用。
    const thumb = await screen.findByRole("button", { name: "预览 专注模式三栏截图.png" });
    await waitFor(() => expect(thumb.querySelector("img")).toBeTruthy());
    expect(mockedBridgeCall("shelfReadImage")).not.toHaveBeenCalled();

    fireEvent.click(thumb);
    const dialog = await screen.findByRole("dialog", { name: "图片预览：专注模式三栏截图.png" });
    await waitFor(() =>
      expect(dialog.querySelector<HTMLImageElement>(".shelf-lightbox-stage img")).toBeTruthy(),
    );
    expect(mockedBridgeCall("shelfReadImage")).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "关闭预览" }));
    expectZeroProductionCalls();
  });

  it("拖出、Ctrl+V 与全局定位：预览不进入 OLE、不注册全局快捷键、不消费定位意图", async () => {
    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");

    // 拖出：卡片 dragEnabled=false，位移不会调用原生 OLE。
    const card = document.querySelector<HTMLElement>('[data-shelf-id="shelf-demo-file"]')!;
    fireEvent.pointerDown(card, { button: 0, pointerId: 1, clientX: 10, clientY: 10 });
    fireEvent.pointerMove(document, { pointerId: 1, buttons: 1, clientX: 40, clientY: 10 });
    fireEvent.pointerUp(document, { pointerId: 1, clientX: 40, clientY: 10 });
    expect(mockedBridgeCall("shelfDragOut")).not.toHaveBeenCalled();

    // Ctrl+V：预览 active=false 且 shortcuts 为空实现，不读取系统剪贴板。
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mockedBridgeCall("clipboardView")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("clipboardCopyText")).not.toHaveBeenCalled();

    // 全局定位：本应消费 pendingLocate 的预览不应触发任何详情或数据加载。
    useGlobalSearchStore.setState({
      pendingLocate: {
        category: "shelf",
        id: "shelf-demo-file",
        kind: "shelf_item",
        parentId: null,
        keyword: "验收",
        token: 1,
      },
    });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(useGlobalSearchStore.getState().pendingLocate?.id).toBe("shelf-demo-file");
    expect(screen.queryByText("预览详情")).toBeNull();
    expectZeroProductionCalls();
  });

  it("批量关联/标签/重复检测保留完整交互，只走内存实现", async () => {
    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");
    await selectItem("V3.1 组件库验收清单.pdf");
    await selectItem("专注模式三栏截图.png");

    // 批量关联：演示项目列表 + 内存 batchLink。
    fireEvent.click(screen.getByLabelText("批量关联项目或任务"));
    await screen.findByText("选择项目…");
    fireEvent.click(screen.getByRole("combobox", { name: "选择要关联的项目" }));
    fireEvent.click(await screen.findByRole("option", { name: "演示项目 · 组件库" }));
    fireEvent.click(screen.getByRole("button", { name: /关联 2 项/ }));
    await waitFor(() => expect(screen.getByText(/批量关联 2 项/)).toBeTruthy());

    // 批量标签：本地最近标签 + 注入 Store 的 tagItems。
    fireEvent.click(screen.getByLabelText("批量标签"));
    fireEvent.click(await screen.findByRole("button", { name: "重点" }));
    expect((screen.getByLabelText("标签内容") as HTMLInputElement).value).toBe("重点");
    fireEvent.click(screen.getByRole("button", { name: /添加标签/ }));
    await waitFor(() => expect(screen.getByText(/标签添加 2 项/)).toBeTruthy());

    // 重复检测：基于演示条目计算，不调用真实扫描。
    fireEvent.click(screen.getByLabelText("检测所选重复内容"));
    const dedupDialog = await screen.findByRole("dialog", { name: "重复内容检测结果" });
    await within(dedupDialog).findByText(/已检测 2 项/);
    fireEvent.click(within(dedupDialog).getAllByRole("button", { name: "关闭" }).at(-1)!);

    expect(mockedBridgeCall("workspaceProjectList")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("listTasks")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfBatchLink")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfRecentTags")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfTagItems")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfDuplicateScan")).not.toHaveBeenCalled();
  });

  it("批量文件复制使用演示最近目录，不调用真实文件操作", async () => {
    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");
    await selectItem("V3.1 组件库验收清单.pdf");

    fireEvent.click(screen.getByLabelText("批量文件操作"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /复制到…/ }));
    await screen.findByRole("region", { name: "复制到…" });
    await screen.findByRole("button", { name: "使用目标目录 D:/Demo/导出" });
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() =>
      expect(screen.getByText(/复制 1 项到 D:\/Demo\/导出/)).toBeTruthy(),
    );

    expect(mockedBridgeCall("shelfRecentDirs")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfCopyTo")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfCopyFiles")).not.toHaveBeenCalled();
  });

  it("批量文件移动使用内存 runFileOp，不调用真实文件操作", async () => {
    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");
    await selectItem("V3.1 组件库验收清单.pdf");

    fireEvent.click(screen.getByLabelText("批量文件操作"));
    fireEvent.click(await screen.findByRole("menuitem", { name: /移动原文件到/ }));
    await screen.findByRole("region", { name: "移动原文件到…" });
    await screen.findByRole("button", { name: "使用目标目录 D:/Demo/导出" });
    fireEvent.click(screen.getByRole("button", { name: "移动" }));
    await waitFor(() =>
      expect(screen.getByText(/移动 1 项到 D:\/Demo\/导出/)).toBeTruthy(),
    );

    expect(mockedBridgeCall("shelfMoveItems")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfRecentDirs")).not.toHaveBeenCalled();
  });

  it("目标目录选择与投递只产生预览事件，不读取真实目标", async () => {
    renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");
    await selectItem("V3.1 组件库验收清单.pdf");

    fireEvent.click(screen.getByLabelText("批量文件操作"));
    await screen.findByRole("menuitem", { name: /演示 · 设计交付/ });
    fireEvent.click(screen.getByRole("menuitem", { name: /演示 · 设计交付/ }));
    await waitFor(() =>
      expect(screen.getByText(/投递 1 项到「演示 · 设计交付」/)).toBeTruthy(),
    );

    expect(mockedBridgeCall("shelfDropTargets")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfDropToDirectory")).not.toHaveBeenCalled();
    expect(mockedBridgeCall("shelfDropTargetOpen")).not.toHaveBeenCalled();
  });

  it("卸载与真实 Store 并发变化：预览不恢复、不覆盖真实数据", async () => {
    const realBefore = snapshot();
    const view = renderPreview("filled");
    await screen.findByText("V3.1 组件库验收清单.pdf");

    const concurrentItem = {
      id: "real-concurrent",
      kind: "text" as const,
      display_name: "真实并发条目",
      source_kind: "manual" as const,
      storage_mode: "reference" as const,
      original_path: null,
      managed_path: null,
      content: "真实 Store 并发修改",
      byte_size: 10,
      file_ext: null,
      favorite: false,
      pinned: false,
      exists_state: "ok" as const,
      group_id: null,
      scene_id: null,
      note: "",
      expire_at: null,
      created_at: "2026-12-01T10:00:00Z",
      updated_at: "2026-12-01T10:00:00Z",
    };
    useShelfStore.setState({ items: [concurrentItem], total: 1 });

    fireEvent.click(screen.getByLabelText("添加文件到暂存架"));
    await waitFor(() => expect(screen.getByText(/添加文件/)).toBeTruthy());
    expect(useShelfStore.getState().items).toEqual([concurrentItem]);

    view.unmount();
    expect(useShelfStore.getState().items).toEqual([concurrentItem]);
    expect(snapshot()).not.toEqual(realBefore);
    expectZeroProductionCalls();
  });
});
