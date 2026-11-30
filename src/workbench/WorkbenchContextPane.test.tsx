/**
 * @vitest-environment jsdom
 */
//! 右栏上下文：真实数据源与状态边界（不显示假 0 / 不借用全局 feed / 五态当前任务）。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/plugin-opener", () => ({
  openPath: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/bridge")>();
  return {
    ...actual,
    actionsFeed: vi.fn(),
    actionsOpenSession: vi.fn(),
    fetchTask: vi.fn(),
    agentSnapshot: vi.fn(),
  };
});

import { actionsFeed, actionsOpenSession, agentSnapshot, fetchTask } from "../lib/bridge";
import type { ActionFeed, ActionItem, AgentSnapshot, Settings, Task } from "../lib/bridge";
import { useActionsStore } from "../store/useActionsStore";
import { useAgentsStore } from "../store/useAgentsStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useTasksStore } from "../store/useTasksStore";
import WorkbenchContextPane from "./WorkbenchContextPane";

const feedMock = vi.mocked(actionsFeed);
const openSessionMock = vi.mocked(actionsOpenSession);
const fetchTaskMock = vi.mocked(fetchTask);
const snapshotMock = vi.mocked(agentSnapshot);

function actionItem(id: string, title: string): ActionItem {
  return {
    id,
    category: "intervention",
    kind: "failed",
    priority: 1,
    source_id: "src",
    source_name: "Agent A",
    session_external_id: "s1",
    run_row_id: null,
    run_external_id: null,
    task_id: null,
    task_title: null,
    title,
    message: "",
    occurred_at: "2026-11-30T02:00:00Z",
    acked: false,
    authorization_inferred: false,
  };
}

function feed(items: ActionItem[]): ActionFeed {
  return {
    items,
    counts: {
      reminder: 0, notification: 0, running: 0, completed: 0,
      disconnected: 0, history: 0, intervention: items.length, total: items.length,
      failed: 0, authorization: 0, waiting_input: 0,
    },
    coverage: [],
    generated_at: "2026-11-30T02:00:00Z",
    category: "intervention",
    db_total: items.length,
    filtered_total: items.length,
    loaded: items.length,
    has_more: false,
    next_cursor: null,
    enabled: true,
  };
}

const task: Task = {
  id: "t1",
  title: "整改文件工作区",
  notes: "",
  status: "pending",
  priority: 1,
  category: "work",
  due_at: null,
  completed_at: null,
  created_at: "",
  updated_at: "",
} as unknown as Task;

const snapshot: AgentSnapshot = {
  sources: [],
  instances: [],
  sessions: [],
  runs: [],
  live_summary: {
    active_session_total: 0,
    session_total: 0,
    run_total: 0,
    running: 2,
    waiting: 1,
    failed: 0,
    disconnected: 0,
    sessions_truncated: false,
    runs_truncated: false,
    next_cursor: null,
  },
} as AgentSnapshot;

function settingsWith(taskId: string): Settings {
  return { workbench_current_task: taskId } as Settings;
}

const props = {
  project: null,
  onOpenProject: vi.fn(),
  onOpenProjectSettings: vi.fn(),
  onOpenDevWorkbench: vi.fn(),
  onOpenTask: vi.fn(),
  onOpenActions: vi.fn(),
  onNotice: vi.fn(),
};

beforeEach(() => {
  useSettingsStore.setState({ settings: settingsWith(""), loadError: null });
  useTasksStore.setState({ tasks: [], loading: false, error: null });
  useAgentsStore.setState({ snapshot: null, snapshotError: null });
  useActionsStore.setState({ feed: null, lastLoadedAt: 0, externalRevision: 0 });
  feedMock.mockReset().mockResolvedValue(feed([]));
  openSessionMock.mockReset();
  fetchTaskMock.mockReset();
  snapshotMock.mockReset().mockResolvedValue(snapshot);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("需要处理：独立数据源与四态", () => {
  it("固定调用 intervention + include_acked=false，不消费行动中心全局 feed", async () => {
    feedMock.mockResolvedValue(feed([actionItem("intervention:1", "右栏独立待处理")]));
    useActionsStore.setState({ feed: feed([actionItem("run:9", "全局 Feed 条目")]) });

    render(<WorkbenchContextPane {...props} />);

    await waitFor(() =>
      expect(feedMock).toHaveBeenCalledWith({
        category: "intervention",
        include_acked: false,
        limit: 4,
      }),
    );
    expect(await screen.findByText("右栏独立待处理")).toBeTruthy();
    expect(screen.queryByText("全局 Feed 条目")).toBeNull();
  });

  it("加载中显示加载态，空结果显示空态", async () => {
    let resolveFeed: (value: ActionFeed) => void = () => undefined;
    feedMock.mockReturnValue(new Promise<ActionFeed>((resolve) => (resolveFeed = resolve)));
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("正在读取需要处理的事项…")).toBeTruthy();

    await act(async () => {
      resolveFeed(feed([]));
    });
    expect(await screen.findByText("暂无待处理事件。")).toBeTruthy();
  });

  it("失败显示错误原因并可重试，重试成功后展示真实数据", async () => {
    feedMock.mockRejectedValueOnce(new Error("actions feed offline"));
    feedMock.mockResolvedValueOnce(feed([actionItem("intervention:2", "重试后的待处理")]));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("读取需要处理的事项失败：actions feed offline")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(feedMock).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("重试后的待处理")).toBeTruthy();
    expect(screen.queryByText(/读取需要处理的事项失败/)).toBeNull();
  });
});

describe("需要处理：实时刷新与请求保护", () => {
  it("首次查询为空，行动事件到达后自动更新，无需手动重试", async () => {
    feedMock
      .mockResolvedValueOnce(feed([]))
      .mockResolvedValueOnce(feed([actionItem("intervention:2", "新产生的待处理")]));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("暂无待处理事件。")).toBeTruthy();

    act(() => useActionsStore.setState((s) => ({ externalRevision: s.externalRevision + 1 })));
    expect(await screen.findByText("新产生的待处理")).toBeTruthy();
    expect(feedMock).toHaveBeenCalledTimes(2);
    for (const call of feedMock.mock.calls) {
      expect(call[0]).toEqual({ category: "intervention", include_acked: false, limit: 4 });
    }
  });

  it("初始加载推进 lastLoadedAt 不触发二次查询，只有 externalRevision 才触发", async () => {
    feedMock.mockResolvedValue(feed([actionItem("intervention:1", "初始待处理")]));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("初始待处理")).toBeTruthy();
    expect(feedMock).toHaveBeenCalledTimes(1);

    // 初始 Store.load 完成只推进 lastLoadedAt：不得被当成事件再查一次固定列表。
    act(() => useActionsStore.setState({ lastLoadedAt: Date.now() }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 180));
    });
    expect(feedMock).toHaveBeenCalledTimes(1);

    // 真正的窗口级失效版本才触发固定查询。
    act(() => useActionsStore.setState((s) => ({ externalRevision: s.externalRevision + 1 })));
    await waitFor(() => expect(feedMock).toHaveBeenCalledTimes(2));
  });

  it("撤销确认后条目恢复", async () => {
    feedMock
      .mockResolvedValueOnce(feed([]))
      .mockResolvedValueOnce(feed([actionItem("intervention:1", "撤销后恢复的条目")]));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("暂无待处理事件。")).toBeTruthy();

    act(() => useActionsStore.setState((s) => ({ externalRevision: s.externalRevision + 1 })));
    expect(await screen.findByText("撤销后恢复的条目")).toBeTruthy();
    expect(screen.queryByText("暂无待处理事件。")).toBeNull();
  });

  it("事项确认后旧条目消失", async () => {
    feedMock
      .mockResolvedValueOnce(feed([actionItem("intervention:1", "已确认前的条目")]))
      .mockResolvedValueOnce(feed([]));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("已确认前的条目")).toBeTruthy();

    act(() => useActionsStore.setState((s) => ({ externalRevision: s.externalRevision + 1 })));
    await waitFor(() => expect(screen.queryByText("已确认前的条目")).toBeNull());
    expect(screen.getByText("暂无待处理事件。")).toBeTruthy();
  });

  it("行动中心切换 notification/history 分类时不污染 intervention 数据", async () => {
    feedMock.mockImplementation(async (filter) =>
      filter?.category === "notification"
        ? feed([actionItem("notification:1", "通知分类条目")])
        : feed([actionItem("intervention:1", "上下文待处理")]),
    );

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("上下文待处理")).toBeTruthy();

    act(() =>
      useActionsStore.setState((s) => ({
        feed: feed([actionItem("notification:1", "通知分类条目")]),
        externalRevision: s.externalRevision + 1,
      })),
    );
    await waitFor(() => expect(feedMock).toHaveBeenCalledTimes(2));
    expect(screen.getByText("上下文待处理")).toBeTruthy();
    expect(screen.queryByText("通知分类条目")).toBeNull();
    expect(feedMock.mock.calls[1][0]).toEqual({
      category: "intervention",
      include_acked: false,
      limit: 4,
    });
  });

  it("连续刷新时旧响应晚到不能覆盖新响应", async () => {
    let resolveOld!: (value: ActionFeed) => void;
    let resolveNew!: (value: ActionFeed) => void;
    feedMock
      .mockReturnValueOnce(new Promise<ActionFeed>((resolve) => (resolveOld = resolve)))
      .mockReturnValueOnce(new Promise<ActionFeed>((resolve) => (resolveNew = resolve)));

    render(<WorkbenchContextPane {...props} />);
    await waitFor(() => expect(feedMock).toHaveBeenCalledTimes(1));

    act(() => useActionsStore.setState((s) => ({ externalRevision: s.externalRevision + 1 })));
    await waitFor(() => expect(feedMock).toHaveBeenCalledTimes(2));

    await act(async () => resolveNew(feed([actionItem("intervention:new", "新结果")])));
    expect(await screen.findByText("新结果")).toBeTruthy();

    await act(async () => resolveOld(feed([actionItem("intervention:old", "旧结果")])));
    await waitFor(() => expect(screen.queryByText("旧结果")).toBeNull());
    expect(screen.getByText("新结果")).toBeTruthy();
  });

  it("组件卸载后不会再发起或写入查询结果", async () => {
    vi.useFakeTimers();
    try {
      const { unmount } = render(<WorkbenchContextPane {...props} />);
      unmount();
      await act(async () => {
        vi.advanceTimersByTime(500);
      });
      expect(feedMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("需要处理：入口与真实跳转", () => {
  it("查看全部待处理打开行动中心；关联事项调用真实会话跳转", async () => {
    feedMock.mockResolvedValue(feed([actionItem("intervention:1", "需要介入的失败")]));
    openSessionMock.mockResolvedValue({
      success: true,
      requested_action: "open",
      actual_action: "focus",
      fallback_used: false,
      target_id: "s1",
      verification_level: "exact",
    });

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("需要介入的失败")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "查看全部待处理" }));
    expect(props.onOpenActions).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "打开关联会话：需要介入的失败" }));
    await waitFor(() =>
      expect(openSessionMock).toHaveBeenCalledWith("src", "s1"),
    );
  });

  it("会话跳转失败给出真实原因，不假装成功", async () => {
    feedMock.mockResolvedValue(feed([actionItem("intervention:1", "跳转失败事项")]));
    openSessionMock.mockRejectedValue(new Error("agent offline"));

    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("跳转失败事项")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开关联会话：跳转失败事项" }));

    await waitFor(() =>
      expect(props.onNotice).toHaveBeenCalledWith(
        "error",
        "打开关联会话失败：agent offline",
      ),
    );
  });
});

describe("当前任务：未设置 / 加载 / 失效 / 正常 / 错误", () => {
  it("未设置：提示尚未指定当前任务，并提供任务页入口", async () => {
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText(/尚未指定当前任务/)).toBeTruthy();
    expect(fetchTaskMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "打开任务页" }));
    expect(props.onOpenTask).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/作用域：全局当前任务/)).toBeTruthy();
  });

  it("设置未就绪：显示加载态而不是未设置", async () => {
    useSettingsStore.setState({ settings: null, loadError: null });
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("正在读取当前任务…")).toBeTruthy();
  });

  it("设置读取错误：显示错误原因", async () => {
    useSettingsStore.setState({ settings: null, loadError: "settings offline" });
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("读取当前任务失败：settings offline")).toBeTruthy();
  });

  it("失效：列表未命中且按 ID 读取返回 NOT_FOUND", async () => {
    useSettingsStore.setState({ settings: settingsWith("t-dead") });
    fetchTaskMock.mockRejectedValue({ code: "NOT_FOUND", message: "任务不存在: t-dead" });
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText(/当前任务引用已失效/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新设置当前任务" }));
    expect(props.onOpenTask).toHaveBeenCalledTimes(1);
  });

  it("正常：列表未命中时按 ID 读取真实任务并展示", async () => {
    useSettingsStore.setState({ settings: settingsWith("t1") });
    fetchTaskMock.mockResolvedValue(task);
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("整改文件工作区")).toBeTruthy();
  });

  it("错误：非 NOT_FOUND 的读取失败必须显示原因，不能伪装成失效", async () => {
    useSettingsStore.setState({ settings: settingsWith("t1") });
    fetchTaskMock.mockRejectedValue(new Error("ipc unavailable"));
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText("读取当前任务失败：ipc unavailable")).toBeTruthy();
    expect(screen.queryByText(/当前任务引用已失效/)).toBeNull();
  });
});

describe("Agent 计数与错误", () => {
  it("snapshot=null 显示初始加载态，不显示假 0", () => {
    render(<WorkbenchContextPane {...props} />);
    // 三个指标全部显示占位符，而不是 0。
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.getByText(/正在读取 Agent 快照/)).toBeTruthy();
    expect(screen.getByText(/作用域：全局 Agent 快照/)).toBeTruthy();
  });

  it("snapshotError 保留旧快照的计数，并明确提示快照可能过期", async () => {
    useAgentsStore.setState({ snapshot, snapshotError: "agent snapshot timeout" });
    render(<WorkbenchContextPane {...props} />);

    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText(/上次快照，可能已过期（agent snapshot timeout）/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(snapshotMock).toHaveBeenCalledTimes(1));
  });
});

describe("页面级详情优先", () => {
  it("detailSlot 渲染在通用上下文之前，互斥逻辑交给宿主 CSS", () => {
    const { container } = render(
      <WorkbenchContextPane {...props} detailSlot={<div className="wb-detail-slot" data-testid="page-detail" />} />,
    );
    const detail = screen.getByTestId("page-detail");
    const generic = container.querySelector(".wb-context-generic");
    expect(detail).toBeTruthy();
    expect(generic).toBeTruthy();
    expect(detail.compareDocumentPosition(generic!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
