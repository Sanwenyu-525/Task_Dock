/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../lib/bridge";
import ItemsPanel from "./ItemsPanel";
import { formatMonthDay } from "./ui";
import type { DevPageProps } from "./pageProps";

const items: WorkspaceItem[] = [
  {
    id: "it-todo", projectId: "p", title: "资源面板第三轮打磨", stage: "设计", parentId: null,
    status: "todo", metadataJson: JSON.stringify({ note: "收敛卡片密度" }),
    sortOrder: 0, createdAt: "2026-12-17T14:05:00+08:00", updatedAt: "2026-12-20T11:30:00+08:00",
  },
  {
    id: "it-doing", projectId: "p", title: "调度器排队偶发空转", stage: "实现 / 调度器", parentId: null,
    status: "doing", metadataJson: "{}", sortOrder: 1, createdAt: "2026-12-16T10:00:00+08:00", updatedAt: "2026-12-21T09:00:00+08:00",
  },
  {
    id: "it-blocked", projectId: "p", title: "复现相位 queued 的台账残留", stage: "验证", parentId: null,
    status: "blocked", metadataJson: "{}", sortOrder: 2, createdAt: "2026-12-15T10:00:00+08:00", updatedAt: "2026-12-19T09:00:00+08:00",
  },
  {
    id: "it-done", projectId: "p", title: "修复质量页筛选错位", stage: "验收", parentId: null,
    status: "done", metadataJson: "{}", sortOrder: 3, createdAt: "2026-12-14T10:00:00+08:00", updatedAt: "2026-12-18T09:00:00+08:00",
  },
  {
    id: "it-sub", projectId: "p", title: "空态引导补齐", stage: "设计", parentId: "it-todo",
    status: "done", metadataJson: "{}", sortOrder: 4, createdAt: "2026-12-17T10:00:00+08:00", updatedAt: "2026-12-17T10:00:00+08:00",
  },
];

function props(overrides: Partial<DevPageProps> = {}): DevPageProps {
  return {
    project: { id: "p", name: "原型验收项目" },
    projectId: "p",
    archived: false,
    items,
    links: [],
    loadStatus: "ready",
    loadError: null,
    reload: vi.fn(async () => undefined),
    addItem: vi.fn().mockResolvedValue("ok"),
    saveItem: vi.fn().mockResolvedValue("ok"),
    updateItem: vi.fn().mockResolvedValue("ok"),
    cycleItemStatus: vi.fn().mockResolvedValue("ok"),
    removeItem: vi.fn().mockResolvedValue("ok"),
    actionError: null,
    onNotice: vi.fn(),
    ...overrides,
  } as DevPageProps;
}

afterEach(cleanup);

describe("开发事项 · 原型像素级复刻契约", () => {
  it("默认不自动选中：无详情抽屉、无六统计卡，五个泳道在同一 board 内且卡片不含编号 chip", () => {
    render(<ItemsPanel {...props()} />);

    expect(screen.queryByLabelText("事项详情")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByLabelText("事项统计")).toBeNull();
    expect(document.querySelector(".d1-idchip")).toBeNull();

    const board = document.querySelector(".d1-board") as HTMLElement;
    expect(board).not.toBeNull();
    const cols = Array.from(board.querySelectorAll(":scope > .d1-board-col"));
    expect(cols).toHaveLength(5);
    expect(cols.map((col) => col.getAttribute("aria-label"))).toEqual([
      "待办泳道", "进行中泳道", "受阻泳道", "已完成泳道", "归档泳道",
    ]);
    for (const col of cols) expect(col.parentElement).toBe(board);

    const card = screen.getByRole("button", { name: "事项 资源面板第三轮打磨" });
    expect(card.querySelector(".d1-idchip")).toBeNull();
    expect(card.querySelector(".d1-task-card-title")?.textContent).toBe("资源面板第三轮打磨");
    expect(card.textContent).toContain("1 / 1 子事项");
    expect(card.textContent).toContain(formatMonthDay("2026-12-20T11:30:00+08:00"));
    expect(screen.getAllByRole("button", { name: "添加事项" })).toHaveLength(5);
  });

  it("点击看板卡片打开右侧详情抽屉：唯一 aria-label=事项详情、底栏删除在左完成在右，完成可关闭", () => {
    render(<ItemsPanel {...props()} />);
    fireEvent.click(screen.getByRole("button", { name: "事项 资源面板第三轮打磨" }));

    const drawerDialog = screen.getByRole("dialog", { name: "事项详情弹窗" });
    expect(drawerDialog).toBeTruthy();
    expect(document.querySelectorAll('[aria-label="事项详情"]')).toHaveLength(1);
    const detail = screen.getByLabelText("事项详情");
    expect(within(detail).getByRole("heading", { name: "资源面板第三轮打磨" })).toBeTruthy();
    expect(within(detail).getByLabelText("关联需求与 Bug")).toBeTruthy();
    expect(within(detail).getByLabelText("事项描述").textContent).toContain("收敛卡片密度");

    expect(screen.getByRole("button", { name: "删除事项" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "完成" }));
    expect(screen.queryByLabelText("事项详情")).toBeNull();
  });

  it("列表态点行标题在当前视图弹出抽屉，Esc 关闭抽屉后仍停留在列表视图", async () => {
    const user = userEvent.setup();
    render(<ItemsPanel {...props()} />);

    await user.click(screen.getByRole("button", { name: "列表" }));
    expect(screen.getByRole("button", { name: "列表" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByLabelText("事项详情")).toBeNull();

    await user.click(screen.getByRole("button", { name: "调度器排队偶发空转" }));
    expect(screen.getByLabelText("事项详情")).toBeTruthy();
    expect(screen.getByRole("button", { name: "列表" }).getAttribute("aria-pressed")).toBe("true");

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByLabelText("事项详情")).toBeNull());
    expect(screen.getByRole("button", { name: "列表" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("table", { name: "开发事项列表" })).toBeTruthy();

    // 编辑态保存/取消仅出现在底栏各一次，取消后非编辑态不再出现保存按钮。
    await user.click(screen.getByRole("button", { name: "看板" }));
    await user.click(screen.getByRole("button", { name: "事项 调度器排队偶发空转" }));
    await user.click(within(screen.getByLabelText("事项详情")).getByRole("button", { name: "编辑事项" }));
    expect(screen.getAllByRole("button", { name: "保存" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "取消" })).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  });

  it("列表态顶部先渲染按状态分布整幅卡、表格固定五列；统计态为双分布卡且无顶部摘要卡", () => {
    render(<ItemsPanel {...props()} />);
    expect(screen.queryByLabelText("按状态分布")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "列表" }));
    const summary = screen.getByLabelText("按状态分布");
    const viewbar = screen.getByRole("group", { name: "事项视图" }).parentElement as HTMLElement;
    expect(Boolean(summary.compareDocumentPosition(viewbar) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

    const table = screen.getByRole("table", { name: "开发事项列表" });
    expect(within(table).getAllByRole("columnheader").map((node) => node.textContent)).toEqual([
      "事项", "阶段", "状态", "子任务", "更新时间",
    ]);
    expect(screen.queryByText("操作")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "统计" }));
    expect(screen.getByRole("region", { name: "事项阶段分布" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "事项状态分布" })).toBeTruthy();
    expect(screen.queryByLabelText("按状态分布")).toBeNull();
    expect(screen.getByLabelText("搜索事项")).toBeTruthy();
  });

  it("非待办泳道底部「添加事项」用 saveItem 带上该列真实状态，待办泳道仍走 addItem", async () => {
    const addItem = vi.fn().mockResolvedValue("ok");
    const saveItem = vi.fn().mockResolvedValue("ok");
    render(<ItemsPanel {...props({ addItem, saveItem })} />);

    fireEvent.click(within(screen.getByLabelText("进行中泳道")).getByRole("button", { name: "添加事项" }));
    const dialog = screen.getByRole("dialog", { name: "新建事项" });
    expect(dialog.textContent).toContain("初始状态为进行中");
    fireEvent.change(screen.getByLabelText("新事项标题"), { target: { value: "处理调度空转" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "添加" }));

    await waitFor(() =>
      expect(saveItem).toHaveBeenCalledWith({ title: "处理调度空转", stage: null, parentId: null, status: "doing" }),
    );
    expect(addItem).not.toHaveBeenCalled();

    fireEvent.click(within(screen.getByLabelText("待办泳道")).getByRole("button", { name: "添加事项" }));
    fireEvent.change(screen.getByLabelText("新事项标题"), { target: { value: "常规待办事项" } });
    fireEvent.click(screen.getByRole("button", { name: "添加" }));
    await waitFor(() =>
      expect(addItem).toHaveBeenCalledWith({ title: "常规待办事项", stage: "", parentId: null }),
    );
    expect(saveItem).toHaveBeenCalledTimes(1);
  });
});
