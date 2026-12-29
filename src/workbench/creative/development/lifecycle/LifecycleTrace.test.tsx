// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import type { ReactNode } from "react";
import { AppError } from "../../../../lib/errors";
import { planningDetail, planningFeature, planningLink, planningRequirement } from "./featurePlanningFixtures.testHelpers";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleGraph: vi.fn(), linkLifecycleObjects: vi.fn(), unlinkLifecycleObjects: vi.fn(),
  writeLifecycleFeatureTask: vi.fn(), previewLifecycleImport: vi.fn(), commitLifecycleImport: vi.fn(),
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), createLifecycleFeature: vi.fn(),
  queryLifecycleFeatureCreationReceipt: vi.fn(), queryLifecycleLinks: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleTrace", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleTrace")>(), ...api,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(),
  queryLifecycleItems: api.queryLifecycleItems, queryLifecycleObject: api.queryLifecycleObject,
}));
import LifecycleGraphView from "./LifecycleGraphView";
import LifecycleImportDialog from "./LifecycleImportDialog";
import { LifecycleRelationDialog, LifecycleUnlinkDialog } from "./LifecycleRelationDialog";
import { LifecycleFeaturePlanning } from "./LifecycleFeaturePlanning";
import { FeatureCreationStoreContext, createFeatureCreationStore } from "./featureCreationPending";

function isolatedRender(element: ReactNode) {
  const store = createFeatureCreationStore();
  return render(element, { wrapper: ({ children }) => <FeatureCreationStoreContext.Provider value={store}>
    {children}
  </FeatureCreationStoreContext.Provider> });
}

beforeEach(() => {
  vi.resetAllMocks();
  api.queryLifecycleItems.mockResolvedValue(lifecyclePage([lifecycleItem("feature", "feature-a", "预览功能")]));
  api.queryLifecycleFeatureCreationReceipt.mockResolvedValue({ state: "notObserved" });
  api.queryLifecycleLinks.mockResolvedValue({ links: [planningLink()], truncated: false });
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => ({ item: lifecycleItem(ref.kind, ref.id),
    description: "", relations: [], relationsTruncated: false }));
});
afterEach(cleanup);

describe("R16 追溯创建原请求与共享恢复", () => {
  const props = () => ({ source: planningRequirement(), plans: lifecyclePage().plans, onClose: vi.fn(), onChanged: vi.fn() });
  async function submitNew() {
    await userEvent.click(screen.getByRole("combobox", { name: "关联操作" }));
    await userEvent.click(screen.getByRole("option", { name: "创建功能并关联" }));
    fireEvent.change(screen.getByRole("textbox", { name: "功能标题" }), { target: { value: "精确草稿" } });
    fireEvent.change(screen.getByRole("textbox", { name: "功能说明" }), { target: { value: "原始说明" } });
    await userEvent.click(screen.getByRole("button", { name: "确认创建功能并关联" }));
  }

  it("只读回执尚未观察到不生成新 operationId，原请求精确重试并核对当前关系", async () => {
    const p = props();
    const target = planningFeature();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("回执超时", { code: "TIMEOUT" }))
      .mockResolvedValueOnce({ featureId: target.ref.id, link: planningLink(target), replayed: true });
    api.queryLifecycleObject.mockImplementation(async ref => ref.kind === "feature"
      ? { item: target, description: "", relations: [], relationsTruncated: false } : planningDetail());
    const view = isolatedRender(<LifecycleRelationDialog {...p} />);
    await submitNew();
    await screen.findByText("回执超时");
    const original = api.createLifecycleFeature.mock.calls[0][0];
    await userEvent.click(screen.getByRole("button", { name: "核对本次保存回执" }));
    await screen.findByText(/尚未观察到提交回执/);
    view.rerender(<LifecycleRelationDialog {...p} source={{ ...p.source, nativeRevision: 4 }} />);
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("value", "精确草稿");
    expect(api.queryLifecycleFeatureCreationReceipt.mock.calls[0][0]).toEqual(original);
    await userEvent.click(screen.getByRole("button", { name: "重试并找回保存结果" }));
    await screen.findByText("功能规划已保存");
    expect(api.createLifecycleFeature.mock.calls.map(call => call[0])).toEqual([original, original]);
    expect(api.queryLifecycleLinks).toHaveBeenCalledWith(target.ref, 200);
  });

  it("同源另一现有入口接续归档历史，原 scope 和原 payload 不丢；其他项目看不到该回执", async () => {
    const p = props();
    const target = planningFeature();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("提交响应丢失", { code: "IPC_ERROR" }));
    api.queryLifecycleFeatureCreationReceipt.mockResolvedValue({ state: "committed",
      historicalReceipt: { featureId: target.ref.id, linkId: "link-a" } });
    api.queryLifecycleObject.mockImplementation(async ref => ref.kind === "feature"
      ? { item: target, description: "", relations: [], relationsTruncated: false } : planningDetail());
    const view = isolatedRender(<LifecycleRelationDialog {...p} />);
    await submitNew();
    await screen.findByText("提交响应丢失");
    const original = api.createLifecycleFeature.mock.calls[0][0];
    // Switch actual source/root in the same host, then return through planning.
    view.rerender(<LifecycleRelationDialog {...p} source={{ ...p.source, ref: { ...p.source.ref, workspaceProjectId: "other-root" } }} readOnly />);
    expect(screen.queryByText("精确草稿")).toBeNull();
    expect(screen.queryByRole("button", { name: "核对本次保存回执" })).toBeNull();
    view.rerender(<LifecycleFeaturePlanning detail={planningDetail()} plans={p.plans} readOnly
      onClose={p.onClose} onSaved={p.onChanged} onSelect={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "功能目标（必填）" })).toHaveProperty("value", original.title);
    expect(screen.queryByRole("button", { name: "重试并找回保存结果" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "核对本次保存回执" }));
    await screen.findByText("功能规划已保存");
    expect(api.queryLifecycleFeatureCreationReceipt.mock.calls[0][0]).toEqual(original);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });

  it("A 的迟到只读响应只保存 A 的状态，不得消费正在查看的 B", async () => {
    const p = props();
    let done!: (value: unknown) => void;
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("A 原写结果未知", { code: "TIMEOUT" }));
    api.queryLifecycleFeatureCreationReceipt.mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
    const view = isolatedRender(<LifecycleRelationDialog {...p} />);
    await submitNew();
    await screen.findByText("A 原写结果未知");
    await userEvent.click(screen.getByRole("button", { name: "核对本次保存回执" }));
    const other = { ...p.source, ref: { ...p.source.ref, workspaceProjectId: "root-b" } };
    view.rerender(<LifecycleRelationDialog {...p} source={other} readOnly />);
    await act(async () => { done({ state: "committed", historicalReceipt: { featureId: "feature-a", linkId: "link-a" } }); });
    expect(screen.queryByRole("region", { name: "功能创建历史回执" })).toBeNull();
    expect(p.onClose).not.toHaveBeenCalled();
    expect(p.onChanged).not.toHaveBeenCalled();
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
    view.rerender(<LifecycleRelationDialog {...p} readOnly />);
    const historical = await screen.findByRole("region", { name: "功能创建历史回执" });
    expect(within(historical).getByText("feature-a")).toBeTruthy();
  });

  it("读取权限失败不能把未知请求变成未提交或开启新写", async () => {
    const p = props();
    api.createLifecycleFeature.mockRejectedValueOnce(new AppError("原写超时", { code: "TIMEOUT" }));
    api.queryLifecycleFeatureCreationReceipt.mockRejectedValueOnce(new AppError("回执读取无权限", { code: "PERMISSION_DENIED" }));
    const view = isolatedRender(<LifecycleRelationDialog {...p} />);
    await submitNew();
    await screen.findByText("原写超时");
    view.rerender(<LifecycleRelationDialog {...p} readOnly />);
    await userEvent.click(screen.getByRole("button", { name: "核对本次保存回执" }));
    await screen.findByText("回执读取无权限");
    expect(screen.queryByText(/尚未观察到提交回执/)).toBeNull();
    expect(screen.queryByRole("button", { name: "重试并找回保存结果" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "功能标题" })).toHaveProperty("disabled", true);
    expect(api.createLifecycleFeature).toHaveBeenCalledTimes(1);
  });
});

describe("真实追溯与清单导入", () => {
  it("局部关系图沿用筛选和一跳上限，可点真实节点且派生边不能解除", async () => {
    const user = userEvent.setup(); const source = lifecycleItem(); const feature = lifecycleItem("feature", "feature-a", "预览功能");
    api.queryLifecycleGraph.mockResolvedValue({ workspaceProjectId: "root-a", center: source.ref, nodes: [source, feature],
      edges: [{ id: "derived-a", from: source.ref, to: feature.ref, relation: "implemented_by", origin: "derived_path",
        sourceRef: null, via: [source.ref], writable: false }],
      coverage: { state: "complete", loaded: 2, total: null, truncated: false, observedAt: FIXTURE_TIME } });
    const onSelect = vi.fn(); const onOpen = vi.fn();
    render(<LifecycleGraphView request={{ workspaceProjectId: "root-a", planScope: "history", query: "预览" }} center={source.ref}
      items={[source, feature]} active revision={0} readOnly={false} onSelect={onSelect} onOpen={onOpen} onList={vi.fn()} onChanged={vi.fn()} />);
    await waitFor(() => expect(api.queryLifecycleGraph).toHaveBeenCalledWith(expect.objectContaining({ depth: 1, maxNodes: 80,
      maxEdges: 160, query: "预览", planScope: "history", center: source.ref })));
    const node = await screen.findByRole("button", { name: "预览功能" });
    await user.click(node); expect(onSelect).toHaveBeenCalledWith(feature.ref, node);
    fireEvent.keyDown(node, { key: "Enter" }); expect(onOpen).toHaveBeenCalledWith(feature.ref, node);
    await user.click(screen.getByText("查看关系与来源（键盘与窄屏列表）"));
    await user.click(screen.getByRole("button", { name: "文件预览优化 → 由功能实现 → 预览功能" }));
    expect(within(screen.getByRole("region", { name: "关系详情" })).getByText(/间接路径/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "解除这条关系" })).toBeNull();
  });

  it("关联已有功能先预览再确认，写入明确作用域和双端 revision", async () => {
    const user = userEvent.setup(); const source = lifecycleItem(); const target = lifecycleItem("feature", "feature-a", "预览功能");
    api.linkLifecycleObjects.mockResolvedValue({ changed: true });
    const onChanged = vi.fn();
    render(<LifecycleRelationDialog source={source} initialTarget={target} onClose={vi.fn()} onChanged={onChanged} />);
    await screen.findByRole("combobox", { name: "关联目标" });
    await waitFor(() => expect(screen.getByRole("button", { name: "确认关联" })).toHaveProperty("disabled", false));
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(api.linkLifecycleObjects).toHaveBeenCalledWith(expect.objectContaining({ workspaceProjectId: "root-a",
      issueId: source.ref.id, targetKind: "feature", targetId: "feature-a", relation: "implemented_by",
      expectedIssueRevision: 3, expectedTargetRevision: 3, operationId: expect.any(String) })));
    expect(onChanged).toHaveBeenCalled();
  });

  it("相同任务名在候选和关联摘要中带编号，提交用户选择的目标", async () => {
    const user = userEvent.setup();
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage(["task-a", "task-b"].map(id => lifecycleItem("task", id, "验收说明"))));
    render(<LifecycleRelationDialog source={lifecycleItem("feature", "feature-a")} onClose={vi.fn()} onChanged={vi.fn()} />);
    const picker = screen.getByRole("combobox", { name: "关联目标" });
    await waitFor(() => expect(picker).toHaveProperty("disabled", false));
    await user.click(picker);
    expect(screen.getByRole("option", { name: "验收说明 · #task-a · 待处理" })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "验收说明 · #task-b · 待处理" }));
    expect(screen.getByText(/→ 验收说明 · #task-b$/)).toBeTruthy();
    expect(api.writeLifecycleFeatureTask).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认关联" }));
    expect(api.writeLifecycleFeatureTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: "task-b" }));
  });

  it("Feature 与 Task 的合法组合使用专用并发保护命令，来源是 Task 也保持方向", async () => {
    const user = userEvent.setup(); const task = lifecycleItem("task", "task-a", "翻页实现");
    const feature = lifecycleItem("feature", "feature-a", "预览功能");
    api.writeLifecycleFeatureTask.mockResolvedValue("feature-link-a");
    render(<LifecycleRelationDialog source={task} initialTarget={feature} onClose={vi.fn()} onChanged={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "确认关联" })).toHaveProperty("disabled", false));
    await user.click(screen.getByRole("button", { name: "确认关联" }));
    await waitFor(() => expect(api.writeLifecycleFeatureTask).toHaveBeenCalledWith(expect.objectContaining({
      featureId: "feature-a", taskId: "task-a", relation: "implements", expectedFeatureRevision: 3, expectedTaskRevision: FIXTURE_TIME,
    })));
    expect(api.linkLifecycleObjects).not.toHaveBeenCalled();
  });

  it("解除 Feature–Task 先确认，提交不可变关系 ID 与双端 revision，不使用旧 tuple 删除", async () => {
    const user = userEvent.setup(); const feature = lifecycleItem("feature", "feature-a"); const task = lifecycleItem("task", "task-a");
    api.writeLifecycleFeatureTask.mockResolvedValue("old-link-a");
    render(<LifecycleUnlinkDialog edge={{ id: "graph-edge", from: feature.ref, to: task.ref, relation: "tests", origin: "persisted",
      sourceRef: { domain: "planning_feature_task_links", relationId: "old-link-a" }, via: [], writable: true }}
      onClose={vi.fn()} onChanged={vi.fn()} />);
    const confirm = screen.getByRole("button", { name: "确认解除关系" });
    await waitFor(() => expect(confirm).toHaveProperty("disabled", false));
    expect(api.writeLifecycleFeatureTask).not.toHaveBeenCalled();
    await user.click(confirm);
    await waitFor(() => expect(api.writeLifecycleFeatureTask).toHaveBeenCalledWith(expect.objectContaining({
      featureId: "feature-a", taskId: "task-a", relation: "tests", removeLinkId: "old-link-a",
      expectedFeatureRevision: 3, expectedTaskRevision: FIXTURE_TIME,
    })));
    expect(api.unlinkLifecycleObjects).not.toHaveBeenCalled();
  });

  it("同名计划导入只预选无冲突项，返回候选后保留选择和焦点，明确提示重复项数量", async () => {
    const user = userEvent.setup();
    const plans = [...lifecyclePage().plans, { id: "plan-b", title: "研发计划", active: false, archived: false }];
    const props = { workspaceProjectId: "root-a", plans, onOpenExisting: vi.fn(), onClose: vi.fn(), onChanged: vi.fn() };
    api.previewLifecycleImport.mockResolvedValue({ workspaceProjectId: "root-a", planningProjectId: "plan-b",
      previewHash: "hash-b", candidates: ["预览", "拖动", "审阅"].map((title, index) => ({
        index, input: { title, kind: index === 1 ? "bug" : "feature" }, warnings: [],
        duplicates: index === 2 ? [] : [{ title, id: `old-${index}`, kind: index === 1 ? "bug" : "feature" }],
      })) });
    api.commitLifecycleImport.mockResolvedValue({ created: 2, replayed: 0, failed: 0, results: [] });
    const view = render(<LifecycleImportDialog {...props} />);
    await user.click(screen.getByRole("combobox", { name: "导入计划" }));
    expect(screen.getByRole("option", { name: "#plan-a · 当前 · 研发计划" })).toBeTruthy();
    await user.click(screen.getByRole("option", { name: "#plan-b · 研发计划" }));
    fireEvent.change(screen.getByRole("textbox", { name: "粘贴清单" }), { target: { value: "预览\n[bug] 拖动\n审阅" } });
    await user.click(screen.getByRole("button", { name: "预览清单" }));
    expect(await screen.findByText(/写入计划：#plan-b · 研发计划/)).toBeTruthy();
    expect(screen.getAllByRole("checkbox").map(box => (box as HTMLInputElement).checked)).toEqual([false, false, true]);
    expect(screen.getByRole("button", { name: "确认导入 1 项" })).toBeTruthy();
    await user.click(screen.getByRole("checkbox", { name: "预览" }));
    const candidate = screen.getByRole("button", { name: "查看已有 Bug：拖动" });
    await user.click(candidate);
    expect(props.onOpenExisting).toHaveBeenCalledWith({ workspaceProjectId: "root-a", planningProjectId: "plan-b",
      id: "old-1", kind: "issue" }, candidate);
    view.rerender(<LifecycleImportDialog {...props} open={false} />);
    view.rerender(<LifecycleImportDialog {...props} />);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "查看已有 Bug：拖动" }));
    expect(screen.getByText("含 1 项疑似重复")).toBeTruthy();
    expect(api.commitLifecycleImport).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认导入 2 项" }));
    expect(api.commitLifecycleImport).toHaveBeenCalledWith(expect.objectContaining({
      planningProjectId: "plan-b", selectedIndexes: [2, 0], confirmed: true, previewHash: "hash-b",
    }));
  });

  it("导入预览不写库，逐项失败不掩盖成功，重试使用同一确认内容和幂等键", async () => {
    const user = userEvent.setup();
    api.previewLifecycleImport.mockResolvedValue({ workspaceProjectId: "root-a", planningProjectId: "plan-a", source: "用户清单",
      previewHash: "hash-a", truncated: false, candidates: [
        { index: 0, originalText: "[P1] 文件预览", input: { kind: "feature", title: "文件预览", priority: "P1" }, duplicates: [], warnings: [] },
        { index: 1, originalText: "[bug] 拖动遮挡", input: { kind: "bug", title: "拖动遮挡", priority: "P2" }, duplicates: [], warnings: [] },
      ] });
    api.commitLifecycleImport.mockResolvedValue({ created: 1, replayed: 0, failed: 1, results: [
      { index: 0, status: "created", issueId: "new-a", message: null, errorCode: null },
      { index: 1, status: "failed", issueId: null, message: "计划版本变化", errorCode: "CONFLICT" },
    ] });
    render(<LifecycleImportDialog workspaceProjectId="root-a" plans={lifecyclePage().plans} onClose={vi.fn()} onChanged={vi.fn()} />);
    fireEvent.change(screen.getByRole("textbox", { name: "粘贴清单" }), { target: { value: "[P1] 文件预览\n[bug] 拖动遮挡" } });
    await user.click(screen.getByRole("button", { name: "预览清单" }));
    await screen.findByRole("region", { name: "导入预览" });
    expect(api.commitLifecycleImport).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "确认导入 2 项" }));
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "导入失败：计划版本变化");
    expect(screen.getByText("已创建")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "重试本次导入" }));
    await waitFor(() => expect(api.commitLifecycleImport).toHaveBeenCalledTimes(2));
    expect(api.commitLifecycleImport.mock.calls[1][0]).toEqual(api.commitLifecycleImport.mock.calls[0][0]);
  });
});
