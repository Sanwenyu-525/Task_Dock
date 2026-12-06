// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleGraph: vi.fn(), linkLifecycleObjects: vi.fn(), unlinkLifecycleObjects: vi.fn(),
  writeLifecycleFeatureTask: vi.fn(), previewLifecycleImport: vi.fn(), commitLifecycleImport: vi.fn(),
  queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn() }));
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

beforeEach(() => {
  vi.resetAllMocks();
  api.queryLifecycleItems.mockResolvedValue(lifecyclePage([lifecycleItem("feature", "feature-a", "预览功能")]));
  api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => ({ item: lifecycleItem(ref.kind, ref.id),
    description: "", relations: [], relationsTruncated: false }));
});
afterEach(cleanup);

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
