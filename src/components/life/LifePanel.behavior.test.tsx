/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import * as life from "../../lib/lifeBridge";
import * as bridge from "../../lib/bridge";
import { WorkbenchPageActiveContext } from "../../lib/windowHost";
import { useGlobalSearchStore } from "../../store/useGlobalSearchStore";
import { useSettingsStore } from "../../store/useSettingsStore";
import { useUiStore } from "../../store/useUiStore";
import LifePanel from "./LifePanel";

vi.mock("../../lib/lifeBridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../lib/lifeBridge")>(),
  lifeItemsList: vi.fn(), lifeOverview: vi.fn(), lifeEventsRecent: vi.fn(),
  lifeDocumentLinksList: vi.fn(), lifeItemHistory: vi.fn(), lifeEventDetail: vi.fn(),
  lifeEventCreate: vi.fn(), lifeEventUpdate: vi.fn(), lifeEventDelete: vi.fn(),
  lifeDocumentLinkCreate: vi.fn(), lifeDocumentLinkDelete: vi.fn(), lifeDocumentLinkGet: vi.fn(),
}));
vi.mock("../../lib/bridge", () => ({
  listTasks: vi.fn(), shelfList: vi.fn(), toggleTask: vi.fn(),
  shelfGetItem: vi.fn(), shelfOpenItem: vi.fn(), mobileFileReveal: vi.fn(), shelfReadImage: vi.fn(),
}));
vi.mock("../shelf/ShelfImageLightbox", () => ({ default: () => null }));

const stamp = "2026-12-01T08:35:12.000Z";
const item: life.LifeItemSummary = {
  id: "rice", name: "大米", normalized_name: "大米", category: "主食", note: "", aliases: [],
  purchase_count: 1, last_purchase_at: stamp, last_quantity_value: "5", last_quantity_unit: "kg",
  last_unit_price_minor: 960, last_total_price_minor: 4800, last_currency: "CNY",
  last_amount_scale: 2, interval_days: null, updated_at: stamp,
};
const eventDetail: life.LifeEventDetail = {
  event: {
    id: "purchase-1", event_type: "purchase", title: "采购", description: "整单备注",
    occurred_at: stamp, merchant: "超市", source: "capture", created_at: stamp, updated_at: stamp,
  },
  items: [{
    id: "row-1", event_id: "purchase-1", item_id: "rice", item_name_snapshot: "大米",
    quantity_value: "5", quantity_unit: "kg", unit_price_minor: 960, total_price_minor: 4800,
    currency: "CNY", amount_scale: 2, note: "普通袋装",
  }],
  links: [],
};
const event: life.LifeEventSummary = {
  ...eventDetail.event, item_names: ["大米"], total_price_minor: 4800, currency: "CNY",
  amount_scale: 2, link_count: 0,
};
const history: life.LifeItemHistory = {
  item, total_count: 1,
  purchases: [{
    event_id: "purchase-1", item_row_id: "row-1", occurred_at: stamp, created_at: stamp,
    item_name: "大米", quantity_value: "5", quantity_unit: "kg", unit_price_minor: 960,
    total_price_minor: 4800, currency: "CNY", amount_scale: 2, merchant: "超市",
    note: "普通袋装", event_note: "整单备注", links: [],
  }],
};
const task: bridge.Task = {
  id: "water", title: "交水费", description: "", status: "pending", category: "生活", tags: [],
  priority: 2, due_at: stamp, remind_at: null, advance_minutes: 30, recurrence: null,
  created_at: stamp, updated_at: stamp, completed_at: null, linked_agents: 0,
};
const receipt: bridge.ShelfItem = {
  id: "receipt-1", kind: "image", display_name: "新小票.jpg", source_kind: "picker",
  storage_mode: "reference", original_path: null, managed_path: null, content: null,
  byte_size: 512, file_ext: "jpg", favorite: false, pinned: false, exists_state: "ok",
  group_id: null, scene_id: null, note: "", expire_at: null, created_at: stamp, updated_at: stamp,
};
const link: life.LifeDocumentLink = {
  id: "link-1", owner_type: "item", owner_id: "rice", document_ref: "receipt-1",
  document_source: "shelf_item", document_name: "新小票.jpg", mime: "", byte_size: 512,
  remote_ref: null, remote_source: null, transfer_state: "local", created_at: stamp, updated_at: stamp,
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}
async function openHistory() {
  const row = await waitFor(() => {
    const found = document.querySelector<HTMLButtonElement>(".life-item-row");
    if (!found) throw new Error("等待商品列表");
    return found;
  });
  fireEvent.click(row);
  await screen.findByRole("button", { name: "编辑 大米" });
}
async function openEdit() {
  await openHistory();
  fireEvent.click(screen.getByRole("button", { name: "编辑 大米" }));
  await screen.findByRole("dialog", { name: "编辑购买记录" });
}

beforeEach(() => {
  vi.resetAllMocks();
  useGlobalSearchStore.setState({ pendingLocate: null });
  useSettingsStore.setState({ settings: null });
  useUiStore.setState({ showToast: vi.fn(), openEditor: vi.fn() });
  vi.mocked(life.lifeItemsList).mockResolvedValue([item]);
  vi.mocked(life.lifeOverview).mockResolvedValue({ item_count: 1, purchase_count: 1, receipt_count: 0, purchases_last_30_days: 1 });
  vi.mocked(life.lifeEventsRecent).mockResolvedValue([event]);
  vi.mocked(life.lifeDocumentLinksList).mockResolvedValue([]);
  vi.mocked(life.lifeItemHistory).mockResolvedValue(history);
  vi.mocked(life.lifeEventDetail).mockResolvedValue(eventDetail);
  vi.mocked(life.lifeEventCreate).mockResolvedValue(eventDetail);
  vi.mocked(life.lifeEventUpdate).mockResolvedValue(eventDetail);
  vi.mocked(life.lifeDocumentLinkCreate).mockResolvedValue(link);
  vi.mocked(bridge.listTasks).mockImplementation(async (filter) => filter?.status === "pending" ? [task] : []);
  vi.mocked(bridge.shelfList).mockResolvedValue({ items: [receipt], total: 1 });
  vi.mocked(bridge.toggleTask).mockResolvedValue({ ...task, status: "completed" });
});
afterEach(cleanup);

describe("生活页独立查询与保活刷新", () => {
  it("概览和票据同时失败仍能使用购买与待办，重试仅重读失败区块", async () => {
    vi.mocked(life.lifeOverview).mockRejectedValueOnce(new Error("统计失败"));
    vi.mocked(life.lifeDocumentLinksList).mockRejectedValueOnce(new Error("票据失败")).mockResolvedValue([link]);
    render(<LifePanel />);
    await screen.findByText(/概览读取失败/);
    expect(await screen.findByText("交水费")).toBeTruthy();
    expect(document.querySelector(".life-event-row")?.textContent).toContain("大米");
    const receipts = screen.getByRole("region", { name: "票据资料" });
    fireEvent.click(within(receipts).getByRole("button", { name: "重试" }));
    await within(receipts).findByText("新小票.jpg");
    expect(life.lifeEventsRecent).toHaveBeenCalledTimes(1);
    expect(life.lifeOverview).toHaveBeenCalledTimes(1);
  });

  it("翻页可定位旧票据所属商品，返回上一页重新读取对应区间", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...link, id: String(i), document_name: `票据${i}.jpg` }));
    vi.mocked(life.lifeDocumentLinksList).mockImplementation(async (type, _id, page) =>
      type === "item" ? [many[7]] : many.slice(page?.offset, (page?.offset ?? 0) + (page?.limit ?? 200)));
    render(<LifePanel />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页票据" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看票据7.jpg关联的商品" }));
    await waitFor(() => expect(document.querySelector(".life-link-row.is-focused")?.textContent).toContain("票据7.jpg"));
    fireEvent.click(screen.getByRole("button", { name: "上一页票据" }));
    await screen.findByRole("button", { name: "查看票据0.jpg关联的商品" });
  });

  it("保活隐藏时保留搜索意图，定位失败会关闭先前商品详情", async () => {
    const wrap = (visible: boolean) => <WorkbenchPageActiveContext.Provider value={visible}><LifePanel /></WorkbenchPageActiveContext.Provider>;
    const view = render(wrap(true));
    await openHistory();
    view.rerender(wrap(false));
    act(() => useGlobalSearchStore.setState({ pendingLocate: { category: "life", id: "old", kind: "life_receipt",
      parentId: "removed", keyword: "旧票据.jpg", token: 1, workspaceProjectId: null } }));
    expect(life.lifeDocumentLinkGet).not.toHaveBeenCalled();
    expect(useGlobalSearchStore.getState().pendingLocate?.id).toBe("old");
    vi.mocked(life.lifeDocumentLinkGet).mockResolvedValue(null);
    view.rerender(wrap(true));
    await screen.findByText(/该票据关联已被解除/);
    expect(screen.queryByRole("button", { name: "编辑 大米" })).toBeNull();
    expect((screen.getByLabelText("搜索商品") as HTMLInputElement).value).toBe("");
  });
  it("主动搜索回到商品列表，且只重查商品，不牵连其他区块", async () => {
    render(<LifePanel />);
    await openHistory();
    fireEvent.change(screen.getByLabelText("搜索商品"), { target: { value: "牛奶" } });
    expect(screen.queryByRole("button", { name: "编辑 大米" })).toBeNull();
    await waitFor(() => expect(life.lifeItemsList).toHaveBeenCalledWith({ query: "牛奶", limit: 60 }));
    for (const load of [life.lifeOverview, life.lifeEventsRecent]) {
      expect(load).toHaveBeenCalledTimes(1);
    }
    expect(bridge.listTasks).toHaveBeenCalledTimes(2);
    expect(bridge.listTasks).toHaveBeenNthCalledWith(1, { category: "生活", status: "pending", limit: 30 });
    expect(bridge.listTasks).toHaveBeenNthCalledWith(2, { category: "生活", status: "completed", sort: "completed", limit: 29 });
    expect(screen.getByText("交水费")).not.toBeNull();
  });

  it("商品读取失败时保留其他业务结果，并提供独立重试", async () => {
    vi.mocked(life.lifeItemsList).mockRejectedValueOnce(new Error("商品查询失败"));
    render(<LifePanel />);
    await screen.findByText(/商品查询失败/);
    expect(screen.getByText("交水费")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(document.querySelector(".life-item-row")?.textContent).toContain("大米"));
    expect(life.lifeOverview).toHaveBeenCalledTimes(1);
  });

  it("返回保活的生活页时回读待办，隐藏期间不因搜索变动读取全页", async () => {
    const view = render(<WorkbenchPageActiveContext.Provider value={true}><LifePanel /></WorkbenchPageActiveContext.Provider>);
    await screen.findByText("交水费");
    view.rerender(<WorkbenchPageActiveContext.Provider value={false}><LifePanel /></WorkbenchPageActiveContext.Provider>);
    vi.mocked(bridge.listTasks).mockImplementation(async (filter) => filter?.status === "pending" ? [{ ...task, title: "交水费（已更新）" }] : []);
    expect(bridge.listTasks).toHaveBeenCalledTimes(2);
    view.rerender(<WorkbenchPageActiveContext.Provider value={true}><LifePanel /></WorkbenchPageActiveContext.Provider>);
    await screen.findByText("交水费（已更新）");
    expect(bridge.listTasks).toHaveBeenCalledTimes(4);
  });

  it("待办优先占用三十条额度，已完成仅补足剩余条数", async () => {
    const completed = { ...task, id: "paid", title: "已交电费", status: "completed" as const };
    vi.mocked(bridge.listTasks).mockImplementation(async (filter) => filter?.status === "pending" ? [task] : [completed]);
    render(<LifePanel />);

    await screen.findByRole("button", { name: "恢复 已交电费" });
    expect(bridge.listTasks).toHaveBeenNthCalledWith(1, { category: "生活", status: "pending", limit: 30 });
    expect(bridge.listTasks).toHaveBeenNthCalledWith(2, { category: "生活", status: "completed", sort: "completed", limit: 29 });
    expect(Array.from(document.querySelectorAll(".life-task-title"), (node) => node.textContent)).toEqual(["交水费", "已交电费"]);
  });

  it("待办已满三十条时不再查询已完成任务", async () => {
    const pendingTasks = Array.from({ length: 30 }, (_, index) => ({ ...task, id: `pending-${index}`, title: `生活待办 ${index}` }));
    vi.mocked(bridge.listTasks).mockResolvedValue(pendingTasks);
    render(<LifePanel />);

    await screen.findByRole("button", { name: "完成 生活待办 29" });
    expect(document.querySelectorAll(".life-task-title")).toHaveLength(30);
    expect(bridge.listTasks).toHaveBeenCalledExactlyOnceWith({ category: "生活", status: "pending", limit: 30 });
  });
});

describe("生活购买编辑与票据", () => {
  it("最近购买详情可直接编辑单商品记录，并显示原购买字段", async () => {
    render(<LifePanel />);
    const row = await waitFor(() => {
      const found = document.querySelector<HTMLButtonElement>(".life-event-row");
      if (!found) throw new Error("等待最近购买");
      return found;
    });
    fireEvent.click(row);
    fireEvent.click(await screen.findByRole("button", { name: "编辑记录" }));

    const dialog = await screen.findByRole("dialog", { name: "编辑购买记录" });
    expect((within(dialog).getByLabelText(/^商品名称/) as HTMLInputElement).value).toBe("大米");
    expect((within(dialog).getByLabelText("数量") as HTMLInputElement).value).toBe("5");
    expect((within(dialog).getByLabelText("单位") as HTMLInputElement).value).toBe("kg");
    expect((within(dialog).getByLabelText(/^金额/) as HTMLInputElement).value).toBe("48.00");
    expect((within(dialog).getByLabelText("商家") as HTMLInputElement).value).toBe("超市");
    expect(life.lifeItemHistory).not.toHaveBeenCalled();
  });

  it("只修改可见字段时保留原始单价、商品引用与购买时刻，商家可以清空", async () => {
    render(<LifePanel />);
    await openEdit();
    fireEvent.change(screen.getByLabelText("商家"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("备注"), { target: { value: "新备注" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(life.lifeEventUpdate).toHaveBeenCalledWith("purchase-1", expect.objectContaining({
      occurred_at: stamp, merchant: "",
      items: [expect.objectContaining({ item_id: "rice", unit_price: "9.60", amount_scale: 2, note: "新备注" })],
    })));
  });

  it("含隐藏单价时变更货币会明确阻止保存", async () => {
    render(<LifePanel />);
    await openEdit();
    fireEvent.click(screen.getByRole("combobox", { name: "货币" }));
    fireEvent.click(await screen.findByRole("option", { name: "USD 美元" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await screen.findByText(/请保留原货币/);
    expect(life.lifeEventUpdate).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "编辑购买记录" })).not.toBeNull();
  });

  it("多商品记录保持禁止单行编辑，不引导用户前往不存在的编辑入口", async () => {
    vi.mocked(life.lifeEventDetail).mockResolvedValue({ ...eventDetail, items: [...eventDetail.items, { ...eventDetail.items[0], id: "row-2" }] });
    render(<LifePanel />);
    await openHistory();
    fireEvent.click(screen.getByRole("button", { name: "编辑 大米" }));
    await waitFor(() => expect(useUiStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining("仅支持含一件商品"), { kind: "warning" }));
    expect(screen.queryByRole("dialog", { name: "编辑购买记录" })).toBeNull();
    expect(life.lifeEventUpdate).not.toHaveBeenCalled();
  });

  it("关联票据在暂存架按类型读取，可翻到较早文件并关联", async () => {
    const older = { ...receipt, id: "older-file", display_name: "旧发票.pdf", kind: "file" as const };
    vi.mocked(bridge.shelfList).mockImplementation(async (opts) => {
      if (opts?.kind !== "file") return { items: [], total: 0 };
      return { items: opts.offset ? [older] : Array.from({ length: 50 }, (_, i) => ({
        ...older, id: `new-${i}`, display_name: `收据 ${i}`,
      })), total: 51 };
    });
    render(<LifePanel />);
    await openHistory();
    fireEvent.click(screen.getByRole("button", { name: "添加票据" }));
    fireEvent.click(await screen.findByRole("button", { name: "加载更多暂存文件" }));
    fireEvent.click(await screen.findByRole("radio", { name: /旧发票/ }));
    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    await waitFor(() => expect(life.lifeDocumentLinkCreate).toHaveBeenCalledWith(expect.objectContaining({ document_ref: older.id })));
  });

  it("恢复后缺少本机互传记录的票据显示缺失，点击时提示重发", async () => {
    vi.mocked(life.lifeDocumentLinksList).mockResolvedValue([{ ...link, document_source: "capture_asset",
      transfer_state: "metadata_only", remote_source: "file", remote_ref: "expired", local_file_available: false }]);
    render(<LifePanel />);
    const missing = await screen.findByText("本机无互传记录");
    fireEvent.click(missing);
    expect(bridge.mobileFileReveal).not.toHaveBeenCalled();
    expect(useUiStore.getState().showToast).toHaveBeenCalledWith(expect.stringContaining("手机原图"), { kind: "warning" });
  });

  it("再次购买读取票据，预填商品后仍能关联本次新票据", async () => {
    render(<LifePanel />);
    await openHistory();
    fireEvent.click(screen.getByRole("button", { name: "记录本次购买" }));
    await screen.findByRole("dialog", { name: "记录购买" });
    await waitFor(() => expect(bridge.shelfList).toHaveBeenCalledWith({ kind: "image", offset: 0, limit: 50, sort: "recent" }));
    expect((screen.getByLabelText(/^商品名称/) as HTMLInputElement).value).toBe("大米");
    expect((screen.getByLabelText("单位") as HTMLInputElement).value).toBe("kg");
    expect((screen.getByLabelText("数量") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText(/^金额/) as HTMLInputElement).value).toBe("");
    fireEvent.click(screen.getByRole("combobox", { name: "关联票据" }));
    fireEvent.click(await screen.findByRole("option", { name: /新小票.jpg/ }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(life.lifeDocumentLinkCreate).toHaveBeenCalledWith(expect.objectContaining({
      owner_type: "event", owner_id: "purchase-1", document_ref: "receipt-1", transfer_state: "local",
    })));
    expect(life.lifeEventCreate).toHaveBeenCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ name: "大米", quantity_unit: "kg", quantity_value: null, total_price: null, unit_price: null, currency: "CNY" })],
    }));
  });

  it("记录本次购买优先使用已配置币种，沿用单位但不复制历史价格", async () => {
    useSettingsStore.setState({ settings: { life_default_currency: " usd " } as bridge.Settings });
    render(<LifePanel />);
    await openHistory();
    fireEvent.click(screen.getByRole("button", { name: "记录本次购买" }));

    const dialog = await screen.findByRole("dialog", { name: "记录购买" });
    expect(within(dialog).getByRole("combobox", { name: "货币" }).textContent).toContain("USD");
    expect((within(dialog).getByLabelText("单位") as HTMLInputElement).value).toBe("kg");
    expect((within(dialog).getByLabelText(/^金额/) as HTMLInputElement).value).toBe("");
    fireEvent.change(within(dialog).getByLabelText("数量"), { target: { value: "2" } });
    fireEvent.change(within(dialog).getByLabelText(/^金额/), { target: { value: "21.50" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() => expect(life.lifeEventCreate).toHaveBeenCalledWith(expect.objectContaining({
      items: [expect.objectContaining({ name: "大米", quantity_unit: "kg", quantity_value: "2", total_price: "21.50", unit_price: null, currency: "USD" })],
    })));
    expect(life.lifeEventUpdate).not.toHaveBeenCalled();
  });

  it("从详情关联缺失文件时准确写入 missing 状态", async () => {
    vi.mocked(bridge.shelfList).mockResolvedValue({ items: [{ ...receipt, exists_state: "missing" }], total: 1 });
    render(<LifePanel />);
    await openHistory();
    fireEvent.click(screen.getByRole("button", { name: "添加票据" }));
    fireEvent.click(await screen.findByRole("radio", { name: /新小票.jpg/ }));
    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    await waitFor(() => expect(life.lifeDocumentLinkCreate).toHaveBeenCalledWith(expect.objectContaining({ transfer_state: "missing" })));
  });
});

describe("生活待办并发操作", () => {
  it("同一任务写入未完成时不重复翻转状态，结束后可继续操作", async () => {
    const pending = deferred<bridge.Task>();
    vi.mocked(bridge.toggleTask).mockReturnValueOnce(pending.promise);
    render(<LifePanel />);
    const button = await screen.findByRole("button", { name: "完成 交水费" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(bridge.toggleTask).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    vi.mocked(bridge.listTasks).mockImplementation(async (filter) => filter?.status === "completed" ? [{ ...task, status: "completed" }] : []);
    await act(async () => pending.resolve({ ...task, status: "completed" }));
    const restore = await screen.findByRole("button", { name: "恢复 交水费" });
    expect((restore as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(restore);
    await waitFor(() => expect(bridge.toggleTask).toHaveBeenCalledTimes(2));
  });
});
