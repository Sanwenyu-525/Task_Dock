// @vitest-environment jsdom
//! 工作篮面板渲染与发送前预览：验证 UI 真实走 store 与 IPC 客户端，不直接写文件。

import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const item = {
  id: "it-1",
  itemType: "text",
  sourceModule: "clipboard",
  sourceId: "clip-1",
  title: "测试条目",
  description: "描述",
  content: "正文内容",
  payload: {},
  sortOrder: 1,
  pinned: false,
  status: "ready",
  errorCode: "",
  errorMessage: "",
  lastTarget: "",
  createdAt: "",
  updatedAt: "",
  sentAt: null,
  expiresAt: null,
  available: true,
  unavailableReason: "",
};

const listItems = vi.fn();
const getCounts = vi.fn();
const getContext = vi.fn();
const validateTarget = vi.fn();
const previewTransfer = vi.fn();
const addClipboardSelected = vi.fn();
const openWorkbenchPageWithToast = vi.fn();

vi.mock("../../lib/bridge", () => ({
  clipboardView: vi.fn().mockResolvedValue({ items: [], total_items: 0 }),
  fsStat: vi.fn().mockResolvedValue([]),
}));
vi.mock("../../lib/crossTab/modules/clipboard", () => ({
  addClipboardItemsToTray: (...args: unknown[]) => addClipboardSelected(...args),
}));
vi.mock("../capsule/actions", () => ({
  openWorkbenchPageWithToast: (...args: unknown[]) => openWorkbenchPageWithToast(...args),
}));
vi.mock("../../lib/crossTab/transferClient", () => ({
  DEFAULT_OPTIONS: {
    conflict: "rename",
    textFormat: "txt",
    textMode: "separate",
    fileOperation: "copy",
    urlMode: "url",
  },
  listItems: (...args: unknown[]) => listItems(...args),
  getCounts: (...args: unknown[]) => getCounts(...args),
  getContext: (...args: unknown[]) => getContext(...args),
  validateTarget: (...args: unknown[]) => validateTarget(...args),
  previewTransfer: (...args: unknown[]) => previewTransfer(...args),
  executeTransfer: vi.fn(),
  getBatch: vi.fn(),
  retryBatch: vi.fn(),
  undoBatch: vi.fn(),
  addItems: vi.fn(),
  removeItems: vi.fn(),
  pinItem: vi.fn(),
  clearTemporary: vi.fn(),
  getItem: vi.fn(),
  reorderItems: vi.fn(),
  updateContext: vi.fn().mockResolvedValue({}),
}));
vi.mock("../../lib/crossTab/eventBus", () => ({
  TRANSFER_EVENTS: { batchChanged: "b", contextChanged: "c" },
  subscribe: vi.fn(() => () => undefined),
}));
vi.mock("../../lib/filesWorkspace/folderPicker", () => ({
  pickFolder: vi.fn().mockResolvedValue({ status: "cancelled" }),
}));

import TransferPanel from "./TransferPanel";
import { useTransferStore } from "../../store/useTransferStore";
import { useUiStore } from "../../store/useUiStore";
import { clipboardView } from "../../lib/bridge";
import type { ClipboardItem } from "../../lib/contracts/models";

function clipboardViewOf(items: ClipboardItem[]) {
  return {
    items,
    groups: [],
    stats: {
      items: items.length,
      groups: 0,
      images: 0,
      files: 0,
      favorites: 0,
      bytes: 0,
      asset_bytes: 0,
      max_items: 0,
      max_storage_bytes: 0,
      enabled: true,
      paused: false,
      auto_group: false,
    },
    total_items: items.length,
  };
}

function clipboardItem(id: string, title: string): ClipboardItem {
  return {
    id,
    kind: "text",
    text: title,
    html: "",
    preview: title,
    title,
    title_source: "auto",
    byte_size: 8,
    source_app: "",
    source_title: "",
    image_width: null,
    image_height: null,
    file_paths: [],
    favorite: false,
    pinned: false,
    copy_count: 0,
    created_at: "2026-11-30T02:00:00Z",
    last_seen_at: "2026-11-30T02:00:00Z",
    has_image: false,
    has_thumb: false,
  };
}

const clipOne = clipboardItem("c1", "剪贴板条目一");
const clipTwo = clipboardItem("c2", "剪贴板条目二");

afterEach(() => cleanup());

beforeEach(() => {
  localStorage.clear();
  listItems.mockReset().mockResolvedValue({ items: [item], total: 1 });
  getCounts.mockReset().mockResolvedValue({ total: 1, ready: 1, failed: 0, pinned: 0 });
  getContext.mockReset().mockResolvedValue({ module: "files", directory: null });
  validateTarget.mockReset().mockResolvedValue({ valid: true, message: "", displayName: "tmp" });
  previewTransfer.mockReset().mockResolvedValue({
    targetModule: "files",
    targetRef: "D:\\tmp",
    targetValid: true,
    targetMessage: "",
    counts: {
      text: 1, richtext: 0, image: 0, file: 0, directory: 0, url: 0, clipboard: 0, entity: 0, unsupported: 0,
    },
    plannedFiles: 1,
    conflicts: [],
    unsupported: [],
    warnings: [],
    moveRemovesSources: 0,
    estimatedBytes: 12,
  });
  useTransferStore.setState({
    items: [item],
    total: 1,
    selection: [],
    filter: { search: "", itemTypes: [] },
    loading: false,
    error: null,
    panel: { visible: true, pinned: true, width: 320, suggestionsEnabled: true },
    panelMode: "dock",
    activeBatch: null,
    lastRemoved: null,
  });
});

describe("TransferPanel", () => {
  it("重启后待核对的记录不标为待发送，允许逐项核对", async () => {
    const user = userEvent.setup();
    useTransferStore.setState({
      items: [{ ...item, errorCode: "FS_OP_UNKNOWN", errorMessage: "请核对目标目录" }],
      total: 1, loaded: true,
    });
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    expect(await screen.findByText("待核对")).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: "全选当前列表" }) as HTMLInputElement).disabled).toBe(true);
    await user.click(screen.getByRole("checkbox", { name: item.title }));
    expect(useTransferStore.getState().selection).toEqual([item.id]);
  });

  it("待处理与加载更多按服务端可见总数，固定回执不影响全选", async () => {
    const user = userEvent.setup();
    const pinned = { ...item, id: "history", title: "固定回执", status: "sent", pinned: true };
    const next = { ...item, id: "more", title: "下一页" };
    useTransferStore.setState({ items: [pinned, item], total: 3, loaded: true });
    listItems.mockResolvedValue({ items: [next], total: 3 });
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    const all = screen.getByRole("checkbox", { name: "全选当前列表" }) as HTMLInputElement;
    await user.click(all);
    expect(useTransferStore.getState().selection).toEqual([item.id]);
    expect(all.checked).toBe(true);
    await user.click(screen.getByRole("button", { name: "加载更多" }));
    expect(await screen.findByText(next.title)).toBeTruthy();
    expect(all.checked).toBe(false);
    expect(useTransferStore.getState().selection).toEqual([item.id]);
    expect(screen.queryByRole("button", { name: "加载更多" })).toBeNull();
  });

  it("逐项结果显示真实改名落点，回执不明的文件提示核对且不开放重试", async () => {
    const user = userEvent.setup();
    const target = "D:\\样本\\报告 (2).txt";
    useTransferStore.setState({
      activeBatch: {
        id: "batch", operation: "copy", targetModule: "files", targetRef: "D:\\样本",
        status: "partial", total: 2, ok: 1, failed: 0, skipped: 1, jobIds: ["job"],
        undoState: "partial", undoReason: "", message: "有文件需要核对", createdAt: "", updatedAt: "",
        entries: [
          { itemId: "a", label: "报告.txt", status: "sent", target, code: "OK", message: "" },
          { itemId: "b", label: "数据.txt", status: "skipped", target: null, code: "FS_OP_UNKNOWN", message: "请核对目标目录" },
        ],
      },
    });
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    expect(screen.queryByRole("button", { name: "重试失败项" })).toBeNull();
    await user.click(await screen.findByRole("button", { name: "逐项结果" }));
    expect(await screen.findByText(target)).toBeTruthy();
    expect(screen.getByText("待核对")).toBeTruthy();
    expect(screen.getByText("请核对目标目录")).toBeTruthy();
  });

  it("渲染条目并展示发送目标", async () => {
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    expect(await screen.findByText("测试条目")).toBeTruthy();
    expect(screen.getByText("尚未选择目标目录")).toBeTruthy();
  });

  it("没有选中项时也提供全选入口（不是只有选中后才出现）", async () => {
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");
    expect(screen.getByLabelText("全选当前列表")).toBeTruthy();
    expect(screen.getByText("反选")).toBeTruthy();
    expect(screen.getByText("清除选择")).toBeTruthy();
  });

  it("同一窗口第二个面板实例不渲染（单实例守卫）", async () => {
    const { container } = render(
      <>
        <TransferPanel variant="dock" onClose={() => undefined} />
        <TransferPanel variant="drawer" onClose={() => undefined} />
      </>,
    );
    await screen.findByText("测试条目");
    expect(container.querySelectorAll(".tp-panel")).toHaveLength(1);
  });

  it("footer 收敛：目标/有效性一行，移出与用文件目录收进更多菜单", async () => {
    useTransferStore.setState({ selection: ["it-1"] });
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");

    // 常驻底栏只留目标、发送菜单与主发送；两个低频操作不占按钮位。
    expect(screen.queryByRole("button", { name: "移出工作篮" })).toBeNull();
    expect(screen.queryByRole("button", { name: "用文件工作区目录" })).toBeNull();
    expect(screen.getByRole("button", { name: /发送到文件工作区/ })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "更多操作" }));
    expect(await screen.findByText("移出工作篮")).toBeTruthy();
    expect(screen.getByText("用文件工作区目录")).toBeTruthy();
    expect(screen.getByText("清理临时条目")).toBeTruthy();
  });

  it("选择条目后发送前必须先出预览，而不是直接执行", async () => {
    localStorage.setItem("taskdock.transfer.target.v1", "D:\\tmp");
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");
    await userEvent.click(screen.getAllByLabelText("测试条目")[0]);
    const send = screen.getByRole("button", { name: /发送到文件工作区/ }) as HTMLButtonElement;
    // 目标目录需要先通过后端校验，按钮才会启用（不是无条件可点）。
    await waitFor(() => expect(send.disabled).toBe(false));
    await userEvent.click(send);
    await waitFor(() => expect(previewTransfer).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("发送预览")).toBeTruthy();
  });
});

describe("剪贴板 Tab 边界", () => {
  it("剪贴板 Tab 只显示剪贴板自身操作，不渲染工作篮发送区", async () => {
    vi.mocked(clipboardView).mockResolvedValue(clipboardViewOf([clipOne, clipTwo]));
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");

    await userEvent.click(screen.getByRole("tab", { name: /剪贴板历史/ }));
    expect(await screen.findByText("剪贴板条目一")).toBeTruthy();

    // 工作篮 footer（目标目录 / 移出 / 发送菜单 / 发送按钮）整体不出现。
    expect(screen.queryByRole("button", { name: /发送到文件工作区/ })).toBeNull();
    expect(screen.queryByText("移出工作篮")).toBeNull();
    expect(screen.queryByText("尚未选择目标目录")).toBeNull();
    // 剪贴板自身操作仍在：加入工作篮 + 打开完整剪贴板（不提供删除）。
    expect(screen.getByRole("button", { name: /加入工作篮/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /打开完整剪贴板/ })).toBeTruthy();
    // 查询上限 120 条时文案必须写「最近」，不能伪装成完整历史。
    expect(screen.getByText(/仅显示最近 120 条剪贴板/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /删除/ })).toBeNull();
  });

  it("剪贴板 Tab 不使用工作篮 selection：头部计数改读剪贴板自身选择", async () => {
    vi.mocked(clipboardView).mockResolvedValue(clipboardViewOf([clipOne, clipTwo]));
    useTransferStore.setState({ selection: ["it-1"] });
    const { container } = render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");

    // 工作篮 Tab：计数反映托盘 selection。
    expect(container.querySelector(".tp-count")?.textContent).toBe("已选 1");

    await userEvent.click(screen.getByRole("tab", { name: /剪贴板历史/ }));
    await screen.findByText("剪贴板条目一");
    // 剪贴板未选择任何条目：显示剪贴板条数 2，而不是工作篮的「已选 1」。
    expect(container.querySelector(".tp-count")?.textContent).toBe("2");

    await userEvent.click(screen.getAllByLabelText("剪贴板条目一")[0]);
    expect(container.querySelector(".tp-count")?.textContent).toBe("已选 1");
    // 两套选择互不影响：托盘 selection 仍只有它自己那一项。
    expect(useTransferStore.getState().selection).toEqual(["it-1"]);
  });

  it("剪贴板选中项加入工作篮：只提交 clipSelected 并给出真实结果反馈", async () => {
    vi.mocked(clipboardView).mockResolvedValue(clipboardViewOf([clipOne, clipTwo]));
    addClipboardSelected.mockResolvedValue({
      report: { items: [item], duplicates: 0, rejected: [] },
      rejected: [],
    });
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");
    await userEvent.click(screen.getByRole("tab", { name: /剪贴板历史/ }));
    await screen.findByText("剪贴板条目二");

    await userEvent.click(screen.getAllByLabelText("剪贴板条目二")[0]);
    await userEvent.click(screen.getByRole("button", { name: /加入工作篮（1）/ }));

    await waitFor(() => expect(addClipboardSelected).toHaveBeenCalledWith(["c2"]));
    await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("已加入工作篮 1 项"));
    expect(useUiStore.getState().toast?.kind).toBe("success");
  });

  it("打开完整剪贴板走真实导航（openWorkbenchPageWithToast），不是本地占位", async () => {
    vi.mocked(clipboardView).mockResolvedValue(clipboardViewOf([clipOne]));
    openWorkbenchPageWithToast.mockReturnValue("switched");
    render(<TransferPanel variant="dock" onClose={() => undefined} />);
    await screen.findByText("测试条目");
    await userEvent.click(screen.getByRole("tab", { name: /剪贴板历史/ }));
    await screen.findByText("剪贴板条目一");

    await userEvent.click(screen.getByRole("button", { name: /打开完整剪贴板/ }));
    expect(openWorkbenchPageWithToast).toHaveBeenCalledWith("clipboard");
  });
});

describe("抽屉尺寸契约", () => {
  const css = readFileSync("src/components/transfer/transfer.css", "utf8");
  const drawerRule = css.match(/\.tp-drawer\s*\{([\s\S]*?)\}/)?.[1] ?? "";

  it("抽屉由 top/bottom 界定高度，不被 .tp-panel 的 height:100% 撑出视口", () => {
    expect(drawerRule).toMatch(/top:\s*56px/);
    expect(drawerRule).toMatch(/bottom:\s*12px/);
    expect(drawerRule).toMatch(/height:\s*auto/);
  });
});
