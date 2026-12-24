/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import ItemsPanel from "./ItemsPanel";
import type { DevPageProps } from "./pageProps";

const parent: WorkspaceItem = {
  id: "a", projectId: "p", title: "审核筛选条件恢复", stage: "联调", parentId: null,
  status: "todo", metadataJson: "{}", sortOrder: 0, createdAt: "2026-12-01", updatedAt: "2026-12-01",
};
const child: WorkspaceItem = {
  ...parent, id: "b", title: "调整窄窗布局", stage: "界面 / 交互", status: "done", parentId: "a",
};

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
    search("窄窗");
    expect(screen.getByLabelText("待办泳道").textContent).toContain("(0)");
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
    expect(screen.getByLabelText("事项详情")).toBeTruthy();
  });

  it("保留主仓状态卡筛选，重复点击恢复当前搜索范围", () => {
    render(<ItemsPanel {...props()} />);
    search("窄窗");
    const metrics = within(screen.getByLabelText("事项统计"));
    const blocked = metrics.getByRole("button", { name: /受阻/ });
    fireEvent.click(blocked);
    expect(blocked.getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("事项详情")).toBeNull();
    fireEvent.click(blocked);
    expect(screen.getByDisplayValue("窄窗")).toBeTruthy();
    expect(within(screen.getByLabelText("事项详情")).getByText(child.title)).toBeTruthy();
  });

  it("事项统计覆盖全部五个状态栏，总数口径可见待办", () => {
    render(<ItemsPanel {...props()} />);
    const metrics = within(screen.getByLabelText("事项统计"));
    for (const label of ["全部事项", "待办", "进行中", "受阻", "已完成", "归档"]) {
      expect(metrics.getByRole("button", { name: new RegExp(label) })).toBeTruthy();
    }
  });

  it("只显示一份带父事项名称的草稿，失败后保留输入与归属", async () => {
    const addItem = vi.fn().mockResolvedValue("failed");
    render(<ItemsPanel {...props({ addItem })} />);
    click("新增子事项");
    expect(screen.getByRole("dialog").textContent).toContain(parent.title);
    const field = screen.getByLabelText("新子事项标题");
    await waitFor(() => expect(document.activeElement).toBe(field));
    fireEvent.change(field, { target: { value: "检查归属" } });
    expect(screen.getAllByDisplayValue("检查归属")).toHaveLength(1);
    click("添加子事项");
    await screen.findByRole("alert");
    expect(addItem).toHaveBeenCalledWith({ title: "检查归属", stage: "", parentId: "a" });
    expect(screen.getByDisplayValue("检查归属")).toBeTruthy();
  });

  it("编辑状态期间不提供即时切换入口", () => {
    render(<ItemsPanel {...props()} />);
    const detail = within(screen.getByLabelText("事项详情"));
    expect(detail.getByRole("button", { name: "待办" })).toBeTruthy();
    click("编辑事项");
    expect(detail.queryByRole("button", { name: "待办" })).toBeNull();
    expect(detail.getByLabelText("事项状态")).toBeTruthy();
    click("取消");
    expect(detail.getByRole("button", { name: "待办" })).toBeTruthy();
  });
});
