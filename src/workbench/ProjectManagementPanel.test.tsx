/**
 * @vitest-environment jsdom
 */
//! 项目管理页（01 页）状态机、三视图从属结构、能力资源状态区分与只读边界测试。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const bridge = vi.hoisted(() => ({
  projectHubGetProject: vi.fn(),
  projectHubResourceCandidates: vi.fn(),
  projectHubResourceLink: vi.fn(),
  projectHubResourceLinks: vi.fn(),
  projectHubResourceUnlink: vi.fn(),
  projectHubResourceValidate: vi.fn(),
}));

vi.mock("../lib/bridge", () => bridge);
// 计划编辑器按需挂载：测试只验证入口联动，不拉整条规划 UI。
vi.mock("../components/roadmap/PlanningWorkspace", () => ({
  default: () => <div data-testid="planning-stub" />,
}));

import type { ProjectHubSnapshot, WorkspaceProject } from "../lib/bridge";
import { useUiStore } from "../store/useUiStore";
import ProjectManagementPanel from "./ProjectManagementPanel";

const STAMP = "2026-12-02T09:00:00+00:00";

function makeProject(over: Partial<WorkspaceProject> = {}): WorkspaceProject {
  return {
    id: "p1",
    name: "小说 A",
    kind: "novel",
    status: "active",
    rootPath: "D:\\Novel\\A",
    rootExists: true,
    devProjectId: null,
    devProjectExists: false,
    devProjectName: null,
    note: "初稿阶段",
    itemCount: 0,
    taskLinkCount: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function makeSnapshot(over: Partial<ProjectHubSnapshot> = {}): ProjectHubSnapshot {
  return {
    project: {
      id: "p1",
      name: "小说 A",
      kind: "novel",
      status: "active",
      description: "一部长篇连载",
      goal: "完成第一卷长篇",
      targetDate: "2027-01-01",
      activePlanId: "plan-1",
      createdAt: STAMP,
      updatedAt: STAMP,
      revision: 3,
      phaseCount: 1,
      taskCount: 2,
      completedTaskCount: 1,
      capabilityCount: 1,
      capabilityGapCount: 0,
      deliverableCount: 1,
    },
    planId: "plan-1",
    goals: [
      {
        id: "g1",
        parentId: null,
        title: "完成第一卷",
        note: "",
        kind: "primary",
        metric: "10 万字",
        targetValue: 10,
        unit: "万字",
        status: "active",
        source: "manual",
        sortOrder: 0,
      },
    ],
    phases: [
      {
        id: "ph1",
        name: "开局阶段",
        description: "序章与主角登场",
        targetDate: "2026-12-31",
        startDate: "2026-12-01",
        sortOrder: 0,
        taskCount: 2,
        completedTaskCount: 1,
        featureCount: 2,
        completedFeatureCount: 1,
      },
    ],
    milestones: [
      {
        id: "m1",
        name: "卷一完结节点",
        description: "",
        targetDate: "2026-12-20",
        phaseId: "ph1",
        sortOrder: 0,
        featureCount: 1,
        completedFeatureCount: 0,
      },
    ],
    features: [
      {
        id: "f1",
        title: "主角登场功能",
        description: "",
        status: "in_progress",
        priority: "high",
        milestoneId: "ph1",
        acceptanceCriteria: "",
        targetDate: null,
        sortOrder: 0,
      },
    ],
    capabilities: [
      {
        id: "c1-row",
        capabilityId: "cap-1",
        name: "长篇叙事",
        category: "craft",
        description: "持续叙事能力",
        mastery: "proficient",
        necessity: "required",
        targetLevel: "expert",
        assessmentLevel: "basic",
        status: "gap",
        impact: "影响主线节奏",
        alternative: "模板辅助",
        phaseId: null,
        resourceCount: 2,
        availableResourceCount: 1,
        verifiedResourceCount: 2,
      },
    ],
    tasks: [],
    deliverables: [
      {
        id: "d1",
        title: "卷一大纲",
        kind: "outline",
        status: "accepted",
        phaseId: "ph1",
        targetPath: "outlines/vol1.md",
        externalUrl: "",
        evidence: "评审通过",
        producedAt: "2026-12-01",
        acceptedAt: "2026-12-02",
      },
    ],
    events: [],
    risks: ["配角线节奏拖沓"],
    ...over,
  };
}

function makeLink(over: Partial<Record<string, unknown>> = {}) {
  return {
    id: "lk1",
    projectId: "p1",
    scope: "project",
    capabilityId: "cap-1",
    capabilityName: "长篇叙事",
    resourceKind: "knowledge",
    resourceId: "kb-1",
    label: "写作手册",
    availability: "available",
    detail: "知识库可读",
    lastCheckedAt: STAMP,
    createdAt: STAMP,
    ...over,
  };
}

function renderPanel(over: { project?: WorkspaceProject; archived?: boolean } = {}) {
  const onNotice = vi.fn();
  const onSwitchModule = vi.fn();
  const view = render(
    <ProjectManagementPanel
      project={over.project ?? makeProject()}
      archived={over.archived ?? false}
      onNotice={onNotice}
      onSwitchModule={onSwitchModule}
    />,
  );
  return { view, onNotice, onSwitchModule };
}

beforeEach(() => {
  vi.clearAllMocks();
  useUiStore.setState({ roadmapFocusRequest: null });
});

afterEach(() => {
  cleanup();
});

describe("项目管理页", () => {
  it("首次加载成功：展示三视图标签与真实目标摘要", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();

    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());
    expect(screen.getByRole("tab", { name: "目标与计划" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "能力与资源" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "交付与验收" })).toBeTruthy();
    // 阻塞项来自快照 risks，不伪造统计。
    expect(screen.getByText("配角线节奏拖沓")).toBeTruthy();
  });

  it("首次加载失败：错误态 + 重试，不呈现为空列表", async () => {
    bridge.projectHubGetProject.mockRejectedValue(new Error("快照读取失败"));
    renderPanel();

    const state = await screen.findByTestId("pm-snapshot-error");
    expect(state.getAttribute("role")).toBe("alert");
    expect(state.textContent ?? "").toContain("快照读取失败");

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("快照返回 null：归入页面错误态与重试，不解引用空值、不冒充空快照", async () => {
    bridge.projectHubGetProject.mockResolvedValue(null);
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);
    renderPanel();

    const state = await screen.findByTestId("pm-snapshot-error");
    expect(state.getAttribute("role")).toBe("alert");
    expect(state.textContent ?? "").toContain("项目快照返回为空");
    expect(screen.queryByText("完成第一卷长篇")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(bridge.projectHubGetProject).toHaveBeenCalledTimes(2);
  });

  it("后台刷新失败：保留上次成功数据，只叠加 stale-error 提示", async () => {
    bridge.projectHubGetProject
      .mockResolvedValueOnce(makeSnapshot())
      .mockRejectedValueOnce(new Error("网络中断"));
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    const stale = await screen.findByTestId("pm-snapshot-stale-error");
    expect(stale.textContent ?? "").toContain("网络中断");
    // 旧数据仍在视图里，没有被清空成空态。
    expect(screen.getByText("完成第一卷长篇")).toBeTruthy();
  });

  it("切换项目：清空上一项目快照，不闪现旧项目数据", async () => {
    bridge.projectHubGetProject.mockResolvedValueOnce(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    const { view } = renderPanel();
    await waitFor(() => expect(screen.getByText("完成第一卷长篇")).toBeTruthy());

    let pendingResolve: (value: ProjectHubSnapshot) => void = () => {};
    const pending = new Promise<ProjectHubSnapshot>((resolve) => {
      pendingResolve = resolve;
    });
    bridge.projectHubGetProject.mockReturnValueOnce(pending);

    view.rerender(
      <ProjectManagementPanel
        project={makeProject({ id: "p2", name: "小说 B" })}
        archived={false}
        onNotice={vi.fn()}
        onSwitchModule={vi.fn()}
      />,
    );

    await waitFor(() =>
      expect(screen.queryByText("完成第一卷长篇")).toBeNull(),
    );
    expect(screen.getAllByRole("status").length).toBeGreaterThan(0);

    await act(async () => {
      pendingResolve(makeSnapshot({ project: { ...makeSnapshot().project, id: "p2" } }));
    });
    await waitFor(() => expect(bridge.projectHubGetProject).toHaveBeenCalledWith("p2"));
  });

  it("目标与计划：阶段详情从属所选阶段，里程碑与功能归在阶段下", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getAllByText("开局阶段").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: /开局阶段/ }));
    expect(await screen.findByText("卷一完结节点")).toBeTruthy();
    expect(screen.getAllByText("主角登场功能").length).toBeGreaterThan(0);
  });

  it("编辑模式复用 PlanningWorkspace，不另建表单", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    await waitFor(() => expect(screen.getAllByText("开局阶段").length).toBeGreaterThan(0));

    fireEvent.click(screen.getByRole("button", { name: "编辑阶段与功能" }));
    expect(await screen.findByTestId("planning-stub")).toBeTruthy();
  });

  it("能力与资源：可用 / 部分可用 / 不可用 / 已失效 / 未校验 为不同状态", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "可用手册", availability: "available", detail: "知识库可读" }),
      makeLink({ id: "lk2", label: "部分素材", availability: "partial", detail: "部分片段缺失" }),
      makeLink({
        id: "lk3",
        label: "已禁用来源",
        availability: "unavailable",
        detail: "知识库已被禁用",
      }),
      makeLink({
        id: "lk4",
        label: "已删除资源",
        availability: "unavailable",
        detail: "资源不在当前项目可见范围内（可能已删除或作用域变化）",
      }),
      makeLink({
        id: "lk5",
        label: "待校验资源",
        availability: "unknown",
        detail: "",
        lastCheckedAt: null,
      }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    await waitFor(() => expect(screen.getByText("可用手册")).toBeTruthy());
    expect(screen.getByText("可用")).toBeTruthy();
    expect(screen.getByText("部分可用")).toBeTruthy();
    expect(screen.getByText("不可用")).toBeTruthy();
    expect(screen.getByText("已失效")).toBeTruthy();
    expect(screen.getByText("未校验")).toBeTruthy();
  });

  it("未关联与读取失败是不同状态：候选/关联分别报错且保留语义", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockRejectedValue(new Error("候选清单读取失败"));

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));

    const noLink = await screen.findByTestId("pm-capability-no-link");
    expect(noLink.textContent ?? "").toContain("该能力还没有关联资源");

    const candidatesError = await screen.findByTestId("pm-candidates-error");
    expect(candidatesError.textContent ?? "").toContain("候选清单读取失败");
  });

  it("关联资源：调用真实绑定命令，携带能力与资源类型", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([
      { kind: "knowledge", id: "kb-9", label: "新素材库", scope: "project", availability: "unknown", detail: "" },
    ]);

    const { onNotice } = renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("新素材库")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /关联/ }));
    await waitFor(() =>
      expect(bridge.projectHubResourceLink).toHaveBeenCalledWith("p1", {
        capabilityId: "cap-1",
        resourceKind: "knowledge",
        resourceId: "kb-9",
      }),
    );
    expect(onNotice).toHaveBeenCalledWith("ok", expect.stringContaining("已关联"));
  });

  it("解除关联与可用性校验：只操作关联，不删除资源本体", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "写作手册", scope: "project" }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("写作手册")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: /解除/ }));
    await waitFor(() => expect(bridge.projectHubResourceUnlink).toHaveBeenCalledWith("p1", "lk1"));

    fireEvent.click(screen.getByRole("button", { name: "校验" }));
    await waitFor(() => expect(bridge.projectHubResourceValidate).toHaveBeenCalledWith("p1", "lk1"));
  });

  it("归档只读：关联 / 解除 / 校验与下拉全部禁用", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([
      makeLink({ id: "lk1", label: "写作手册", scope: "project" }),
    ]);
    bridge.projectHubResourceCandidates.mockResolvedValue([
      { kind: "knowledge", id: "kb-9", label: "新素材库", scope: "project", availability: "unknown", detail: "" },
    ]);

    renderPanel({ archived: true });
    fireEvent.click(screen.getByRole("tab", { name: "能力与资源" }));
    await waitFor(() => expect(screen.getByText("写作手册")).toBeTruthy());

    expect((screen.getByRole("button", { name: "校验" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /解除/ }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /关联/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("交付与验收：只读台账，不出现写操作按钮；空交付物走真实空态", async () => {
    bridge.projectHubGetProject.mockResolvedValue(makeSnapshot());
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));

    await waitFor(() => expect(screen.getByText("卷一大纲")).toBeTruthy());
    expect(screen.queryByRole("button", { name: /新增|上传|验收|拒绝/ })).toBeNull();
  });

  it("交付物为空：真实空态，不把失败渲染成 0 行表格", async () => {
    bridge.projectHubGetProject.mockResolvedValue(
      makeSnapshot({ deliverables: [], project: { ...makeSnapshot().project, deliverableCount: 0 } }),
    );
    bridge.projectHubResourceLinks.mockResolvedValue([]);
    bridge.projectHubResourceCandidates.mockResolvedValue([]);

    renderPanel();
    fireEvent.click(screen.getByRole("tab", { name: "交付与验收" }));

    await waitFor(() => expect(screen.getByTestId("pm-delivery-empty")).toBeTruthy());
  });
});
