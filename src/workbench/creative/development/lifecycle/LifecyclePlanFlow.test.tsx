// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Issue, Plan } from "../../../../lib/collab";
import type { EntityRef } from "../../../../lib/developmentLifecycle";
import { FIXTURE_TIME, lifecycleItem, lifecyclePage, lifecycleRelease } from "./lifecycleFixtures.testHelpers";
vi.mock("../../../../lib/bridge", async (original) => ({
  ...await original<typeof import("../../../../lib/bridge")>(),
  projectHubGetProject: async () => { throw new Error("通用项目快照暂不可用"); },
}));

const api = vi.hoisted(() => ({ queryLifecycleItems: vi.fn(), queryLifecycleObject: vi.fn(), createLifecyclePlan: vi.fn(),
  writeLifecycleIssue: vi.fn(), writeLifecyclePlan: vi.fn(), collabIssueGet: vi.fn(), collabPlanGet: vi.fn(), queryLifecycleReleases: vi.fn(), writeLifecycleRelease: vi.fn() }));
vi.mock("../../../../lib/developmentLifecycleDelivery", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycleDelivery")>(), queryLifecycleReleases: api.queryLifecycleReleases,
  writeLifecycleRelease: api.writeLifecycleRelease,
}));
vi.mock("../../../../lib/developmentLifecycle", async (original) => ({
  ...await original<typeof import("../../../../lib/developmentLifecycle")>(), ...api,
}));
vi.mock("../../../../lib/collab", async (original) => ({
  ...await original<typeof import("../../../../lib/collab")>(), collabIssueGet: api.collabIssueGet, collabPlanGet: api.collabPlanGet,
}));
import type { WorkspaceProject } from "../../../../lib/bridge";
import ProjectManagementPanel from "../../../ProjectManagementPanel";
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
  it.each(["重新核对成功", "重新核对失败"] as const)("真实研发管理一级Tab往返保留版本未保存草稿：%s", async (outcome) => {
    const user = userEvent.setup();
    const release = lifecycleRelease();
    const snapshot = { releases: [release], deliverables: [], builds: [], truncated: false, readOnly: false, nextBeforeId: null };
    let finish!: (value: typeof snapshot) => void;
    let fail!: (error: Error) => void;
    const pending = new Promise<typeof snapshot>((resolve, reject) => { finish = resolve; fail = reject; });
    let probeCount = 0;
    api.queryLifecycleReleases.mockImplementation(() => ++probeCount === 2 ? pending : Promise.resolve(snapshot));
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([lifecycleItem("feature", "feature-a", "预览功能")]));
    const project: WorkspaceProject = {
      id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
      devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
      createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME,
    };
    const view = render(<ProjectManagementPanel project={project} archived={false} onNotice={vi.fn()} />);
    try {
      await user.click(screen.getByRole("tab", { name: "版本与发布" }));
      await user.click(await screen.findByRole("button", { name: release.version }));
      const edit = screen.getByRole("button", { name: "维护版本草稿" });
      await waitFor(() => expect(edit).toHaveProperty("disabled", false));
      await user.click(edit);
      const version = screen.getByRole("textbox", { name: "版本号" });
      const notes = screen.getByRole("textbox", { name: "变更说明" });
      await user.clear(version); await user.type(version, "0.6.1-未保存");
      await user.clear(notes); await user.type(notes, "切走前手工填写的说明");
      expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false);
      // 一级Tab实际驱动 visited group 的隐藏/再激活；不直接改 ReleasesView.revision。
      await user.click(screen.getByRole("tab", { name: "工作项" }));
      expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");
      expect(screen.queryByRole("textbox", { name: "版本号" })).toBeNull();
      await user.click(screen.getByRole("tab", { name: "版本与发布" }));
      await waitFor(() => expect(api.queryLifecycleReleases).toHaveBeenCalledTimes(2));
      if (outcome === "重新核对失败") await act(async () => { fail(new Error("版本库暂不可用")); await pending.catch(() => undefined); });
      expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", "0.6.1-未保存");
      expect(screen.getByRole("textbox", { name: "变更说明" })).toHaveProperty("value", "切走前手工填写的说明");
      expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
      expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
      if (outcome === "重新核对成功") await act(async () => { finish(snapshot); await pending; });
      else await user.click(within(screen.getByRole("region", { name: "编辑版本清单" })).getByRole("button", { name: "重试读取版本" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false));
      expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", "0.6.1-未保存");
      expect(screen.getByRole("textbox", { name: "变更说明" })).toHaveProperty("value", "切走前手工填写的说明");
    } finally {
      view.unmount();
      finish(snapshot);
    }
  });

  it.each(["revision", "published", "readOnly"] as const)("版本草稿返回时按最新%s门禁禁止旧修订/权限写入", async (change) => {
    const user = userEvent.setup();
    const release = lifecycleRelease();
    const original = { releases: [release], deliverables: [], builds: [], truncated: false, readOnly: false, nextBeforeId: null };
    const latest = { ...release, revision: release.revision + 1,
      status: change === "published" ? "published" as const : release.status };
    const refreshed = { ...original, releases: [latest], readOnly: change === "readOnly" };
    let probes = 0;
    api.queryLifecycleReleases.mockImplementation(async () => ++probes === 1 ? original : refreshed);
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([lifecycleItem("feature", "feature-a", "预览功能")]));
    api.writeLifecycleRelease.mockResolvedValue(release.id);
    const project: WorkspaceProject = { id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
      devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
      createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME };
    const view = render(<ProjectManagementPanel project={project} archived={false} onNotice={vi.fn()} />);
    await user.click(screen.getByRole("tab", { name: "版本与发布" }));
    await user.click(await screen.findByRole("button", { name: release.version }));
    const edit = screen.getByRole("button", { name: "维护版本草稿" });
    await waitFor(() => expect(edit).toHaveProperty("disabled", false));
    await user.click(edit);
    const version = screen.getByRole("textbox", { name: "版本号" });
    await user.clear(version); await user.type(version, "0.6.1-核对版本");
    await user.click(screen.getByRole("tab", { name: "工作项" }));
    await user.click(screen.getByRole("tab", { name: "版本与发布" }));
    await waitFor(() => expect(api.queryLifecycleReleases).toHaveBeenCalledTimes(2));
    expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("value", "0.6.1-核对版本");
    expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "保存版本清单" }));
    expect(api.writeLifecycleRelease).not.toHaveBeenCalled();
    if (change === "revision") {
      await user.click(await screen.findByRole("button", { name: "读取最新版本并保留草稿" }));
      await waitFor(() => expect(screen.getByRole("button", { name: "保存版本清单" })).toHaveProperty("disabled", false));
      await user.click(screen.getByRole("button", { name: "保存版本清单" }));
      expect(api.writeLifecycleRelease).toHaveBeenCalledWith("root-a", expect.objectContaining({ releaseId: release.id,
        expectedRevision: latest.revision, version: "0.6.1-核对版本" }));
    } else if (change === "published") {
      expect(screen.getByText(/版本已不再是草稿/)).toBeTruthy();
    } else {
      expect(screen.getByRole("textbox", { name: "版本号" })).toHaveProperty("disabled", true);
    }
    // 同一版本 ID 可存在于另一 scope 的测试夹具；真实 ProjectManagementPanel 不能带过去旧输入。
    api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }) => ({ ...lifecyclePage([]), workspaceProjectId, plans: [] }));
    view.rerender(<ProjectManagementPanel project={{ ...project, id: "root-b", name: "另一项目" }} archived={false} onNotice={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.queryByRole("textbox", { name: "版本号" })).toBeNull();
  });
  it("技术债也可添加独立验证记录，按来源 revision 写入并保留普通需求字段", async () => {
    const user = userEvent.setup(); const source = { ...lifecycleItem(), displayKind: "tech_debt", title: "技术债清理",
      actions: [{ id: "attachEvidence", enabled: true }] };
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([source]));
    api.queryLifecycleObject.mockResolvedValue({ item: source, description: "可衡量的维护工作", relations: [], relationsTruncated: false });
    api.writeLifecycleIssue.mockResolvedValue(issue());
    render(workspace());
    await user.click(await screen.findByRole("button", { name: "展开详情：技术债清理" }));
    await user.click(await within(screen.getByRole("region", { name: "行内工作项详情" })).findByRole("button", { name: "打开完整详情" }));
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
    await user.click(await screen.findByRole("button", { name: "展开详情：技术债清理" }));
    await user.click(await within(screen.getByRole("region", { name: "行内工作项详情" })).findByRole("button", { name: "打开完整详情" }));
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
    const project: WorkspaceProject = {
      id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
      devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
      createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME,
    };
    const pref = "task-dock:lifecycle:root-a:managementView";
    localStorage.setItem(pref, "workItems");
    const view = render(<ProjectManagementPanel project={project} archived={false} onNotice={vi.fn()} />);
    const search = () => screen.getByLabelText("搜索工作项") as HTMLInputElement;
    fireEvent.change(search(), { target: { value: "回流改进" } });
    await waitFor(() => expect(api.queryLifecycleItems).toHaveBeenCalledWith(expect.objectContaining({ query: "回流改进" })));

    await user.click(await screen.findByRole("button", { name: "展开详情：回流改进需求" }));
    await user.click(await within(screen.getByRole("region", { name: "行内工作项详情" })).findByRole("button", { name: "打开完整详情" }));
    const detail = await screen.findByRole("dialog", { name: "回流改进需求" });
    await user.click(within(detail).getByRole("button", { name: "查看来源版本" }));
    await screen.findByRole("heading", { name: "0.1.0 · 草稿" });
    expect(screen.getByRole("tab", { name: "版本与发布" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByRole("region", { name: "工作项详情" })).toBeNull();
    expect(api.queryLifecycleReleases).toHaveBeenCalledWith("root-a", { releaseId: "old-release" });
    await user.click(screen.getByRole("button", { name: "返回来源需求" }));
    expect(await screen.findByRole("dialog", { name: "回流改进需求" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("combobox", { name: "工作项视图" }).textContent).toContain("列表");
    expect(search().value).toBe("回流改进");
    expect(await screen.findByRole("region", { name: "行内工作项详情" })).toBeTruthy();
    expect(localStorage.getItem(pref)).toBe("workItems");

    // 重走精确定位，再主动选择当前版本页。仅用户主动点击才写入首选业务页。
    const restored = screen.getByRole("dialog", { name: "回流改进需求" });
    await user.click(within(restored).getByRole("button", { name: "查看来源版本" }));
    await screen.findByRole("heading", { name: "0.1.0 · 草稿" });
    const releasesTab = screen.getByRole("tab", { name: "版本与发布" });
    expect(localStorage.getItem(pref)).toBe("workItems");
    await user.click(releasesTab);
    expect(localStorage.getItem(pref)).toBe("releases");

    // 同组件直接切换项目，任何已打开的精确版本/返回句柄都不得带到另一项目。
    const other = { ...project, id: "root-b", name: "另一研发项目" };
    api.queryLifecycleItems.mockImplementation(async ({ workspaceProjectId }) => ({
      ...lifecyclePage([]), workspaceProjectId, plans: [],
    }));
    view.rerender(<ProjectManagementPanel project={other} archived={false} onNotice={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: "工作项" }).getAttribute("aria-selected")).toBe("true"));
    expect(screen.queryByRole("button", { name: "返回来源需求" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "0.1.0 · 草稿" })).toBeNull();
    expect(api.queryLifecycleReleases.mock.calls.some(([root, options]) => root === "root-b" && options?.releaseId)).toBe(false);
    expect(localStorage.getItem("task-dock:lifecycle:root-b:managementView")).toBeNull();
  });

  it("外部通用版本入口的新请求不会继承上一次精确来源版本及返回句柄", async () => {
    const user = userEvent.setup(); const source = { ...lifecycleItem(), title: "旧版本回流需求" };
    api.queryLifecycleItems.mockResolvedValue(lifecyclePage([source]));
    api.queryLifecycleObject.mockResolvedValue({ item: source, description: "真实回流说明", relations: [], relationsTruncated: false,
      origin: { kind: "release", releaseId: "old-release", version: "0.1.0", problem: "导航待改进", cause: "操作反馈不明显", action: "改善提示" } });
    const old = { ...lifecycleRelease(), id: "old-release", version: "0.1.0" };
    const latest = { ...lifecycleRelease(), id: "latest-release", version: "1.0.0" };
    api.queryLifecycleReleases.mockImplementation(async (_root, options) => ({
      releases: options?.releaseId === old.id ? [old] : [latest], deliverables: [], builds: [], readOnly: false, truncated: false, nextBeforeId: null,
    }));
    const project: WorkspaceProject = {
      id: "root-a", name: "研发项目", kind: "development", status: "active", rootPath: "", rootExists: false,
      devProjectId: null, devProjectExists: false, devProjectName: null, note: "", itemCount: 0, taskLinkCount: 0,
      createdAt: FIXTURE_TIME, updatedAt: FIXTURE_TIME,
    };
    const notice = vi.fn(); const pref = "task-dock:lifecycle:root-a:managementView";
    localStorage.setItem(pref, "workItems");
    const view = render(<ProjectManagementPanel project={project} archived={false} onNotice={notice} />);
    await user.click(await screen.findByRole("button", { name: "展开详情：旧版本回流需求" }));
    await user.click(await within(screen.getByRole("region", { name: "行内工作项详情" })).findByRole("button", { name: "打开完整详情" }));
    const detail = await screen.findByRole("dialog", { name: "旧版本回流需求" });
    await user.click(within(detail).getByRole("button", { name: "查看来源版本" }));
    await screen.findByRole("heading", { name: "0.1.0 · 草稿" });
    expect(screen.getByRole("button", { name: "返回来源需求" })).toBeTruthy();
    expect(localStorage.getItem(pref)).toBe("workItems");

    // 用户随后从概览打开通用版本管理，而不是再次请求这个旧版本。
    view.rerender(<ProjectManagementPanel project={project} archived={false} onNotice={notice}
      viewRequest={{ projectId: project.id, token: 101, view: "releases" }} />);
    await screen.findByRole("button", { name: "1.0.0" });
    expect(screen.queryByRole("heading", { name: "0.1.0 · 草稿" })).toBeNull();
    expect(screen.queryByRole("button", { name: "返回来源需求" })).toBeNull();
    expect(api.queryLifecycleReleases).toHaveBeenLastCalledWith("root-a", { beforeId: undefined });
    expect(localStorage.getItem(pref)).toBe("workItems");
    await user.click(screen.getByRole("tab", { name: "版本与发布" }));
    expect(localStorage.getItem(pref)).toBe("releases");
  });
});
