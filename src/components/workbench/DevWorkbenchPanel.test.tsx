/**
 * @vitest-environment jsdom
 */
//! DevWorkbenchPanel 交互测试：围绕 P0 闭环的核心断言——
//! 1. 未设置当前任务：空态 + 最近待办一键「设为当前」（显式设置，不自动推断）；
//! 2. 已设置当前任务：task_context 聚合渲染任务/关联会话/现场，「继续工作」触发真实恢复；
//! 3. 任务已删除：读侧校验展示失效态，不静默清空、不伪造任务；
//! 4. Agent 摘要与需要处理列表来自既有 snapshot / actions feed；
//! 5. 需要处理条目点击 → actions_open_session 定位会话。
//!
//! bridge mock：按需覆盖命令与事件订阅（importOriginal 保留类型与纯函数）；
//! store 用真实实例（与 TasksPanel.test 同一惯例）。fixtures 在 vi.hoisted 中
//! （vi.mock 工厂会被提升到模块顶部执行）。

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import { useSettingsStore } from "../../store/useSettingsStore";
import { useAgentsStore } from "../../store/useAgentsStore";
import { useUiStore } from "../../store/useUiStore";
import { useLocaleStore } from "../../i18n";
import DevWorkbenchPanel from "./DevWorkbenchPanel";
import type { Task, TaskContext } from "../../lib/bridge";

const { FIX_TASK, FIX_CTX, FIX_RUNS, FIX_ACTIONS, FIX_REMINDERS } = vi.hoisted(() => {
  const FIX_TASK: Task = {
    id: "a",
    title: "重构剪贴板模块",
    description: "",
    priority: 1,
    status: "pending",
    category: "dev",
    tags: [],
    due_at: null,
    remind_at: null,
    advance_minutes: 0,
    recurrence: null,
    created_at: "2026-11-12T00:00:00Z",
    updated_at: "2026-11-12T00:00:00Z",
    completed_at: null,
    linked_agents: 1,
  };
  const FIX_CTX: TaskContext = {
    task: FIX_TASK,
    agents: [
      {
        link_id: "l1",
        source_id: "codex",
        source_name: "Codex",
        session_external_id: "sess-1",
        title: "重构剪贴板模块 · 会话",
        state: "running",
        last_seen_at: "2026-11-12T01:00:00Z",
        origin: "user",
      },
    ],
    navigation: [],
    clipboard: [],
    snapshots: [
      {
        id: "snap-1",
        task_id: "a",
        task_title: FIX_TASK.title,
        name: "前端 + Agent 终端",
        note: "",
        source: "task",
        item_count: 3,
        created_at: "2026-11-12T00:30:00Z",
        updated_at: "2026-11-12T00:30:00Z",
        last_restored_at: null,
        restore_count: 0,
      },
    ],
    actions: [],
  };
  const FIX_RUNS = [
    {
      id: "run-1",
      session_id: "s1",
      source_id: "codex",
      external_run_id: null,
      task_title: "等待确认的补丁",
      status: "waiting",
      started_at: "2026-11-12T01:00:00Z",
      updated_at: "2026-11-12T01:05:00Z",
      ended_at: null,
      pending_items: [],
    },
    {
      id: "run-2",
      session_id: "s1",
      source_id: "codex",
      external_run_id: null,
      task_title: "已完成的一轮",
      status: "completed",
      started_at: "2026-11-12T00:00:00Z",
      updated_at: "2026-11-12T00:10:00Z",
      ended_at: "2026-11-12T00:10:00Z",
      pending_items: [],
    },
  ];
  const FIX_ACTIONS = [
    {
      id: "run:1",
      category: "intervention",
      kind: "waiting_input",
      priority: 0,
      source_id: "codex",
      source_name: "Codex",
      session_external_id: "sess-1",
      run_row_id: "run-1",
      run_external_id: null,
      task_id: "a",
      task_title: FIX_TASK.title,
      title: "等待输入",
      message: "需要确认补丁",
      occurred_at: "2026-11-12T01:05:00Z",
      acked: false,
      authorization_inferred: false,
    },
  ];
  const FIX_REMINDERS = [
    {
      id: "notification:1",
      category: "notification",
      kind: "reminder",
      priority: 1,
      source_id: "",
      source_name: "任务提醒",
      session_external_id: "",
      run_row_id: null,
      run_external_id: null,
      task_id: "a",
      task_title: FIX_TASK.title,
      title: "任务提醒：重构剪贴板模块",
      message: "今天 18:00 截止",
      occurred_at: "2026-11-12T01:00:00Z",
      acked: false,
      authorization_inferred: false,
    },
  ];
  return { FIX_TASK, FIX_CTX, FIX_RUNS, FIX_ACTIONS, FIX_REMINDERS };
});

vi.mock("../../lib/bridge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/bridge")>();
  return {
    ...actual,
    listTasks: vi.fn(async () => [FIX_TASK]),
    fetchTask: vi.fn(async () => FIX_TASK),
    taskContext: vi.fn(async () => FIX_CTX),
    taskReminderLinkGet: vi.fn(async () => null),
    toggleTask: vi.fn(async () => FIX_TASK),
    undoTaskCompletion: vi.fn(async () => FIX_TASK),
    workspaceList: vi.fn(async () => []),
    workspaceRestore: vi.fn(async () => true),
    workspaceRestoreCancel: vi.fn(async () => undefined),
    quickCaptureShow: vi.fn(async () => undefined),
    agentSnapshot: vi.fn(async () => ({ sources: [], instances: [], sessions: [], runs: [] })),
    actionsFeed: vi.fn(async (filter?: { category?: string }) => {
      const category = filter?.category ?? "intervention";
      const items = category === "notification" ? FIX_REMINDERS : FIX_ACTIONS;
      return {
        category,
        items,
        counts: { total: 2, intervention: 1, running: 0, reminder: 1 },
        db_total: items.length,
        has_more: false,
        next_cursor: null,
        generated_at: "2026-11-12T01:05:00Z",
        enabled: true,
        coverage: { sources: [], intervention_total: 1 },
      };
    }),
    actionsOpenSession: vi.fn(async () => ({
      success: true,
      verification_level: "window-confirmed",
      fallback_used: false,
      target_id: "t1",
      action: "focus_window",
      detail: null,
      reason: null,
    })),
    updateSettings: vi.fn(async (patch: Record<string, unknown>) => ({
      ...(useSettingsStore.getState().settings ?? {}),
      ...patch,
    })),
    getSettings: vi.fn(async () => useSettingsStore.getState().settings ?? {}),
    onWorkspaceChanged: vi.fn(async () => () => {}),
    onWorkspaceRestoreProgress: vi.fn(async () => () => {}),
    // dev workbench Round 1：本面板新增的三个子区块（开发现场/交接包/验收）默认空数据，
    // 保持既有断言聚焦原四区域；新区块行为由 src/components/devwork/*.test.tsx 覆盖
    devProjectList: vi.fn(async () => ({ projects: [] })),
    devHandoffList: vi.fn(async () => ({ packs: [] })),
    listTaskLinks: vi.fn(async () => []),
    devAcceptanceRecordList: vi.fn(async () => ({ records: [] })),
    // Round 2a：交接包「资料选择」两数据源默认空（资料区行为在 DevHandoffSection.test.tsx）
    notesList: vi.fn(async () => []),
    shelfList: vi.fn(async () => ({ items: [], total: 0 })),
    // v50：交接包「Agent 会话」候选与验收「已完成轮次」默认空
    agentHistorySessions: vi.fn(async () => ({ items: [], total: 0, next_cursor: null })),
    devAcceptanceAgentRuns: vi.fn(async () => ({ runs: [], truncated: false })),
  };
});

import {
  taskContext,
  workspaceRestore,
  workspaceList,
  listTasks,
  actionsOpenSession,
  toggleTask,
  undoTaskCompletion,
  updateSettings,
  quickCaptureShow,
} from "../../lib/bridge";

const BASE_SETTINGS: Record<string, unknown> = {
  theme: "system",
  mode: "full",
  material: "glass",
  visual_preset: "frosted",
  workspace_enabled: true,
  navigation_layout: {
    version: 1,
    left: ["workbench", "tasks", "agents", "actions", "collection", "settings"],
    capsule: [],
    known: { left: [], capsule: [] },
  },
};

function seedSettings(patch: Record<string, unknown> = {}) {
  useSettingsStore.setState({
    settings: {
      ...(useSettingsStore.getState().settings ?? {}),
      ...BASE_SETTINGS,
      ...patch,
    } as never,
  });
}

beforeEach(() => {
  // 各用例独立：清掉上一个用例可能留下的 reject 实现，恢复默认可信数据
  vi.mocked(taskContext).mockResolvedValue(FIX_CTX);
  vi.mocked(workspaceRestore).mockResolvedValue(true);
  vi.mocked(actionsOpenSession).mockResolvedValue({
    success: true,
    verification_level: "window-confirmed",
    fallback_used: false,
    target_id: "t1",
    action: "focus_window",
    detail: null,
    reason: null,
  } as never);
  useLocaleStore.setState({ locale: "zh-CN", preference: "zh-CN" });
  seedSettings();
  useAgentsStore.setState({ snapshot: null, snapshotError: null });
  useUiStore.setState({ tab: "workbench", toasts: [], toast: null, context: { open: false, task: null } });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  useSettingsStore.setState({ settings: null });
});

describe("开发工作台", () => {
  it("未设置当前任务：展示空态与最近待办，一键设为当前走真实设置写入", async () => {
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText("还没有当前任务")).toBeTruthy();
    // 最近待办来自 listTasks（mock 返回 FIX_TASK）；区域 A 空态与区域 D 各出现一次
    const titles = await screen.findAllByText("重构剪贴板模块");
    expect(titles.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(screen.getByRole("button", { name: /设为当前任务/ }));
    await waitFor(() => {
      expect(updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({ workbench_current_task: "a" }),
      );
    });
  });

  it("已设置当前任务：聚合展示任务、关联会话与现场；继续工作触发真实恢复", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText("重构剪贴板模块")).toBeTruthy();
    expect(screen.getByText("进行中")).toBeTruthy();
    // 关联 Agent 会话（task_context.agents）
    expect(screen.getByText("重构剪贴板模块 · 会话")).toBeTruthy();
    // 工作现场（task_context.snapshots）
    expect(screen.getByText("前端 + Agent 终端")).toBeTruthy();
    // 继续工作 = 恢复最新现场（有现场时的一步）
    fireEvent.click(screen.getByRole("button", { name: "继续工作" }));
    await waitFor(() => {
      expect(workspaceRestore).toHaveBeenCalledWith("snap-1");
    });
  });

  it("最近任务不重复展示当前任务，且不为当前任务重复查询现场", async () => {
    seedSettings({ workbench_current_task: "a" });
    const other: Task = { ...FIX_TASK, id: "b", title: "最近任务" };
    vi.mocked(listTasks).mockResolvedValue([FIX_TASK, other]);
    vi.mocked(workspaceList).mockResolvedValue([]);
    render(<DevWorkbenchPanel />);
    await screen.findByText("最近任务");
    // 当前任务的现场来自 task_context，不再为它调用 workspaceList
    expect(workspaceList).not.toHaveBeenCalledWith("a");
    expect(workspaceList).toHaveBeenCalledWith("b");
    // 最近区不重复出现当前任务标题（限定「快速继续」区：Round 1 起，交接包预填
    // 的 textarea 会合法展示任务标题，全局唯一不再成立；本断言只约束最近区）
    const recentSection = screen.getByRole("region", { name: "快速继续" });
    expect(within(recentSection).queryAllByText("重构剪贴板模块")).toHaveLength(0);
  });

  it("任务已删除：展示失效状态，不伪造任务内容，也不静默清除设置", async () => {
    seedSettings({ workbench_current_task: "gone" });
    const { taskContext } = await import("../../lib/bridge");
    // 当前任务上下文的每次读取都失败（挂载与统计节拍都会触发读取）
    vi.mocked(taskContext).mockRejectedValue(new Error("任务不存在"));
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText(/该任务已不存在/)).toBeTruthy();
    // 失效提示区内提供「打开任务页」入口（页面其他区域也有同名按钮，这里限定 alert 范围）
    const alert = screen.getByRole("alert");
    expect(within(alert).getByRole("button", { name: "打开任务页" })).toBeTruthy();
    expect(within(alert).getByRole("button", { name: "取消当前" })).toBeTruthy();
    expect(useSettingsStore.getState().settings).toMatchObject({ workbench_current_task: "gone" });
  });

  it("结构化 NOT_FOUND：不依赖错误文案也判定失效", async () => {
    seedSettings({ workbench_current_task: "gone" });
    // 文案里没有任何「不存在 / not found」字样，只有稳定错误码
    vi.mocked(taskContext).mockRejectedValue({
      code: "NOT_FOUND",
      category: "not_found",
      severity: "warning",
      retryable: false,
      message: "记录缺失",
    });
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText(/该任务已不存在/)).toBeTruthy();
    expect(screen.queryByText(/读取失败/)).toBeNull();
  });

  it("非 NOT_FOUND 的数据库错误即使文案含 not found 也不误判失效", async () => {
    seedSettings({ workbench_current_task: "a" });
    vi.mocked(taskContext).mockRejectedValue({
      code: "DATABASE_ERROR",
      category: "database",
      severity: "error",
      retryable: false,
      message: "database not found: table tasks",
    });
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText(/读取失败/)).toBeTruthy();
    expect(screen.queryByText(/该任务已不存在/)).toBeNull();
  });

  it("Agent 摘要：等待/完成计数来自快照聚合；快照未加载时显示中性占位", async () => {
    seedSettings({ workbench_current_task: "a" });
    // 挂载时的自动加载不让它落地（悬挂 Promise），保持「未加载」占位可断言
    const { agentSnapshot } = await import("../../lib/bridge");
    vi.mocked(agentSnapshot).mockImplementationOnce(
      () => new Promise(() => {}) as never,
    );
    render(<DevWorkbenchPanel />);
    // 未加载：五个状态芯片都是中性占位，不把未知伪装成 0
    const chips = document.querySelectorAll<HTMLSpanElement>(".wb-chip em");
    expect(chips.length).toBe(5);
    for (const em of chips) expect(em.textContent).toBe("–");

    useAgentsStore.setState({
      snapshot: {
        sources: [],
        instances: [],
        sessions: [{ id: "s1", external_id: "sess-1" }],
        runs: FIX_RUNS,
      } as never,
    });
    await waitFor(() => {
      expect(
        document.querySelector<HTMLSpanElement>(".wb-chip.tone-waiting em")?.textContent,
      ).toBe("1");
    });
    expect(
      document.querySelector<HTMLSpanElement>(".wb-chip.tone-idle em")?.textContent,
    ).toBe("1");
    // 需关注会话行：等待中的轮次标题 + 一键定位
    expect(screen.getByText("等待确认的补丁")).toBeTruthy();
  });

  it("需要处理：intervention 条目渲染并一键定位会话", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    // kind 标签与条目标题都是「等待输入」：用 AllBy 断言存在，点击走整行按钮
    const marks = await screen.findAllByText("等待输入");
    expect(marks.length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText(/需要确认补丁/)).toBeTruthy();
    // 与当前任务关联的条目带「当前任务」标记（intervention 与提醒均可能命中）
    expect(screen.getAllByRole("img", { name: "当前任务" }).length).toBeGreaterThanOrEqual(1);
    fireEvent.click(document.querySelector('[data-tip="跳转到该 Agent 会话"]') as HTMLElement);
    await waitFor(() => {
      expect(actionsOpenSession).toHaveBeenCalledWith("codex", "sess-1");
    });
  });

  it("工作现场恢复失败：展示后端真实错误，不伪造成功", async () => {
    seedSettings({ workbench_current_task: "a" });
    vi.mocked(workspaceRestore).mockRejectedValueOnce(new Error("backend down"));
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    fireEvent.click(screen.getByRole("button", { name: "继续工作" }));
    await waitFor(() => {
      const messages = useUiStore.getState().toasts.map((x) => x.message);
      expect(messages.some((m) => m.includes("恢复失败") && m.includes("backend down"))).toBe(
        true,
      );
    });
  });

  it("没有关联会话与现场：不显示定位/恢复这类虚假操作", async () => {
    seedSettings({ workbench_current_task: "a" });
    vi.mocked(taskContext).mockResolvedValue({ ...FIX_CTX, agents: [], snapshots: [] });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    expect(screen.getByText("尚未关联 Agent 会话；可在任务上下文中建立关联。")).toBeTruthy();
    expect(screen.getByText("还没有工作现场；可在任务上下文中「保存当前现场」。")).toBeTruthy();
    // 没有关联数据时不能出现只能失败的按钮
    expect(screen.queryByRole("button", { name: "定位会话" })).toBeNull();
    expect(screen.queryByRole("button", { name: "恢复" })).toBeNull();
  });

  it("没有现场但有关联会话：继续工作定位真实会话（外部 ID）", async () => {
    seedSettings({ workbench_current_task: "a" });
    vi.mocked(taskContext).mockResolvedValue({ ...FIX_CTX, snapshots: [] });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    fireEvent.click(screen.getByRole("button", { name: "继续工作" }));
    await waitFor(() => expect(actionsOpenSession).toHaveBeenCalledWith("codex", "sess-1"));
    expect(useUiStore.getState().toasts.some((x) => x.message.includes("已定位会话"))).toBe(true);
  });

  it("Agent 完成一轮不改变任务状态：必须由用户显式确认完成", async () => {
    seedSettings({ workbench_current_task: "a" });
    useAgentsStore.setState({
      snapshot: {
        sources: [],
        instances: [],
        sessions: [{ id: "s1", external_id: "sess-1" }],
        runs: [FIX_RUNS[1]],
      } as never,
    });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    // 「最近完成」来自真实快照，但任务卡仍是进行中，且没有任何状态写入
    expect(
      document.querySelector<HTMLSpanElement>(".wb-chip.tone-idle em")?.textContent,
    ).toBe("1");
    expect(screen.getByText("进行中")).toBeTruthy();
    expect(toggleTask).not.toHaveBeenCalled();
  });

  it("重要提醒：来自行动中心 notification 分区，点击打开任务上下文", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText("任务提醒：重构剪贴板模块")).toBeTruthy();
    expect(screen.getByText(/今天 18:00 截止/)).toBeTruthy();
    fireEvent.click(document.querySelector('[data-tip="查看任务上下文"]') as HTMLElement);
    await waitFor(() => expect(useUiStore.getState().context.open).toBe(true));
    expect(useUiStore.getState().context.task?.id).toBe("a");
  });

  it("快速记录：直接唤起既有快速捕获窗口，不要求先进任务页", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    fireEvent.click(screen.getByRole("button", { name: "快速记录" }));
    await waitFor(() => expect(quickCaptureShow).toHaveBeenCalledTimes(1));
  });

  it("接入响应式原语：页面查询容器、独立滚动层、动作工具栏与栅格分层", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    const root = document.querySelector(".a02-dev-workbench");
    expect(root).toBeTruthy();
    // 根节点接入共享查询容器原语（祖先容器，不在自身上写依赖自身宽度的规则）
    expect(root?.classList.contains("ui-page-frame")).toBe(true);
    // 主内容独立滚动层：页头之外的卡片栈在 .page-scroll 内
    expect(root?.querySelector(".page-scroll.wb-body")).toBeTruthy();
    expect(root?.querySelector(".wb-dev-stack")).toBeTruthy();
    // 五层构图：3 组双列栅格 + 满宽「快速继续」+ 满宽「工作现场」
    expect(root?.querySelectorAll(".wb-dev-grid").length).toBe(3);
    expect(root?.querySelector(".wb-dev-grid--primary")).toBeTruthy();
    expect(root?.querySelector(".wb-dev-grid--runtime")).toBeTruthy();
    expect(root?.querySelector(".wb-dev-grid--queue")).toBeTruthy();
    // 不再把交接包堆在 Agent 下方，也不再单独渲染低密度的「快速操作」卡
    expect(root?.querySelector(".wb-dev-col")).toBeNull();
    expect(screen.queryByRole("region", { name: /快速操作/ })).toBeNull();
    expect(root?.querySelector(".wb-worksite-grid")).toBeTruthy();
    // 下一步动作组接入工具栏原语（窄卡片内整按钮换行，不压缩文字）
    const continueBtn = screen.getByRole("button", { name: "继续工作" });
    const actionsBar = continueBtn.closest(".wb-actions");
    expect(actionsBar).toBeTruthy();
    expect(actionsBar?.classList.contains("ui-toolbar-row")).toBe(true);
  });

  it("快速继续整合原快速操作：任务 / Agent 入口仍走 setTab 门禁", async () => {
    seedSettings({ workbench_current_task: "a" });
    render(<DevWorkbenchPanel />);
    await screen.findByText("重构剪贴板模块");
    const quick = screen.getByRole("region", { name: "快速继续" });
    const nav = quick.querySelector(".wb-recent-nav");
    expect(nav).toBeTruthy();
    expect(within(nav as HTMLElement).getByRole("button", { name: "任务" })).toBeTruthy();
    fireEvent.click(within(nav as HTMLElement).getByRole("button", { name: "Agent" }));
    await waitFor(() => expect(useUiStore.getState().tab).toBe("agents"));
    useUiStore.setState({ tab: "workbench" });
    fireEvent.click(within(nav as HTMLElement).getByRole("button", { name: "任务" }));
    await waitFor(() => expect(useUiStore.getState().tab).toBe("tasks"));
  });

  it("英文界面：工作台区域标题与动作全部本地化", async () => {
    seedSettings({ workbench_current_task: "a" });
    useLocaleStore.setState({ locale: "en-US", preference: "en-US" });
    render(<DevWorkbenchPanel />);
    expect(await screen.findByText("Current dev task")).toBeTruthy();
    expect(screen.getByText("Continue work")).toBeTruthy();
    expect(screen.getByText("Needs attention")).toBeTruthy();
    expect(screen.getByText("Quick resume")).toBeTruthy();
    expect(screen.getByText("Agent activity")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Quick capture" })).toBeTruthy();
    expect(screen.queryByText("继续工作")).toBeNull();
  });
});

it("重复任务完成本期后不提供再次推进的撤销操作", async () => {
  seedSettings({ workbench_current_task: "a" });
  vi.mocked(toggleTask).mockResolvedValueOnce({ ...FIX_TASK, status: "pending" });
  render(<DevWorkbenchPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "标记完成" }));
  fireEvent.click(screen.getByRole("button", { name: "确认完成" }));
  await waitFor(() => expect(useUiStore.getState().toast?.message).toBe("已完成本期"));
  expect(useUiStore.getState().toast?.action).toBeUndefined();
});

it("底部锚定：已滚到底时异步增高仍保持最后一张卡片可达", async () => {
  let notify: (() => void) | null = null;
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) {
      notify = callback;
    }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal("requestAnimationFrame", (cb: () => void) => setTimeout(cb, 0) as unknown as number);
  vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));

  seedSettings({ workbench_current_task: "a" });
  render(<DevWorkbenchPanel />);
  await screen.findByText("重构剪贴板模块");

  const scroll = document.querySelector(".a02-dev-workbench > .page-scroll") as HTMLElement;
  expect(scroll).toBeTruthy();
  Object.defineProperty(scroll, "clientHeight", { value: 500, configurable: true });
  Object.defineProperty(scroll, "scrollHeight", { value: 1000, configurable: true });
  Object.defineProperty(scroll, "scrollTop", { value: 500, writable: true, configurable: true });
  scroll.dispatchEvent(new Event("scroll"));

  // 任务详情 / 验收历史 / 现场摘要陆续落地，把卡片栈撑高
  Object.defineProperty(scroll, "scrollHeight", { value: 1200, configurable: true });
  await act(async () => {
    notify?.();
  });
  await waitFor(() => expect(scroll.scrollTop).toBe(1200));
});

it("工作台撤销传回完成操作的版本", async () => {
  seedSettings({ workbench_current_task: "a" });
  const completed: Task = { ...FIX_TASK, status: "completed", updated_at: "2026-11-18T12:00:00Z" };
  vi.mocked(toggleTask).mockResolvedValueOnce(completed);
  render(<DevWorkbenchPanel />);
  fireEvent.click(await screen.findByRole("button", { name: "标记完成" }));
  fireEvent.click(screen.getByRole("button", { name: "确认完成" }));
  await waitFor(() => expect(useUiStore.getState().toast?.action?.label).toBe("撤销"));
  await act(async () => { useUiStore.getState().toast?.action?.run(); });
  expect(undoTaskCompletion).toHaveBeenCalledWith(completed);
  expect(toggleTask).toHaveBeenCalledTimes(1);
});
