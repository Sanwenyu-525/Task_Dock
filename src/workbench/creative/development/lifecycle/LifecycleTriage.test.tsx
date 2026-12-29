// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, IssueDetail } from "../../../../lib/collab";
import type { LifecycleDetail } from "../../../../lib/developmentLifecycle";
import { AppError } from "../../../../lib/errors";
import { formatLocalizedDateTime } from "../../../../i18n/format";
import { FIXTURE_TIME, lifecycleItem } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ writeLifecycleIssue: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  writeLifecycleIssue: api.writeLifecycleIssue, queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";

function issue(overrides: Partial<Issue> = {}): Issue {
  return { id: "issue-a", projectId: "plan-a", kind: "feature", title: "文件预览优化", description: "保留录入原文",
    impact: "", priority: "P1", status: "open", acceptance: "原始验收要求", reproSteps: [], expectedResult: null,
    actualResult: null, environment: null, relatedFiles: [], resolution: "", assignee: "", dedupeKey: "",
    sourceAgent: "", sourceSession: "", source: "human", revision: 3, createdBy: "human", updatedBy: "human",
    createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME, ...overrides };
}

function issueDetail(value = issue()): IssueDetail {
  return { issue: value, evidence: [], links: [], plans: [], evidenceCount: 0 };
}

function detail(overrides: Partial<LifecycleDetail> = {}): LifecycleDetail {
  return { item: { ...lifecycleItem(), actions: [{ id: "triage", enabled: true }] }, description: "保留录入原文",
    relations: [], relationsTruncated: false, triageHistory: { state: "ready", entries: [], truncated: false }, ...overrides };
}

function renderDetail(data = detail(), readOnly = false) {
  const props = { detail: data, readOnly, onSelect: vi.fn(), onClose: vi.fn(), onChanged: vi.fn() };
  return { ...render(<LifecycleObjectDetail {...props} />), props };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

async function openTriage() {
  await userEvent.click(await screen.findByRole("button", { name: "采纳并标记已分诊" }));
  return screen.getByRole("dialog", { name: "采纳并标记已分诊" });
}

async function fillTriage(dialog: HTMLElement) {
  const user = userEvent.setup();
  await user.click(within(dialog).getByRole("combobox", { name: "优先级" }));
  await user.click(await screen.findByRole("option", { name: "P0" }));
  fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "所有预览文件与快捷切换" } });
  fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "高频使用且阻断主流程，优先消除误操作风险" } });
}

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  api.collabIssueGet.mockResolvedValue(issueDetail());
  api.writeLifecycleIssue.mockResolvedValue(issue({ status: "triaged", revision: 4 }));
});
afterEach(cleanup);

describe("统一详情的人工采纳与分诊", () => {
  it("打开动作不会写入，展示所属事实并填写完整判断后才允许明确采纳", async () => {
    const data = detail();
    const { props } = renderDetail(data);
    const dialog = await openTriage();
    const confirm = within(dialog).getByRole("button", { name: "确认采纳" });
    expect(confirm).toHaveProperty("disabled", true);
    const form = within(dialog).getByRole("form", { name: "人工采纳分诊" });
    expect(within(form).getByText("所属项目")).toBeTruthy();
    expect(within(form).getByText("所属计划")).toBeTruthy();
    expect(within(dialog).getByText(/价值.*紧急.*风险/)).toBeTruthy();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "所有文件预览" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "高频使用" } });
    expect(confirm).toHaveProperty("disabled", false);
    await fillTriage(dialog);
    expect(confirm).toHaveProperty("disabled", false);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "  " } });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "所有预览文件与快捷切换" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "  " } });
    expect(confirm).toHaveProperty("disabled", true);
    fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "高频使用且阻断主流程，优先消除误操作风险" } });
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await userEvent.click(confirm);
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenCalledWith(data.item.ref, 3, {
      kind: "recordTriage", priority: "P0", impact: "所有预览文件与快捷切换", reason: "高频使用且阻断主流程，优先消除误操作风险",
    }));
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
    expect(props.onChanged).toHaveBeenCalledTimes(1);
  });

  it("三项分诊决定并列，沿用原影响后仍需手动提供依据", async () => {
    const data = detail({ triageContext: { impact: "财务审核人员", acceptance: "导出保持顺序" } });
    data.item.actions = ["reject", "start", "duplicate", "triage"].map(id => ({ id, enabled: true }));
    renderDetail(data);
    const decisions = screen.getByRole("group", { name: "分诊决定" });
    expect(within(decisions).getAllByRole("button").map(button => button.textContent))
      .toEqual(["采纳并标记已分诊", "登记分诊拒绝", "标记重复关系"]);
    expect(screen.getByRole("button", { name: "开始处理" })).toBeTruthy();
    const dialog = await openTriage();
    const impact = within(dialog).getByRole("textbox", { name: "影响范围" });
    expect(impact).toHaveProperty("required", true);
    expect(within(dialog).getByRole("textbox", { name: "采纳依据" })).toHaveProperty("required", true);
    await userEvent.click(within(dialog).getByRole("button", { name: "沿用原影响" }));
    expect(impact).toHaveProperty("value", "财务审核人员");
    expect(document.activeElement).toBe(impact);
    expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", true);
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
  });

  it("未知优先级不会擅自填默认值，用户选择有效优先级后才可采纳", async () => {
    const data = detail();
    data.item.priority = null;
    renderDetail(data);
    const dialog = await openTriage();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "影响范围" }), { target: { value: "全部预览文件" } });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "采纳依据" }), { target: { value: "避免高频误操作" } });
    expect(within(dialog).getByRole("combobox", { name: "优先级" }).textContent).toContain("请选择优先级");
    expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", true);
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await fillTriage(dialog);
    expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", false);
  });

  it("采纳在途连点只发送一次写入", async () => {
    const pending = deferred<Issue>();
    api.writeLifecycleIssue.mockReturnValue(pending.promise);
    renderDetail();
    const dialog = await openTriage();
    await fillTriage(dialog);
    const confirm = within(dialog).getByRole("button", { name: "确认采纳" });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(issue()); await pending.promise; });
  });

  it.each(["triaged", "in_progress", "resolved", "closed", "archived"])("旧状态 %s 即使残留 enabled 动作也不能误采纳", (status) => {
    const data = detail();
    data.item.nativeStatus.value = status;
    renderDetail(data);
    expect(screen.queryByRole("button", { name: "采纳并标记已分诊" })).toBeNull();
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
  });

  it.each(["project", "item", "disabled", "duplicate"])("%s 保护阻止采纳入口", (protection) => {
    const data = detail();
    if (protection === "item") data.item.archived = true;
    if (protection === "disabled") data.item.actions[0].enabled = false;
    if (protection === "duplicate") data.item.actions = [{ id: "triage", enabled: false, reasonCode: "DUPLICATE" }];
    renderDetail(data, protection === "project");
    expect(screen.queryByRole("button", { name: "采纳并标记已分诊" })).toBeNull();
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
  });

  it("版本冲突重读最新正文、原影响和验收要求，完整保留人工判断后仍需再次明确确认", async () => {
    const data = detail({ description: "重读前的权威需求正文",
      triageContext: { impact: "重读前的原影响范围", acceptance: "重读前的验收要求" } });
    const pending = deferred<LifecycleDetail>();
    const latest = { ...data, description: "重读后的最新需求正文",
      triageContext: { impact: "重读后的原影响范围", acceptance: "重读后的验收要求" },
      item: { ...data.item, nativeRevision: 4, priority: { namespace: "issue", raw: "P2", label: "P2" } } };
    api.writeLifecycleIssue.mockRejectedValueOnce(new AppError("工作项已更新", { code: "CONFLICT" }));
    api.queryLifecycleObject.mockReturnValue(pending.promise);
    const { props } = renderDetail(data);
    const dialog = await openTriage();
    const toggle = within(dialog).getByRole("button", { name: "当前工作项内容", expanded: false });
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const content = within(dialog).getByRole("region", { name: "当前正文、原影响与验收要求" });
    for (const value of ["重读前的权威需求正文", "重读前的原影响范围", "重读前的验收要求"]) {
      expect(within(content).getByText(value)).toBeTruthy();
    }
    await fillTriage(dialog);
    await userEvent.click(within(dialog).getByRole("button", { name: "确认采纳" }));
    expect(await within(dialog).findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("工作项已更新"));
    expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", true);
    await userEvent.click(within(dialog).getByRole("button", { name: "读取最新版本并保留输入" }));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(data.item.ref));
    expect(within(dialog).getByRole("button", { name: "处理中…" })).toHaveProperty("disabled", true);
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve(latest); await pending.promise; });
    const refreshedContent = within(dialog).getByRole("region", { name: "当前正文、原影响与验收要求" });
    for (const value of ["重读后的最新需求正文", "重读后的原影响范围", "重读后的验收要求"]) {
      expect(await within(refreshedContent).findByText(value)).toBeTruthy();
    }
    for (const value of ["重读前的权威需求正文", "重读前的原影响范围", "重读前的验收要求"]) {
      expect(within(refreshedContent).queryByText(value)).toBeNull();
    }
    expect(within(dialog).getByText("P2")).toBeTruthy();
    expect(within(dialog).getByRole("combobox", { name: "优先级" }).textContent).toContain("P0");
    expect(within(dialog).getByRole("textbox", { name: "影响范围" })).toHaveProperty("value", "所有预览文件与快捷切换");
    expect(within(dialog).getByRole("textbox", { name: "采纳依据" })).toHaveProperty("value", "高频使用且阻断主流程，优先消除误操作风险");
    expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", false);
    expect(props.onChanged).not.toHaveBeenCalled();
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
    await userEvent.click(within(dialog).getByRole("button", { name: "确认采纳" }));
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenLastCalledWith(data.item.ref, 4, {
      kind: "recordTriage", priority: "P0", impact: "所有预览文件与快捷切换", reason: "高频使用且阻断主流程，优先消除误操作风险",
    }));
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(2);
  });

  it("冲突后最新对象已处置时保留判断但不再允许重试采纳", async () => {
    const data = detail();
    api.writeLifecycleIssue.mockRejectedValueOnce(new AppError("工作项已更新", { code: "CONFLICT" }));
    api.queryLifecycleObject.mockResolvedValue({ ...data, item: { ...data.item, nativeRevision: 4, actions: [] } });
    renderDetail(data);
    const dialog = await openTriage();
    await fillTriage(dialog);
    await userEvent.click(within(dialog).getByRole("button", { name: "确认采纳" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "读取最新版本并保留输入" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "确认采纳" })).toHaveProperty("disabled", true));
    expect(within(dialog).getByRole("textbox", { name: "采纳依据" })).toHaveProperty("value", "高频使用且阻断主流程，优先消除误操作风险");
    expect(api.writeLifecycleIssue).toHaveBeenCalledTimes(1);
  });
});

describe("结构化分诊历史和当前详情", () => {
  it("真实空记录和来源不可用使用不同反馈", () => {
    const { props, rerender } = renderDetail();
    expect(screen.getByRole("region", { name: "分诊记录" })).toBeTruthy();
    expect(screen.getByText("暂无分诊记录。")).toBeTruthy();
    rerender(<LifecycleObjectDetail {...props} detail={detail({ triageHistory: { state: "unavailable", entries: [], truncated: false } })} />);
    expect(screen.getByText("分诊记录暂时无法读取，请刷新详情后重试。")).toBeTruthy();
    expect(screen.queryByText("暂无分诊记录。")).toBeNull();
  });

  it("记录显示人工决定、操作者、时间、优先级、影响和可读依据", () => {
    renderDetail(detail({ triageHistory: { state: "ready", truncated: false, entries: [{
      id: "decision-a", action: "triage", actor: "维护者甲", createdAt: FIXTURE_TIME, priority: "P0",
      impact: "所有预览文件", reason: "优先消除误操作风险",
    }] } }));
    const history = screen.getByRole("region", { name: "分诊记录" });
    for (const value of ["采纳并分诊", "维护者甲", "P0", "所有预览文件", "优先消除误操作风险"]) {
      expect(within(history).getByText(value, { exact: false })).toBeTruthy();
    }
    expect(history.textContent).toContain(formatLocalizedDateTime(FIXTURE_TIME));
  });

  it("同一详情 revision 更新后补充内容重新读取，显示刚写入的版本", async () => {
    const data = detail();
    api.collabIssueGet.mockResolvedValueOnce(issueDetail()).mockResolvedValue(issueDetail(issue({ revision: 4, acceptance: "采纳后更新的验收要求" })));
    const { props, rerender } = renderDetail(data);
    expect(await screen.findByText("原始验收要求")).toBeTruthy();
    rerender(<LifecycleObjectDetail {...props} detail={{ ...data, item: { ...data.item, nativeRevision: 4 } }} />);
    expect(await screen.findByText("采纳后更新的验收要求")).toBeTruthy();
    expect(api.collabIssueGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("原始验收要求")).toBeNull();
  });

  it("切换对象后前一对象的补充详情晚到也不能覆盖当前对象", async () => {
    const pending = deferred<IssueDetail>();
    api.collabIssueGet.mockReturnValueOnce(pending.promise).mockResolvedValue(issueDetail(issue({ id: "issue-b", acceptance: "当前对象验收要求" })));
    const data = detail();
    const { props, rerender } = renderDetail(data);
    await waitFor(() => expect(api.collabIssueGet).toHaveBeenCalledWith("issue-a"));
    rerender(<LifecycleObjectDetail {...props} detail={{ ...data, item: { ...data.item, ref: { ...data.item.ref, id: "issue-b" }, title: "当前对象" } }} />);
    expect(await screen.findByText("当前对象验收要求")).toBeTruthy();
    await act(async () => { pending.resolve(issueDetail(issue({ acceptance: "旧对象的迟到内容" }))); await pending.promise; });
    expect(screen.queryByText("旧对象的迟到内容")).toBeNull();
    expect(screen.getByText("当前对象验收要求")).toBeTruthy();
  });
});
