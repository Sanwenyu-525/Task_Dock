/** @vitest-environment jsdom */
//! 制作事项摘要：统计口径、优先级、抽屉打开与独立读取通道的状态回归。

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceItem } from "../../../../lib/contracts/models";
import type { WorkspaceProjectContext } from "../../../../workspace/workspaceProjectContextTypes";
import GameProductionOverview from "./GameProductionOverview";

function item(id: string, status: WorkspaceItem["status"], overrides: Partial<WorkspaceItem> = {}): WorkspaceItem {
  return {
    id, status, projectId: "game-1", parentId: null, title: `事项${id}`, stage: "关卡",
    sortOrder: 0, metadataJson: "{}", createdAt: "2026-12-06T00:00:00Z", updatedAt: "2026-12-06T00:00:00Z",
    ...overrides,
  };
}

function context(overrides: Partial<WorkspaceProjectContext> = {}): WorkspaceProjectContext {
  return {
    items: [], itemsStatus: "ready", itemsError: null, reload: vi.fn(async () => undefined),
    ...overrides,
  } as WorkspaceProjectContext;
}

afterEach(cleanup);

describe("GameProductionOverview", () => {
  it("完成率排除归档事项，并按受阻、进行中、待办、完成排序", () => {
    const items = [item("done", "done"), item("todo", "todo"), item("archive", "archived"), item("doing", "doing"), item("blocked", "blocked")];
    render(<GameProductionOverview ctx={context({ items })} onOpenItem={vi.fn()} onOpenItems={vi.fn()} />);

    expect(screen.getByText("1 / 4")).toBeTruthy();
    expect(screen.getByText("25%")).toBeTruthy();
    const rows = within(screen.getByRole("list", { name: "制作事项摘要" })).getAllByRole("button");
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual([
      "打开制作事项：事项blocked（受阻，关卡）",
      "打开制作事项：事项doing（进行中，关卡）",
      "打开制作事项：事项todo（待办，关卡）",
      "打开制作事项：事项done（完成，关卡）",
    ]);
    expect(screen.queryByText("事项archive")).toBeNull();
    const legend = within(screen.getByLabelText("事项状态图例")).getAllByRole("listitem");
    expect(legend.map((li) => li.textContent)).toEqual(["受阻 1", "进行中 1", "待办 1", "完成 1"]);
  });

  it("点击事项行打开详情抽屉，在抽屉内打开事项先关闭抽屉再回调；全部事项入口回调", () => {
    const onOpenItem = vi.fn();
    const onOpenItems = vi.fn();
    render(
      <GameProductionOverview
        ctx={context({ items: Array.from({ length: 8 }, (_, index) => item(String(index), "todo", { sortOrder: index })) })}
        onOpenItem={onOpenItem}
        onOpenItems={onOpenItems}
      />,
    );

    expect(within(screen.getByRole("list", { name: "制作事项摘要" })).getAllByRole("listitem")).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "打开制作事项：事项2（待办，关卡）" }));

    const drawer = screen.getByRole("dialog", { name: "事项2" });
    expect(drawer.getAttribute("aria-modal")).toBe("true");
    expect(drawer.querySelector(".go-tag")!.textContent).toBe("待办");
    const facts = within(drawer.querySelector(".go-drawer-facts")!);
    expect(facts.getByText("所属阶段")).toBeTruthy();
    expect(facts.getByText("关卡")).toBeTruthy();
    expect(facts.getByText("当前状态")).toBeTruthy();
    expect(facts.getByText("待办")).toBeTruthy();

    fireEvent.click(within(drawer).getByRole("button", { name: "在制作事项中打开" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(onOpenItem).toHaveBeenCalledWith("2");

    fireEvent.click(screen.getByRole("button", { name: "打开制作事项：事项3（待办，关卡）" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "全部事项" }));
    expect(onOpenItems).toHaveBeenCalledOnce();
  });

  it("全部完成时保留事项和满进度，阶段不重复标题", () => {
    const title = "补齐首关新手引导的完整操作反馈与中文长标题展示";
    render(<GameProductionOverview ctx={context({ items: [item("finished", "done", { title, stage: title })] })} onOpenItem={vi.fn()} onOpenItems={vi.fn()} />);

    expect(screen.getByText("100%")).toBeTruthy();
    expect(screen.getAllByText(title)).toHaveLength(1);
    expect(screen.getByRole("button", { name: `打开制作事项：${title}（完成）` })).toBeTruthy();
    expect(screen.queryByText("还没有制作事项")).toBeNull();
  });

  it("首次读取错误展示事项通道原因并通过上下文重试，不显示零进度", () => {
    const ctx = context({ itemsStatus: "error", itemsError: "事项读取超时", error: "任务关联失败" });
    render(<GameProductionOverview ctx={ctx} onOpenItem={vi.fn()} onOpenItems={vi.fn()} />);

    expect(screen.getByRole("alert").textContent).toContain("事项读取超时");
    expect(screen.queryByText(/任务关联失败/)).toBeNull();
    expect(screen.queryByText("0 / 0")).toBeNull();
    expect(screen.queryByText("还没有制作事项")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(ctx.reload).toHaveBeenCalledOnce();
  });

  it("刷新失败保留已读取的进度、事项和打开操作", () => {
    const onOpenItem = vi.fn();
    render(<GameProductionOverview ctx={context({ itemsStatus: "error", itemsError: "刷新超时", items: [item("kept", "done")] })} onOpenItem={onOpenItem} onOpenItems={vi.fn()} />);

    expect(screen.getByRole("alert").textContent).toContain("显示上次读取的事项；刷新失败");
    expect(screen.getByText("1 / 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开制作事项：事项kept（完成，关卡）" }));
    const drawer = screen.getByRole("dialog", { name: "事项kept" });
    fireEvent.click(within(drawer).getByRole("button", { name: "在制作事项中打开" }));
    expect(onOpenItem).toHaveBeenCalledWith("kept");
  });

  it("真实空态与仅有归档事项分别说明，始终保留完整列表入口", () => {
    const callbacks = { onOpenItem: vi.fn(), onOpenItems: vi.fn() };
    const view = render(<GameProductionOverview ctx={context()} {...callbacks} />);
    expect(screen.getByText("还没有制作事项")).toBeTruthy();
    expect(screen.queryByText("0 / 0")).toBeNull();

    view.rerender(<GameProductionOverview ctx={context({ items: [item("archive", "archived")] })} {...callbacks} />);
    expect(screen.getByText("暂无未归档事项")).toBeTruthy();
    expect(screen.getByRole("button", { name: "全部事项" })).toBeTruthy();
  });

  it("只依据事项通道显示加载与成功，不被其他通道失败覆盖", () => {
    const callbacks = { onOpenItem: vi.fn(), onOpenItems: vi.fn() };
    const view = render(<GameProductionOverview ctx={context({ itemsStatus: "loading" })} {...callbacks} />);
    expect(screen.getByRole("status").textContent).toContain("正在加载制作事项");
    expect(screen.queryByText("还没有制作事项")).toBeNull();
    expect(screen.queryByText("0 / 0")).toBeNull();

    view.rerender(<GameProductionOverview ctx={context({ itemsStatus: "ready", status: "error", linksError: "关联任务读取失败", items: [item("available", "todo")] })} {...callbacks} />);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("button", { name: "打开制作事项：事项available（待办，关卡）" })).toBeTruthy();
  });
});
