// @vitest-environment jsdom
import { cleanup, createEvent, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import userEvent from "@testing-library/user-event";
import type { WorkItem } from "../../../../lib/developmentLifecycle";
import {
  getLifecycleFilterOptions,
  getLifecycleStatusColumns,
  LifecycleBoard,
  LifecycleList,
  LifecycleToolbar,
  type LifecycleFilters,
} from "./LifecycleViews";
import css from "./lifecycle.css?raw";
import * as clipboard from "../../../../lib/clipboard";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function item(overrides: Partial<WorkItem> = {}): WorkItem {
  return {
    ref: { workspaceProjectId: "root-a", kind: "feature", id: "feature-1", planningProjectId: "plan-a" },
    displayKind: "feature", title: "文件预览导航优化",
    nativeStatus: { namespace: "feature", value: "planned", label: "待开始" },
    priority: { namespace: "feature", raw: "P1", label: "P1" }, nativeRevision: 1,
    dueAt: null, archived: false, actions: [], source: { domain: "planning", observedAt: "2026-12-05" },
    assignee: null, updatedAt: "2026-12-05", planningProjectTitle: "十二月计划", ...overrides,
  };
}

const filters: LifecycleFilters = {
  type: "all", status: "all", priority: "all", query: "", planScope: "project",
};

function dragTransfer() {
  const values = new Map<string, string>();
  return {
    types: [] as string[], effectAllowed: "none", dropEffect: "none",
    setData(type: string, value: string) { values.set(type, value); this.types.push(type); },
    getData(type: string) { return values.get(type) ?? ""; },
  };
}

describe("研发工作项视图", () => {
  it("列表和看板给同名任务加相同编号，打开详情使用对应引用", () => {
    const items = ["a", "b"].map(id => item({ title: "验收说明", displayKind: "task",
      ref: { workspaceProjectId: "root-a", kind: "task", id, planningProjectId: null },
      priority: { namespace: "task", raw: 2, label: "2" } }));
    const props = { items, selectedRef: null, onSelect: vi.fn(), onOpen: vi.fn() };
    const view = render(<LifecycleList {...props} />);
    for (const element of [<LifecycleList {...props} />, <LifecycleBoard {...props} typeFilter="all" />]) {
      view.rerender(element);
      expect(screen.getAllByText("中")).toHaveLength(2);
      for (const task of items) {
        const label = `验收说明 · #${task.ref.id}`;
        expect(screen.getByRole("button", { name: `选择任务：${label}` }).textContent).toBe(label);
        fireEvent.click(screen.getByRole("button", { name: `打开详情：${label}` }));
        expect(props.onOpen).toHaveBeenLastCalledWith(task.ref, expect.any(HTMLElement));
      }
    }
  });

  it("同屏区分无关联、来源不可用与截断，优先露出有 Bug 的功能", () => {
    const requirement = (id: string): WorkItem => item({
      ref: { workspaceProjectId: "root-a", kind: "issue", id, planningProjectId: "plan-a" },
      title: id, displayKind: "improvement",
    });
    const empty = requirement("空"); empty.requirementTrace = { features: [], truncated: false };
    const missing = requirement("未知");
    const partial = requirement("部分");
    const features = ["列表", "排序", "导出"].map(id => ({
      ref: { ...partial.ref, kind: "feature" as const, id }, title: id, status: "planned", bugs: [],
    }));
    const bug = { ref: { ...partial.ref, id: "bug" }, title: "导出失败", status: "open" };
    partial.requirementTrace = { features: [features[0], features[1], { ...features[2], bugs: [bug] }], truncated: true };
    render(<LifecycleList items={[empty, missing, partial]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} />);
    const cells = screen.getAllByRole("rowheader");
    expect(within(cells[0]).getByText("尚未关联实现功能")).toBeTruthy();
    expect(within(cells[1]).getByText("功能与 Bug 关联暂不可用")).toBeTruthy();
    expect(within(cells[2]).getByText(/仅显示部分关联/)).toBeTruthy();
    const bugLink = within(cells[2]).getByRole("button", { name: /查看 Bug：导出失败/ });
    expect(bugLink.closest("details")).toBeNull();
    expect(within(cells[2]).getByText("另 1 项功能")).toBeTruthy();
  });

  it("看板列可折叠并按项目根和对象类型恢复偏好，不改业务状态", async () => {
    const user = userEvent.setup(); const value = item(); const request = vi.fn();
    const props = { items: [value], selectedRef: null, onSelect: vi.fn(), onOpen: vi.fn(), onRequestAction: request };
    const { rerender } = render(<LifecycleBoard {...props} typeFilter="feature" />);
    await user.click(screen.getByRole("button", { name: "收起待开始列" }));
    const expand = screen.getByRole("button", { name: "展开待开始列" });
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(expand.getAttribute("aria-controls")!)?.hidden).toBe(true);
    expect(screen.queryByRole("button", { name: "选择功能：文件预览导航优化" })).toBeNull();
    expect(screen.getByRole("region", { name: "待开始放置区" })).toBeTruthy();
    rerender(<LifecycleBoard {...props} typeFilter="task" />);
    expect(screen.getByRole("button", { name: "收起待办列" })).toBeTruthy();
    rerender(<LifecycleBoard {...props} items={[{ ...value, ref: { ...value.ref, workspaceProjectId: "root-b" } }]} typeFilter="feature" />);
    expect(screen.getByRole("button", { name: "收起待开始列" })).toBeTruthy();
    rerender(<LifecycleBoard {...props} typeFilter="feature" />);
    expect(screen.getByRole("button", { name: "展开待开始列" })).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
    cleanup();
    render(<LifecycleBoard {...props} typeFilter="feature" />);
    expect(screen.getByRole("button", { name: "展开待开始列" })).toBeTruthy();
  });

  it("折叠列只在有效拖动会话的明确放置区请求动作，源卡仍留原列", () => {
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-fold", planningProjectId: "plan-a" },
      displayKind: "bug", nativeStatus: { namespace: "issue", value: "open", label: "待处理" }, actions: [{ id: "start", enabled: true }] });
    const request = vi.fn();
    render(<LifecycleBoard items={[bug]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="bug" onRequestAction={request} />);
    fireEvent.click(screen.getByRole("button", { name: "收起进行中列" }));
    const target = screen.getByRole("region", { name: "进行中工作项" });
    const zone = screen.getByRole("region", { name: "进行中放置区" });
    const transfer = dragTransfer();
    fireEvent.drop(zone, { dataTransfer: transfer });
    expect(request).not.toHaveBeenCalled();
    fireEvent.dragStart(screen.getByRole("button", { name: "选择或拖动Bug：文件预览导航优化" }), { dataTransfer: transfer });
    expect(within(zone).getByText("放到这里，后续操作仍需确认")).toBeTruthy();
    const over = createEvent.dragOver(zone, { dataTransfer: transfer, cancelable: true });
    fireEvent(zone, over); expect(over.defaultPrevented).toBe(true);
    expect(target.className).toContain("is-drop-target");
    fireEvent.drop(zone, { dataTransfer: transfer });
    expect(request).toHaveBeenCalledTimes(1);
    const title = screen.getByRole("button", { name: "选择Bug：文件预览导航优化" });
    expect(request).toHaveBeenCalledWith(bug.ref, "start", title);
    expect(target.className).not.toContain("is-drop-target");
    expect(screen.getByRole("button", { name: "展开进行中列" })).toBeTruthy();
  });

  it("折叠列标题、列外空白、非法状态和会话结束后的投放都不能误写", () => {
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-fold", planningProjectId: "plan-a" },
      displayKind: "bug", nativeStatus: { namespace: "issue", value: "open", label: "待处理" }, actions: [{ id: "start", enabled: true }] });
    const request = vi.fn();
    render(<LifecycleBoard items={[bug]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="bug" onRequestAction={request} />);
    for (const label of ["进行中", "已验证"]) fireEvent.click(screen.getByRole("button", { name: `收起${label}列` }));
    const handle = screen.getByRole("button", { name: "选择或拖动Bug：文件预览导航优化" });
    const target = screen.getByRole("region", { name: "进行中工作项" });
    const transfer = dragTransfer();
    for (const invalid of [within(target).getByRole("heading"), target, screen.getByRole("region", { name: "已验证放置区" })]) {
      fireEvent.dragStart(handle, { dataTransfer: transfer });
      const over = createEvent.dragOver(invalid, { dataTransfer: transfer, cancelable: true });
      fireEvent(invalid, over); expect(over.defaultPrevented).toBe(false);
      fireEvent.drop(invalid, { dataTransfer: transfer });
    }
    fireEvent.drop(screen.getByRole("region", { name: "进行中放置区" }), { dataTransfer: transfer });
    expect(request).not.toHaveBeenCalled();
  });

  it("键盘展开折叠源列后仍可用原状态按钮执行等价动作，损坏偏好回默认", async () => {
    localStorage.setItem("task-dock:lifecycle:root-a:board:columns:bug", "{broken");
    const user = userEvent.setup();
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-fold", planningProjectId: "plan-a" },
      displayKind: "bug", nativeStatus: { namespace: "issue", value: "open", label: "待处理" }, actions: [{ id: "start", enabled: true }] });
    const request = vi.fn();
    render(<LifecycleBoard items={[bug]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="bug" onRequestAction={request} />);
    await user.click(screen.getByRole("button", { name: "收起待处理列" }));
    expect(screen.queryByRole("button", { name: "开始处理" })).toBeNull();
    screen.getByRole("button", { name: "展开待处理列" }).focus(); await user.keyboard("{Enter}");
    const action = screen.getByRole("button", { name: "开始处理" });
    action.focus(); await user.keyboard("{Enter}");
    expect(request).toHaveBeenCalledWith(bug.ref, "start", action);
  });
  it("列表保留表格语义和具名键盘滚动区，无值的负责人和日期列不出现", () => {
    render(<LifecycleList items={[item()]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByRole("region", { name: "工作项列表，可横向滚动" }).tabIndex).toBe(0);
    const table = screen.getByRole("table", { name: "当前筛选的工作项" });
    expect(within(table).getByRole("columnheader", { name: "所属计划" })).toBeTruthy();
    expect(within(table).getByRole("rowheader").querySelector("button")).toBeTruthy();
    expect(within(table).queryByRole("columnheader", { name: "负责人" })).toBeNull();
    expect(within(table).queryByRole("columnheader", { name: "目标日期" })).toBeNull();
    expect(screen.getByRole("cell", { name: "十二月计划" })).toBeTruthy();
  });

  it("同名异类工作项按类型化引用多选复制，保留独立的详情选择", async () => {
    const first = item();
    const other = item({ ref: { ...first.ref, kind: "task", id: "task-2" }, displayKind: "task" });
    const copy = vi.spyOn(clipboard, "copyText").mockResolvedValue(true);
    const select = vi.fn();
    try {
      render(<LifecycleList items={[first, other]} selectedRef={null} onSelect={select} onOpen={vi.fn()} />);
      fireEvent.click(screen.getByRole("button", { name: "多选" }));
      fireEvent.click(screen.getAllByRole("checkbox")[1]);
      fireEvent.click(screen.getByRole("button", { name: "复制引用" }));
      await screen.findByText("已复制 1 个工作项引用");
      expect(JSON.parse(copy.mock.calls[0][0])).toEqual([other.ref]);
      fireEvent.click(screen.getByRole("button", { name: "选择全部已加载项" }));
      fireEvent.click(screen.getByRole("button", { name: "复制引用" }));
      await screen.findByText("已复制 2 个工作项引用");
      expect(JSON.parse(copy.mock.calls[1][0])).toEqual([first.ref, other.ref]);
      expect(select).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "退出多选" }));
      expect(screen.queryByRole("checkbox")).toBeNull();
    } finally { copy.mockRestore(); }
  });

  it("标题单击选中、Enter 打开，显式详情按钮保留触发节点用于焦点返回", () => {
    const value = item();
    const onSelect = vi.fn();
    const onOpen = vi.fn();
    render(<LifecycleList items={[value]} selectedRef={value.ref} onSelect={onSelect} onOpen={onOpen} />);
    const title = screen.getByRole("button", { name: "选择功能：文件预览导航优化" });
    fireEvent.click(title);
    expect(onSelect).toHaveBeenCalledWith(value.ref, title);
    expect(onSelect).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("cell", { name: "十二月计划" }));
    expect(onSelect).toHaveBeenLastCalledWith(value.ref, title);
    fireEvent.keyDown(title, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(value.ref, title);
    const open = screen.getByRole("button", { name: "打开详情：文件预览导航优化" });
    fireEvent.click(open);
    expect(onOpen).toHaveBeenLastCalledWith(value.ref, open);
    expect(screen.getByText("已选中")).toBeTruthy();
  });

  it("显示真实负责人、日期和归档只读，技术 ID 不进入正文", () => {
    const value = item({ assignee: "林同学", dueAt: "2026-12-12", archived: true });
    const { container } = render(<LifecycleList items={[value]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByRole("columnheader", { name: "负责人" })).toBeTruthy();
    expect(screen.getByText("林同学")).toBeTruthy();
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe("2026-12-12");
    expect(screen.getByText("归档只读")).toBeTruthy();
    expect(container.textContent).not.toContain("feature-1");
    expect(container.textContent).not.toContain("root-a");
  });

  it("混合看板按业务类型浏览，不提供通用状态写入或可拖动卡片", () => {
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-1", planningProjectId: "plan-a" },
      displayKind: "bug", title: "拖拽图标挡住落点", nativeStatus: { namespace: "issue", value: "open", label: "待处理" } });
    const { container } = render(<LifecycleBoard items={[item(), bug]} selectedRef={null}
      onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="all" />);
    expect(screen.getByRole("region", { name: "Bug工作项" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "功能工作项" })).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(container.querySelector("[draggable=true]")).toBeNull();
  });

  it("单类型看板保留原生受阻/暂停列、空列和未知状态，不丢失对象", () => {
    const value = item({ nativeStatus: { namespace: "feature", value: "future_status", label: "新状态" } });
    render(<LifecycleBoard items={[value]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()}
      typeFilter="feature" statusColumns={getLifecycleStatusColumns([], "feature")} />);
    expect(screen.getByRole("region", { name: "受阻工作项" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "已暂停工作项" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "新状态工作项" }))
      .getByRole("button", { name: "打开详情：文件预览导航优化" })).toBeTruthy();
    expect(screen.getAllByText("暂无工作项").length).toBeGreaterThan(0);
  });

  it("冻结状态与优先级选项不依赖已加载页，跨领域原值保持隔离", () => {
    const empty = getLifecycleFilterOptions();
    expect(empty.statusOptions.some((option) => option.value === "task:pending")).toBe(true);
    expect(empty.statusOptions.some((option) => option.value === "task:in_progress")).toBe(false);
    expect(empty.priorityOptions.some((option) => option.value === "issue:P3")).toBe(true);
    expect(empty.priorityOptions.some((option) => option.value === "feature:P3")).toBe(false);
    for (const [value, label] of ["紧急", "高", "中", "低"].entries()) {
      expect(empty.priorityOptions).toContainEqual({ value: `task:${value}`, label: `${label}（任务）` });
      expect(getLifecycleFilterOptions([], "task").priorityOptions).toContainEqual({
        value: `task:${value}`, label,
      });
    }
    const unknown = item({ nativeStatus: { namespace: "feature", value: "future_status", label: "新状态" } });
    expect(getLifecycleFilterOptions([unknown], "feature").statusOptions)
      .toContainEqual({ value: "feature:future_status", label: "新状态" });
  });

  it("工具栏搜索与范围受控，历史计划可显式选择，切回项目范围清理计划 ID", () => {
    const onFiltersChange = vi.fn();
    const options = getLifecycleFilterOptions([], "all");
    const props = { plans: [{ id: "old-plan", title: "历史迭代", archived: true, active: false }],
      ...options, onFiltersChange };
    const { rerender } = render(<LifecycleToolbar {...props} filters={filters} />);
    fireEvent.click(screen.getByRole("button", { name: /^筛选/ }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索工作项" }), { target: { value: "预览" } });
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...filters, query: "预览" });
    const history = { ...filters, planScope: "history" as const };
    rerender(<LifecycleToolbar {...props} filters={history} />);
    fireEvent.click(screen.getByRole("combobox", { name: "历史计划" }));
    fireEvent.click(screen.getByRole("option", { name: "历史迭代（已归档）" }));
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...history, planningProjectId: "old-plan" });
    rerender(<LifecycleToolbar {...props} filters={{ ...history, planningProjectId: "old-plan" }} />);
    fireEvent.click(screen.getByRole("combobox", { name: "工作项范围" }));
    fireEvent.click(screen.getByRole("option", { name: "本项目非归档计划" }));
    expect(onFiltersChange).toHaveBeenLastCalledWith({ ...filters, planningProjectId: undefined });
  });

  it("空结果可读，窄区滚动限定在有可访问名的内部容器", () => {
    const { rerender } = render(<LifecycleList items={[]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} />);
    expect(screen.getByText("没有匹配的工作项，可调整筛选条件。")).toBeTruthy();
    rerender(<LifecycleBoard items={[item()]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="feature" />);
    expect(screen.getByRole("region", { name: "工作项看板，可横向滚动" }).tabIndex).toBe(0);
    expect(css).toContain(".dwl-list-scroll, .dwl-board-scroll");
    expect(css).toContain("overflow: auto");
    expect(css).not.toContain("@media");
  });

  it("合法拖入空状态列只请求领域动作，卡片保持原列，键盘入口调用同一动作", () => {
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-1", planningProjectId: "plan-a" },
      displayKind: "bug", title: "拖拽落点被遮挡", nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
      actions: [{ id: "start", enabled: true }] });
    const onRequestAction = vi.fn();
    render(<LifecycleBoard items={[bug]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()}
      typeFilter="bug" onRequestAction={onRequestAction} />);
    const transfer = dragTransfer();
    const source = screen.getByRole("region", { name: "待处理工作项" });
    const target = screen.getByRole("region", { name: "进行中工作项" });
    const title = within(source).getByRole("button", { name: "选择Bug：拖拽落点被遮挡" });
    fireEvent.dragStart(screen.getByRole("button", { name: "选择或拖动Bug：拖拽落点被遮挡" }), { dataTransfer: transfer });
    const over = createEvent.dragOver(target, { dataTransfer: transfer, cancelable: true });
    fireEvent(target, over);
    expect(over.defaultPrevented).toBe(true);
    expect(target.className).toContain("is-drop-target");
    expect(onRequestAction).not.toHaveBeenCalled();
    fireEvent.drop(target, { dataTransfer: transfer });
    expect(onRequestAction).toHaveBeenCalledWith(bug.ref, "start", title);
    expect(within(source).getByRole("button", { name: "选择Bug：拖拽落点被遮挡" })).toBe(title);
    expect(within(target).queryByRole("button", { name: "选择Bug：拖拽落点被遮挡" })).toBeNull();
    expect(target.className).not.toContain("is-drop-target");
    const action = within(source).getByRole("button", { name: "开始处理" });
    fireEvent.click(action);
    expect(onRequestAction).toHaveBeenLastCalledWith(bug.ref, "start", action);
  });

  it("非法列、外部拖入和 Escape 取消均不能触发写入意图", () => {
    const bug = item({ ref: { workspaceProjectId: "root-a", kind: "issue", id: "bug-1", planningProjectId: "plan-a" },
      displayKind: "bug", nativeStatus: { namespace: "issue", value: "open", label: "待处理" },
      actions: [{ id: "start", enabled: true }, { id: "verify", enabled: false }] });
    const onRequestAction = vi.fn();
    render(<LifecycleBoard items={[bug]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()}
      typeFilter="bug" onRequestAction={onRequestAction} />);
    const transfer = dragTransfer();
    const handle = screen.getByRole("button", { name: "选择或拖动Bug：文件预览导航优化" });
    const invalid = screen.getByRole("region", { name: "已验证工作项" });
    fireEvent.dragStart(handle, { dataTransfer: transfer });
    const over = createEvent.dragOver(invalid, { dataTransfer: transfer, cancelable: true });
    fireEvent(invalid, over);
    expect(over.defaultPrevented).toBe(false);
    fireEvent.drop(invalid, { dataTransfer: transfer });
    expect(onRequestAction).not.toHaveBeenCalled();
    const valid = screen.getByRole("region", { name: "进行中工作项" });
    fireEvent.drop(valid, { dataTransfer: transfer }); // 同样载荷离开自己的拖动会话后视为外部输入。
    expect(onRequestAction).not.toHaveBeenCalled();
    fireEvent.dragStart(handle, { dataTransfer: transfer });
    fireEvent.dragOver(valid, { dataTransfer: transfer });
    const board = screen.getByRole("region", { name: "工作项看板，可横向滚动" });
    fireEvent.keyDown(board, { key: "Escape" });
    expect(board.className).not.toContain("is-dragging");
    fireEvent.drop(valid, { dataTransfer: transfer });
    expect(onRequestAction).not.toHaveBeenCalled();
  });

  it("方案审批列禁止拖入，Feature/Task 无 revision 动作时没有拖动入口", () => {
    const plan = item({ ref: { workspaceProjectId: "root-a", kind: "collab_plan", id: "plan-1", planningProjectId: "plan-a" },
      displayKind: "collab_plan", nativeStatus: { namespace: "collab_plan", value: "draft", label: "草稿" },
      actions: [{ id: "submit", enabled: true }, { id: "review", enabled: true }] });
    const onRequestAction = vi.fn();
    const { rerender } = render(<LifecycleBoard items={[plan]} selectedRef={null} onSelect={vi.fn()} onOpen={vi.fn()}
      typeFilter="collab_plan" onRequestAction={onRequestAction} />);
    const transfer = dragTransfer();
    fireEvent.dragStart(screen.getByRole("button", { name: "选择或拖动方案：文件预览导航优化" }), { dataTransfer: transfer });
    fireEvent.drop(screen.getByRole("region", { name: "已批准工作项" }), { dataTransfer: transfer });
    expect(onRequestAction).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "审阅方案" })).toBeNull();
    rerender(<LifecycleBoard items={[item({ actions: [{ id: "start", enabled: true }] })]} selectedRef={null}
      onSelect={vi.fn()} onOpen={vi.fn()} typeFilter="feature" onRequestAction={onRequestAction} />);
    expect(screen.queryByRole("button", { name: /选择或拖动/ })).toBeNull();
  });
});
