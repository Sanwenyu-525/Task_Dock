// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LifecycleDetail, LifecyclePlan, LifecycleRequest, WorkItem } from "../../../../lib/developmentLifecycle";
import { AppError } from "../../../../lib/errors";
import { lifecyclePage } from "./lifecycleFixtures.testHelpers";
import { planningDetail, planningFeature, planningIssue, planningLink, planningRequirement } from "./featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn(),
  createLifecycleFeature: vi.fn(), queryLifecycleFeatureCreationReceipt: vi.fn(), queryLifecycleLinks: vi.fn(), linkLifecycleObjects: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems, queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(),
  createLifecycleFeature: api.createLifecycleFeature, linkLifecycleObjects: api.linkLifecycleObjects,
  queryLifecycleFeatureCreationReceipt: api.queryLifecycleFeatureCreationReceipt, queryLifecycleLinks: api.queryLifecycleLinks,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { LifecycleWorkspace } from "./LifecycleWorkspace";
import { FeatureCreationStoreContext, createFeatureCreationStore } from "./featureCreationPending";
import type { ReactNode } from "react";

function isolatedRender(element: ReactNode) {
  const store = createFeatureCreationStore();
  return render(element, { wrapper: ({ children }) => <FeatureCreationStoreContext.Provider value={store}>
    {children}
  </FeatureCreationStoreContext.Provider> });
}

function renderDetail(detail = planningDetail(), readOnly = false) {
  const props = { detail, readOnly, plans: lifecyclePage().plans, onSelect: vi.fn(), onClose: vi.fn(), onChanged: vi.fn() };
  return { ...isolatedRender(<LifecycleObjectDetail {...props} />), props };
}

function renderWorkspace(detail = planningDetail(), features = [planningFeature()], plans: LifecyclePlan[] = [
  ...lifecyclePage().plans, { id: "plan-b", title: "下期研发计划", archived: false, active: false },
]) {
  const state = { detail, features };
  api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => ({ ...lifecyclePage(
    request.typeFilter === "feature" ? state.features.filter(row => !request.planningProjectId || row.ref.planningProjectId === request.planningProjectId) : [state.detail.item]),
  plans }));
  api.queryLifecycleObject.mockImplementation(async (ref: WorkItem["ref"]) => ref.kind === "feature"
    ? { item: state.features.find(row => row.ref.id === ref.id)!, description: "服务端保存的功能说明",
      relations: [{ ref: state.detail.item.ref, title: state.detail.item.title, relation: "reverse:implemented_by" }], relationsTruncated: false }
    : state.detail);
  const props = { workspaceProjectId: "root-a", workspaceProjectTitle: "文件工具", active: true, archived: false,
    onPlans: vi.fn(), onOpenFeature: vi.fn(), onNotice: vi.fn() };
  return { ...isolatedRender(<LifecycleWorkspace {...props} />), props, state };
}

async function openPlanning() {
  await userEvent.click(await screen.findByRole("button", { name: "展开详情：导出中文文件名" }));
  const expanded = await screen.findByRole("region", { name: "行内工作项详情" });
  await userEvent.click(await within(expanded).findByRole("button", { name: "打开完整详情" }));
  await userEvent.click(await screen.findByRole("button", { name: "规划为功能" }));
  return screen.getByRole("dialog", { name: "需求进入功能规划" });
}

async function choose(name: string, option: string | RegExp) {
  await userEvent.click(screen.getByRole("combobox", { name }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function savedSource(source: LifecycleDetail, target: WorkItem) {
  return { ...source, item: { ...source.item, nativeRevision: 4, requirementTrace: { features: [{ ref: target.ref,
    title: target.title, status: target.nativeStatus.value, bugs: [] }], truncated: false } },
  relations: [{ ref: target.ref, title: target.title, relation: "implemented_by" }] };
}

beforeEach(() => {
  localStorage.clear(); vi.resetAllMocks();
  api.collabIssueGet.mockResolvedValue(planningIssue());
  api.queryLifecycleFeatureCreationReceipt.mockResolvedValue({ state: "notObserved" });
  api.queryLifecycleLinks.mockResolvedValue({ links: [planningLink()], truncated: false });
});
afterEach(cleanup);

describe("已采纳需求的功能规划入口", () => {
  it("正常工作项入口的摘要不显示专用操作，打开统一详情后才可规划", async () => {
    const user = userEvent.setup();
    renderWorkspace();
    await user.click(await screen.findByRole("button", { name: "选择功能需求：导出中文文件名" }));
    expect(screen.queryByRole("button", { name: "规划为功能" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "打开完整详情" }));
    const detail = await screen.findByRole("dialog", { name: "导出中文文件名" });
    expect(await within(detail).findByRole("button", { name: "规划为功能" })).toBeTruthy();
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
  });

  it.each(["triaged", "in_progress"])("最新真实决定为采纳且状态为 %s 的需求可继续规划", async (status) => {
    renderDetail(planningDetail({ item: planningRequirement({ nativeStatus: { namespace: "issue", value: status, label: status } }) }));
    expect(await screen.findByRole("button", { name: "规划为功能" })).toBeTruthy();
  });

  const suppressed: [string, (value: LifecycleDetail) => void, boolean?][] = [
    ["项目只读", () => {}, true],
    ["工作项归档", value => { value.item.archived = true; }],
    ["Bug", value => { value.item.displayKind = "bug"; }],
    ["未分诊", value => { value.item.nativeStatus.value = "open"; }],
    ["已解决", value => { value.item.nativeStatus.value = "resolved"; }],
    ["已关闭", value => { value.item.nativeStatus.value = "closed"; }],
    ["已归档状态", value => { value.item.nativeStatus.value = "archived"; }],
    ["历史字段缺失", value => { delete value.triageHistory; }],
    ["历史不可读取", value => { value.triageHistory!.state = "unavailable"; }],
    ["无真实历史", value => { value.triageHistory!.entries = []; }],
    ["最新拒绝", value => { value.triageHistory!.entries.unshift({ ...value.triageHistory!.entries[0], id: "reject-a", action: "reject" }); }],
    ["最新标记重复", value => { value.triageHistory!.entries.unshift({ ...value.triageHistory!.entries[0], id: "duplicate-a", action: "duplicate" }); }],
    ["重新打开后未再次采纳", value => { value.triageHistory!.entries.unshift({ ...value.triageHistory!.entries[0], id: "reopen-a", action: "reopen" }); }],
  ];
  it.each(suppressed)("%s 不因旧采纳记录或旧状态误显示专用规划入口", async (_name, change, readOnly) => {
    const value = planningDetail(); change(value);
    renderDetail(value, readOnly);
    await screen.findByText("中文文件名可读，列顺序与界面一致");
    expect(screen.queryByRole("button", { name: "规划为功能" })).toBeNull();
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
  });
});

describe("需求进入功能规划的明确确认与结果", () => {
  it("统一详情同事务快照是预填权威，不拼接较晚补充读取的另一版本正文", async () => {
    api.collabIssueGet.mockResolvedValue(planningIssue({ title: "较晚读取的其他标题", description: "较晚读取的其他正文",
      acceptance: "另一版本验收", priority: "P2", revision: 4 }));
    const detail = planningDetail();
    renderWorkspace(detail);
    const dialog = await openPlanning();
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", detail.item.title);
    expect(within(dialog).getByRole("textbox", { name: "功能描述" })).toHaveProperty("value", detail.description);
    expect(within(dialog).getByRole("textbox", { name: "验收标准（必填）" })).toHaveProperty("value", detail.triageContext!.acceptance);
    expect(within(dialog).getByRole("combobox", { name: "功能优先级" }).textContent).toContain("P1");
  });
  it("新建预填真实内容，验收标准必填，单次原子写入后按真实 Feature 回执往返来源", async () => {
    const { state } = renderWorkspace();
    const dialog = await openPlanning();
    const title = within(dialog).getByRole("textbox", { name: "功能目标（必填）" });
    const description = within(dialog).getByRole("textbox", { name: "功能描述" });
    const acceptance = within(dialog).getByRole("textbox", { name: "验收标准（必填）" });
    expect(title).toHaveProperty("value", state.detail.item.title);
    expect(description).toHaveProperty("value", state.detail.description);
    expect(acceptance).toHaveProperty("value", state.detail.triageContext!.acceptance);
    expect(within(dialog).getByRole("combobox", { name: "功能优先级" }).textContent).toContain("P1");
    const save = within(dialog).getByRole("button", { name: "创建功能并关联需求" });
    fireEvent.change(acceptance, { target: { value: "  " } });
    await userEvent.click(save);
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole("button", { name: "重新读取并核对" })).toBeNull();
    fireEvent.change(title, { target: { value: "可靠的 CSV 导出" } });
    fireEvent.change(description, { target: { value: "生成 UTF-8 文件，保留所选列" } });
    fireEvent.change(acceptance, { target: { value: "中文名称可读且列顺序一致" } });
    expect(within(dialog).queryByRole("alert")).toBeNull();
    const created = planningFeature("feature-server-result", "plan-a", { title: "可靠的 CSV 导出" });
    api.createLifecycleFeature.mockImplementation(async () => {
      state.features = [created]; state.detail = savedSource(state.detail, created);
      return { featureId: created.ref.id, link: planningLink(created), replayed: false };
    });
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    await userEvent.click(save);
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", issueId: "issue-a", planningProjectId: "plan-a", expectedIssueRevision: 3,
      title: "可靠的 CSV 导出", description: "生成 UTF-8 文件，保留所选列", acceptanceCriteria: "中文名称可读且列顺序一致",
      priority: "P1", operationId: expect.any(String),
    })));
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
    await screen.findByText("功能规划已保存");
    await userEvent.click(screen.getByRole("button", { name: "查看功能详情" }));
    const feature = await screen.findByRole("dialog", { name: "可靠的 CSV 导出" });
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(created.ref);
    await userEvent.click(within(feature).getByRole("button", { name: "返回来源对象" }));
    const source = await screen.findByRole("dialog", { name: "导出中文文件名" });
    expect(within(source).getByRole("button", { name: /查看功能：可靠的 CSV 导出/ })).toBeTruthy();
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });

  it.each(["P3", "UNKNOWN"])("%s 不被静默映射为 P2，必须由用户明确选择受支持的功能优先级", async (priority) => {
    const detail = planningDetail({ item: planningRequirement({ priority: { namespace: "issue", raw: priority, label: priority } }) });
    renderWorkspace(detail);
    const dialog = await openPlanning();
    const save = within(dialog).getByRole("button", { name: "创建功能并关联需求" });
    expect(within(dialog).getByRole("combobox", { name: "功能优先级" }).textContent).toContain("请选择");
    await userEvent.click(save);
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    expect(within(dialog).queryByRole("button", { name: "重新读取并核对" })).toBeNull();
    await choose("功能优先级", "P2");
    expect(save).toHaveProperty("disabled", false);
    expect(within(dialog).queryByRole("alert")).toBeNull();
  });

  it("新建可明确选择另一个真实计划，正式规划入口使用回执中的原 Feature", async () => {
    const { props, state } = renderWorkspace();
    const created = planningFeature("cross-plan-feature", "plan-b");
    state.features = [created];
    api.createLifecycleFeature.mockResolvedValue({ featureId: created.ref.id, link: planningLink(created), replayed: false });
    await openPlanning();
    await choose("目标计划", /下期研发计划/);
    await userEvent.click(screen.getByRole("button", { name: "创建功能并关联需求" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledWith(expect.objectContaining({ planningProjectId: "plan-b" })));
    await screen.findByText("功能规划已保存");
    await userEvent.click(screen.getByRole("button", { name: "在项目规划中打开" }));
    expect(props.onOpenFeature).toHaveBeenCalledWith(created.ref, state.detail.item.ref);
  });

  it("写入在途连点不重复创建；丢包后同一 payload 保留原 operationId 重试", async () => {
    renderWorkspace();
    const pending = deferred<Awaited<ReturnType<typeof import("../../../../lib/developmentLifecycleTrace").createLifecycleFeature>>>();
    api.createLifecycleFeature.mockReturnValueOnce(pending.promise);
    const dialog = await openPlanning();
    const save = within(dialog).getByRole("button", { name: "创建功能并关联需求" });
    fireEvent.click(save); fireEvent.click(save);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(save).toHaveProperty("disabled", true);
    await act(async () => { pending.reject(new AppError("响应丢失", { code: "IPC_ERROR" })); });
    await within(dialog).findByText("响应丢失");
    const first = api.createLifecycleFeature.mock.calls[0][0];
    api.createLifecycleFeature.mockResolvedValue({ featureId: "feature-a", link: planningLink(), replayed: true });
    await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(2));
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(first);
    await screen.findByText("功能规划已保存");
  });

  it.each(["PERMISSION_DENIED", "NOT_FOUND"] as const)("已提交但 IPC 回执丢失后找回遇 %s 仍锁原请求；来源变化后找回同一结果", async (retryError) => {
    const { props, rerender } = renderDetail();
    const persisted = planningFeature("persisted-before-ipc-failure");
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("保存后通信中断", { code: "IPC_ERROR" }));
    await userEvent.click(await screen.findByRole("button", { name: "规划为功能" }));
    const dialog = screen.getByRole("dialog", { name: "需求进入功能规划" });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText("保存后通信中断");
    const confirmed = api.createLifecycleFeature.mock.calls[0][0];
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("disabled", true);
    expect(within(dialog).getByRole("textbox", { name: "功能描述" })).toHaveProperty("disabled", true);
    expect(within(dialog).getByRole("textbox", { name: "验收标准（必填）" })).toHaveProperty("disabled", true);
    expect(within(dialog).getByRole("combobox", { name: "规划方式" })).toHaveProperty("disabled", true);
    expect(within(dialog).queryByRole("button", { name: "重新读取并核对" })).toBeNull();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("暂时无法读取保存回执", { code: retryError }));
    await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
    await within(dialog).findByText("暂时无法读取保存回执");
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(confirmed);
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("disabled", true);
    expect(within(dialog).queryByRole("button", { name: "重新读取并核对" })).toBeNull();
    const latest = { ...props.detail, item: { ...props.detail.item, nativeRevision: 4,
      nativeStatus: { namespace: "issue", value: "open", label: "重新打开" } }, description: "其他人随后更新的正文" };
    rerender(<LifecycleObjectDetail {...props} detail={latest} />);
    api.queryLifecycleObject.mockImplementation(async ref => ref.kind === "feature"
      ? { item: persisted, description: "", relations: [], relationsTruncated: false } : latest);
    api.queryLifecycleLinks.mockResolvedValue({ links: [planningLink(persisted)], truncated: false });
    api.createLifecycleFeature.mockResolvedValue({ featureId: persisted.ref.id, link: planningLink(persisted), replayed: true });
    await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(3));
    expect(api.createLifecycleFeature.mock.calls[2][0]).toEqual(confirmed);
    await screen.findByText("功能规划已保存");
    expect(screen.getByText(persisted.ref.id)).toBeTruthy();
  });

  it("首次 IPC 异常未提交：精确重试冲突、两次未见回执与更高来源 revision 后才允许重读草稿并改用新 revision", async () => {
    const { state } = renderWorkspace();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("首次通信中断", { code: "IPC_ERROR" }))
      .mockRejectedValueOnce(new AppError("原请求未提交且版本已变化", { code: "CONFLICT" }));
    const dialog = await openPlanning();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "功能目标（必填）" }), { target: { value: "需要保留的规划目标" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText("首次通信中断");
    await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
    await within(dialog).findByText("原请求未提交且版本已变化");
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(api.createLifecycleFeature.mock.calls[0][0]);
    const original = api.createLifecycleFeature.mock.calls[0][0];
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("disabled", true);
    expect(within(dialog).queryByRole("button", { name: "重新读取并核对" })).toBeNull();
    state.detail = { ...state.detail, item: { ...state.detail.item, nativeRevision: 4 } };
    await userEvent.click(within(dialog).getByRole("button", { name: "核对本次保存回执" }));
    await waitFor(() => expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledTimes(2));
    expect(api.queryLifecycleFeatureCreationReceipt.mock.calls.map(call => call[0])).toEqual([original, original]);
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("disabled", false));
    await userEvent.click(within(dialog).getByRole("button", { name: "重新读取并核对" }));
    await within(dialog).findByText("已读取最新来源，草稿已保留");
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", "需要保留的规划目标");
    api.createLifecycleFeature.mockResolvedValue({ featureId: "feature-a", link: planningLink(), replayed: false });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(3));
    expect(api.createLifecycleFeature.mock.calls[2][0]).toEqual(expect.objectContaining({ expectedIssueRevision: 4, title: "需要保留的规划目标" }));
    expect(api.createLifecycleFeature.mock.calls[2][0].operationId).not.toBe(api.createLifecycleFeature.mock.calls[0][0].operationId);
    await screen.findByText("功能规划已保存");
  });
});

describe("R16 原始创建请求与只读历史回执", () => {
  it("仅创建恢复为只读时仍保留原详情其他可用动作", async () => {
    const detail = planningDetail();
    detail.item.actions = [{ id: "start", enabled: true }];
    isolatedRender(<LifecycleObjectDetail detail={detail} plans={lifecyclePage().plans}
      readOnly={false} featureCreationReadOnly onClose={vi.fn()} onChanged={vi.fn()} onSelect={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "规划为功能" })).toBeNull();
    expect(await screen.findByRole("button", { name: "开始处理" })).toBeTruthy();
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
  });

  it("当前项目归档后读取已提交历史 ID，不再写入，真实当前功能与关系核对后才允许导航", async () => {
    const { props, state, rerender } = renderWorkspace();
    const persisted = planningFeature("archived-before-receipt");
    state.features = [persisted];
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("写后回执丢失", { code: "TIMEOUT" }));
    api.queryLifecycleFeatureCreationReceipt.mockResolvedValue({ state: "committed",
      historicalReceipt: { featureId: persisted.ref.id, linkId: "link-a" } });
    api.queryLifecycleLinks.mockResolvedValue({ links: [planningLink(persisted)], truncated: false });
    const dialog = await openPlanning();
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText("写后回执丢失");
    const original = api.createLifecycleFeature.mock.calls[0][0];
    rerender(<LifecycleWorkspace {...props} archived />);
    expect(within(dialog).queryByRole("button", { name: "重试并找回保存结果" })).toBeNull();
    const detailReadsBefore = api.queryLifecycleObject.mock.calls.length;
    await userEvent.click(within(dialog).getByRole("button", { name: "核对本次保存回执" }));
    expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledWith(original);
    await within(dialog).findByText("功能规划已保存");
    expect(api.queryLifecycleObject.mock.calls.slice(detailReadsBefore).map(call => call[0])).toEqual([persisted.ref]);
    expect(api.queryLifecycleLinks).toHaveBeenCalledWith(persisted.ref, 200);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    await userEvent.click(within(dialog).getByRole("button", { name: "在项目规划中打开" }));
    expect(props.onOpenFeature).toHaveBeenCalledWith(persisted.ref, state.detail.item.ref);
  });

  it("真实工作项刷新卸载表单后，同根归档来源仍可重新进入原请求的只读核对", async () => {
    const { props, rerender } = renderWorkspace();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("原保存响应未知", { code: "TIMEOUT" }));
    const dialog = await openPlanning();
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText("原保存响应未知");
    const original = api.createLifecycleFeature.mock.calls[0][0];
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    rerender(<LifecycleWorkspace {...props} archived />);
    const source = await screen.findByRole("dialog", { name: "导出中文文件名" });
    await userEvent.click(await within(source).findByRole("button", { name: "核对功能创建回执" }));
    const recovery = screen.getByRole("dialog", { name: "需求进入功能规划" });
    expect(within(recovery).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", original.title);
    expect(within(recovery).queryByRole("button", { name: "重试并找回保存结果" })).toBeNull();
    await userEvent.click(within(recovery).getByRole("button", { name: "核对本次保存回执" }));
    await within(recovery).findByText(/尚未观察到提交回执/);
    expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledWith(original);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });

  it.each(["removed", "truncated", "wrongScope", "readError"] as const)(
    "历史确已提交但当前对象核对为 %s 时不伪造或导航到原关系", async (kind) => {
      const { props } = renderWorkspace();
      const target = planningFeature();
      api.createLifecycleFeature.mockRejectedValueOnce(new AppError("写后通信中断", { code: "IPC_ERROR" }));
      api.queryLifecycleFeatureCreationReceipt.mockResolvedValue({ state: "committed",
        historicalReceipt: { featureId: target.ref.id, linkId: "link-a" } });
      if (kind === "readError") api.queryLifecycleLinks.mockRejectedValue(new AppError("当前读取失败", { code: "NOT_FOUND" }));
      else api.queryLifecycleLinks.mockResolvedValue({ links: kind === "wrongScope" ? [{
        ...planningLink(), workspaceProjectId: "other-root",
      }] : [], truncated: kind === "truncated" });
      const dialog = await openPlanning();
      await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
      await within(dialog).findByText("写后通信中断");
      await userEvent.click(within(dialog).getByRole("button", { name: "核对本次保存回执" }));
      await within(dialog).findByText("历史回执已确认：曾成功提交功能");
      await waitFor(() => expect(within(dialog).queryByText("正在核对当前功能与追溯关系…")).toBeNull());
      expect(within(dialog).getByText(target.ref.id)).toBeTruthy();
      expect(within(dialog).getByText("link-a")).toBeTruthy();
      expect(within(dialog).queryByRole("button", { name: "查看功能详情" })).toBeNull();
      expect(props.onOpenFeature).not.toHaveBeenCalled();
      expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    },
  );

  it("首次未见回执与来源 revision 读取之间发生提交时，第二次观察恢复真实历史而不解锁新写", async () => {
    const { state } = renderWorkspace();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("原响应未知", { code: "TIMEOUT" }))
      .mockRejectedValueOnce(new AppError("原版本冲突", { code: "CONFLICT" }));
    api.queryLifecycleFeatureCreationReceipt.mockResolvedValueOnce({ state: "notObserved" })
      .mockResolvedValueOnce({ state: "committed", historicalReceipt: { featureId: "feature-a", linkId: "link-a" } });
    const dialog = await openPlanning();
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText("原响应未知");
    const original = api.createLifecycleFeature.mock.calls[0][0];
    await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
    await within(dialog).findByText("原版本冲突");
    state.detail = { ...state.detail, item: { ...state.detail.item, nativeRevision: 4 } };
    await userEvent.click(within(dialog).getByRole("button", { name: "核对本次保存回执" }));
    await within(dialog).findByText("功能规划已保存");
    expect(api.queryLifecycleFeatureCreationReceipt.mock.calls.map(call => call[0])).toEqual([original, original]);
    expect(api.createLifecycleFeature.mock.calls.map(call => call[0])).toEqual([original, original]);
    expect(within(dialog).queryByRole("button", { name: "创建功能并关联需求" })).toBeNull();
  });
});

describe("功能规划的版本冲突恢复", () => {
  it("冲突重读返回不同来源对象时保留草稿，不能采用其 revision 再提交", async () => {
    const { state } = renderWorkspace();
    const dialog = await openPlanning();
    api.createLifecycleFeature.mockRejectedValue(new AppError("版本冲突", { code: "CONFLICT" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByRole("alert");
    state.detail = { ...state.detail, item: { ...state.detail.item,
      ref: { ...state.detail.item.ref, id: "different-source" }, nativeRevision: 99 } };
    await userEvent.click(within(dialog).getByRole("button", { name: "重新读取并核对" }));
    await within(dialog).findByRole("alert");
    expect(within(dialog).getByRole("button", { name: "创建功能并关联需求" })).toHaveProperty("disabled", true);
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", "导出中文文件名");
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });
  it("新建冲突后重读来源，保留完整草稿并等待再次明确确认", async () => {
    const { state } = renderWorkspace();
    const dialog = await openPlanning();
    for (const [name, value] of [["功能目标（必填）", "用户调整后的 CSV 目标"], ["功能描述", "保留人工编辑的说明"],
      ["验收标准（必填）", "三类中文名称均导出成功"]]) {
      fireEvent.change(within(dialog).getByRole("textbox", { name }), { target: { value } });
    }
    await choose("功能优先级", "P0");
    api.createLifecycleFeature.mockImplementationOnce(async () => {
      state.detail = { ...state.detail, description: "其他人更新后的需求正文", item: { ...state.detail.item, nativeRevision: 4 } };
      api.collabIssueGet.mockResolvedValue(planningIssue({ revision: 4, description: "其他人更新后的需求正文" }));
      throw new AppError("需求版本冲突", { code: "CONFLICT" });
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByText(/需求版本冲突/);
    expect(within(dialog).getByRole("button", { name: "创建功能并关联需求" })).toHaveProperty("disabled", true);
    await userEvent.click(within(dialog).getByRole("button", { name: "重新读取并核对" }));
    await within(dialog).findAllByText("其他人更新后的需求正文");
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", "用户调整后的 CSV 目标");
    expect(within(dialog).getByRole("textbox", { name: "功能描述" })).toHaveProperty("value", "保留人工编辑的说明");
    expect(within(dialog).getByRole("textbox", { name: "验收标准（必填）" })).toHaveProperty("value", "三类中文名称均导出成功");
    expect(within(dialog).getByRole("combobox", { name: "功能优先级" }).textContent).toContain("P0");
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    api.createLifecycleFeature.mockResolvedValue({ featureId: "feature-a", link: planningLink(), replayed: false });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(2));
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(expect.objectContaining({ expectedIssueRevision: 4,
      title: "用户调整后的 CSV 目标", description: "保留人工编辑的说明", acceptanceCriteria: "三类中文名称均导出成功", priority: "P0" }));
    expect(api.createLifecycleFeature.mock.calls[1][0].operationId).not.toBe(api.createLifecycleFeature.mock.calls[0][0].operationId);
  });

  it("关联冲突必须同时重读来源和精确目标，核对双端新 revision 后才可重提", async () => {
    const target = planningFeature("target-a", "plan-a", { nativeRevision: 7 });
    const { state } = renderWorkspace(planningDetail(), [target]);
    const dialog = await openPlanning();
    await choose("规划方式", "关联已有功能");
    await choose("已有功能", /target-a/);
    api.linkLifecycleObjects.mockImplementationOnce(async () => {
      state.detail = { ...state.detail, item: { ...state.detail.item, nativeRevision: 4 }, description: "新的来源正文" };
      api.collabIssueGet.mockResolvedValue(planningIssue({ revision: 4, description: "新的来源正文" }));
      state.features = [{ ...target, nativeRevision: 8, title: "同一目标的新标题" }];
      throw new AppError("关联版本冲突", { code: "CONFLICT" });
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await within(dialog).findByText(/关联版本冲突/);
    expect(within(dialog).getByRole("button", { name: "关联功能与需求" })).toHaveProperty("disabled", true);
    api.queryLifecycleObject.mockClear();
    await userEvent.click(within(dialog).getByRole("button", { name: "重新读取并核对" }));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(state.detail.item.ref));
    await waitFor(() => expect(api.queryLifecycleObject).toHaveBeenCalledWith(target.ref));
    await within(dialog).findAllByText("新的来源正文");
    expect(within(dialog).getByRole("combobox", { name: "已有功能" }).textContent).toContain("同一目标的新标题");
    expect(api.linkLifecycleObjects).toHaveBeenCalledTimes(1);
    api.linkLifecycleObjects.mockResolvedValue({ link: planningLink(target), changed: true, replayed: false });
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await waitFor(() => expect(api.linkLifecycleObjects).toHaveBeenCalledTimes(2));
    expect(api.linkLifecycleObjects.mock.calls[1][0]).toEqual(expect.objectContaining({ targetId: "target-a",
      expectedIssueRevision: 4, expectedTargetRevision: 8, relation: "implemented_by" }));
  });

  it("重读后来源已撤回采纳，保留草稿但禁止用过期资格再次保存", async () => {
    const { state } = renderWorkspace();
    const dialog = await openPlanning();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "功能目标（必填）" }), { target: { value: "保留的功能目标" } });
    api.createLifecycleFeature.mockImplementationOnce(async () => {
      state.detail = { ...state.detail, item: { ...state.detail.item, nativeRevision: 4,
        nativeStatus: { namespace: "issue", value: "open", label: "待处理" } },
      triageHistory: { state: "ready", truncated: false, entries: [{ ...state.detail.triageHistory!.entries[0],
        id: "reopened", action: "reopen" }, ...state.detail.triageHistory!.entries] } };
      api.collabIssueGet.mockResolvedValue(planningIssue({ revision: 4, status: "open" }));
      throw new AppError("来源已更新", { code: "CONFLICT" });
    });
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "重新读取并核对" }));
    await waitFor(() => expect(within(dialog).getByRole("button", { name: "创建功能并关联需求" })).toHaveProperty("disabled", true));
    expect(within(dialog).getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", "保留的功能目标");
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });
});

describe("功能规划回执的实际对象核对", () => {
  const invalidCreate: [string, unknown][] = [
    ["回执缺失", undefined],
    ["featureId 与目标不一致", { featureId: "another-feature", link: planningLink(), replayed: false }],
    ["关系属于其他项目", { featureId: "feature-a", link: { ...planningLink(), workspaceProjectId: "another-root" }, replayed: false }],
    ["目标属于其他项目", { featureId: "feature-a", link: { ...planningLink(), target: { ...planningFeature().ref, workspaceProjectId: "another-root" } }, replayed: false }],
    ["目标属于其他计划", { featureId: "feature-a", link: planningLink(planningFeature("feature-a", "plan-b")), replayed: false }],
    ["目标类型不是功能", { featureId: "feature-a", link: { ...planningLink(), target: { ...planningFeature().ref, kind: "task" } }, replayed: false }],
    ["关系不是 implemented_by", { featureId: "feature-a", link: { ...planningLink(), relation: "affects" }, replayed: false }],
  ];
  it.each(invalidCreate)("新建%s 时不得显示成功或导航", async (_name, result) => {
    const { props } = renderWorkspace();
    api.createLifecycleFeature.mockResolvedValue(result);
    const dialog = await openPlanning();
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await within(dialog).findByRole("alert");
    expect(screen.queryByText("功能规划已保存")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看功能详情" })).toBeNull();
    expect(props.onOpenFeature).not.toHaveBeenCalled();
  });

  it("关联回执目标与明确选择的 Feature 不一致时不得显示成功", async () => {
    renderWorkspace();
    api.linkLifecycleObjects.mockResolvedValue({ link: planningLink(planningFeature("wrong-target")), replayed: false, changed: true });
    const dialog = await openPlanning();
    await choose("规划方式", "关联已有功能");
    await choose("已有功能", /feature-a/);
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await within(dialog).findByRole("alert");
    expect(screen.queryByText("功能规划已保存")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看功能详情" })).toBeNull();
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
  });
});

describe("已有功能的明确选择与来源关系", () => {
  it("同名计划显示完整计划 ID，明确选择的计划决定真实保存归属", async () => {
    const sameNamePlans = [{ id: "plan-a", title: "下一阶段", archived: false, active: true },
      { id: "plan-b", title: "下一阶段", archived: false, active: false }];
    const target = planningFeature("feature-b", "plan-b");
    renderWorkspace(planningDetail(), [target], sameNamePlans);
    api.createLifecycleFeature.mockResolvedValue({ featureId: target.ref.id, link: planningLink(target), replayed: false });
    const dialog = await openPlanning();
    await userEvent.click(within(dialog).getByRole("combobox", { name: "目标计划" }));
    expect(screen.getByRole("option", { name: "下一阶段 · plan-a" })).toBeTruthy();
    await userEvent.click(screen.getByRole("option", { name: "下一阶段 · plan-b" }));
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledWith(expect.objectContaining({ planningProjectId: "plan-b" })));
    await screen.findByText("功能规划已保存");
    expect(screen.getByText("feature-b")).toBeTruthy();
  });

  it("搜索后逐页加载真实候选，第二页同名目标按完整 ID 选中", async () => {
    renderWorkspace();
    const baseQuery = api.queryLifecycleItems.getMockImplementation()!;
    const first = planningFeature("search-page-one");
    const selected = planningFeature("search-page-two", "plan-a", { nativeRevision: 15 });
    api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => request.typeFilter === "feature" && request.query === "导出"
      ? { ...lifecyclePage(request.cursor ? [selected] : [first]), nextCursor: request.cursor ? null : "more-features",
        coverage: { ...lifecyclePage().coverage, loaded: 1, total: 2, truncated: !request.cursor } }
      : baseQuery(request));
    api.linkLifecycleObjects.mockResolvedValue({ link: planningLink(selected), changed: true, replayed: false });
    const dialog = await openPlanning();
    await choose("规划方式", "关联已有功能");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "查找已有功能" }), { target: { value: "导出" } });
    await userEvent.click(within(dialog).getByRole("button", { name: "查找" }));
    await userEvent.click(await within(dialog).findByRole("button", { name: "加载更多功能" }));
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", planningProjectId: "plan-a", typeFilter: "feature", query: "导出", cursor: "more-features",
    })));
    await choose("已有功能", /search-page-two/);
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await waitFor(() => expect(api.linkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      targetId: selected.ref.id, expectedTargetRevision: 15, relation: "implemented_by",
    })));
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
  });

  it("按计划和完整 ID 区分同名功能，关联只写 implemented_by 并提交双端 revision", async () => {
    const otherPlan = planningFeature("same-title-other-plan", "plan-b", { nativeRevision: 8 });
    const selected = planningFeature("same-title-selected", "plan-b", { nativeRevision: 12 });
    const wrongPlan = planningFeature("same-title-source-plan", "plan-a", { nativeRevision: 6 });
    renderWorkspace(planningDetail(), [wrongPlan, otherPlan, selected]);
    api.linkLifecycleObjects.mockResolvedValue({ link: planningLink(selected), changed: true, replayed: false });
    const dialog = await openPlanning();
    await choose("规划方式", "关联已有功能");
    await choose("目标计划", /下期研发计划/);
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", typeFilter: "feature", planningProjectId: "plan-b",
    })));
    await userEvent.click(within(dialog).getByRole("combobox", { name: "已有功能" }));
    expect(await screen.findByRole("option", { name: /same-title-other-plan/ })).toBeTruthy();
    expect(screen.queryByRole("option", { name: /same-title-source-plan/ })).toBeNull();
    await userEvent.click(screen.getByRole("option", { name: /same-title-selected/ }));
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await waitFor(() => expect(api.linkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({
      workspaceProjectId: "root-a", issueId: "issue-a", targetKind: "feature", targetId: selected.ref.id,
      relation: "implemented_by", expectedIssueRevision: 3, expectedTargetRevision: 12, operationId: expect.any(String),
    })));
    expect(api.linkLifecycleObjects).toHaveBeenCalledTimes(1);
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    await screen.findByText("功能规划已保存");
  });

  it("重复关联回执仍展示已有的原功能，不转换成新建功能或重复写入", async () => {
    const target = planningFeature();
    renderWorkspace(planningDetail(), [target]);
    api.linkLifecycleObjects.mockResolvedValue({ link: planningLink(target), changed: false, replayed: true });
    const dialog = await openPlanning();
    await choose("规划方式", "关联已有功能");
    await choose("已有功能", /feature-a/);
    await userEvent.click(within(dialog).getByRole("button", { name: "关联功能与需求" }));
    await screen.findByText("功能规划已保存");
    expect(api.linkLifecycleObjects).toHaveBeenCalledTimes(1);
    expect(api.createLifecycleFeature).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "查看功能详情" }));
    await screen.findByRole("dialog", { name: target.title });
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(target.ref);
    expect(api.linkLifecycleObjects).toHaveBeenCalledTimes(1);
  });
});
