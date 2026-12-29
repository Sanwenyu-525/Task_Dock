/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import ItemsPanel from "./ItemsPanel";
import type { DevPageProps } from "./pageProps";
import type { WorkspaceItemDeletePreview } from "../../../workspace/workspaceItemDeletion";
const { previewRequest } = vi.hoisted(() => ({ previewRequest: vi.fn() }));
vi.mock("../../../workspace/workspaceItemDeletion", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../workspace/workspaceItemDeletion")>()),
  previewWorkspaceItemDeletion: previewRequest,
}));

const parent: WorkspaceItem = {
  id: "a", projectId: "p", title: "审核筛选条件恢复", stage: "联调", parentId: null,
  status: "todo", metadataJson: "{}", sortOrder: 0, createdAt: "2026-12-01", updatedAt: "2026-12-01",
};
const child: WorkspaceItem = {
  ...parent, id: "b", title: "调整窄窗布局", stage: "界面 / 交互", status: "done", parentId: "a",
};
const sibling: WorkspaceItem = { ...child, parentId: null };

function deferredItemAction() {
  type Result = Awaited<ReturnType<DevPageProps["updateItem"]>>;
  let finish!: (result: Result) => void;
  const pending = new Promise<Result>((resolve) => { finish = resolve; });
  return { pending, finish };
}

function props(overrides: Partial<DevPageProps> = {}) {
  return {
    project: { id: "p", name: "审核项目" }, projectId: "p", items: [parent, child],
    archived: false, loadStatus: "ready", addItem: vi.fn().mockResolvedValue("ok"), onNotice: vi.fn(),
    ...overrides,
  } as DevPageProps;
}

const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const search = (value: string) => fireEvent.change(screen.getByLabelText("搜索事项"), { target: { value } });

afterEach(cleanup);

describe("开发事项", () => {
  it("删除 A 等待期间打开并编辑无关 B，A 成功刷新后不能关闭 B 的草稿", async () => {
    const { pending, finish } = deferredItemAction();
    const removeItem = vi.fn().mockReturnValue(pending);
    const preview: WorkspaceItemDeletePreview = { projectId: parent.projectId, target: { id: parent.id,title: parent.title,revision: 1 },
      impact: { descendantsDeleted: 0, gameLinksDeleted: 0, issueLinksDeleted: 0, visualLinksDeleted: 0, itemReviewsDeleted: 0 },
      previewHash: "a".repeat(64) };
    previewRequest.mockResolvedValueOnce(preview);
    const input = props({ items: [parent, sibling], removeItem });
    const page = render(<ItemsPanel {...input} />);
    click("列表");
    click(`删除事项「${parent.title}」`);
    const dialog = await screen.findByRole("dialog", { name: /删除「审核筛选条件恢复」/ });
    expect(removeItem).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(removeItem).toHaveBeenCalledExactlyOnceWith(parent, preview));
    click(sibling.title);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "B 的未保存草稿" } });
    // 真实写入成功后 context 先刷新事项清单，再返回 ok。
    page.rerender(<ItemsPanel {...input} items={[sibling]} />);
    await act(async () => { finish("ok"); await pending; });
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "B 的未保存草稿");
    expect(input.onNotice).toHaveBeenCalledWith("ok", `已删除事项「${parent.title}」`);
  });

  it.each(["ok", "failed"] as const)("A 编辑迟到 %s 后仍保留 B 草稿、正确写 B", async (result) => {
    const { pending, finish } = deferredItemAction();
    const updateItem = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce("ok");
    const input = props({ items: [parent, sibling], updateItem, actionError: null });
    const page = render(<ItemsPanel {...input} />);
    click(`事项 ${parent.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "A 的已提交编辑" } });
    click("保存");
    expect(updateItem).toHaveBeenNthCalledWith(1, parent, expect.objectContaining({ title: "A 的已提交编辑" }));
    click("关闭");
    click(`事项 ${sibling.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "B 的独立新草稿" } });
    if (result === "failed") page.rerender(<ItemsPanel {...input} actionError="A 保存版本冲突" />);
    await act(async () => { finish(result); await pending; });
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "B 的独立新草稿");
    expect(screen.queryByText("A 保存版本冲突")).toBeNull();
    expect(screen.queryByText("保存失败，草稿仍保留")).toBeNull();
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false);
    await act(async () => { click("保存"); });
    expect(updateItem).toHaveBeenNthCalledWith(2, sibling, expect.objectContaining({ title: "B 的独立新草稿" }));
  });

  it("取消进行中的编辑并重新编辑同一事项，旧成功不能关闭新的编辑会话", async () => {
    const { pending, finish } = deferredItemAction();
    const updateItem = vi.fn().mockReturnValueOnce(pending);
    render(<ItemsPanel {...props({ updateItem })} />);
    click(`事项 ${parent.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "首次编辑" } });
    click("保存");
    click("取消");
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "新的同事项草稿" } });
    await act(async () => { finish("ok"); await pending; });
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "新的同事项草稿");
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false);
  });

  it("保存请求在途时继续修改当前草稿，迟到成功不能丢弃新增输入", async () => {
    const { pending, finish } = deferredItemAction();
    const updateItem = vi.fn().mockReturnValueOnce(pending);
    render(<ItemsPanel {...props({ updateItem })} />);
    click(`事项 ${parent.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "已提交版本" } });
    click("保存");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "提交后新增的内容" } });
    await act(async () => { finish("ok"); await pending; });
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "提交后新增的内容");
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false);
  });

  it("同一编辑会话保存失败仍显示本次错误、保留草稿并支持重试", async () => {
    const updateItem = vi.fn().mockResolvedValueOnce("failed").mockResolvedValueOnce("ok");
    render(<ItemsPanel {...props({ updateItem })} />);
    click(`事项 ${parent.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "需要重试的草稿" } });
    await act(async () => { click("保存"); });
    expect(screen.getByText("保存失败，草稿仍保留")).toBeTruthy();
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "需要重试的草稿");
    await act(async () => { click("保存"); });
    expect(updateItem).toHaveBeenCalledTimes(2);
    expect(updateItem).toHaveBeenLastCalledWith(parent, expect.objectContaining({ title: "需要重试的草稿" }));
    expect(screen.queryByLabelText("事项标题")).toBeNull();
  });

  it("项目访问往返后旧保存不能清掉新访问的保存锁或同 ID 草稿", async () => {
    const first = deferredItemAction();
    const second = deferredItemAction();
    const updateItem = vi.fn().mockReturnValueOnce(first.pending).mockReturnValueOnce(second.pending);
    const input = props({ updateItem });
    const page = render(<ItemsPanel {...input} />);
    click(`事项 ${parent.title}`);
    click("编辑事项");
    click("保存");
    const other = { ...parent, projectId: "q", title: "另一项目同 ID 事项" };
    page.rerender(<ItemsPanel {...props({ project: { id: "q", name: "项目 Q" } as DevPageProps["project"],
      projectId: "q", items: [other], updateItem })} />);
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    const fresh = { ...parent, title: "重新进入原项目后读取的事项" };
    page.rerender(<ItemsPanel {...input} items={[fresh]} />);
    click(`事项 ${fresh.title}`);
    click("编辑事项");
    fireEvent.change(screen.getByLabelText("事项标题"), { target: { value: "新项目访问的独立保存" } });
    click("保存");
    expect(updateItem).toHaveBeenNthCalledWith(2, fresh, expect.objectContaining({ title: "新项目访问的独立保存" }));
    await act(async () => { first.finish("ok"); await first.pending; });
    expect(screen.getByLabelText("事项标题")).toHaveProperty("value", "新项目访问的独立保存");
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", true);
    expect(input.onNotice).not.toHaveBeenCalled();
    await act(async () => { second.finish("failed"); await second.pending; });
    expect(screen.getByText("保存失败，草稿仍保留")).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存" })).toHaveProperty("disabled", false);
  });

  it.each(["看板", "列表", "统计"])("%s 中直接创建并保留视图和筛选", async (view) => {
    const input = props();
    render(<ItemsPanel {...input} />);
    click(view);
    search("审核");
    click("新建事项");
    const field = screen.getByLabelText("新事项标题");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "审核交付" } });
    click("添加");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(input.addItem).toHaveBeenCalledWith({ title: "审核交付", stage: "", parentId: null });
    expect(screen.getByRole("button", { name: view }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByDisplayValue("审核")).toBeTruthy();
  });

  it("只消费一次来自概览的新建请求，关闭后同一请求不会再打开", async () => {
    const input = props({ createItemRequest: 1, onCreateItemConsumed: vi.fn() });
    const page = render(<ItemsPanel {...input} />);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("新事项标题")));
    expect(input.onCreateItemConsumed).toHaveBeenCalledWith(1);
    click("取消");
    page.rerender(<ItemsPanel {...input} onCreateItemConsumed={vi.fn()} />);
    expect(screen.queryByRole("dialog")).toBeNull();
    page.rerender(<ItemsPanel {...input} createItemRequest={2} />);
    expect(input.onCreateItemConsumed).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("dialog")).toBeTruthy();
  });

  it("筛选同步更新泳道、详情和图表，零结果隐藏原有操作", () => {
    render(<ItemsPanel {...props()} />);
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    search("窄窗");
    expect(screen.getByLabelText("待办泳道").querySelector(".d1-board-count")?.textContent).toBe("0");
    click(`事项 ${child.title}`);
    expect(within(screen.getByLabelText("事项详情")).getByText(child.title)).toBeTruthy();
    click("统计");
    expect(screen.getByLabelText("事项阶段分布").textContent).not.toContain("联调");
    const stage = within(screen.getByLabelText("事项阶段分布"));
    expect(stage.getByText("界面 / 交互")).toBeTruthy();
    expect(stage.getAllByText("1 项 · 100%")).toHaveLength(3);
    expect(within(screen.getByLabelText("事项状态分布")).getByText("1 项 · 100%")).toBeTruthy();
    search("NO_RESULT_901");
    expect(screen.queryByText(/100%/)).toBeNull();
    click("看板");
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    expect(screen.queryByRole("button", { name: "删除事项" })).toBeNull();
    click("清空筛选");
    expect(screen.queryByLabelText("事项详情")).toBeNull();
  });

  it("事项状态筛选按状态过滤泳道并同步计数，切回全部保留搜索词", async () => {
    render(<ItemsPanel {...props()} />);
    expect(screen.queryByLabelText("事项统计")).toBeNull();
    search("窄窗");
    expect(screen.getByText("当前筛选 1 / 2 项")).toBeTruthy();

    const statusSelect = screen.getByRole("combobox", { name: "事项状态筛选" });
    fireEvent.click(statusSelect);
    fireEvent.click(await screen.findByRole("option", { name: "状态：待办" }));
    expect(screen.getByText("当前筛选 0 / 2 项")).toBeTruthy();
    expect(screen.getByText("没有符合当前筛选的事项。请调整搜索条件或清空筛选。")).toBeTruthy();
    expect(screen.queryByLabelText("事项详情")).toBeNull();

    fireEvent.click(screen.getByRole("combobox", { name: "事项状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "状态：已完成" }));
    expect(screen.getByText("当前筛选 1 / 2 项")).toBeTruthy();
    expect(screen.getByLabelText("已完成泳道").querySelector(".d1-board-count")?.textContent).toBe("1");
    expect(screen.getByLabelText("待办泳道").querySelector(".d1-board-count")?.textContent).toBe("0");

    fireEvent.click(screen.getByRole("combobox", { name: "事项状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "状态：全部" }));
    expect(screen.getByDisplayValue("窄窗")).toBeTruthy();
    expect(screen.getByText("当前筛选 1 / 2 项")).toBeTruthy();
    click("清空筛选");
    expect(screen.getByText("当前筛选 2 / 2 项")).toBeTruthy();
  });

  it("看板五个泳道列展示完整状态名与独立计数胶囊", () => {
    render(<ItemsPanel {...props()} />);
    const board = document.querySelector(".d1-board") as HTMLElement;
    expect(board).toBeTruthy();
    const expected: Array<[string, string]> = [["待办", "1"], ["进行中", "0"], ["受阻", "0"], ["已完成", "1"], ["归档", "0"]];
    const cols = board.querySelectorAll(":scope > .d1-board-col");
    expect(cols).toHaveLength(5);
    for (const [label, count] of expected) {
      const lane = screen.getByLabelText(`${label}泳道`);
      expect(lane.parentElement).toBe(board);
      expect(lane.querySelector(".d1-board-col-title")?.textContent).toBe(label);
      expect(lane.querySelector(".d1-board-count")?.textContent).toBe(count);
      expect(within(lane).getByRole("button", { name: "添加事项" })).toBeTruthy();
    }
  });

  it("事项独立通道 loading 时不被整体 ready 冒充，也不显示旧事项", () => {
    render(<ItemsPanel {...props({ itemsStatus: "loading", itemsError: null })} />);
    expect(screen.getByText("正在读取事项…")).toBeTruthy();
    expect(screen.getByText("当前筛选 — 项")).toBeTruthy();
    expect(screen.queryByRole("button", { name: `事项 ${parent.title}` })).toBeNull();
  });

  it("只显示一份带父事项名称的草稿，失败后保留输入与归属", async () => {
    const addItem = vi.fn().mockResolvedValue("failed");
    render(<ItemsPanel {...props({ addItem })} />);
    click(`事项 ${parent.title}`);
    const drawer = screen.getByRole("dialog");
    click("新增子事项");
    expect(screen.getByRole("dialog")).toBe(drawer);
    expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
    expect(screen.getByRole("dialog", { name: "添加子事项" }).textContent).toContain(parent.title);
    const field = screen.getByLabelText("新子事项标题");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "检查归属" } });
    expect(screen.getAllByDisplayValue("检查归属")).toHaveLength(1);
    click("添加子事项");
    await screen.findByRole("alert");
    expect(addItem).toHaveBeenCalledWith({ title: "检查归属", stage: "", parentId: "a" });
    expect(screen.getByDisplayValue("检查归属")).toBeTruthy();
  });

  it("编辑状态期间不提供即时切换入口，保存按钮只在底栏出现一次", () => {
    render(<ItemsPanel {...props()} />);
    click(`事项 ${parent.title}`);
    const detail = within(screen.getByLabelText("事项详情"));
    expect(detail.getByRole("button", { name: "待办" })).toBeTruthy();
    click("编辑事项");
    expect(detail.queryByRole("button", { name: "待办" })).toBeNull();
    expect(detail.getByLabelText("事项状态")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1);
    expect(detail.queryByRole("button", { name: "保存" })).toBeNull();
    click("取消");
    expect(detail.getByRole("button", { name: "待办" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  });
});
