/** @vitest-environment jsdom */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchTask, type Task } from "../lib/bridge";
import { buildScenarioCommands, buildStaticCommands, buildWorkflowCommands } from "../lib/commandRegistry";
import type { GlobalSearchResult } from "../lib/globalSearchBridge";
import { navNavigate, type NavigationResult } from "../lib/navigation";
import { SETTINGS_SECTION_REVEAL_KEY } from "../lib/settingsSections";
import { registerTabGuard } from "../lib/tabGuard";
import { resetGlobalSearchTimers, useGlobalSearchStore } from "./useGlobalSearchStore";
import { useScenarioStore } from "./useScenarioStore";
import { useTasksStore } from "./useTasksStore";
import { useUiStore } from "./useUiStore";
import { useWorkflowsStore } from "./useWorkflowsStore";

vi.mock("../lib/bridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/bridge")>(),
  fetchTask: vi.fn(),
}));
vi.mock("../lib/navigation", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/navigation")>(),
  navNavigate: vi.fn(),
}));
vi.mock("../lib/globalSearchBridge", async (importOriginal) => ({
  ...await importOriginal<typeof import("../lib/globalSearchBridge")>(),
  globalSearch: vi.fn(async (query: string) => ({ query, groups: [], total_returned: 0 })),
}));
vi.mock("../lib/globalSearchComponents", () => ({
  COMPONENT_SEARCH_LIMIT: 6,
  searchBuiltinComponents: vi.fn(async () => []),
  mergeComponentSearchResults: (response: unknown) => response,
}));

const search = useGlobalSearchStore.getState;
const ui = useUiStore.getState;
const navigate = vi.mocked(navNavigate);
const workflow = buildWorkflowCommands([{ id: "w", name: "工作流甲", enabled: true }])[0];
const scenario = buildScenarioCommands([{ id: "s", name: "场景甲" }])[0];
const run = vi.fn();
const enter = vi.fn();

function result(category: string): GlobalSearchResult {
  return {
    category, kind: "task", id: "row", title: "报告", subtitle: "", snippet: "",
    priority: null, occurred_at: null, status: null, target_id: "target",
    parent_id: null, workspace_project_id: null,
  };
}

let unregister: (() => void) | undefined;
function guard(busy = false) {
  unregister = registerTabGuard({
    id: "search-test", label: () => "编辑任务", isDirty: () => true, isBusy: () => busy, discard: vi.fn(),
  });
}

beforeEach(() => {
  resetGlobalSearchTimers();
  useGlobalSearchStore.setState(useGlobalSearchStore.getInitialState(), true);
  useGlobalSearchStore.setState({ open: true, query: "报告" });
  useUiStore.setState(useUiStore.getInitialState(), true);
  useScenarioStore.setState({ summaries: [], loaded: true, enteringId: null, enter });
  useWorkflowsStore.setState({ workflows: [], runWorkflow: run });
  run.mockReset().mockResolvedValue({ id: "run" });
  enter.mockReset().mockResolvedValue({ items: [{ status: "ok" }] });
  navigate.mockReset();
  vi.mocked(fetchTask).mockReset();
  sessionStorage.removeItem(SETTINGS_SECTION_REVEAL_KEY);
});

afterEach(() => {
  unregister?.();
  unregister = undefined;
  useTasksStore.setState(useTasksStore.getInitialState(), true);
  resetGlobalSearchTimers();
});

describe("搜索跳转使用真实的切页确认", () => {
  it.each([
    ["tasks", "tasks"], ["workspace", "tasks"], ["clipboard", "clipboard"],
    ["capture", "inbox"], ["notes", "inbox"], ["shelf", "shelf"],
    ["life", "life"], ["planning", "roadmap"], ["knowledge", "capability"],
    ["components", "component-library"],
  ])("%s 切至 %s，目标身份和根项目不丢失", (category, tab) => {
    search().openResult({ ...result(category), parent_id: "parent", workspace_project_id: "root" });
    expect(ui().tab).toBe(tab);
    expect(search().pendingLocate).toMatchObject({
      category, id: "target", parentId: "parent", workspaceProjectId: "root", keyword: "报告",
    });
  });

  it("同一收集入口从笔记回收集箱前等待草稿确认", () => {
    useUiStore.setState({ tab: "inbox", collectionSub: "notes" });
    guard();
    const command = buildStaticCommands().find((cmd) => cmd.action.kind === "open-tab" && cmd.action.tab === "inbox");
    expect(command).toBeDefined();
    search().executeCommand(command!);
    expect(ui().pendingTab?.tab).toBe("inbox");
    ui().cancelPendingTab();
    expect(ui().collectionSub).toBe("notes");
  });

  it("同页任务仍保护草稿，取消不发意图，确认只发一次并保留关键词", () => {
    guard();
    search().openResult(result("tasks"));
    expect(ui().pendingTab?.tab).toBe("tasks");
    expect(search().pendingLocate).toBeNull();
    ui().cancelPendingTab();
    expect(search().pendingLocate).toBeNull();
    search().openResult(result("tasks"));
    ui().confirmPendingTab();
    expect(search().pendingLocate).toMatchObject({ category: "tasks", id: "target", keyword: "报告", token: 1 });
  });

  it("笔记定位等待确认，切到收集箱后再切笔记子页", () => {
    guard();
    search().openResult({ ...result("notes"), kind: "note" });
    expect(ui().collectionSub).toBe("inbox");
    expect(search().pendingLocate).toBeNull();
    ui().confirmPendingTab();
    expect(ui()).toMatchObject({ tab: "inbox", collectionSub: "notes" });
    expect(search().pendingLocate).toMatchObject({ category: "notes", id: "target" });
  });

  it("保存中拒绝结果、句式、规划功能和快捷命令的后续操作", () => {
    guard(true);
    search().openResult(result("clipboard"));
    search().openResult({ ...result("agents"), kind: "run", parent_id: "provider" });
    search().requestPlanningFeatureLocate("f", "p", "root");
    useGlobalSearchStore.setState({
      phrase: {
        kind: "query", query: "today", summary: null,
        items: [{ kind: "task", id: "t", title: "标题", dueAt: null, agent: null, occurredAt: null, sourceName: null }],
      },
    });
    search().activatePhraseRow(0);
    for (const id of ["create.task", "create.reminder", "settings.appearance"]) {
      search().executeCommand(buildStaticCommands().find((cmd) => cmd.id === id)!);
    }
    expect(ui()).toMatchObject({ tab: "tasks", pendingTab: null, agentFocus: null, quickAddToken: 0 });
    expect(sessionStorage.getItem(SETTINGS_SECTION_REVEAL_KEY)).toBeNull();
    expect(search().pendingLocate).toBeNull();
    expect(ui().toasts.some((toast) => toast.code === "tab-guard-busy")).toBe(true);
  });

  it("Agent 轮次和关联规划等到切页后分别定位，保留根项目与计划 ID", () => {
    guard();
    search().openResult({ ...result("agents"), kind: "run", parent_id: "源" });
    expect(ui().agentFocus).toBeNull();
    ui().confirmPendingTab();
    expect(ui().agentFocus).toMatchObject({ sourceId: "源", sessionId: "target", refId: "row" });
    search().requestPlanningFeatureLocate("f", "p", "root");
    expect(search().pendingLocate).toBeNull();
    ui().confirmPendingTab();
    expect(search().pendingLocate).toMatchObject({ category: "planning", id: "f", parentId: "p", workspaceProjectId: "root" });
  });

  it("句式查询保留任务标题直到确认，另一次导航取代后不执行旧操作", () => {
    guard();
    const resolved = vi.fn();
    ui().setTab("shelf", { onResolve: resolved });
    useGlobalSearchStore.setState({
      phrase: {
        kind: "query", query: "overdue", summary: null,
        items: [{ kind: "task", id: "t", title: "任务甲", dueAt: null, agent: null, occurredAt: null, sourceName: null }],
      },
    });
    search().activatePhraseRow(0);
    expect(resolved).toHaveBeenCalledWith("cancelled");
    expect(search().pendingLocate).toBeNull();
    ui().confirmPendingTab();
    expect(search().pendingLocate).toMatchObject({ category: "tasks", id: "t", keyword: "任务甲" });
  });

  it("快捷录入和设置在确认前不改变目标页状态", () => {
    guard();
    search().executeCommand(buildStaticCommands().find((cmd) => cmd.id === "create.task")!);
    expect(ui().quickAddToken).toBe(0);
    ui().confirmPendingTab();
    expect(ui().quickAddToken).toBe(1);
    search().executeCommand(buildStaticCommands().find((cmd) => cmd.id === "settings.appearance")!);
    expect(sessionStorage.getItem(SETTINGS_SECTION_REVEAL_KEY)).toBeNull();
    ui().confirmPendingTab();
    expect(sessionStorage.getItem(SETTINGS_SECTION_REVEAL_KEY)).toBe("appearance");
  });
});

describe.each([workflow, scenario])("命令 $id", (command) => {
  const execute = command === workflow ? run : enter;
  it("取消不启动，确认后只执行一次", async () => {
    guard();
    search().executeCommand(command);
    expect(execute).not.toHaveBeenCalled();
    ui().cancelPendingTab();
    expect(execute).not.toHaveBeenCalled();
    search().executeCommand(command);
    ui().confirmPendingTab();
    ui().confirmPendingTab();
    expect(execute).toHaveBeenCalledTimes(1);
    expect(ui().tab).toBe("workflows");
    await Promise.resolve();
    expect(ui().toasts.some((toast) => toast.kind === "success")).toBe(true);
  });

  it("保存中不启动、不排队", () => {
    guard(true);
    search().executeCommand(command);
    expect(ui().pendingTab).toBeNull();
    expect(execute).not.toHaveBeenCalled();
  });

  it("确认后失败仍显示执行失败原因", async () => {
    guard();
    execute.mockRejectedValueOnce(new Error("源不可用"));
    search().executeCommand(command);
    ui().confirmPendingTab();
    await vi.waitFor(() => expect(ui().toasts.some((t) => t.kind === "error" && t.message.includes("源不可用"))).toBe(true));
  });
});

it("确认期间已有场景进入时不重复执行", () => {
  guard();
  search().executeCommand(scenario);
  useScenarioStore.setState({ enteringId: "other" });
  ui().confirmPendingTab();
  expect(enter).not.toHaveBeenCalled();
  expect(ui().toasts.some((toast) => toast.kind === "warning" && toast.message.includes("已有场景"))).toBe(true);
});

it("句式写操作期间重开搜索，旧写入只提交一次且不能关闭新查询", async () => {
  let finish!: (task: Task) => void;
  vi.mocked(fetchTask).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const update = vi.fn().mockResolvedValue({ id: "t" });
  useTasksStore.setState({ update });
  useGlobalSearchStore.setState({
    phrase: {
      kind: "priority", target: "报告", priority: 1, dueAt: null, dateOnly: false,
      candidates: [{ id: "t", title: "报告", priority: 2, dueAt: null }],
    },
  });
  search().activatePhraseRow(0);
  search().activatePhraseRow(0);
  expect(search().phraseExecuting).toBe(true);
  search().closeSearch();
  search().openSearch();
  search().setQuery("新查询");
  finish({ id: "t", title: "报告", description: "原描述" } as Task);
  await vi.waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0][1]).toEqual({ title: "报告", description: "原描述", priority: 1 });
  expect(search()).toMatchObject({ open: true, query: "新查询", notice: null, phraseExecuting: false });
});

describe("应用导航回执", () => {
  const failure: NavigationResult = {
    success: false, reason: "窗口未打开", target_id: "target", requested_action: "focus_or_launch",
    actual_action: null, fallback_used: false, verification_level: "none",
  };

  it("命令返回业务失败也重新显示搜索并说明原因", async () => {
    navigate.mockResolvedValueOnce(failure);
    search().openResult(result("apps"));
    await vi.waitFor(() => expect(search().notice).toContain("窗口未打开"));
    expect(search().open).toBe(true);
    expect(navigate).toHaveBeenCalledExactlyOnceWith("target", { action: "focus_or_launch" });
  });

  it("真实成功关闭搜索，未产生跨页定位意图", async () => {
    navigate.mockResolvedValueOnce({ ...failure, success: true, reason: undefined });
    search().openResult(result("apps"));
    await Promise.resolve();
    expect(search()).toMatchObject({ open: false, notice: null, pendingLocate: null });
  });

  it("迟到的失败用提示反馈，不能覆盖新的搜索弹窗", async () => {
    navigate.mockRejectedValueOnce(new Error("上次启动失败"));
    search().openResult(result("apps"));
    search().openSearch();
    search().setQuery("下一次");
    await vi.waitFor(() => expect(ui().toasts.some((toast) => toast.message.includes("上次启动失败"))).toBe(true));
    expect(search()).toMatchObject({ open: true, query: "下一次", notice: null });
  });
});
