// @vitest-environment jsdom
// Exercise the actual two feature-task creation entrances. Only the transport
// boundary is mocked; the fixture models the observed production ledger:
// same exact op replays, a new op at the same feature revision creates a new
// task+membership+relation, and a missing historical live link rejects replay.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeatureTaskLinks } from "../../../../components/roadmap/FeatureTaskLinks";
import { AppError } from "../../../../lib/errors";
import type { EntityRef, WorkItem } from "../../../../lib/developmentLifecycle";
import type { CreateFeatureTaskRequest, CreatedFeatureTask, FeatureTaskLink, TaskFeatureLink } from "../../../../lib/featureTaskLinks";
import { useTasksStore } from "../../../../store/useTasksStore";
import { useUiStore } from "../../../../store/useUiStore";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { planningDetail, planningFeature } from "./featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({
  createFeatureTask: vi.fn(), queryFeatureTaskCreationReceipt: vi.fn(),
  listFeatureTaskLinks: vi.fn(), listTaskFeatureLinks: vi.fn(),
  fetchTask: vi.fn(), queryLifecycleObject: vi.fn(),
}));
vi.mock("../../../../lib/featureTaskLinks", async original => ({
  ...await original<typeof import("../../../../lib/featureTaskLinks")>(),
  createFeatureTask: api.createFeatureTask, queryFeatureTaskCreationReceipt: api.queryFeatureTaskCreationReceipt,
  listFeatureTaskLinks: api.listFeatureTaskLinks, listTaskFeatureLinks: api.listTaskFeatureLinks,
}));
vi.mock("../../../../lib/bridge", async original => ({
  ...await original<typeof import("../../../../lib/bridge")>(), fetchTask: api.fetchTask,
}));
vi.mock("../../../../lib/developmentLifecycle", async original => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/developmentFeatureDesign", () => ({
  queryFeatureDesigns: async () => ({ items: [], page: 1, pageSize: 10, total: 0, truncated: false }),
}));

type Mode = "commitThenLost" | "notCommittedThenLost" | "definiteConflict" | "normal";
type Row = { original: CreateFeatureTaskRequest; receipt: CreatedFeatureTask; live: boolean };
const title = "验证导出中文文件名";
class Fixture {
  readonly root: string;
  readonly plan: string;
  readonly feature: string;
  archived = false;
  item: WorkItem;
  readonly ledger = new Map<string, Row>();
  readonly calls: CreateFeatureTaskRequest[] = [];
  readonly onChanged = vi.fn();
  readonly onSelect = vi.fn();
  constructor(name: string, readonly mode: Mode) {
    this.root = "root-r23-" + name; this.plan = "plan-r23-" + name;
    this.feature = "feature-r23-" + name;
    this.item = planningFeature(this.feature, this.plan, {
      ref: { workspaceProjectId: this.root, planningProjectId: this.plan, kind: "feature", id: this.feature },
      nativeRevision: 7,
    });
  }
  card() { return { workspaceProjectId: this.root, planId: this.plan, featureId: this.feature,
    planningProjectTitle: "下期计划", featureTitle: this.item.title, featureRevision: 7, readOnly: this.archived }; }
  detail() { return { detail: planningDetail({ item: { ...this.item, archived: this.archived } }),
    readOnly: this.archived, onClose: vi.fn(), onSelect: this.onSelect, onChanged: this.onChanged,
    plans: [{ id: this.plan, title: "下期计划", archived: this.archived, active: true }] }; }
  verifyScope(original: CreateFeatureTaskRequest) {
    expect([original.workspaceProjectId, original.planningProjectId, original.featureId]).toEqual([this.root, this.plan, this.feature]);
  }
  async write(original: CreateFeatureTaskRequest) {
    this.verifyScope(original); this.calls.push({ ...original });
    if (this.archived) throw new AppError("归档项目只读", { code: "PERMISSION_DENIED" });
    const found = this.ledger.get(original.operationId);
    if (found) {
      expect(original).toEqual(found.original);
      if (!found.live) throw new AppError("已创建任务的功能关联已变更", { code: "CONFLICT" });
      return { ...found.receipt, replayed: true };
    }
    if (this.mode === "definiteConflict" && this.calls.length === 1)
      this.item = { ...this.item, nativeRevision: Number(this.item.nativeRevision) + 1 };
    if (original.expectedFeatureRevision !== this.item.nativeRevision)
      throw new AppError("功能已改变，请刷新", { code: "CONFLICT" });
    if (this.mode === "notCommittedThenLost" && this.calls.length === 1)
      throw new AppError("响应丢失", { code: "TIMEOUT" });
    const receipt = { taskId: this.root + "-task-" + (this.ledger.size + 1),
      linkId: this.root + "-link-" + (this.ledger.size + 1), replayed: false };
    this.ledger.set(original.operationId, { original: { ...original }, receipt, live: true });
    if (this.mode === "commitThenLost" && this.calls.length === 1)
      throw new AppError("响应丢失", { code: "TIMEOUT" });
    return receipt;
  }
  receipt(original: CreateFeatureTaskRequest) {
    this.verifyScope(original);
    const found = this.ledger.get(original.operationId);
    if (!found) return { state: "notObserved" };
    expect(original).toEqual(found.original);
    return { state: "committed", historicalReceipt: { taskId: found.receipt.taskId, linkId: found.receipt.linkId } };
  }
  liveRows(): FeatureTaskLink[] {
    return [...this.ledger.values()].filter(row => row.live).map(row => ({
      id: row.receipt.linkId, workspace_project_id: this.root, feature_id: this.feature, task_id: row.receipt.taskId,
      relation: row.original.relation, created_by: "local-user", created_at: "2026-12-26T11:00:00Z",
      task_title: row.original.title, task_status: "pending", task_priority: row.original.priority, task_due_at: null,
    }));
  }
  taskRows(taskId: string): TaskFeatureLink[] {
    return this.liveRows().filter(row => row.task_id === taskId).map(row => ({
      ...row, feature_title: this.item.title, feature_status: "planned", feature_priority: "P1",
      feature_target_date: null, project_id: this.plan, project_name: "下期计划",
    }));
  }
}
function transport(...fixtures: Fixture[]) {
  const roots = new Map(fixtures.map(f => [f.root, f]));
  const get = (root: string) => { const f = roots.get(root); if (!f) throw new Error("fixture root mismatch"); return f; };
  api.createFeatureTask.mockImplementation((r: CreateFeatureTaskRequest) => get(r.workspaceProjectId).write(r));
  api.queryFeatureTaskCreationReceipt.mockImplementation(async (r: CreateFeatureTaskRequest) => get(r.workspaceProjectId).receipt(r));
  api.listFeatureTaskLinks.mockImplementation(async (root: string, feature: string) => {
    const f = get(root); expect(feature).toBe(f.feature); return f.liveRows();
  });
  api.listTaskFeatureLinks.mockImplementation(async (root: string, task: string) => get(root).taskRows(task));
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => {
    const f = get(ref.workspaceProjectId);
    expect(ref.kind).toBe("feature"); expect(ref.id).toBe(f.feature); expect(ref.planningProjectId).toBe(f.plan);
    return planningDetail({ item: { ...f.item, archived: f.archived } });
  });
}
const originalRefresh = useTasksStore.getState().refresh;
const originalOpen = useUiStore.getState().openContext;
const refreshTasks = vi.fn(async () => {});
beforeEach(() => { vi.resetAllMocks(); useTasksStore.setState({ refresh: refreshTasks }); useUiStore.setState({ openContext: vi.fn() }); });
afterEach(() => { cleanup(); useTasksStore.setState({ refresh: originalRefresh }); useUiStore.setState({ openContext: originalOpen }); });
const user = () => userEvent.setup();
const dialogName = /拆分研发任务|已创建并关联任务|已核对任务创建回执/;
const recoveryButton = /^(拆分任务|核对拆分任务回执|查看拆分任务回执)$/;
const checkName = /核对原任务回执|核对本次任务回执/;
async function open(u: ReturnType<typeof user>) {
  await u.click(await screen.findByRole("button", { name: recoveryButton }));
  return within(await screen.findByRole("dialog", { name: dialogName }));
}
async function fill(dlg: ReturnType<typeof within>) {
  fireEvent.change(dlg.getByRole("textbox", { name: "任务标题" }), { target: { value: title } });
  fireEvent.change(dlg.getByRole("textbox", { name: "任务说明" }), { target: { value: "原任务说明" } });
}
async function start(u: ReturnType<typeof user>, f: Fixture) {
  const dlg = await open(u); await fill(dlg);
  await u.click(dlg.getByRole("button", { name: "创建并关联" }));
  await waitFor(() => expect(f.calls).toHaveLength(1));
  if (f.mode !== "normal") await dlg.findByRole("alert");
  return dlg;
}
async function back(u: ReturnType<typeof user>, dlg: ReturnType<typeof within>) {
  await u.click(dlg.getByRole("button", { name: "返回功能核对" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: dialogName })).toBeNull());
}
function openedDialog() {
  const el = screen.queryByRole("dialog", { name: dialogName });
  return el ? within(el) : null;
}
async function checkOrExposeOldDuplicate(u: ReturnType<typeof user>, dlg: ReturnType<typeof within>, f: Fixture) {
  const check = dlg.queryByRole("button", { name: checkName });
  if (check) {
    await u.click(check);
    await waitFor(() => expect(api.queryFeatureTaskCreationReceipt).toHaveBeenCalledWith(f.calls[0]));
  } else {
    // The old caller silently discards the original pending operation and lets
    // the user enter the same task again, at the same unchanged feature revision.
    await fill(dlg); await u.click(dlg.getByRole("button", { name: "创建并关联" }));
    await waitFor(() => expect(f.calls).toHaveLength(2));
  }
}

describe("拆分任务原请求恢复（真实规划卡片和工作项详情）", () => {
  it("规划卡片：已提交但丢响应，返回核对再打开不能新建第二条同名任务", async () => {
    const f = new Fixture("card", "commitThenLost"); transport(f); const u = user();
    render(<FeatureTaskLinks {...f.card()} />);
    const dlg = await start(u, f); expect(f.ledger.size).toBe(1);
    await back(u, dlg);
    await screen.findByRole("button", { name: "打开任务详情：" + title });
    await checkOrExposeOldDuplicate(u, await open(u), f);
    expect(f.ledger.size).toBe(1);
    expect(api.queryFeatureTaskCreationReceipt).toHaveBeenCalledWith(f.calls[0]);
  });

  it("从工作项详情返回后换规划入口：未观察提交的精确原请求保持不变", async () => {
    const f = new Fixture("entry", "notCommittedThenLost"); transport(f); const u = user();
    const view = render(<LifecycleObjectDetail {...f.detail()} />);
    const dlg = await start(u, f); expect(f.ledger.size).toBe(0);
    await back(u, dlg); view.rerender(<FeatureTaskLinks {...f.card()} />);
    const reopened = await open(u);
    if (!reopened.queryByRole("button", { name: "重试原请求" })) await fill(reopened);
    await u.click(reopened.getByRole("button", { name: /重试原请求|创建并关联/ }));
    await waitFor(() => expect(f.calls).toHaveLength(2));
    expect(f.calls[1]).toEqual(f.calls[0]); expect(f.ledger.size).toBe(1);
  });

  it("未知写入后项目或计划被归档：原任务历史回执仍可只读核对", async () => {
    const f = new Fixture("archive", "commitThenLost"); transport(f); const u = user();
    const view = render(<LifecycleObjectDetail {...f.detail()} />);
    await start(u, f); f.archived = true; view.rerender(<LifecycleObjectDetail {...f.detail()} />);
    const dlg = openedDialog() ?? await open(u);
    await u.click(dlg.getByRole("button", { name: checkName }));
    await waitFor(() => expect(api.queryFeatureTaskCreationReceipt).toHaveBeenCalledWith(f.calls[0]));
    expect(f.calls).toHaveLength(1); expect(f.ledger.size).toBe(1);
  });

  it("跨项目卸载返回保留A原请求，不污染B的任务创建", async () => {
    const a = new Fixture("a", "commitThenLost"), b = new Fixture("b", "normal");
    transport(a,b); const u=user();
    const view=render(<FeatureTaskLinks {...a.card()} />);
    await start(u,a);
    view.rerender(<FeatureTaskLinks {...b.card()} />);
    await start(u,b);
    const success=within(await screen.findByRole("dialog", { name:"已创建并关联任务" }));
    await u.click(success.getByRole("button",{name:"完成"}));
    expect(a.calls[0].operationId).not.toBe(b.calls[0].operationId);
    view.rerender(<LifecycleObjectDetail {...a.detail()} />);
    await checkOrExposeOldDuplicate(u, await open(u), a);
    expect(a.ledger.size).toBe(1); expect(b.ledger.size).toBe(1);
  });

  it("原任务已创建但原关联后来移除：拒绝旧写重放后仍核对历史，而不是再创建", async () => {
    const f=new Fixture("removed","commitThenLost");transport(f);const u=user();
    render(<FeatureTaskLinks {...f.card()} />);
    const dlg=await start(u,f);
    f.ledger.get(f.calls[0].operationId)!.live=false;
    await u.click(dlg.getByRole("button",{name:"重试原请求"}));
    await waitFor(()=>expect(f.calls).toHaveLength(2));
    await dlg.findByRole("alert");
    await back(u,dlg);
    const reopened=await open(u);
    const check=reopened.queryByRole("button",{name:checkName});
    if(check){
      await u.click(check);
      await waitFor(()=>expect(api.queryFeatureTaskCreationReceipt).toHaveBeenCalledWith(f.calls[0]));
      const historical=within(await screen.findByRole("dialog",{name:"已核对任务创建回执"}));
      expect(historical.queryByRole("button",{name:"打开任务详情"})).toBeNull();
      await u.click(historical.getByRole("button",{name:"核对当前关联"}));
      await waitFor(()=>expect(api.listTaskFeatureLinks).toHaveBeenCalledWith(f.root,f.ledger.get(f.calls[0].operationId)!.receipt.taskId));
      expect(historical.queryByRole("button",{name:"打开任务详情"})).toBeNull();
    }else{
      await fill(reopened);await u.click(reopened.getByRole("button",{name:"创建并关联"}));
      await waitFor(()=>expect(f.calls).toHaveLength(3));
    }
    expect(f.ledger.size).toBe(1);
  });

  it("原弹窗直接重试仍用同一请求和幂等标识（正控）", async () => {
    const f=new Fixture("direct","commitThenLost");transport(f);const u=user();
    render(<FeatureTaskLinks {...f.card()} />);
    const dlg=await start(u,f);
    await u.click(dlg.getByRole("button",{name:"重试原请求"}));
    await screen.findByRole("dialog",{name:"已创建并关联任务"});
    expect(f.calls).toHaveLength(2);expect(f.calls[1]).toEqual(f.calls[0]);expect(f.ledger.size).toBe(1);
  });

  it("明确收到成功后，用户可以另建同名任务（正控）", async () => {
    const f=new Fixture("normal","normal");transport(f);const u=user();
    render(<FeatureTaskLinks {...f.card()} />);
    await start(u,f);
    const success=within(await screen.findByRole("dialog",{name:"已创建并关联任务"}));
    await u.click(success.getByRole("button",{name:"完成"}));
    const dlg=await open(u);await fill(dlg);await u.click(dlg.getByRole("button",{name:"创建并关联"}));
    await waitFor(()=>expect(f.calls).toHaveLength(2));
    expect(f.calls[1].operationId).not.toBe(f.calls[0].operationId);
    expect(f.calls[1].expectedFeatureRevision).toBe(f.calls[0].expectedFeatureRevision);
    expect(f.ledger.size).toBe(2);
  });

  it("历史回执与当前原关联分别核对；实际点击导航时再次校验并打开对应任务", async () => {
    const f=new Fixture("live-history","commitThenLost");transport(f);const u=user();
    const view=render(<FeatureTaskLinks {...f.card()} />);
    const first=await start(u,f);await back(u,first);
    const dlg=await open(u);await u.click(dlg.getByRole("button",{name:"核对原任务回执"}));
    const history=within(await screen.findByRole("dialog",{name:"已核对任务创建回执"}));
    expect(history.queryByRole("button",{name:"打开任务详情"})).toBeNull();
    await u.click(history.getByRole("button",{name:"核对当前关联"}));
    const openTask=await history.findByRole("button",{name:"打开任务详情"});
    const id=f.ledger.get(f.calls[0].operationId)!.receipt.taskId;
    api.fetchTask.mockResolvedValue({ id, title, status:"pending", priority:2 });
    await u.click(openTask);
    await waitFor(()=>expect(useUiStore.getState().openContext).toHaveBeenCalledWith(expect.objectContaining({id}),f.root));
    expect(api.listTaskFeatureLinks.mock.calls).toEqual([[f.root,id],[f.root,id]]);
    expect(f.calls).toHaveLength(1);expect(f.ledger.size).toBe(1);
    view.unmount();
  });

  it("历史原关联核对成功后若被替换，导航点击再次检查且不能打开替代关联", async () => {
    const f=new Fixture("replaced-history","commitThenLost");transport(f);const u=user();
    render(<FeatureTaskLinks {...f.card()} />);
    const first=await start(u,f);await back(u,first);
    const dlg=await open(u);await u.click(dlg.getByRole("button",{name:"核对原任务回执"}));
    const history=within(await screen.findByRole("dialog",{name:"已核对任务创建回执"}));
    await u.click(history.getByRole("button",{name:"核对当前关联"}));
    const openTask=await history.findByRole("button",{name:"打开任务详情"});
    // The same task ID and relation now have a different link ID. The
    // historical receipt must not be upgraded to the new relationship.
    api.listFeatureTaskLinks.mockImplementation(async()=>f.liveRows().map(row=>({...row,id:"replacement-link"})));
    api.listTaskFeatureLinks.mockImplementation(async (_root:string,task:string)=>f.taskRows(task).map(row=>({...row,id:"replacement-link"})));
    await u.click(openTask);
    expect((await history.findByRole("alert")).textContent).toContain("原任务或原关联已不存在");
    expect(history.queryByRole("button",{name:"打开任务详情"})).toBeNull();
    expect(api.fetchTask).not.toHaveBeenCalled();
    expect(f.calls).toHaveLength(1);expect(f.ledger.size).toBe(1);
  });
});
