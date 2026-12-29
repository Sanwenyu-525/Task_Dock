// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FeatureDesignDocument, FeatureDesignQuery, FeatureDesignWrite } from "../../../../lib/developmentFeatureDesign";
import { AppError } from "../../../../lib/errors";
import { useUiStore } from "../../../../store/useUiStore";
import { FeatureDesignLinks } from "../../../../components/roadmap/FeatureDesignLinks";
import { LifecycleObjectDetail } from "./LifecycleObjectDetail";
import { planningDetail, planningFeature } from "./featurePlanningFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryFeatureDesigns: vi.fn(), writeFeatureDesign: vi.fn(), queryLifecycleObject: vi.fn(),
  queryDesignReview: vi.fn(), writeDesignReview: vi.fn(),
  collabVisualWorkspaceGet: vi.fn() }));
vi.mock("../../../../lib/developmentFeatureDesign", () => ({
  queryFeatureDesigns: api.queryFeatureDesigns, writeFeatureDesign: api.writeFeatureDesign,
  queryDesignReview: api.queryDesignReview, writeDesignReview: api.writeDesignReview,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), queryLifecycleObject: api.queryLifecycleObject,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabVisualWorkspaceGet: api.collabVisualWorkspaceGet,
}));

const scope = { workspaceProjectId: "root-a", planningProjectId: "plan-b", featureId: "feature-b" };
const feature = planningFeature(scope.featureId, scope.planningProjectId, { nativeRevision: 7 });
const props = { ...scope, featureTitle: feature.title, featureRevision: 7, readOnly: false };
function design(overrides: Partial<FeatureDesignDocument> = {}): FeatureDesignDocument {
  return { id: "doc-created", planningProjectId: "plan-b", planningProjectName: "二期计划", title: "导出原型",
    description: "展示导出表单", status: "draft", version: 1, revision: 1, kind: "prototype",
    linkId: null, readOnly: false, ...overrides };
}
function page(items: FeatureDesignDocument[] = [], current = 1, total = items.length, pageSize = 20) {
  return { items, page: current, pageSize, total, truncated: current * pageSize < total };
}
function receipt(doc: FeatureDesignDocument, replayed = false) {
  return { ...scope, relation: "illustrates", linkId: "relation-b", document: { ...doc, linkId: "relation-b" }, replayed };
}
async function openDialog(name = "新建设计") {
  const section = screen.getByRole("region", { name: "关联设计" });
  const button = within(section).getByRole("button", { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  await userEvent.click(button);
  return within(await screen.findByRole("dialog", { name }));
}

beforeEach(() => {
  vi.resetAllMocks();
  useUiStore.setState({ workspaceVisualFocusRequest: null });
  api.queryFeatureDesigns.mockResolvedValue(page());
});
afterEach(() => { cleanup(); useUiStore.setState({ workspaceVisualFocusRequest: null }); });

describe("从已规划功能管理设计资料", () => {
  it.each([
    ["prototype", "交互式原型"], ["flowchart", "流程图"], ["architecture", "架构图"], ["dataflow", "数据流图"],
  ] as const)("统一详情确认 %s 后展示真实回执、重读列表，并打开该文档", async (kind, label) => {
    const saved = design({ kind, title: "二期导出设计" });
    let linked: FeatureDesignDocument[] = [];
    api.queryFeatureDesigns.mockImplementation(async () => page(linked));
    api.writeFeatureDesign.mockImplementation(async () => {
      const result = receipt(saved); linked = [result.document]; return result;
    });
    const detail = planningDetail({ item: feature });
    render(<LifecycleObjectDetail detail={detail} readOnly={false} onChanged={vi.fn()} onClose={vi.fn()} onSelect={vi.fn()} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("combobox", { name: "设计类型" }));
    await userEvent.click(await screen.findByRole("option", { name: label }));
    fireEvent.change(dialog.getByRole("textbox", { name: "设计标题" }), { target: { value: saved.title } });
    fireEvent.change(dialog.getByRole("textbox", { name: "设计说明" }), { target: { value: saved.description } });
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    const success = within(await screen.findByRole("dialog", { name: "设计关联已保存" }));
    expect(success.getByRole("heading", { name: saved.title })).toBeTruthy();
    expect(success.getByText(label)).toBeTruthy();
    expect(success.getByText(saved.planningProjectName)).toBeTruthy();
    expect(api.writeFeatureDesign.mock.calls).toEqual([[{
      ...scope, expectedFeatureRevision: 7, operationId: expect.any(String),
      action: { kind: "create", documentKind: kind, title: saved.title, description: saved.description },
    }]]);
    await userEvent.click(success.getByRole("button", { name: "打开设计画布" }));
    await waitFor(() => expect(useUiStore.getState().workspaceVisualFocusRequest).toMatchObject({
      workspaceProjectId: scope.workspaceProjectId, documentId: saved.id, sourceFeature: scope,
    }));
    expect(await screen.findByRole("button", { name: "打开设计画布：" + saved.title })).toBeTruthy();
    expect(api.queryFeatureDesigns).toHaveBeenCalledWith({ ...scope, mode: "linked", documentId: saved.id, page: 1, pageSize: 1 });
  });

  it("取消草稿、标题为空时均无写入；补齐标题可以提交", async () => {
    render(<FeatureDesignLinks {...props} />);
    let dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "取消" }));
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
    dialog = await openDialog();
    fireEvent.change(dialog.getByRole("textbox", { name: "设计标题" }), { target: { value: " " } });
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    expect(await dialog.findByRole("alert")).toBeTruthy();
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
    fireEvent.change(dialog.getByRole("textbox", { name: "设计标题" }), { target: { value: "确认草图" } });
    expect(dialog.queryByRole("alert")).toBeNull();
    api.writeFeatureDesign.mockResolvedValue(receipt(design({ title: "确认草图" })));
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    await screen.findByRole("region", { name: "设计关联回执" });
  });

  it("搜索候选翻到第二页，从同名计划的同名文档中选择准确 ID 与修订，确认前没有写入", async () => {
    const target = design({ id: "doc-selected", revision: 5, planningProjectId: "plan-other", title: "导出流程" });
    const first = design({ id: "doc-first", revision: 2, title: target.title });
    const archived = design({ ...target, id: "doc-history", readOnly: true });
    const alreadyLinked = design({ ...target, id: "doc-linked", linkId: "previous" });
    api.queryFeatureDesigns.mockImplementation(async (request: FeatureDesignQuery) =>
      request.mode !== "candidates" || !request.query ? page() : request.page === 2
        ? page([archived, alreadyLinked, target], 2, 23) : page([first], 1, 23));
    api.writeFeatureDesign.mockResolvedValue(receipt(target));
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog("关联已有设计");
    fireEvent.change(dialog.getByRole("textbox", { name: "搜索设计" }), { target: { value: "导出" } });
    await userEvent.click(dialog.getByRole("button", { name: "搜索" }));
    await userEvent.click(await dialog.findByRole("button", { name: "下一页" }));
    await waitFor(() => expect(api.queryFeatureDesigns).toHaveBeenCalledWith({
      ...scope, mode: "candidates", query: "导出", page: 2, pageSize: 20,
    }));
    await userEvent.click(await dialog.findByRole("combobox", { name: "选择已有设计" }));
    expect(screen.getByRole("option", { name: /已关联/ }).getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("option", { name: /只读/ }).getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(screen.getByRole("option", { name: /doc-selected/ }));
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
    await userEvent.click(dialog.getByRole("button", { name: "确认关联" }));
    await screen.findByRole("region", { name: "设计关联回执" });
    expect(api.writeFeatureDesign.mock.calls).toEqual([[{ ...scope, expectedFeatureRevision: 7,
      operationId: expect.any(String), action: { kind: "link", documentId: target.id,
        documentPlanningProjectId: target.planningProjectId, expectedDocumentRevision: 5 } }]]);
  });

  it("候选读取失败保留搜索词，重试后才显示真实空结果", async () => {
    let failed = false;
    api.queryFeatureDesigns.mockImplementation(async (request: FeatureDesignQuery) => {
      if (request.mode === "candidates" && request.query === "不存在" && !failed) {
        failed = true; throw new Error("查询中断");
      }
      return page();
    });
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog("关联已有设计");
    fireEvent.change(dialog.getByRole("textbox", { name: "搜索设计" }), { target: { value: "不存在" } });
    await userEvent.click(dialog.getByRole("button", { name: "搜索" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("查询中断");
    expect(dialog.queryByText("没有找到匹配的设计。")).toBeNull();
    expect((dialog.getByRole("button", { name: "确认关联" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(dialog.getByRole("button", { name: "重试" }));
    await dialog.findByText("没有找到匹配的设计。");
    expect((dialog.getByRole("textbox", { name: "搜索设计" }) as HTMLInputElement).value).toBe("不存在");
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
  });

  it("列表加载失败可重试，真实空列表才显示空态；归档页仍能打开历史画布", async () => {
    const archived = design({ status: "archived", linkId: "previous", readOnly: true });
    api.queryFeatureDesigns.mockRejectedValueOnce(new Error("设计查询失败")).mockResolvedValue(page([archived]));
    api.collabVisualWorkspaceGet.mockResolvedValue({ ...archived, workspaceProjectId: scope.workspaceProjectId,
      projectId: archived.planningProjectId, authoringMode: "manual", sourceContent: '{"pages":[]}' });
    render(<FeatureDesignLinks {...props} readOnly />);
    expect((await screen.findByRole("alert")).textContent).toContain("设计查询失败");
    expect(screen.queryByText("此功能暂无关联设计。")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "重试" }));
    await userEvent.click(await screen.findByRole("button", { name: "只读预览：" + archived.title }));
    const preview = within(await screen.findByRole("dialog", { name: "设计只读预览" }));
    // 预览内容由 Preview 内部动态 import VisualViewer 后渲染，jsdom 首次加载常超过默认 1s 等待。
    expect(await preview.findByText(archived.title, {}, { timeout: 10000 })).toBeTruthy();
    expect(preview.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(api.collabVisualWorkspaceGet).toHaveBeenCalledWith(scope.workspaceProjectId, archived.id);
    expect(screen.queryByRole("button", { name: "关联已有设计" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建设计" })).toBeNull();
    expect(useUiStore.getState().workspaceVisualFocusRequest).toBeNull();
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
  });

  it("归档功能保留旧列表时，同根另一可写计划中的设计已被解除关联，禁止读取正文", async () => {
    const doc = design({ planningProjectId: "active-plan", planningProjectName: "当前研发计划",
      status: "draft", linkId: "link-before-removal", readOnly: true });
    let relationExists = true;
    api.queryFeatureDesigns.mockImplementation(async () => page(relationExists ? [doc] : []));
    render(<FeatureDesignLinks {...props} readOnly />);
    const preview = await screen.findByRole("button", { name: "只读预览：" + doc.title });
    relationExists = false;
    await userEvent.click(preview);
    expect((await screen.findByRole("alert")).textContent).toContain("关联已变更");
    expect(api.queryFeatureDesigns).toHaveBeenLastCalledWith({ ...scope, mode: "linked", documentId: doc.id, page: 1, pageSize: 1 });
    expect(api.collabVisualWorkspaceGet).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "设计只读预览" })).toBeNull();
    expect(useUiStore.getState().workspaceVisualFocusRequest).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "刷新关联设计" }));
    await screen.findByText("此功能暂无关联设计。");
  });

  it("回执归属错误或通信中断都不能显示成功，找回时复用整个原请求", async () => {
    const original = design({ title: props.featureTitle });
    api.writeFeatureDesign.mockRejectedValueOnce(new Error("连接中断"))
      .mockResolvedValueOnce({ ...receipt(original), featureId: "feature-unrelated" })
      .mockResolvedValueOnce(receipt(original, true));
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("连接中断");
    expect((dialog.getByRole("textbox", { name: "设计标题" }) as HTMLInputElement).disabled).toBe(true);
    await userEvent.click(dialog.getByRole("button", { name: "重试并找回保存结果" }));
    expect((await dialog.findByRole("alert")).textContent).toContain("回执与所选对象不一致");
    expect(screen.queryByRole("region", { name: "设计关联回执" })).toBeNull();
    await userEvent.click(dialog.getByRole("button", { name: "重试并找回保存结果" }));
    const result = await screen.findByRole("region", { name: "设计关联回执" });
    expect(result.textContent).toContain("已找回保存回执");
    const [initial, retry, final] = api.writeFeatureDesign.mock.calls;
    expect(initial[0].operationId).toBeTruthy();
    expect(retry).toEqual(initial);
    expect(final).toEqual(initial);
  });

  it("修订冲突后保留草稿、重读确切功能，并由用户重新确认最新修订", async () => {
    api.writeFeatureDesign.mockRejectedValueOnce(new AppError("功能已变更", { code: "CONFLICT" }))
      .mockResolvedValueOnce(receipt(design({ title: "保留标题" })));
    api.queryLifecycleObject.mockResolvedValue(planningDetail({ item: { ...feature, nativeRevision: 8 } }));
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog();
    fireEvent.change(dialog.getByRole("textbox", { name: "设计标题" }), { target: { value: "保留标题" } });
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    await userEvent.click(await dialog.findByRole("button", { name: "重新核对功能并保留草稿" }));
    await dialog.findByText(/已重读功能.*8/);
    expect(api.queryLifecycleObject).toHaveBeenCalledWith(feature.ref);
    expect(api.writeFeatureDesign).toHaveBeenCalledTimes(1);
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    await screen.findByRole("region", { name: "设计关联回执" });
    const [old, fresh] = api.writeFeatureDesign.mock.calls.map(([request]) => request as FeatureDesignWrite);
    expect(fresh.action).toEqual(old.action);
    expect(fresh.operationId).not.toEqual(old.operationId);
    expect(fresh.expectedFeatureRevision).toBe(8);
  });

  it("原请求回执缺失后又报告关系冲突，引导返回来源核对且不发起第二次创建", async () => {
    api.writeFeatureDesign.mockRejectedValueOnce(new Error("回执中断"))
      .mockRejectedValueOnce(new AppError("关系已移除", { code: "CONFLICT" }));
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog();
    await userEvent.click(dialog.getByRole("button", { name: "创建并关联" }));
    await userEvent.click(await dialog.findByRole("button", { name: "重试并找回保存结果" }));
    const back = await dialog.findByRole("button", { name: "返回功能核对" });
    expect((dialog.getByRole("button", { name: "创建并关联" }) as HTMLButtonElement).disabled).toBe(true);
    await userEvent.click(back);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.writeFeatureDesign.mock.calls).toHaveLength(2);
    expect(api.writeFeatureDesign.mock.calls[0]).toEqual(api.writeFeatureDesign.mock.calls[1]);
  });

  it.each(["解除", "同名文档替代", "文档所属计划改变", "同名关系重建"])("画布重开前发现%s，停留在来源并提供刷新", async (change) => {
    const original = design({ linkId: "old-link" });
    const cases: Record<string, FeatureDesignDocument[]> = {
      解除: [], 同名文档替代: [{ ...original, id: "other-doc" }],
      文档所属计划改变: [{ ...original, planningProjectId: "other-plan" }], 同名关系重建: [{ ...original, linkId: "new-link" }],
    };
    api.queryFeatureDesigns.mockResolvedValueOnce(page([original])).mockResolvedValueOnce(page(cases[change]))
      .mockResolvedValueOnce(page([]));
    render(<FeatureDesignLinks {...props} />);
    await userEvent.click(await screen.findByRole("button", { name: "打开设计画布：" + original.title }));
    const error = await screen.findByRole("alert");
    expect(error.textContent).toContain("关联已变更");
    expect(api.queryFeatureDesigns).toHaveBeenLastCalledWith({ ...scope, mode: "linked", documentId: original.id, page: 1, pageSize: 1 });
    expect(useUiStore.getState().workspaceVisualFocusRequest).toBeNull();
    await userEvent.click(within(error).getByRole("button", { name: "刷新关联设计" }));
    await screen.findByText("此功能暂无关联设计。");
    expect(api.writeFeatureDesign).not.toHaveBeenCalled();
  });

  it("切换来源功能后旧查询迟到，界面与画布打开请求都使用新的来源", async () => {
    let finish!: (value: ReturnType<typeof page>) => void;
    api.queryFeatureDesigns.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValue(page([design({ id: "doc-new", title: "新项目画布", linkId: "new-link" })]));
    const view = render(<FeatureDesignLinks {...props} />);
    view.rerender(<FeatureDesignLinks {...props} workspaceProjectId="root-other" planningProjectId="plan-other" featureId="f-other" />);
    await screen.findByText("新项目画布");
    await act(async () => finish(page([design({ title: "过期项目画布" })])));
    expect(screen.queryByText("过期项目画布")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "打开设计画布：新项目画布" }));
    await waitFor(() => expect(useUiStore.getState().workspaceVisualFocusRequest).toMatchObject({ workspaceProjectId: "root-other", documentId: "doc-new" }));
  });
});

describe("功能设计评审", () => {
  const subject = { title: "导出", description: "需求正文", criteria: "可恢复" };
  const base = { subject, state: "unsubmitted", sequence: 0, scopeVersion: "v1", documents: [], history: [], readOnly: false };
  const pending = { ...base, state: "pending", sequence: 1, history: [
    { subject, sequence: 1, actor: "本机", state: "pending", solution: "按批导出", note: "", at: "2026-12-26T12:00:00Z", documents: [] },
  ] };
  it("提交后回读，退回必须有意见，修改后可再次提交", async () => {
    api.queryDesignReview.mockResolvedValueOnce(base).mockResolvedValueOnce(pending).mockResolvedValue({
      ...pending, state: "changes_requested", sequence: 2,
      history: [{ ...pending.history[0], sequence: 2, state: "changes_requested", note: "增加恢复方式" }],
    });
    api.writeDesignReview.mockResolvedValue({ sequence: 1 });
    render(<FeatureDesignLinks {...props} />);
    const dialog = await openDialog("设计与技术方案评审");
    fireEvent.change(await dialog.findByLabelText("技术方案"), { target: { value: "按批导出" } });
    fireEvent.click(dialog.getByText("提交评审"));
    const reject = await dialog.findByRole("button", { name: "退回修改" });
    expect((reject as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText(/评审意见/), { target: { value: "增加恢复方式" } });
    fireEvent.click(reject);
    expect(await dialog.findByText(/上次意见/)).toBeTruthy();
    expect(api.writeDesignReview).toHaveBeenLastCalledWith(expect.objectContaining({
      scope, expectedSequence: 1, action: "reject", note: "增加恢复方式", solution: "",
    }));
    const submit = dialog.getByText("重新提交评审") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText("技术方案"), { target: { value: "按批导出，断点恢复" } });
    expect(submit.disabled).toBe(false);
  });
  it("归档功能只能读取历史", async () => {
    api.queryDesignReview.mockResolvedValue(pending);
    render(<FeatureDesignLinks {...props} readOnly />);
    fireEvent.click(screen.getByRole("button", { name: "查看设计评审" }));
    expect(await screen.findByText(/只读模式/)).toBeTruthy();
    expect(screen.queryByText("确认通过评审")).toBeNull();
    expect(api.writeDesignReview).not.toHaveBeenCalled();
  });
});
