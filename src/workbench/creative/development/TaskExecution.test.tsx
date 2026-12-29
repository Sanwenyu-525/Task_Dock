// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeatureTaskLinks } from "../../../components/roadmap/FeatureTaskLinks";
import type { TaskExecutionPage, TaskExecutionWrite, TaskHandoff, TaskWorkReport } from "../../../lib/developmentTaskExecution";
import { AppError } from "../../../lib/errors";
import AgentsPanel from "./AgentsPanel";
import { executionPendingKey } from "./taskExecutionPending";
import { TaskExecutionButton } from "./TaskExecutionButton";
import { LifecycleObjectDetail } from "./lifecycle/LifecycleObjectDetail";
import { planningDetail } from "./lifecycle/featurePlanningFixtures.testHelpers";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycle/lifecycleFixtures.testHelpers";

const ipc = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/errors", async original => ({
  ...await original<typeof import("../../../lib/errors")>(), invokeCommand: ipc,
}));
vi.mock("../ipc", () => ({ creativeInvoke: ipc }));
// 本机轮次登记有独立的数据读取流程，不参与外部交接。
vi.mock("../../../components/devwork/DevHandoffSection", () => ({ default: () => null }));
vi.mock("../../../components/devwork/DevAcceptanceSection", () => ({ default: () => null }));

const scope = { workspaceProjectId: "root-a", taskId: "task-8" };
const title = "验证中文文件名";
const item = lifecycleItem("task", scope.taskId, title);
const detail = { detail: planningDetail({ item }), readOnly: false, onClose: vi.fn(), onChanged: vi.fn(), onSelect: vi.fn() };
const panel = { projectId: scope.workspaceProjectId, projectName: "导出工具", kind: "development" as const,
  archived: false, rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn() };
const targets = ["a", "b"].map(id => ({ rowId: "row-" + id, agentId: "external-" + id, displayName: "研发助手" }));
const pending: TaskHandoff = {
  id: "handoff-b", project_id: scope.workspaceProjectId, task_id: scope.taskId, revision: 3,
  from_agent_id: "local", to_agent_id: targets[1].agentId, status: "pending",
  summary: "核对导出", next_steps: ["准备数据", "验证文件名"], pending_items: [], completed_items: [],
  risks: [], files_changed: [], created_at: FIXTURE_TIME, updated_at: FIXTURE_TIME, accepted_at: null,
  rejection_reason: "", claimActor: null, targetAvailable: true,
};
const accepted: TaskHandoff = { ...pending, status: "accepted", revision: 4, claimActor: "local", accepted_at: FIXTURE_TIME };
const receipt = { ...scope, handoffId: pending.id, reportId: null, replayed: false };
function page(handoff?: TaskHandoff, overrides: Partial<TaskExecutionPage> = {}): TaskExecutionPage {
  const active = handoff?.status === "pending" || handoff?.status === "accepted";
  return { ...scope, taskTitle: title, taskRevision: FIXTURE_TIME, taskStatus: "pending", readOnly: false,
    canAssign: true, agents: targets, activeCount: active ? 1 : 0,
    claimedHandoffId: handoff?.status === "accepted" ? handoff.id : null,
    handoffs: handoff ? [handoff] : [], selectedHandoffId: handoff?.id ?? null, total: handoff ? 1 : 0,
    offset: 0, reports: [], reportTotal: 0, reportOffset: 0, ...overrides };
}

const query = vi.fn();
const write = vi.fn<(request: TaskExecutionWrite) => Promise<unknown>>();
const historical = vi.fn<(request: TaskExecutionWrite) => Promise<unknown>>();
const links = vi.fn();
const summary = vi.fn();
const readLocal = vi.fn();
const readReviews = vi.fn();
const unexpected = vi.fn();
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  write.mockResolvedValue(receipt);
  ipc.mockImplementation(async (command, args) => {
    switch (command) {
      case "development_lifecycle_task_execution": return query(args.request);
      case "development_lifecycle_git_reviews": return readReviews(args.request);
      case "development_lifecycle_write_task_execution": return write(args.request);
      case "development_lifecycle_task_execution_receipt": return historical(args.original);
      case "planning_list_feature_task_links": return links(args);
      case "dws_development_summary": return summary(args);
      case "dws_task_handoff": return readLocal(args);
      default: unexpected(command); throw new Error(command);
    }
  });
});
afterEach(() => {
  cleanup();
  expect(unexpected).not.toHaveBeenCalled();
});

const entry = "执行交接：" + title;
const dialogName = "研发任务执行交接";
const button = (name: string) => screen.findByRole("button", { name });
async function click(name: string) {
  await userEvent.click(await button(name));
}
async function openDetail() {
  render(<LifecycleObjectDetail {...detail} />);
  await click(entry);
  return within(await screen.findByRole("dialog", { name: dialogName }));
}
async function select(name: string, option: string) {
  await userEvent.click(await screen.findByRole("combobox", { name }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}
function fill(name: string, value: string) {
  fireEvent.change(screen.getByRole("textbox", { name }), { target: { value } });
}
async function draft(target = "external-b") {
  await select("选择 Agent", "研发助手 · " + target);
  fill("任务摘要", pending.summary);
  fill("执行计划", pending.next_steps.join("\n"));
}
async function confirm(name: string) {
  const prior = write.mock.calls.length;
  await click(name);
  const ok = await button("确认" + name);
  expect(write).toHaveBeenCalledTimes(prior);
  await userEvent.click(ok);
  expect(write).toHaveBeenCalledTimes(prior + 1);
}

const report: TaskWorkReport = {
  id: "report-b", project_id: scope.workspaceProjectId, task_id: scope.taskId, handoff_id: accepted.id,
  authorKind: "local", agent_id: "local", summary: "还缺测试数据", result: "blocked",
  completed_items: ["导出功能"], pending_items: ["补样本", "运行回归"], files_changed: ["export.ts"],
  risks: ["编码差异"], evidence: [], source: "local", created_at: FIXTURE_TIME,
};

describe("研发任务执行交接", () => {
  it("从任务或当前报告打开不同范围的核对记录，Esc 只返回交接并恢复焦点", async () => {
    query.mockResolvedValue(page(accepted, {
      gitReviewCount: 2, reports: [{ ...report, gitReviewCount: 1 }], reportTotal: 1,
    }));
    readReviews.mockImplementation(async ({ target }) => ({
      target, readOnly: false, repositories: [], history: [], candidates: [], selectedDevProjectId: null,
    }));
    const dialog = await openDetail();
    const task = await dialog.findByRole("button", { name: "核对代码变更：" + title });
    const specific = dialog.getByRole("button", { name: /核对此报告的代码：还缺测试数据/ });
    expect(task.textContent).toContain("2 条记录");
    expect(specific.textContent).toContain("1 条记录");
    expect(readReviews).not.toHaveBeenCalled();
    const user = userEvent.setup();
    for (const trigger of [task, specific]) {
      await user.click(trigger);
      await screen.findByText(/当前项目没有关联仓库/);
      expect(document.querySelectorAll(".ui-dialog-mask")).toHaveLength(1);
      expect(screen.getByRole("dialog").getAttribute("aria-label")).toBe("代码变更核对");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("dialog", { name: "代码变更核对" })).toBeNull();
      expect(document.activeElement).toBe(trigger);
    }
    expect(readReviews.mock.calls).toEqual([
      [{ target: scope }],
      [{ target: { ...scope, handoffId: accepted.id, reportId: report.id } }],
    ]);
    expect(write).not.toHaveBeenCalled();
  });

  it("只读时可用键盘独立展开接续说明和每份报告的来源，切换交接后不沿用旧展开状态", async () => {
    const other = { ...pending, id: "handoff-c", summary: "另一次交接" };
    const handoffs = [accepted, other];
    const reports = [report, { ...report, id: "report-c", summary: "第二份报告" }];
    const history = { readOnly: true, total: 2, handoffs };
    query.mockResolvedValueOnce(page(accepted, { ...history, reports, reportTotal: reports.length }))
      .mockResolvedValueOnce(page(other, history));
    const dialog = await openDetail();
    const guide = await dialog.findByRole("button", { name: "外部 Agent 如何接续" });
    const sources = dialog.getAllByRole("button", { name: "报告编号与来源" });
    const controls = [guide, ...sources];
    const panes = controls.map(toggle => document.getElementById(toggle.getAttribute("aria-controls")!));
    expect(new Set(panes).size).toBe(3);
    const user = userEvent.setup();
    const close = dialog.getByRole("button", { name: "关闭" });
    close.focus();
    await user.tab();
    expect(document.activeElement).toBe(dialog.getByRole("button", { name: "刷新交接" }));
    for (const [index, toggle] of controls.entries()) {
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(panes[index]?.hidden).toBe(true);
      expect(toggle.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
      for (let step = 0; step < 6 && document.activeElement !== toggle; step++) await user.tab();
      expect(document.activeElement).toBe(toggle);
      await user.keyboard(index === 1 ? " " : "{Enter}");
      expect(document.activeElement).toBe(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      expect(panes[index]?.hidden).toBe(false);
      expect(panes[index]?.textContent).toContain(index ? reports[index - 1].id : "taskdock_get_handoff");
    }
    await user.tab();
    const back = dialog.getByRole("button", { name: "返回详情" });
    expect(document.activeElement).toBe(back);
    await user.tab();
    expect(document.activeElement).toBe(close);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(back);
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(sources[1]);
    await userEvent.click(sources[0]);
    expect(panes.map(pane => pane?.hidden)).toEqual([false, true, false]);
    await click("查看交接：" + other.id);
    await dialog.findByText(other.summary);
    expect(dialog.getByRole("button", { name: "外部 Agent 如何接续" }).getAttribute("aria-expanded")).toBe("false");
    expect(dialog.queryAllByRole("button", { name: "报告编号与来源" })).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
  });

  it("从任务详情按注册行区分同名 Agent，明确代领后追加受阻、失败和自述完成报告，再单独结束交接", async () => {
    const failed = { ...report, id: "report-c", result: "failed" as const, summary: "样本编码有误" };
    const done = { ...report, id: "report-d", result: "completed" as const, summary: "样本校验完成" };
    const history = [done, failed, report];
    query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page(pending)).mockResolvedValueOnce(page(accepted));
    for (const count of [1, 2, 3]) {
      query.mockResolvedValueOnce(page(accepted, { reports: history.slice(-count), reportTotal: count }));
    }
    query.mockResolvedValue(page({ ...accepted, status: "completed", revision: 5 }, { reports: history, reportTotal: 3 }));
    write.mockResolvedValueOnce(receipt).mockResolvedValueOnce(receipt);
    for (const record of [report, failed, done]) write.mockResolvedValueOnce({ ...receipt, reportId: record.id });

    const dialog = await openDetail();
    expect(query.mock.calls).toEqual([[scope]]);
    expect((await button("创建交接")).hasAttribute("disabled")).toBe(true);
    await draft();
    fill("执行计划", "  \n ");
    expect((await button("创建交接")).hasAttribute("disabled")).toBe(true);
    fill("执行计划", "准备数据\n\n 验证文件名 ");
    expect(write).not.toHaveBeenCalled();
    await click("创建交接");
    await button("代为领取");
    expect(dialog.getByText(/验证文件名/)).toBeTruthy();
    await confirm("代为领取");
    await dialog.findByText(/本机代领 · 目标 Agent/);
    const version = { handoffId: pending.id, baseRevision: accepted.revision };
    for (const [record, label] of [[report, "受阻"], [failed, "失败"], [done, "自述完成"]] as const) {
      await click("记录进展");
      await select("进展状态", label);
      fill("进展摘要", record.summary);
      fill("已完成事项", record.completed_items.join("\n"));
      fill("待办事项", record.pending_items.join("\n"));
      fill("材料", record.files_changed.join("\n"));
      fill("风险", record.risks.join("\n"));
      await click("提交报告");
      await dialog.findByText(record.summary);
      expect(dialog.getAllByText(new RegExp(label)).length).toBeGreaterThan(0);
      expect(write.mock.calls.at(-1)?.[0].action).toEqual({ ...version, kind: "report", result: record.result,
        summary: record.summary, completedItems: record.completed_items, pendingItems: record.pending_items,
        filesChanged: record.files_changed, risks: record.risks });
    }
    expect(write).toHaveBeenCalledTimes(5);
    await confirm("完成交接");
    await button("重新交接");
    expect(dialog.getByText(report.summary)).toBeTruthy();
    expect(dialog.getByText("任务状态 · 待办")).toBeTruthy();
    expect(dialog.queryByRole("button", { name: "记录进展" })).toBeNull();
    const requests = write.mock.calls.map(([request]) => request);
    expect(requests[0].action).toEqual({ kind: "assign", agentRowId: "row-b", summary: pending.summary, nextSteps: pending.next_steps });
    expect(requests[1].action).toEqual({ kind: "accept", handoffId: pending.id, baseRevision: pending.revision });
    expect(requests[5].action).toEqual({ kind: "complete", ...version });
    expect(new Set(requests.map(request => request.operationId)).size).toBe(6);
    for (const request of requests) {
      expect(request).toMatchObject({ ...scope, expectedTaskRevision: FIXTURE_TIME, operationId: expect.stringMatching(/\S/) });
    }
    expect(detail.onChanged).not.toHaveBeenCalled();
    expect(detail.onSelect).not.toHaveBeenCalled();
  });

  it("规划中按编号定位同名任务，取消旧交接后明确选择另一名 Agent，切项目丢弃迟到回执", async () => {
    const card = { workspaceProjectId: scope.workspaceProjectId, featureId: "feature-b", planId: "plan-b",
      featureRevision: 7, readOnly: false };
    links.mockResolvedValueOnce(["task-1", scope.taskId].map(id => ({ id: "link-" + id, task_id: id,
      task_title: title, task_status: "pending", task_priority: 2, task_due_at: null, relation: "tests" }))).mockResolvedValue([]);
    query.mockResolvedValueOnce(page(pending)).mockResolvedValueOnce(page({ ...pending, status: "cancelled", revision: 4 }));
    let finish!: (value: unknown) => void;
    write.mockResolvedValueOnce(receipt).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const view = render(<FeatureTaskLinks {...card} />);
    await userEvent.click(await screen.findByRole("button", { name: entry + " · #task-8", description: /关联功能 · feature-b/ }));
    expect(query.mock.calls).toEqual([[scope]]);
    await confirm("取消交接");
    expect(write.mock.calls[0][0].action).toEqual({ kind: "cancel", handoffId: pending.id, baseRevision: 3 });
    expect((await button("重新交接")).hasAttribute("disabled")).toBe(true);
    await draft("external-a");
    await click("重新交接");
    expect(write.mock.calls[1][0]).toMatchObject({ ...scope, action: { kind: "assign", agentRowId: "row-a" } });
    view.rerender(<FeatureTaskLinks {...card} workspaceProjectId="root-b" />);
    await act(async () => { finish({ ...receipt, handoffId: "new-handoff" }); });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(query).toHaveBeenCalledTimes(2);
    expect(links).toHaveBeenLastCalledWith({ workspaceProjectId: "root-b", featureId: card.featureId });
  });

  it("Agent 接续页可按编号选首批以外的同名任务，按需读取不重复计数，外部报告不产生本机轮次或验收", async () => {
    const tasks = Array.from({ length: 8 }, (_, i) => ({
      taskId: "task-" + (i + 1), title, status: "pending", linkOrigin: "manual",
    }));
    summary.mockResolvedValue({ summary: { projectId: panel.projectId, kind: panel.kind, archived: true, tasks } });
    readLocal.mockImplementation(({ taskId }) => ({ handoff: { taskId, packs: [], agentCandidates: [], acceptanceRecords: [] } }));
    query.mockResolvedValue(page({ ...accepted, claimActor: "agent" }, { reports: [{ ...report, result: "completed",
      agent_id: "external-b", authorKind: "agent", summary: "已导出样本", source: "mcp", evidence: ["sample.csv"] }], reportTotal: 1 }));
    render(<AgentsPanel {...panel} />);
    await screen.findByText(/已查询 6 \/ 8 个关联任务/);
    expect(readLocal).toHaveBeenCalledTimes(6);
    const search = screen.getByRole("searchbox", { name: "搜索协作任务" });
    fireEvent.change(search, { target: { value: scope.taskId } });
    expect(screen.queryByRole("button", { name: title + " · task-1" })).toBeNull();
    await click(title + " · " + scope.taskId);
    expect(readLocal).toHaveBeenLastCalledWith({ projectId: panel.projectId, taskId: scope.taskId });
    await screen.findByText(/已查询 7 \/ 8 个关联任务/);
    await click("再加载 1 个");
    await screen.findByText(/已查询 8 \/ 8 个关联任务/);
    expect(readLocal).toHaveBeenCalledTimes(8);
    expect(readLocal).toHaveBeenLastCalledWith({ projectId: panel.projectId, taskId: "task-7" });
    expect(query).not.toHaveBeenCalled();
    await click(entry);
    const history = within(await screen.findByRole("region", { name: "交接历史" }));
    expect(query.mock.calls).toEqual([[scope]]);
    expect(history.getByText(/Agent 已接手 · 目标 Agent/)).toBeTruthy();
    expect(history.getByRole("article").textContent).toContain("Agent 提交");
    expect(history.getByText("sample.csv")).toBeTruthy();
    // 摘要已归档时，即使外层仍可写也只能查看。
    expect(history.queryByRole("button", { name: /记录进展|完成交接|取消交接/ })).toBeNull();
    expect(history.getByText("自述完成")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull());
    expect(screen.getByText("无 Agent 轮次")).toBeTruthy();
    expect(screen.getByText("待人工验收（0 条记录）")).toBeTruthy();
    expect(write).not.toHaveBeenCalled();
  });

  it("归档计划保持历史可读，翻页保留报告所属交接，切换交接清除旧报告", async () => {
    const old = { ...accepted, status: "completed" as const, id: "handoff-old", summary: "上期交接" };
    const first = page(accepted, { total: 12, handoffs: [accepted, ...Array.from({ length: 9 }, (_, i) => ({ ...old, id: "h-" + i }))],
      reports: Array.from({ length: 10 }, (_, i) => ({ ...report, id: "r-" + i })), reportTotal: 11 });
    const last = page(old, { offset: 10, total: 12, handoffs: [old, { ...old, id: "handoff-other", summary: "另一次交接" }] });
    query.mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ ...first, reports: [{ ...report, summary: "首份报告" }], reportOffset: 10 })
      .mockResolvedValueOnce(last).mockResolvedValueOnce({ ...last, selectedHandoffId: "handoff-other" });
    render(<LifecycleObjectDetail {...detail} plans={[{ id: "plan-a", title: "研发计划", active: false, archived: true }]} />);
    await click(entry);
    const dialog = within(await screen.findByRole("dialog", { name: dialogName }));
    await dialog.findByText(/当前为只读/);
    expect(dialog.queryByRole("button", { name: /记录进展|完成交接|取消交接/ })).toBeNull();
    await click("下一页报告");
    await dialog.findByText("首份报告");
    await click("下一页交接");
    await dialog.findByText(old.summary);
    expect(dialog.queryByText("首份报告")).toBeNull();
    await click("查看交接：handoff-other");
    await dialog.findByText("另一次交接");
    expect(dialog.queryByRole("button", { name: "重新交接" })).toBeNull();
    expect(query.mock.calls).toEqual([[scope], [{ ...scope, offset: 0, handoffId: accepted.id, reportOffset: 10 }],
      [{ ...scope, offset: 10 }], [{ ...scope, offset: 10, handoffId: "handoff-other" }]]);
    expect(write).not.toHaveBeenCalled();
  });

  it("提交中防连点，响应丢失后锁定原请求，按相同操作编号重试并显示重放结果", async () => {
    query.mockResolvedValueOnce(page()).mockResolvedValueOnce(page(pending));
    let fail!: (error: Error) => void;
    write.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }))
      .mockResolvedValueOnce({ ...receipt, replayed: true });
    const dialog = await openDetail();
    await draft();
    const submit = await button("创建交接");
    fireEvent.click(submit);
    fireEvent.click(submit);
    expect(write).toHaveBeenCalledOnce();
    const first = structuredClone(write.mock.calls[0][0]);
    expect(first.operationId).toBeTruthy();
    await act(async () => { fail(new AppError("响应丢失", { code: "TIMEOUT" })); });
    const retry = await button("重试原请求");
    expect(dialog.getByRole("textbox", { name: "任务摘要" }).hasAttribute("disabled")).toBe(true);
    expect(query).toHaveBeenCalledOnce();
    await userEvent.click(retry);
    await dialog.findByText(/已核对原回执/);
    await button("代为领取");
    expect(write.mock.calls).toEqual([[first], [first]]);
    expect(query).toHaveBeenCalledTimes(2);
  });

  it("报告响应丢失后卸载重开仍保留原请求，重试冲突不能当成未提交", async () => {
    query.mockResolvedValue(page(accepted));
    write.mockRejectedValueOnce(new AppError("响应丢失", { code: "TIMEOUT" }))
      .mockRejectedValueOnce(new AppError("原回执暂不可用", { code: "CONFLICT" }))
      .mockResolvedValueOnce({ ...receipt, reportId: "report-recovered", replayed: true });
    await openDetail();
    await click("记录进展");
    fill("进展摘要", "进展已提交但响应丢失");
    await click("提交报告");
    await button("重试原请求");
    const original = structuredClone(write.mock.calls[0][0]);
    expect(JSON.parse(localStorage.getItem(executionPendingKey(scope))!)).toEqual(original);
    cleanup();
    const view = render(<TaskExecutionButton {...scope} title={title} />);
    await click(entry);
    await button("重试原请求");
    expect(write).toHaveBeenCalledTimes(1);
    expect((await button("记录进展")).hasAttribute("disabled")).toBe(true);
    await click("重试原请求");
    await screen.findByText(/原回执暂不可用/);
    expect(JSON.parse(localStorage.getItem(executionPendingKey(scope))!)).toEqual(original);
    view.unmount();
    render(<TaskExecutionButton {...scope} title={title} />);
    await click(entry);
    await click("重试原请求");
    await screen.findByText(/已核对原回执/);
    expect(write.mock.calls).toEqual([[original], [original], [original]]);
    expect(localStorage.getItem(executionPendingKey(scope))).toBeNull();
  });

  it("不能持久化原请求时不调用写入，其他项目不读取原请求", async () => {
    query.mockResolvedValue(page());
    const dialog = await openDetail();
    await draft();
    const storage = vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => { throw new Error("存储不可用"); });
    await click("创建交接");
    expect((await dialog.findByRole("alert")).textContent).toContain("未提交");
    expect(write).not.toHaveBeenCalled();
    storage.mockRestore();
    localStorage.setItem(executionPendingKey(scope), JSON.stringify({ ...scope, operationId: "original-a",
      expectedTaskRevision: FIXTURE_TIME, action: { kind: "assign", agentRowId: "row-a", summary: "仅 A", nextSteps: ["检查"] } }));
    cleanup();
    const other = { ...scope, workspaceProjectId: "root-b" };
    query.mockResolvedValue({ ...page(), ...other });
    render(<TaskExecutionButton {...other} title={title} />);
    await click(entry);
    await button("创建交接");
    expect(screen.queryByText(/仅 A/)).toBeNull();
    expect(screen.queryByRole("button", { name: "重试原请求" })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("归档后只读核对原报告，NotObserved 和错配回执都不清除原请求", async () => {
    query.mockResolvedValue(page(accepted));
    write.mockRejectedValueOnce(new AppError("响应丢失", { code: "TIMEOUT" }));
    await openDetail();
    await click("记录进展");
    fill("进展摘要", "历史报告已发送");
    await click("提交报告");
    await button("核对原回执");
    const original = structuredClone(write.mock.calls[0][0]);
    cleanup();
    query.mockResolvedValue(page(accepted, { readOnly: true, taskRevision: "new-revision" }));
    const committed = { state: "committed", historicalReceipt: { ...scope, operationId: original.operationId,
      handoffId: accepted.id, reportId: "old-report" } };
    historical.mockResolvedValueOnce({ state: "notObserved" })
      .mockResolvedValueOnce({ ...committed, historicalReceipt: { ...committed.historicalReceipt, taskId: "other-task" } })
      .mockResolvedValueOnce(committed);
    render(<TaskExecutionButton {...scope} title={title} readOnly />);
    await click(entry);
    expect((await button("重试原请求")).hasAttribute("disabled")).toBe(true);
    expect(historical).not.toHaveBeenCalled();
    expect(screen.getByText(/不代表未提交/)).toBeTruthy();
    expect(screen.getByText("待核对").getAttribute("data-tone")).toBe("warning");
    const details = await button("原请求详情");
    expect(details.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(details.getAttribute("aria-controls")!)?.hidden).toBe(true);
    await userEvent.click(details);
    expect(document.getElementById(details.getAttribute("aria-controls")!)?.textContent).toContain(original.operationId);
    await userEvent.click(details);
    await click("核对原回执");
    await screen.findByText("尚未观察到原回执");
    expect(JSON.parse(localStorage.getItem(executionPendingKey(scope))!)).toEqual(original);
    await click("核对原回执");
    await screen.findByText(/历史交接回执与原请求不一致/);
    expect(JSON.parse(localStorage.getItem(executionPendingKey(scope))!)).toEqual(original);
    await click("核对原回执");
    await screen.findByText(/仅证明原请求已提交，不代表记录当前仍可用/);
    expect(screen.getByText("已核对历史回执").getAttribute("data-tone")).toBe("info");
    const historyDetails = await button("历史回执详情");
    expect(historyDetails.getAttribute("aria-expanded")).toBe("false");
    expect(document.getElementById(historyDetails.getAttribute("aria-controls")!)?.hidden).toBe(true);
    await userEvent.click(historyDetails);
    expect(document.getElementById(historyDetails.getAttribute("aria-controls")!)?.textContent).toContain("old-report");
    expect(localStorage.getItem(executionPendingKey(scope))).toBeNull();
    expect(historical.mock.calls).toEqual([[original], [original], [original]]);
    expect(write.mock.calls).toEqual([[original]]);
  });

  it("当前任务读取失败仍可独立核对原回执，不泄露未核对摘要或重新发送", async () => {
    const original: TaskExecutionWrite = { ...scope, operationId: "unavailable-task-receipt", expectedTaskRevision: FIXTURE_TIME,
      action: { kind: "report", handoffId: accepted.id, baseRevision: accepted.revision, result: "partial",
        summary: "原任务私有摘要", pendingItems: [], completedItems: [], filesChanged: [], risks: [] } };
    localStorage.setItem(executionPendingKey(scope), JSON.stringify(original));
    query.mockRejectedValue(new AppError("任务已离开项目", { code: "NOT_FOUND" }));
    historical.mockResolvedValue({ state: "committed", historicalReceipt: { ...scope, operationId: original.operationId,
      handoffId: accepted.id, reportId: "historical-report" } });
    render(<TaskExecutionButton {...scope} title={title} />);
    await click(entry);
    await button("核对原回执");
    expect(screen.queryByText(/原任务私有摘要/)).toBeNull();
    expect((await button("重试原请求")).hasAttribute("disabled")).toBe(true);
    await click("核对原回执");
    await screen.findByText(/已核对历史回执/);
    expect(localStorage.getItem(executionPendingKey(scope))).toBeNull();
    expect(historical.mock.calls).toEqual([[original]]);
    expect(write).not.toHaveBeenCalled();
  });

  it("代领冲突不重放，刷新核实外部 Agent 已领取后沿用最新交接与任务版本", async () => {
    query.mockResolvedValueOnce(page(pending))
      .mockResolvedValueOnce(page({ ...accepted, claimActor: "agent" }, { taskRevision: "rev-new" }))
      .mockResolvedValueOnce(page({ ...accepted, status: "cancelled", revision: 5 }));
    write.mockRejectedValueOnce(new AppError("该任务已被领取", { code: "CONFLICT" }));
    const dialog = await openDetail();
    await confirm("代为领取");
    await dialog.findByRole("alert");
    expect(dialog.queryByRole("button", { name: "重试原请求" })).toBeNull();
    await click("刷新交接");
    await dialog.findByText(/Agent 已接手 · 目标 Agent/);
    expect(dialog.queryByRole("button", { name: "代为领取" })).toBeNull();
    expect(write).toHaveBeenCalledOnce();
    await confirm("取消交接");
    expect(write.mock.calls[1][0]).toMatchObject({ ...scope, expectedTaskRevision: "rev-new",
      action: { kind: "cancel", handoffId: pending.id, baseRevision: accepted.revision } });
    expect(write.mock.calls[1][0].operationId).not.toEqual(write.mock.calls[0][0].operationId);
  });

  it("拒绝展示错配报告，刷新后目标已撤权只能取消，不能冒领或提交进展", async () => {
    query.mockResolvedValueOnce(page(accepted, { reportTotal: 1, reports: [{ ...report, handoff_id: "other" }] }))
      .mockResolvedValueOnce(page({ ...accepted, targetAvailable: false }, { agents: [targets[0]] }));
    const dialog = await openDetail();
    expect((await dialog.findByRole("alert")).textContent).toContain("不一致");
    expect(dialog.queryByText(report.summary)).toBeNull();
    await click("重试");
    await dialog.findByText(/目标 Agent 已不可用/);
    expect(dialog.getByRole("button", { name: "取消交接" })).toBeTruthy();
    expect(dialog.queryByRole("button", { name: /完成交接|代为领取|记录进展|重新交接/ })).toBeNull();
    expect(write).not.toHaveBeenCalled();
  });

  it("读取失败可重试，空候选给出授权指引且不提供创建入口", async () => {
    query.mockRejectedValueOnce(new Error("读取中断")).mockResolvedValueOnce(page(undefined, { agents: [] }));
    const dialog = await openDetail();
    await dialog.findByRole("alert");
    await click("重试");
    await dialog.findByText(/暂无可接手的 Agent.*授权/);
    expect(dialog.queryByRole("button", { name: "创建交接" })).toBeNull();
    expect(query.mock.calls).toEqual([[scope], [scope]]);
    expect(write).not.toHaveBeenCalled();
  });
});
