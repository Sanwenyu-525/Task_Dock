/**
 * @vitest-environment jsdom
 */
//! 任务关联页：读取失败不伪装成 0 / 空态；已关联与可关联各自独立空态；
//! 关联 / 解除关联给出在途反馈；筛选无结果有清除入口。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ProjectTaskLinksPanel from "./ProjectTaskLinksPanel";
import type {
  ProjectTaskLinksPanelProps,
  ProjectTaskSourceRow,
} from "./ProjectTaskLinksPanel";
import type { TaskPickerState } from "../workspace/useWorkspaceProjectContext";
import type { Task, WorkspaceTaskLink } from "../lib/contracts/models";

const task: Task = {
  id: "t1",
  title: "整理第二卷大纲",
  description: "",
  priority: 2,
  status: "pending",
  category: "",
  tags: [],
  due_at: null,
  remind_at: null,
  advance_minutes: 0,
  recurrence: null,
  created_at: "2026-11-20T08:00:00+00:00",
  updated_at: "2026-11-20T08:00:00+00:00",
  completed_at: null,
  linked_agents: 0,
};

const link: WorkspaceTaskLink = {
  projectId: "p1",
  taskId: "t1",
  title: "整理第二卷大纲",
  status: "pending",
  priority: 2,
  dueAt: null,
  createdAt: "2026-11-20T08:00:00+00:00",
};

const task2: Task = {
  ...task,
  id: "t2",
  title: "撰写第三章正文",
};

const sourceRow: ProjectTaskSourceRow = {
  taskId: "t1",
  title: "整理第二卷大纲",
  status: "pending",
  priority: 2,
  dueAt: null,
  linkOrigins: ["plan", "workspace_link"],
  planPhaseId: "ph1",
  planPhaseCurrent: true,
};

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function picker(overrides: Partial<TaskPickerState> = {}): TaskPickerState {
  return {
    tasks: [],
    loading: false,
    error: null,
    query: "",
    setQuery: vi.fn(),
    status: "all",
    setStatus: vi.fn(),
    limit: 40,
    canLoadMore: false,
    atWindowLimit: false,
    loadMore: vi.fn(),
    reload: vi.fn(),
    ...overrides,
  };
}

function props(overrides: Partial<ProjectTaskLinksPanelProps> = {}): ProjectTaskLinksPanelProps {
  return {
    links: [],
    picker: picker(),
    status: "ready",
    error: null,
    archived: false,
    subjectLabel: "开发事项",
    onAddLink: vi.fn(),
    onRemoveLink: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

function statValue(testId: string): string {
  return (
    screen.getByTestId(testId).querySelector(".ui-data-card__value")?.textContent ?? ""
  ).replace(/\s+/g, "");
}

afterEach(cleanup);

describe("ProjectTaskLinksPanel", () => {
  it("关联与解除关联分别使用可键盘滚动的行区，搜索和分页保留在区外", async () => {
    const loadMore = vi.fn();
    const onAddLink = vi.fn().mockResolvedValue("ok");
    const onRemoveLink = vi.fn().mockResolvedValue("ok");
    render(<ProjectTaskLinksPanel {...props({
      links: [link], picker: picker({ tasks: [task2], canLoadMore: true, loadMore }), onAddLink, onRemoveLink,
    })} />);

    const linked = screen.getByRole("list", { name: "已关联任务列表" });
    const available = screen.getByRole("list", { name: "可关联任务列表" });
    for (const list of [linked, available]) {
      expect(list.tabIndex).toBe(0);
      expect(list.firstElementChild?.classList.contains("ws-task-table-head")).toBe(true);
      expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    }
    expect(linked.contains(screen.getByLabelText("搜索已关联任务"))).toBe(false);
    expect(available.contains(screen.getByLabelText("搜索可关联任务"))).toBe(false);
    const more = screen.getByRole("button", { name: "加载更多（最多 200 条）" });
    expect(available.contains(more)).toBe(false);
    fireEvent.click(more);
    expect(loadMore).toHaveBeenCalledTimes(1);
    fireEvent.click(within(available).getByRole("button", { name: "关联" }));
    expect(onAddLink).toHaveBeenCalledWith(task2.id);
    await waitFor(() => expect(within(available).getByRole<HTMLButtonElement>("button", { name: "关联" }).disabled).toBe(false));
    fireEvent.click(within(linked).getByRole("button", { name: "解除关联" }));
    expect(onRemoveLink).toHaveBeenCalledWith(link.taskId);
  });
  it("分页等待时保留加载更多焦点并防重，确知没有后续页时移入任务列表", () => {
    const loadMore = vi.fn();
    const previous = [task, task2];
    const input = props({ workspaceProjectId: "p1", picker: picker({ tasks: previous, canLoadMore: true, loadMore }) });
    const view = render(<ProjectTaskLinksPanel {...input} />);
    const more = screen.getByRole("button", { name: "加载更多（最多 200 条）" });
    more.focus();
    fireEvent.click(more);
    expect(loadMore).toHaveBeenCalledTimes(1);
    expect(more.getAttribute("aria-disabled")).toBe("true");

    // A limit update can render before loading becomes true; neither render should remove the button.
    view.rerender(<ProjectTaskLinksPanel {...input} picker={picker({ tasks: previous, limit: 80, loadMore })} />);
    view.rerender(<ProjectTaskLinksPanel {...input} picker={picker({ tasks: previous, limit: 80, loading: true, loadMore })} />);
    expect(screen.getByRole("button", { name: "加载更多（最多 200 条）" })).toBe(more);
    expect(document.activeElement).toBe(more);
    fireEvent.click(more);
    expect(loadMore).toHaveBeenCalledTimes(1);

    const secondWindow = [...previous, { ...task, id: "t3", title: "下一页任务" }];
    view.rerender(<ProjectTaskLinksPanel {...input}
      picker={picker({ tasks: secondWindow, limit: 80, canLoadMore: true, loadMore })} />);
    expect(document.activeElement).toBe(more);
    expect(more.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(more);
    expect(loadMore).toHaveBeenCalledTimes(2);

    view.rerender(<ProjectTaskLinksPanel {...input} picker={picker({ tasks: [...secondWindow], limit: 120, loadMore })} />);
    expect(screen.queryByRole("button", { name: "加载更多（最多 200 条）" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("list", { name: "可关联任务列表" }));
  });

  it("分页失败不是末页，重试完成后不会从已主动移动的焦点抢回", () => {
    const loadMore = vi.fn();
    const reload = vi.fn();
    const rows = [task];
    const input = props({ workspaceProjectId: "p1", picker: picker({ tasks: rows, canLoadMore: true, loadMore, reload }) });
    const view = render(<ProjectTaskLinksPanel {...input} />);
    const more = screen.getByRole("button", { name: "加载更多（最多 200 条）" });
    more.focus();
    fireEvent.click(more);

    view.rerender(<ProjectTaskLinksPanel {...input} picker={picker({ limit: 80, error: "分页失败", loadMore, reload })} />);
    expect(document.activeElement).toBe(more);
    expect(more.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(more);
    expect(loadMore).toHaveBeenCalledTimes(1);
    fireEvent.click(within(screen.getByRole("region", { name: "可关联任务查询结果" })).getByRole("button", { name: "重新查询" }));
    expect(reload).toHaveBeenCalledTimes(1);

    const search = screen.getByLabelText("搜索可关联任务");
    search.focus();
    view.rerender(<ProjectTaskLinksPanel {...input} picker={picker({ tasks: [...rows], limit: 80, loadMore, reload })} />);
    expect(screen.queryByRole("button", { name: "加载更多（最多 200 条）" })).toBeNull();
    expect(document.activeElement).toBe(search);
  });

  it("切换项目不保留旧分页按钮或旧分页锁", () => {
    const oldLoadMore = vi.fn();
    const newLoadMore = vi.fn();
    const input = props({ workspaceProjectId: "p1", picker: picker({ tasks: [task], canLoadMore: true, loadMore: oldLoadMore }) });
    const view = render(<ProjectTaskLinksPanel {...input} />);
    fireEvent.click(screen.getByRole("button", { name: "加载更多（最多 200 条）" }));
    expect(oldLoadMore).toHaveBeenCalledTimes(1);

    view.rerender(<ProjectTaskLinksPanel {...input} workspaceProjectId="p2"
      picker={picker({ tasks: [task2], canLoadMore: true, loadMore: newLoadMore })} />);
    const more = screen.getByRole("button", { name: "加载更多（最多 200 条）" });
    expect(more.hasAttribute("aria-disabled")).toBe(false);
    fireEvent.click(more);
    expect(newLoadMore).toHaveBeenCalledTimes(1);
  });

  it("同名任务按独立编号识别，筛选和操作不改变真实关联目标", async () => {
    const onAddLink = vi.fn();
    const onRemoveLink = vi.fn();
    render(<ProjectTaskLinksPanel {...props({
      links: [link, { ...link, taskId: "t2" }],
      picker: picker({ tasks: [{ ...task, id: "t3" }] }),
      onAddLink, onRemoveLink,
    })} />);
    fireEvent.click(screen.getByRole("button", { name: "解除关联：整理第二卷大纲 · #t2" }));
    await waitFor(() => expect(onRemoveLink).toHaveBeenCalledWith("t2"));
    fireEvent.click(screen.getByRole("button", { name: "关联：整理第二卷大纲 · #t3" }));
    await waitFor(() => expect(onAddLink).toHaveBeenCalledWith("t3"));
  });

  it("需求关系仅按专门业务码显示恢复入口，不能误用功能阻塞入口", async () => {
    render(<ProjectTaskLinksPanel {...props({ links: [link], workspaceProjectId: "p1",
      actionError: "阻塞提示可变化", actionErrorCode: "TASK_LINK_BLOCKED_BY_ISSUE",
      onRemoveLink: vi.fn().mockResolvedValue("failed") })} />);
    fireEvent.click(screen.getByRole("button", { name: "解除关联" }));
    expect(await screen.findByRole("button", { name: "查看阻塞的需求与 Bug" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "查看阻塞的关联功能" })).toBeNull();
  });
  it("读取失败且无数据：显示错误与重试，计数显示「—」而不是 0", () => {
    const onRetry = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ status: "error", error: "db unavailable", onRetry })}
      />,
    );

    expect(screen.getByTestId("workspace-links-error")).toBeTruthy();
    expect(screen.getAllByText("已关联任务读取失败").length).toBeGreaterThan(0);
    expect(screen.getByText("db unavailable")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-empty")).toBeNull();
    expect(statValue("links-stat-linked")).toBe("—");
    // 状态筛选的计数也不是 0。
    const allSegments = screen.getAllByRole("button", { name: /全部/ });
    expect(allSegments.some((button) => button.textContent?.includes("—"))).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("真实空数据：已关联与可关联各自显示独立空态，不误报错误", () => {
    render(<ProjectTaskLinksPanel {...props()} />);

    expect(screen.getByTestId("workspace-links-empty")).toBeTruthy();
    expect(screen.getByText("还没有关联任务")).toBeTruthy();
    expect(screen.getByTestId("workspace-picker-empty")).toBeTruthy();
    expect(screen.getByText(/请先到任务页创建任务/)).toBeTruthy();
    expect(statValue("links-stat-linked")).toBe("0");
    expect(screen.queryByTestId("workspace-links-error")).toBeNull();
  });

  it("加载中显示加载提示，不提前显示未关联", () => {
    render(<ProjectTaskLinksPanel {...props({ status: "loading" })} />);

    expect(screen.getByText("正在加载已关联任务…")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-empty")).toBeNull();
  });

  it("已关联为空但存在可关联任务时，只显示已关联空态且可发起关联", () => {
    const onAddLink = vi.fn(async () => undefined);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task] }), onAddLink })}
      />,
    );

    expect(screen.getByTestId("workspace-links-empty")).toBeTruthy();
    expect(screen.queryByTestId("workspace-picker-empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    expect(onAddLink).toHaveBeenCalledWith("t1");
  });

  it("关联在途时按钮与状态区给出明确反馈，完成后恢复", async () => {
    const pending = deferred();
    const onAddLink = vi.fn(() => pending.promise);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task] }), onAddLink })}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "关联" }));
    expect(screen.getByRole("button", { name: /关联中…/ })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("正在关联「整理第二卷大纲」…");

    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "关联" })).toBeTruthy());
    expect(screen.queryByText(/正在关联/)).toBeNull();
  });

  it("解除关联在途时显示反馈，并保留任务系统给的状态文案", async () => {
    const pending = deferred();
    const onRemoveLink = vi.fn(() => pending.promise);
    render(
      <ProjectTaskLinksPanel
        {...props({ links: [link], onRemoveLink })}
      />,
    );

    // 状态来自任务系统，本页不改写。
    expect(
      within(screen.getByLabelText("已关联任务")).getAllByText("待办").length,
    ).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "解除关联" }));
    expect(screen.getByRole("button", { name: /解除中…/ })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("正在解除关联「整理第二卷大纲」…");

    pending.resolve();
    await waitFor(() => expect(screen.getByRole("button", { name: "解除关联" })).toBeTruthy());
  });

  it("刷新失败但保留缓存时继续展示已关联任务，并提示显示的是上次数据", () => {
    const onRetry = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ links: [link], status: "error", error: "refresh failed", onRetry })}
      />,
    );

    expect(screen.getByText("整理第二卷大纲")).toBeTruthy();
    expect(screen.getByText("更新失败，正在显示上次数据")).toBeTruthy();
    expect(screen.queryByTestId("workspace-links-error")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("已关联任务筛选无结果时提供清除入口", () => {
    render(<ProjectTaskLinksPanel {...props({ links: [link] })} />);

    fireEvent.change(screen.getByLabelText("搜索已关联任务"), {
      target: { value: "不存在的任务" },
    });
    expect(screen.getByTestId("workspace-links-no-results")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(screen.queryByTestId("workspace-links-no-results")).toBeNull();
    expect(screen.getByText("整理第二卷大纲")).toBeTruthy();
  });

  it("可关联任务搜索无结果时提供清除入口，而不是「没有任务」", () => {
    const setQuery = vi.fn();
    const setStatus = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ query: "abc", setQuery, setStatus }) })}
      />,
    );

    expect(screen.getByTestId("workspace-picker-no-results")).toBeTruthy();
    expect(screen.queryByTestId("workspace-picker-empty")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(setQuery).toHaveBeenCalledWith("");
    expect(setStatus).toHaveBeenCalledWith("all");
  });

  it("后台刷新中保留旧已关联任务，并给出更新提示，不清空列表", async () => {
    render(<ProjectTaskLinksPanel {...props({ links: [link], status: "loading" })} />);

    await screen.findByText("整理第二卷大纲");
    expect(screen.getByText("正在更新已关联任务…")).toBeTruthy();
  });

  it("可关联任务首次查询失败：可见错误与重新查询，不显示空列表", async () => {
    const reload = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ error: "db down", tasks: [], reload }) })}
      />,
    );

    await screen.findByText("查询任务失败");
    expect(screen.getByText("db down")).toBeTruthy();
    expect(screen.queryByTestId("workspace-picker-empty")).toBeNull();
    fireEvent.click(
      within(screen.getByTestId("workspace-picker-error")).getByRole("button", {
        name: "重新查询",
      }),
    );
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("可关联任务刷新失败保留上次结果，提示展示的是上次查询结果", async () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ error: "refresh failed", tasks: [task] }) })}
      />,
    );

    await screen.findByText("整理第二卷大纲");
    expect(screen.getByText("更新失败，正在显示上次查询结果")).toBeTruthy();
  });

  it("归档项目：关联 / 解除写入口置灰，搜索框只读置灰，空态主操作不可点击", async () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ archived: true, links: [link], picker: picker({ tasks: [task] }) })}
      />,
    );

    await screen.findAllByText("整理第二卷大纲");
    expect(
      (screen.getByRole("button", { name: "解除关联" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect((screen.getByRole("button", { name: "关联" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByLabelText("搜索已关联任务") as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByLabelText("搜索可关联任务") as HTMLInputElement).disabled,
    ).toBe(true);

    cleanup();
    render(<ProjectTaskLinksPanel {...props({ archived: true })} />);
    expect(
      (screen.getByRole("button", { name: "去选择任务" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("关联在途只禁用当前行，其他任务行的关联按钮仍可操作", async () => {
    const pending = deferred();
    const onAddLink = vi.fn(() => pending.promise);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task, task2] }), onAddLink })}
      />,
    );

    const addButtons = await screen.findAllByRole("button", { name: "关联" });
    fireEvent.click(addButtons[0]);
    expect(await screen.findByRole("button", { name: /关联中…/ })).toBeTruthy();

    const otherAdd = screen.getByRole("button", { name: "关联" });
    expect((otherAdd as HTMLButtonElement).disabled).toBe(false);

    pending.resolve();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "关联" })).toBeTruthy(),
    );
  });

  it("关联完成后恢复按钮状态，不清空搜索与筛选条件", async () => {
    const setQuery = vi.fn();
    const onAddLink = vi.fn(async () => undefined);
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ tasks: [task], setQuery }), onAddLink })}
      />,
    );

    const search = screen.getByLabelText("搜索可关联任务");
    fireEvent.change(search, { target: { value: "大纲" } });
    fireEvent.click(await screen.findByRole("button", { name: "关联" }));

    await waitFor(() => expect(onAddLink).toHaveBeenCalledWith("t1"));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "关联" })).toBeTruthy(),
    );
    // 写操作不清空搜索条件：setQuery 未被回调到空串。
    expect(setQuery).toHaveBeenLastCalledWith("大纲");
  });

  it("解除关联只调用解除接口，不触发关联接口", async () => {
    const onRemoveLink = vi.fn(async () => undefined);
    const onAddLink = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({ links: [link], onRemoveLink, onAddLink })}
      />,
    );

    fireEvent.click(await screen.findByRole("button", { name: "解除关联" }));
    await waitFor(() => expect(onRemoveLink).toHaveBeenCalledWith("t1"));
    expect(onAddLink).not.toHaveBeenCalled();
  });

  it("解除被功能关系阻塞时按稳定错误码展示恢复入口，不匹配中文文案", async () => {
    const message =
      "此任务仍关联本项目的功能，且没有其他有效项目任务来源；请先解除对应功能关联";
    const onRemoveLink = vi.fn().mockResolvedValue("failed");

    // 只有中文文案、业务码仍是普通校验错误：不出现恢复入口（证明不做文案匹配）。
    render(
      <ProjectTaskLinksPanel
        {...props({
          links: [link],
          workspaceProjectId: "p1",
          actionError: message,
          actionErrorCode: "VALIDATION_ERROR",
          onRemoveLink,
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "解除关联" }));
    await waitFor(() => expect(onRemoveLink).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("button", { name: "查看阻塞的关联功能" })).toBeNull();

    cleanup();
    const blocked = vi.fn().mockResolvedValue("failed");
    render(
      <ProjectTaskLinksPanel
        {...props({
          links: [link],
          workspaceProjectId: "p1",
          actionError: message,
          actionErrorCode: "TASK_LINK_BLOCKED_BY_FEATURE",
          onRemoveLink: blocked,
        })}
      />,
    );
    fireEvent.click(await screen.findByRole("button", { name: "解除关联" }));
    // 阻塞入口可操作；不自动重试原始解除，也不删除功能关系。
    expect(
      await screen.findByRole("button", { name: "查看阻塞的关联功能" }),
    ).toBeTruthy();
    expect(blocked).toHaveBeenCalledTimes(1);
  });

  it("顶部刷新同时重读已关联上下文并重新查询可关联任务", () => {
    const onRetry = vi.fn();
    const reload = vi.fn();
    render(<ProjectTaskLinksPanel {...props({ onRetry, picker: picker({ reload }) })} />);

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scenario: "无缓存", links: [], count: "—" },
    { scenario: "有缓存", links: [link], count: "1" },
  ])("读取失败可重新刷新（$scenario），请求开始后禁止重复触发", ({ links, count }) => {
    const onRetry = vi.fn();
    const reload = vi.fn();
    const panelProps = props({ links, status: "error", error: "refresh failed", onRetry, picker: picker({ reload }) });
    const view = render(<ProjectTaskLinksPanel {...panelProps} />);

    expect(statValue("links-stat-linked")).toBe(count);
    const refresh = screen.getByRole<HTMLButtonElement>("button", { name: "刷新" });
    expect(refresh.disabled).toBe(false);
    fireEvent.click(refresh);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);

    view.rerender(<ProjectTaskLinksPanel {...panelProps} status="loading" error={null} />);
    const busy = screen.getByRole<HTMLButtonElement>("button", { name: "刷新中…" });
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scenario: "可关联任务", input: { picker: picker({ loading: true }) } },
    { scenario: "开发统一来源", input: { sourceTasks: [], sourceStatus: "loading" as const } },
  ])("$scenario 正在读取时顶部刷新保持禁用", ({ input }) => {
    render(<ProjectTaskLinksPanel {...props(input)} />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "刷新中…" }).disabled).toBe(true);
  });

  it("到达 200 条查询上限时明确标注查询范围", async () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ picker: picker({ atWindowLimit: true, tasks: [task] }) })}
      />,
    );

    await screen.findByText("整理第二卷大纲");
    expect(screen.getByText(/已到 200 条查询上限/)).toBeTruthy();
  });

  it("来源表：渲染任务名称、来源徽标与计划阶段归属", async () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ sourceTasks: [sourceRow], sourceStatus: "ready" })}
      />,
    );

    expect(screen.getByLabelText("项目任务来源")).toBeTruthy();
    expect(screen.getByText(/共 1 项 · 计划 1 · 工作空间 1 · 研发证据 0/)).toBeTruthy();
    expect(screen.getByText("计划关联")).toBeTruthy();
    expect(screen.getByText("工作空间")).toBeTruthy();
    expect(screen.getByText("当前计划阶段")).toBeTruthy();
  });

  it("来源表首次加载中显示加载提示，不提前出现空态", () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ sourceTasks: [], sourceStatus: "loading" })}
      />,
    );

    expect(screen.getByText("正在读取统一任务来源…")).toBeTruthy();
    expect(screen.queryByText("还没有任何来源的项目任务")).toBeNull();
  });

  it("来源表读取失败：可见错误与重试，不冒充空数据", () => {
    const onRetry = vi.fn();
    render(
      <ProjectTaskLinksPanel
        {...props({
          sourceTasks: [],
          sourceStatus: "error",
          sourceError: "source down",
          onRetry,
        })}
      />,
    );

    expect(screen.getByText("统一任务来源读取失败")).toBeTruthy();
    expect(screen.getByText("source down")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("来源表无数据：显示独立 no-data 空态", () => {
    render(
      <ProjectTaskLinksPanel
        {...props({ sourceTasks: [], sourceStatus: "ready" })}
      />,
    );

    expect(screen.getByText("还没有任何来源的项目任务")).toBeTruthy();
  });
});
