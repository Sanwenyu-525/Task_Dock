// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, Plan } from "../../../../lib/collab";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage, lifecycleRelease } from "./lifecycleFixtures.testHelpers";

const api = vi.hoisted(() => ({ queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), createLifecyclePlan: vi.fn(),
  writeLifecycleIssue: vi.fn(), writeLifecyclePlan: vi.fn(), collabIssueGet: vi.fn(), collabPlanGet: vi.fn(), queryLifecycleReleases: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleReleases: api.queryLifecycleReleases,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), ...api,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet, collabPlanGet: api.collabPlanGet,
}));
import { LifecycleWorkspace } from "./LifecycleWorkspace";

function issue(): Issue {
  return { id: "issue-a", projectId: "plan-a", kind: "tech_debt", title: "技术债清理", description: "可衡量的维护工作",
    impact: "", priority: "P1", status: "open", acceptance: "体积与复杂度有记录", reproSteps: [], expectedResult: null,
    actualResult: null, environment: null, relatedFiles: [], resolution: "", assignee: "", dedupeKey: "", sourceAgent: "",
    sourceSession: "", source: "human", revision: 3, createdBy: "human", updatedBy: "human", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME };
}
function plan(): Plan {
  return { id: "collab-plan-a", projectId: "plan-a", issueId: "issue-a", title: "技术债研发方案", summary: "先度量再整改",
    solutionMd: "分阶段清理", breakdown: [], status: "draft", reviewNote: "", approvedBy: "", approvedAt: null,
    revision: 4, createdBy: "human", updatedBy: "human", createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME };
}
function workspace() {
  return <LifecycleWorkspace workspaceProjectId="root-a" active archived={false} onPlans={vi.fn()} onOpenFeature={vi.fn()} onNotice={vi.fn()} />;
}
beforeEach(() => {
  localStorage.clear(); vi.resetAllMocks();
  api.collabIssueGet.mockResolvedValue({ issue: issue(), links: [], evidence: [], plans: [], evidenceCount: 0 });
  api.collabPlanGet.mockResolvedValue({ plan: plan(), visuals: [], tasks: [], evidence: [] });
});
afterEach(cleanup);

describe("输入到方案和验证的可达路径", () => {
  it("技术债也可添加独立验证记录，按来源 revision 写入并保留普通需求字段", async () => {
    const user = userEvent.setup(); const source = { ...lifecycleItem(), displayKind: "tech_debt", title: "技术债清理",
      actions: [{ id: "attachEvidence", enabled: true }] };
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([source]));
    api.queryLifecycleObject.mockResolvedValue({ item: source, description: "可衡量的维护工作", relations: [], relationsTruncated: false });
    api.writeLifecycleIssue.mockResolvedValue(issue());
    render(workspace());
    await user.click(await screen.findByRole("button", { name: "打开详情：技术债清理" }));
    const detail = await screen.findByRole("dialog", { name: "技术债清理" });
    await user.click(await within(detail).findByRole("button", { name: "添加验证记录" }));
    const action = screen.getByRole("dialog", { name: "添加验证记录" });
    await user.type(within(action).getByRole("textbox", { name: "证据标题" }), "体积与复杂度度量");
    await user.type(within(action).getByRole("textbox", { name: "验证记录" }), "人工确认清理前后指标与回归结果");
    expect(api.writeLifecycleIssue).not.toHaveBeenCalled();
    await user.click(within(action).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.writeLifecycleIssue).toHaveBeenCalledWith(source.ref, 3, { kind: "attachEvidence",
      title: "体积与复杂度度量", evidenceText: "人工确认清理前后指标与回归结果" }));
  });

  it("需求可创建研发方案并直接进入其详情，再编辑解决方案与任务草案", async () => {
    const user = userEvent.setup(); const source = { ...lifecycleItem(), title: "技术债清理", actions: [{ id: "createPlan", enabled: true }] };
    const planned = { ...lifecycleItem("collab_plan", "collab-plan-a", "技术债研发方案"), nativeRevision: 4,
      nativeStatus: { namespace: "collab_plan", value: "draft", label: "草稿" }, actions: [{ id: "editPlan", enabled: true }] };
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([source, planned]));
    api.queryLifecycleObject.mockImplementation(async (ref: EntityRef) => ({ item: ref.kind === "collab_plan" ? planned : source,
      description: "", relations: [], relationsTruncated: false }));
    api.createLifecyclePlan.mockResolvedValue(plan()); api.writeLifecyclePlan.mockResolvedValue(plan());
    render(workspace());
    await user.click(await screen.findByRole("button", { name: "打开详情：技术债清理" }));
    await user.click(await within(await screen.findByRole("dialog", { name: "技术债清理" })).findByRole("button", { name: "创建研发方案" }));
    const create = screen.getByRole("dialog", { name: "创建研发方案" });
    expect(api.createLifecyclePlan).not.toHaveBeenCalled();
    await user.click(within(create).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.createLifecyclePlan).toHaveBeenCalledWith(source.ref, 3));
    const detail = await screen.findByRole("dialog", { name: "技术债研发方案" });
    await user.click(await within(detail).findByRole("button", { name: "编辑方案" }));
    const edit = screen.getByRole("dialog", { name: "编辑方案" });
    const solution = within(edit).getByRole("textbox", { name: "解决方案" });
    await user.clear(solution); await user.type(solution, "先补基线再清理过期逻辑");
    await user.click(within(edit).getByRole("button", { name: "添加任务草案" }));
    await user.type(within(edit).getByRole("textbox", { name: "任务标题" }), "建立基线度量");
    await user.click(within(edit).getByRole("button", { name: "确认" }));
    await waitFor(() => expect(api.writeLifecyclePlan).toHaveBeenCalledWith(planned.ref, 4, {
      kind: "edit", patch: expect.objectContaining({ solutionMd: "先补基线再清理过期逻辑",
        breakdown: [{ title: "建立基线度量", description: "", priority: 0 }] }),
    }));
  });

  it("版本回流需求可精确打开旧来源版本并返回原需求详情", async () => {
    const user = userEvent.setup(); const source = { ...lifecycleItem(), title: "回流改进需求" };
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([source]));
    api.queryLifecycleObject.mockResolvedValue({ item: source, description: "真实回流说明", relations: [], relationsTruncated: false,
      origin: { kind: "release", releaseId: "old-release", version: "0.1.0", problem: "导航待改进", cause: "操作反馈不明显", action: "改善提示" } });
    api.queryLifecycleReleases.mockResolvedValue({ releases: [{ ...lifecycleRelease(), id: "old-release", version: "0.1.0" }],
      deliverables: [], builds: [], readOnly: false, truncated: false, nextBeforeId: null });
    render(workspace());
    await user.click(await screen.findByRole("button", { name: "打开详情：回流改进需求" }));
    const detail = await screen.findByRole("dialog", { name: "回流改进需求" });
    await user.click(within(detail).getByRole("button", { name: "查看来源版本" }));
    await screen.findByRole("heading", { name: "0.1.0 · 草稿" });
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    expect(api.queryLifecycleReleases).toHaveBeenCalledWith("root-a", { releaseId: "old-release" });
    await user.click(screen.getByRole("button", { name: "返回来源需求" }));
    expect(await screen.findByRole("dialog", { name: "回流改进需求" })).toBeTruthy();
  });
});
