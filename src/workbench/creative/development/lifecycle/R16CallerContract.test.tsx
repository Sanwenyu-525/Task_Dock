// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRef, LifecycleRequest, LifecycleDetail } from "../../../../lib/developmentLifecycle";
import { AppError } from "../../../../lib/errors";
import { lifecyclePage } from "./lifecycleFixtures.testHelpers";
import { planningDetail, planningFeature, planningIssue, planningLink, planningRequirement } from "./featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), collabIssueGet: vi.fn(),
  createLifecycleFeature: vi.fn(), queryLifecycleLinks: vi.fn(), queryLifecycleFeatureCreationReceipt: vi.fn(),
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems, queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(),
  createLifecycleFeature: api.createLifecycleFeature, queryLifecycleLinks: api.queryLifecycleLinks,
  // Fake only the IPC boundary; the old actual caller has no lookup invocation.
  queryLifecycleFeatureCreationReceipt: api.queryLifecycleFeatureCreationReceipt,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet,
}));
import { LifecycleRelationDialog } from "./LifecycleRelationDialog";
import { LifecycleWorkspace } from "./LifecycleWorkspace";

type Request = Parameters<typeof import("../../../../lib/developmentLifecycleTrace").createLifecycleFeature>[0];
type Result = Awaited<ReturnType<typeof import("../../../../lib/developmentLifecycleTrace").createLifecycleFeature>>;

// Every test gets a distinct source scope. The simulated service models
// production transaction/replay semantics at the boundary, NOT a native IPC/SQLite test.
function fixture(name: string, commitBeforeResponseLoss = true) {
  const root = "root-r16-" + name;
  const plan = "plan-r16-" + name;
  const ref: EntityRef = { workspaceProjectId: root, kind: "issue", id: "issue-r16-" + name, planningProjectId: plan };
  const source = planningRequirement({ ref, title: "原需求 " + name });
  const plans = [{ id: plan, title: "实际研发计划 " + name, archived: false, active: true }];
  const detail = planningDetail({ item: source });
  const state = { archived: false, source, plans, detail };
  const ledger = new Map<string, { original: Request; result: Result; feature: ReturnType<typeof planningFeature> }>();
  let calls = 0;
  api.createLifecycleFeature.mockImplementation(async (original: Request) => {
    calls += 1;
    if (state.archived) throw new AppError("项目已归档，只允许读取原回执", { code: "PERMISSION_DENIED" });
    const existing = ledger.get(original.operationId);
    if (existing) {
      expect(original).toEqual(existing.original);
      return { ...existing.result, replayed: true };
    }
    expect(original.workspaceProjectId).toBe(root);
    expect(original.issueId).toBe(ref.id);
    expect(original.planningProjectId).toBe(plan);
    expect(original.expectedIssueRevision).toBe(source.nativeRevision);
    const feature = planningFeature("feature-r16-" + name + "-" + (ledger.size + 1), plan, {
      ref: { workspaceProjectId: root, kind: "feature", id: "feature-r16-" + name + "-" + (ledger.size + 1), planningProjectId: plan },
      title: original.title,
    });
    const result: Result = { featureId: feature.ref.id, replayed: false, link: {
      ...planningLink(feature), workspaceProjectId: root, issue: ref, target: feature.ref,
      id: "link-r16-" + name + "-" + (ledger.size + 1),
    } };
    // Same source revision may validly create another feature when op changes.
    // After an unknown transport return, a real initial commit may already exist.
    if (calls !== 1 || commitBeforeResponseLoss) ledger.set(original.operationId, { original: { ...original }, result, feature });
    if (calls === 1) throw new AppError("首次写入响应未知 " + name, { code: "TIMEOUT" });
    return result;
  });
  api.queryLifecycleFeatureCreationReceipt.mockImplementation(async (original: Request) => {
    const saved = ledger.get(original.operationId);
    if (!saved) return { state: "notObserved" };
    expect(original).toEqual(saved.original);
    return { state: "committed", historicalReceipt: { featureId: saved.result.featureId, linkId: saved.result.link.id } };
  });
  api.queryLifecycleItems.mockImplementation(async (request: LifecycleRequest) => {
    if (request.workspaceProjectId !== root) {
      // Route-switch fixture can inspect another real source scope without consuming A.
      return { ...lifecyclePage([]), workspaceProjectId: request.workspaceProjectId, readOnly: false, plans: [] };
    }
    const rows = request.typeFilter === "feature" ? [...ledger.values()].map(row => row.feature) : [{ ...source, archived: state.archived }];
    return { ...lifecyclePage(rows), workspaceProjectId: root, plans, readOnly: state.archived };
  });
  api.queryLifecycleObject.mockImplementation(async (target: EntityRef): Promise<LifecycleDetail> => {
    if (target.workspaceProjectId === root && target.kind === "issue" && target.id === ref.id) {
      return { ...detail, item: { ...source, archived: state.archived }, relations: [...ledger.values()].map(({ feature }) => ({
        ref: feature.ref, title: feature.title, relation: "implemented_by",
      })) };
    }
    const row = [...ledger.values()].find(value => value.feature.ref.id === target.id && value.feature.ref.workspaceProjectId === target.workspaceProjectId);
    if (!row) throw new AppError("未找到当前功能", { code: "NOT_FOUND" });
    return { item: row.feature, description: "", relations: [{ ref, title: source.title, relation: "reverse:implemented_by" }], relationsTruncated: false };
  });
  api.queryLifecycleLinks.mockImplementation(async (target: EntityRef) => ({
    links: [...ledger.values()].filter(value => value.feature.ref.id === target.id
      && value.feature.ref.workspaceProjectId === target.workspaceProjectId).map(row => row.result.link), truncated: false,
  }));
  api.collabIssueGet.mockResolvedValue(planningIssue({ id: ref.id, projectId: plan, title: source.title, revision: source.nativeRevision as number }));
  return { root, plan, source, plans, state, ledger, draftTitle: "确切原始功能草稿 " + name, error: "首次写入响应未知 " + name };
}
type Fixture = ReturnType<typeof fixture>;

beforeEach(() => { vi.resetAllMocks(); localStorage.clear(); });
afterEach(cleanup);

function relationProps(f: Fixture) {
  // plans is consumed by the new caller after recovery. Passing a props object is
  // also legal with the historical component and doesn't import any new helper.
  return { source: f.source, plans: f.plans, onClose: vi.fn(), onChanged: vi.fn() };
}
async function chooseCreate() {
  await userEvent.click(screen.getByRole("combobox", { name: "关联操作" }));
  await userEvent.click(screen.getByRole("option", { name: "创建功能并关联" }));
}
async function sendFromRelation(f: Fixture) {
  await chooseCreate();
  fireEvent.change(screen.getByRole("textbox", { name: "功能标题" }), { target: { value: f.draftTitle } });
  fireEvent.change(screen.getByRole("textbox", { name: "功能说明" }), { target: { value: "确切原说明" } });
  fireEvent.change(screen.getByRole("textbox", { name: "验收标准" }), { target: { value: "确切原验收" } });
  await userEvent.click(screen.getByRole("button", { name: "确认创建功能并关联" }));
  await screen.findByText(f.error);
  expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  return api.createLifecycleFeature.mock.calls[0][0] as Request;
}
function workspaceProps(f: Fixture) {
  return { workspaceProjectId: f.root, workspaceProjectTitle: "测试开发空间 " + f.root, active: true,
    archived: false, onPlans: vi.fn(), onOpenFeature: vi.fn(), onNotice: vi.fn() };
}
async function openPlanning(f: Fixture) {
  await userEvent.click(await screen.findByRole("button", { name: "展开详情：" + f.source.title }));
  const expanded = await screen.findByRole("region", { name: "行内工作项详情" });
  await userEvent.click(await within(expanded).findByRole("button", { name: "打开完整详情" }));
  await userEvent.click(await screen.findByRole("button", { name: "规划为功能" }));
  return screen.getByRole("dialog", { name: "需求进入功能规划" });
}
async function sendFromPlanning(f: Fixture) {
  const dialog = await openPlanning(f);
  fireEvent.change(within(dialog).getByRole("textbox", { name: "功能目标（必填）" }), { target: { value: f.draftTitle } });
  await userEvent.click(within(dialog).getByRole("button", { name: "创建功能并关联需求" }));
  await within(dialog).findByText(f.error);
  expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  return { dialog, original: api.createLifecycleFeature.mock.calls[0][0] as Request };
}

describe("R16 existing caller behavior red-green (mock transport only)", () => {
  it("CONTROL 直接重试而不重读，原请求和操作ID重放后仅一个已提交功能", async () => {
    const f = fixture("direct-control");
    render(<LifecycleRelationDialog {...relationProps(f)} />);
    const original = await sendFromRelation(f);
    const retry = screen.queryByRole("button", { name: "重试并找回保存结果" })
      ?? screen.getByRole("button", { name: "确认创建功能并关联" });
    await userEvent.click(retry);
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(2));
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(original);
    expect(f.ledger.size).toBe(1);
  });

  it("已提交丢响应后按当前UI核对：原操作只读取历史回执，不因新ID再创建第二功能", async () => {
    const f = fixture("committed-reread");
    render(<LifecycleRelationDialog {...relationProps(f)} />);
    const original = await sendFromRelation(f);
    expect(f.ledger.size).toBe(1);
    const readReceipt = screen.queryByRole("button", { name: "核对本次保存回执" });
    if (readReceipt) {
      await userEvent.click(readReceipt);
      await screen.findByText("功能规划已保存");
    } else {
      // Old path: user follows exactly the endpoint reread offered after timeout.
      await userEvent.click(screen.getByRole("button", { name: "重新读取端点后核对" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "重新读取端点后核对" })).toBeNull());
      await userEvent.click(screen.getByRole("button", { name: "确认创建功能并关联" }));
      await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(2));
    }
    expect(f.ledger.size).toBe(1);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledExactlyOnceWith(original);
  });

  it("未知请求暂未提交：重读后仅能重放原始完整请求与operationId", async () => {
    const f = fixture("not-observed", false);
    render(<LifecycleRelationDialog {...relationProps(f)} />);
    const original = await sendFromRelation(f);
    expect(f.ledger.size).toBe(0);
    const readReceipt = screen.queryByRole("button", { name: "核对本次保存回执" });
    if (readReceipt) {
      await userEvent.click(readReceipt);
      await screen.findByText(/尚未观察到提交回执/);
    } else {
      await userEvent.click(screen.getByRole("button", { name: "重新读取端点后核对" }));
      await waitFor(() => expect(screen.queryByRole("button", { name: "重新读取端点后核对" })).toBeNull());
    }
    const retry = screen.queryByRole("button", { name: "重试并找回保存结果" })
      ?? screen.getByRole("button", { name: "确认创建功能并关联" });
    await userEvent.click(retry);
    await waitFor(() => expect(api.createLifecycleFeature).toHaveBeenCalledTimes(2));
    expect(api.createLifecycleFeature.mock.calls[1][0]).toEqual(original);
    expect(f.ledger.size).toBe(1);
  });

  it("真实工作项中原保存未知后项目变归档：只能核对历史回执，不得再次发写", async () => {
    const f = fixture("archived-live");
    const props = workspaceProps(f);
    const view = render(<LifecycleWorkspace {...props} />);
    const { dialog, original } = await sendFromPlanning(f);
    f.state.archived = true;
    view.rerender(<LifecycleWorkspace {...props} archived />);
    const readReceipt = within(dialog).queryByRole("button", { name: "核对本次保存回执" });
    if (readReceipt) {
      await userEvent.click(readReceipt);
      await within(dialog).findByText("功能规划已保存");
    } else {
      // Actual historical UI only offered another mutating create retry.
      await userEvent.click(within(dialog).getByRole("button", { name: "重试并找回保存结果" }));
      await within(dialog).findByText("项目已归档，只允许读取原回执");
    }
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledExactlyOnceWith(original);
    expect(f.ledger.size).toBe(1);
  });

  it("真实工作项取消触发重读再归档：同一来源可重开原始锁定请求，比对草稿而非重新创建", async () => {
    const f = fixture("archived-reopen");
    const props = workspaceProps(f);
    const view = render(<LifecycleWorkspace {...props} />);
    const { dialog, original } = await sendFromPlanning(f);
    const readsBefore = api.queryLifecycleObject.mock.calls.length;
    await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(api.queryLifecycleObject.mock.calls.length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "需求进入功能规划" })).toBeNull());
    f.state.archived = true;
    view.rerender(<LifecycleWorkspace {...props} archived />);
    let sourceDialog = await screen.findByRole("dialog", { name: f.source.title });
    const recovery = within(sourceDialog).queryByRole("button", { name: "核对功能创建回执" });
    if (recovery) {
      await userEvent.click(recovery);
    } else {
      // Old UI loses access on archive. Even under restored write eligibility,
      // reopening ordinary planning must not discard the unknown original.
      f.state.archived = false;
      view.rerender(<LifecycleWorkspace {...props} />);
      sourceDialog = await screen.findByRole("dialog", { name: f.source.title });
      await userEvent.click(within(sourceDialog).getByRole("button", { name: "规划为功能" }));
    }
    const reopened = screen.getByRole("dialog", { name: "需求进入功能规划" });
    const title = within(reopened).getByRole("textbox", { name: "功能目标（必填）" });
    expect(title).toHaveProperty("value", original.title);
    expect(title).toHaveProperty("disabled", true);
    expect(within(reopened).queryByRole("button", { name: "重试并找回保存结果" })).toBeNull();
    await userEvent.click(within(reopened).getByRole("button", { name: "核对本次保存回执" }));
    await within(reopened).findByText("功能规划已保存");
    expect(api.queryLifecycleFeatureCreationReceipt).toHaveBeenCalledExactlyOnceWith(original);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });

  it("跨 root/source/plan 切换不得显示 A 的原草稿或消耗回执，回 A 时恢复准确请求", async () => {
    const f = fixture("cross-root-a");
    const props = relationProps(f);
    const view = render(<LifecycleRelationDialog {...props} />);
    const original = await sendFromRelation(f);
    const b = planningRequirement({ title: "B 真实另一需求", ref: {
      workspaceProjectId: "root-r16-cross-root-b", kind: "issue", id: "issue-r16-cross-root-b", planningProjectId: "plan-r16-cross-root-b",
    }, nativeRevision: 7 });
    view.rerender(<LifecycleRelationDialog {...props} source={b} />);
    if (!screen.queryByRole("textbox", { name: "功能标题" })) await chooseCreate();
    // Old component reuses A's local form state after changing source props.
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("value", b.title);
    expect(screen.queryByRole("button", { name: "核对本次保存回执" })).toBeNull();
    expect(api.queryLifecycleFeatureCreationReceipt).not.toHaveBeenCalled();
    view.rerender(<LifecycleRelationDialog {...props} />);
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("value", original.title);
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("disabled", true);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });
});
