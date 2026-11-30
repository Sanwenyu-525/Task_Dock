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
    fetchTask: vi.fn(),
    agentSnapshot: vi.fn(),
  };
});

import { actionsFeed, agentSnapshot, fetchTask } from "../lib/bridge";
import type { ActionFeed, ActionItem, AgentSnapshot, Settings, Task } from "../lib/bridge";
import { useActionsStore } from "../store/useActionsStore";
import { useAgentsStore } from "../store/useAgentsStore";
import { useSettingsStore } from "../store/useSettingsStore";
import { useTasksStore } from "../store/useTasksStore";
import WorkbenchContextPane from "./WorkbenchContextPane";

const feedMock = vi.mocked(actionsFeed);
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
  onNotice: vi.fn(),
};

beforeEach(() => {
  useSettingsStore.setState({ settings: settingsWith(""), loadError: null });
  useTasksStore.setState({ tasks: [], loading: false, error: null });
  useAgentsStore.setState({ snapshot: null, snapshotError: null });
  useActionsStore.setState({ feed: null });
  feedMock.mockReset().mockResolvedValue(feed([]));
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

describe("当前任务：未设置 / 加载 / 失效 / 正常 / 错误", () => {
  it("未设置：如实提示尚未指定当前任务", async () => {
    render(<WorkbenchContextPane {...props} />);
    expect(await screen.findByText(/尚未指定当前任务/)).toBeTruthy();
    expect(fetchTaskMock).not.toHaveBeenCalled();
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
  it("snapshot=null 不显示假 0", () => {
    render(<WorkbenchContextPane {...props} />);
    // 三个指标全部显示占位符，而不是 0。
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.getByText(/尚未读取到 Agent 状态/)).toBeTruthy();
  });

  it("snapshotError 保留旧快照的计数并提供重试", async () => {
    useAgentsStore.setState({ snapshot, snapshotError: "agent snapshot timeout" });
    render(<WorkbenchContextPane {...props} />);

    expect(screen.getByText("2")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();
    expect(screen.getByText(/Agent 状态读取失败：agent snapshot timeout/)).toBeTruthy();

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
