//! 项目工作空间「项目管理」公共模块（ADR-0027，2026-12-01）。
//!
//! ## 定位
//! 项目工作空间是项目生命周期的唯一操作入口；本模块承接原先「项目中枢」里
//! **已经真实实现**的能力，而不是复制一套新业务：
//!
//! | 子视图 | 真实数据来源 | 能力边界 |
//! |---|---|---|
//! | 目标与计划 | `project_hub_get_project` 快照（项目根目标/目标日期/描述、
//! `project_goals`、阶段、里程碑、功能）+ `PlanningWorkspace` | 摘要只读；计划编辑复用原组件 |
//! | 能力与资源 | `project_hub_resource_*` 五条命令（`capability_resource_links`） | 真实绑定/解绑/校验 |
//! | 交付与验收 | 快照里的 `project_deliverables` | **只读**：当前没有写入 API |
//!
//! ## 三条硬约束
//! 1. **不混身份**：`projectId` 永远是 `workspace_projects.id`；`planId` 只来自快照的
//!    `planId`（`planning_projects.id`），不互相冒充。
//! 2. **不伪造写能力**：交付物没有写入服务，界面只展示既有数据并说明只读；
//!    结构化 `project_goals` 没有独立 CRUD，只做摘要。
//! 3. **不串项目**：快照请求带代际号，返回 `project.id` 必须等于请求的 projectId；
//!    切项目立即清空旧数据，迟到响应丢弃。
//!
//! 能力资源（`capability_resource_links`）与工作空间资源（`workspace_resource_links`）
//! 是两套语义，本模块只碰前者；笔记 / Agent 会话 / 外部产物仍在项目资源卡与设置里。

import { useCallback, useEffect, lazy, Suspense, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  CircleDashed,
  FolderOpen,
  KanbanSquare,
  Layers,
  ListChecks,
  Loader2,
  Plus,
  Target,
  Unlink,
} from "lucide-react";

import {
  projectHubGetProject,
  projectHubResourceCandidates,
  projectHubResourceLink,
  projectHubResourceLinks,
  projectHubResourceUnlink,
  projectHubResourceValidate,
  type ProjectHubResourceCandidate,
  type ProjectHubResourceLink,
  type ProjectHubSnapshot,
  type WorkspaceProject,
} from "../lib/bridge";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";
import { errorMessage } from "../lib/errors";
import { formatLocalizedDateTime } from "../i18n/format";
import { useUiStore } from "../store/useUiStore";
import { SectionTabs, Select, WorkspaceState } from "../components/ui";
import ProjectPlanContainers from "./ProjectPlanContainers";
import "./ProjectManagementPanel.css";

/**
 * 计划编辑器按需加载（`docs/ON_DEMAND_LOADING.md`）。
 *
 * `PlanningWorkspace` 会连带拉起 ProjectsView / PlanningEditors / 功能看板等
 * 整条规划 UI；它只在「目标与计划 → 编辑阶段与功能」时才会真正挂载，
 * 因此不做静态 import，避免每个项目的每个工作空间页面都为它付启动成本。
 */
const PlanningWorkspace = lazy(() => import("../components/roadmap/PlanningWorkspace"));

export type ProjectManagementView = "plan" | "capability" | "delivery";
export type ProjectManagementNoticeKind = "ok" | "error" | "info";

/** 快照加载阶段：首次在途 / 就绪 / 首次失败。后台刷新不经过这三个状态。 */
type SnapshotPhase = "loading" | "ready" | "error";

const VIEW_TABS: {
  key: ProjectManagementView;
  label: string;
  icon: typeof Target;
}[] = [
  { key: "plan", label: "目标与计划", icon: Target },
  { key: "capability", label: "能力与资源", icon: Boxes },
  { key: "delivery", label: "交付与验收", icon: ListChecks },
];

const FEATURE_COLUMNS: { key: string; label: string }[] = [
  { key: "planned", label: "待开始" },
  { key: "in_progress", label: "进行中" },
  { key: "review", label: "评审中" },
  { key: "completed", label: "已完成" },
  { key: "blocked", label: "受阻" },
  { key: "paused", label: "已暂停" },
];

function necessityLabel(value: string): string {
  return { required: "必需", recommended: "推荐", optional: "可选" }[value] ?? value;
}

function masteryLabel(value: string): string {
  return {
    expert: "专家",
    proficient: "熟练",
    basic: "基础",
    learning: "学习中",
    none: "缺失",
    unknown: "待评估",
  }[value] ?? value;
}

function resourceKindLabel(value: string): string {
  return {
    knowledge: "知识库",
    skill: "Skill",
    mcp: "MCP",
    agent: "Agent",
    tool: "工具",
    template: "模板",
    workflow: "工作流",
  }[value] ?? value;
}

/** 阶段派生状态：已完成 / 进行中 / 未开始（顺序上第一个未完成阶段记为进行中）。 */
type PhaseStatus = "completed" | "current" | "upcoming";

const PHASE_STATUS_META: Record<PhaseStatus, { label: string; badge: string }> = {
  completed: { label: "已完成", badge: "ws-badge-available" },
  current: { label: "进行中", badge: "ws-badge-limited" },
  upcoming: { label: "未开始", badge: "ws-badge-soft" },
};

function phaseProgress(phase: ProjectHubSnapshot["phases"][number]): { total: number; done: number } {
  if (phase.featureCount > 0) return { total: phase.featureCount, done: phase.completedFeatureCount };
  return { total: phase.taskCount, done: phase.completedTaskCount };
}

function derivePhaseStatuses(phases: ProjectHubSnapshot["phases"]): Map<string, PhaseStatus> {
  const map = new Map<string, PhaseStatus>();
  const ordered = [...phases].sort((a, b) => a.sortOrder - b.sortOrder);
  let currentAssigned = false;
  for (const phase of ordered) {
    const { total, done } = phaseProgress(phase);
    if (total > 0 && done >= total) {
      map.set(phase.id, "completed");
    } else if (!currentAssigned) {
      map.set(phase.id, "current");
      currentAssigned = true;
    } else {
      map.set(phase.id, "upcoming");
    }
  }
  return map;
}

/**
 * 资源可用性细分状态。后端 `availability` 只有
 * `available / partial / unavailable / unknown`；「已失效」是 `unavailable` 里
 * 探测依据明确指向「资源不在当前项目可见范围（已删除或作用域变化）」的子集，
 * 与「已禁用 / 连接失败 / 来源缺失」的不可用区分表达。
 */
type AvailabilityState = "available" | "partial" | "unavailable" | "expired" | "unknown";

const AVAILABILITY_META: Record<AvailabilityState, { label: string; badge: string }> = {
  available: { label: "可用", badge: "ws-badge-available" },
  partial: { label: "部分可用", badge: "ws-badge-limited" },
  unavailable: { label: "不可用", badge: "ws-badge-unavailable" },
  expired: { label: "已失效", badge: "ws-badge-unavailable" },
  unknown: { label: "未校验", badge: "ws-badge-soft" },
};

function resolveAvailabilityState(availability: string, detail: string): AvailabilityState {
  if (
    availability === "unavailable" &&
    /不在当前项目可见范围|已删除|作用域变化/.test(detail)
  ) {
    return "expired";
  }
  const known: AvailabilityState[] = ["available", "partial", "unavailable", "unknown"];
  return known.includes(availability as AvailabilityState)
    ? (availability as AvailabilityState)
    : "unknown";
}

function capabilityResourceSummary(capability: ProjectHubSnapshot["capabilities"][number]): string {
  if (capability.resourceCount === 0) return "没有关联资源";
  if (capability.verifiedResourceCount === 0) {
    return `已关联 ${capability.resourceCount} 个资源，尚未校验可用性`;
  }
  return `${capability.availableResourceCount}/${capability.resourceCount} 个资源可用`;
}

export interface ProjectManagementPanelProps {
  project: WorkspaceProject;
  archived: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
  /** 跳到其他模块（如项目设置）；不传则按钮不出现。 */
  onSwitchModule?: (module: WorkspaceModuleId) => void;
  /** 外部一次性定位：token 变化时切到指定子视图。 */
  viewRequest?: { token: number; view: ProjectManagementView } | null;
}

export default function ProjectManagementPanel({
  project,
  archived,
  onNotice,
  onSwitchModule,
  viewRequest = null,
}: ProjectManagementPanelProps) {
  const projectId = project.id;
  const [snapshot, setSnapshot] = useState<ProjectHubSnapshot | null>(null);
  const [phase, setPhase] = useState<SnapshotPhase>("loading");
  /** 首次加载失败原因；与后台刷新失败（staleError）分开。 */
  const [firstError, setFirstError] = useState<string | null>(null);
  /** 后台刷新失败：保留上次成功快照，只叠加过期提示。 */
  const [staleError, setStaleError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState<ProjectManagementView>("plan");
  const [planMode, setPlanMode] = useState<"summary" | "edit" | "exact">("summary");
  /** 手动刷新：重取一次快照（不轮询）。 */
  const [reloadToken, setReloadToken] = useState(0);

  const loadSeq = useRef(0);
  const mountedRef = useRef(true);
  const snapshotRef = useRef<ProjectHubSnapshot | null>(null);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  // ── 快照加载：代际 + 归属校验；后台刷新保留旧数据 ─────────────────────
  const reload = useCallback(async (id: string) => {
    const seq = ++loadSeq.current;
    const hadSnapshot = snapshotRef.current !== null;
    if (hadSnapshot) {
      // 已有成功视图：后台刷新不清空、不闪屏，只挂轻量刷新态。
      setRefreshing(true);
      setStaleError(null);
    } else {
      setPhase("loading");
      setFirstError(null);
    }
    try {
      const next = await projectHubGetProject(id);
      if (!mountedRef.current || seq !== loadSeq.current || projectIdRef.current !== id) return;
      // 命令兑现 null/undefined（或缺 project）：按主数据失败处理，交 catch 同一路径落错误与重试，
      // 不解引用空值，也不用空对象冒充成功快照。
      if (next == null || next.project == null) {
        throw new Error("项目快照返回为空");
      }
      if (next.project.id !== id) {
        // 一致性错误不落地：宁可如实报错，也不用错项目数据渲染。
        const message = "项目快照与请求的项目不一致，请重试";
        if (snapshotRef.current) setStaleError(message);
        else {
          setPhase("error");
          setFirstError(message);
        }
        return;
      }
      snapshotRef.current = next;
      setSnapshot(next);
      setPhase("ready");
      setFirstError(null);
      setStaleError(null);
    } catch (cause) {
      if (!mountedRef.current || seq !== loadSeq.current || projectIdRef.current !== id) return;
      const message = errorMessage(cause);
      if (snapshotRef.current) {
        // 刷新失败：保留上次成功数据，提示正在显示旧数据，不降级为空态。
        setStaleError(message);
      } else {
        setPhase("error");
        setFirstError(message);
      }
    } finally {
      if (seq === loadSeq.current) setRefreshing(false);
    }
  }, []);

  // 项目切换：清空上一项目的快照、错误与界面选择，避免旧项目数据闪现。
  useEffect(() => {
    loadSeq.current += 1;
    snapshotRef.current = null;
    setSnapshot(null);
    setPhase("loading");
    setFirstError(null);
    setStaleError(null);
    setRefreshing(false);
    setView("plan");
    setPlanMode("summary");
  }, [projectId]);

  useEffect(() => {
    mountedRef.current = true;
    void reload(projectId);
    return () => {
      mountedRef.current = false;
      loadSeq.current += 1;
    };
  }, [projectId, reloadToken, reload]);

  // 外部定位请求：token 变化时切视图；只消费 token，不重复执行。
  const requestToken = viewRequest?.token ?? 0;
  const requestView = viewRequest?.view;
  useEffect(() => {
    if (!requestView) return;
    setView(requestView);
  }, [requestToken, requestView]);

  /**
   * 旧 roadmap 深链仍用 `roadmapFocusRequest` 携带功能/里程碑定位：
   * 该意图由 `PlanningWorkspace` 消费，必须先把计划编辑器挂起来。
   * 这里只做「有在途定位就展开编辑」的联动，不复制定位逻辑。
   */
  const roadmapFocusRequest = useUiStore((s) => s.roadmapFocusRequest);
  useEffect(() => {
    if (!roadmapFocusRequest) return;
    if (roadmapFocusRequest.projectId !== projectId) return;
    setView("plan");
    setPlanMode(roadmapFocusRequest.planId ? "exact" : "edit");
  }, [roadmapFocusRequest, projectId]);

  // 快照归属二次校验：只有 project.id 与当前 projectId 一致才允许渲染。
  const active = snapshot?.project.id === projectId ? snapshot : null;
  const phases = active?.phases ?? [];
  const milestones = active?.milestones ?? [];
  const features = active?.features ?? [];
  const busy = phase === "loading" || refreshing;

  return (
    <section className="pm-panel" aria-label="项目管理">
      <header className="pm-head">
        <div className="pm-head-title">
          <Target size={16} aria-hidden="true" />
          <h2>项目管理</h2>
          {archived ? <span className="ws-badge ws-badge-unavailable">只读</span> : null}
        </div>
        <div className="pm-head-meta">
          {active ? (
            <span className="ws-meta">
              阶段 {phases.length} · 里程碑 {milestones.length} · 功能 {features.length}
            </span>
          ) : phase === "loading" ? (
            <span className="ws-meta" role="status">
              <Loader2 size={12} className="ws-spin" /> 正在读取项目快照…
            </span>
          ) : null}
          {refreshing ? (
            <span className="ws-meta" role="status">
              <Loader2 size={12} className="ws-spin" /> 正在更新…
            </span>
          ) : null}
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            disabled={busy}
            onClick={() => setReloadToken((n) => n + 1)}
          >
            {refreshing ? "更新中…" : "刷新"}
          </button>
        </div>
      </header>

      {firstError ? (
        <WorkspaceState
          kind="error"
          title="项目快照读取失败"
          hint={firstError}
          action={
            <button
              type="button"
              className="ws-btn"
              onClick={() => setReloadToken((n) => n + 1)}
            >
              重试
            </button>
          }
          testId="pm-snapshot-error"
        />
      ) : null}

      {!firstError && staleError ? (
        <WorkspaceState
          kind="stale-error"
          title="更新失败，正在显示上次数据"
          hint={staleError}
          action={
            <button
              type="button"
              className="ws-btn"
              onClick={() => setReloadToken((n) => n + 1)}
            >
              重新读取
            </button>
          }
          testId="pm-snapshot-stale-error"
        />
      ) : null}

      <SectionTabs
        items={VIEW_TABS.map((tab) => ({
          id: tab.key,
          label: tab.label,
          icon: tab.icon,
        }))}
        activeId={view}
        onChange={(id) => setView(id as ProjectManagementView)}
        aria-label="项目管理视图"
        idPrefix="pm"
      />

      <div
        id={`pm-panel-${view}`}
        role="tabpanel"
        aria-labelledby={`pm-tab-${view}`}
        className="pm-view"
      >
        {view === "plan" ? (
          <PlanView
            snapshot={active}
            loading={phase === "loading" && !active}
            planMode={planMode}
            onPlanMode={setPlanMode}
            onSwitchModule={onSwitchModule}
            onRetry={() => setReloadToken((n) => n + 1)}
            planContainers={active ? <ProjectPlanContainers projectId={projectId} projectRevision={active.project.revision}
              activePlanId={active.project.activePlanId} readOnly={archived || active.project.status === "archived"}
              refreshToken={reloadToken} onRefreshSnapshot={() => reload(projectId)} /> : null}
          />
        ) : null}

        {view === "capability" ? (
          <CapabilityView
            projectId={projectId}
            snapshot={active}
            loading={phase === "loading" && !active}
            archived={archived}
            onNotice={onNotice}
            onRetry={() => setReloadToken((n) => n + 1)}
          />
        ) : null}

        {view === "delivery" ? (
          <DeliveryView
            snapshot={active}
            loading={phase === "loading" && !active}
            onRetry={() => setReloadToken((n) => n + 1)}
          />
        ) : null}
      </div>
    </section>
  );
}

// ── 子视图一：目标与计划 ────────────────────────────────────────────────

function PlanView({
  snapshot,
  loading,
  planMode,
  onPlanMode,
  onSwitchModule,
  onRetry,
  planContainers,
}: {
  snapshot: ProjectHubSnapshot | null;
  loading: boolean;
  planMode: "summary" | "edit" | "exact";
  onPlanMode: (mode: "summary" | "edit") => void;
  onSwitchModule?: (module: WorkspaceModuleId) => void;
  onRetry: () => void;
  planContainers: React.ReactNode;
}) {
  const [selectedPhaseId, setSelectedPhaseId] = useState<string | null>(null);

  const orderedPhases = useMemo(
    () => (snapshot ? [...snapshot.phases].sort((a, b) => a.sortOrder - b.sortOrder) : []),
    [snapshot],
  );
  const phaseStatuses = useMemo(() => derivePhaseStatuses(orderedPhases), [orderedPhases]);
  const activePhaseId =
    selectedPhaseId && orderedPhases.some((p) => p.id === selectedPhaseId)
      ? selectedPhaseId
      : orderedPhases[0]?.id ?? null;
  const activePhase = orderedPhases.find((p) => p.id === activePhaseId) ?? null;
  const phaseMilestones = useMemo(
    () => (snapshot && activePhaseId ? snapshot.milestones.filter((m) => m.phaseId === activePhaseId) : []),
    [snapshot, activePhaseId],
  );
  const phaseFeatures = useMemo(
    () => (snapshot && activePhaseId ? snapshot.features.filter((f) => f.milestoneId === activePhaseId) : []),
    [snapshot, activePhaseId],
  );

  if (loading && !snapshot) {
    return <WorkspaceState kind="loading" title="正在读取项目目标与计划" density="inline" />;
  }
  if (!snapshot) {
    return (
      <WorkspaceState
        kind="no-data"
        title="还没有可展示的项目快照"
        hint="项目根读取成功后才显示目标、阶段与计划摘要。"
        action={
          <button type="button" className="ws-btn" onClick={onRetry}>
            重新读取
          </button>
        }
        testId="pm-plan-no-snapshot"
      />
    );
  }

  const {
    project: root,
    goals,
    phases: allPhases,
    milestones: allMilestones,
    features: allFeatures,
    events,
    planId,
    risks,
  } = snapshot;
  const hasPlan = Boolean(root.activePlanId && planId);

  return (
    <div className="pm-plan">
      <section className="pm-section" aria-label="项目根目标">
        <h3>项目目标</h3>
        <div className="ws-fact-list">
          <div className="ws-fact">
            <span>项目目标</span>
            <strong>{root.goal || "还没有写项目目标"}</strong>
          </div>
          <div className="ws-fact">
            <span>目标日期</span>
            <strong>{root.targetDate || "未设置"}</strong>
          </div>
          <div className="ws-fact">
            <span>项目描述</span>
            <span className="ws-path" data-tip={root.description || undefined}>
              {root.description || "未填写"}
            </span>
          </div>
          <div className="ws-fact">
            <span>生命周期</span>
            <strong>{root.status === "archived" ? "已归档（只读）" : "进行中"}</strong>
          </div>
        </div>
        <p className="ws-meta">
          目标、描述与目标日期属于项目根（`workspace_projects`），在本模块只读摘要。
        </p>
        {onSwitchModule ? (
          <div>
            <button type="button" className="ws-btn" onClick={() => onSwitchModule("settings")}>
              去项目设置修改目标资料
            </button>
          </div>
        ) : null}
      </section>

      <section className="pm-section" aria-label="结构化项目目标">
        <h3>
          <Target size={14} aria-hidden="true" /> 结构化目标
        </h3>
        {goals.length === 0 ? (
          <p className="ws-meta">
            还没有结构化目标。目标条目在创建项目时写入（`project_goals`），当前没有独立的编辑命令，
            因此这里只读。
          </p>
        ) : (
          <ul className="pm-list">
            {goals.map((goal) => (
              <li key={goal.id}>
                <span className="ws-badge">{goal.status === "achieved" ? "已达成" : "进行中"}</span>
                <span className="ws-flex">{goal.title}</span>
                {goal.metric ? <span className="ws-meta">{goal.metric}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {risks.length > 0 ? (
        <section className="pm-section" aria-label="阻塞项">
          <h3>
            <AlertTriangle size={14} aria-hidden="true" /> 当前阻塞
          </h3>
          <ul className="pm-list warn">
            {risks.slice(0, 5).map((risk) => (
              <li key={risk}>{risk}</li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="pm-section" aria-label="当前计划">
        <div className="pm-section-head">
          <h3>
            <Layers size={14} aria-hidden="true" /> 当前计划
          </h3>
          {hasPlan ? (
            <div className="pm-mode-switch" role="group" aria-label="规划视图">
              <button
                type="button"
                className={`ws-btn ws-btn-quiet ${planMode === "summary" ? "ws-btn-primary" : ""}`}
                aria-pressed={planMode === "summary"}
                onClick={() => onPlanMode("summary")}
              >
                摘要
              </button>
              <button
                type="button"
                className={`ws-btn ws-btn-quiet ${planMode !== "summary" ? "ws-btn-primary" : ""}`}
                aria-pressed={planMode !== "summary"}
                onClick={() => onPlanMode("edit")}
              >
                编辑阶段与功能
              </button>
            </div>
          ) : null}
        </div>

        {planContainers}
        {/* Exact navigation may reveal an inactive plan without making it active. */}
        {!hasPlan && planMode !== "exact" ? (
          <WorkspaceState
            kind="prerequisite"
            title="项目还没有可用的计划"
            hint="项目根没有当前计划。可激活本项目已有的计划，或明确创建一个新计划。"
            testId="pm-plan-no-plan"
          />
        ) : planMode !== "summary" ? (
          <section className="pm-embed" aria-label="规划编辑（复用 PlanningWorkspace）">
            {/* 全局 projectId 仍是 workspace_projects.id；planId 由 PlanningWorkspace
                自己按项目根快照解析，不在这里传第二套项目上下文。 */}
            <Suspense
              fallback={
                <WorkspaceState kind="loading" title="正在加载计划编辑器" density="inline" />
              }
            >
              <PlanningWorkspace initialPlanId={planId} />
            </Suspense>
          </section>
        ) : (
          <>
            <div className="ws-fact-list">
              <div className="ws-fact">
                <span>计划 ID</span>
                <strong className="ws-fact-num">{planId!.slice(0, 8)}…</strong>
              </div>
              <div className="ws-fact">
                <span>阶段 / 里程碑 / 功能</span>
                <strong>
                  {allPhases.length} / {allMilestones.length} / {allFeatures.length}
                </strong>
              </div>
            </div>

            {orderedPhases.length === 0 ? (
              <p className="ws-meta">
                计划里还没有阶段。进入「编辑阶段与功能」后在规划编辑器补充；这里不提供第二套编辑器。
              </p>
            ) : (
              <div className="pm-phases-grid">
                <nav className="pm-phase-track" aria-label="阶段列表">
                  {orderedPhases.map((phase) => {
                    const status = phaseStatuses.get(phase.id) ?? "upcoming";
                    const meta = PHASE_STATUS_META[status];
                    const { total, done } = phaseProgress(phase);
                    const activeRow = phase.id === activePhaseId;
                    return (
                      <button
                        type="button"
                        key={phase.id}
                        className={`pm-phase-track-item${activeRow ? " is-active" : ""}`}
                        aria-pressed={activeRow}
                        onClick={() => setSelectedPhaseId(phase.id)}
                      >
                        <span className="pm-phase-track-head">
                          <span className="ws-flex">{phase.name}</span>
                          <span className={`ws-badge ${meta.badge}`}>{meta.label}</span>
                        </span>
                        <span className="ws-meta">
                          {total > 0 ? `功能/任务 ${done}/${total}` : "待评估"}
                          {phase.targetDate ? ` · 目标 ${phase.targetDate}` : ""}
                        </span>
                      </button>
                    );
                  })}
                </nav>

                <section className="pm-phase-detail" aria-label="阶段详情" aria-live="polite">
                  {activePhase ? (
                    <>
                      <div className="pm-phase-detail-head">
                        <h4>{activePhase.name}</h4>
                        <span className="ws-meta">
                          {activePhase.targetDate ? `目标 ${activePhase.targetDate}` : "未设目标日期"}
                          {activePhase.startDate ? ` · 开始 ${activePhase.startDate}` : ""}
                        </span>
                      </div>
                      {activePhase.description ? <p className="ws-meta">{activePhase.description}</p> : null}

                      <div className="pm-phase-group">
                        <h5>关联里程碑（{phaseMilestones.length}）</h5>
                        {phaseMilestones.length === 0 ? (
                          <p className="ws-meta">该阶段还没有关联里程碑。</p>
                        ) : (
                          <ul className="pm-list">
                            {phaseMilestones.map((milestone) => (
                              <li key={milestone.id}>
                                <CircleDashed size={12} aria-hidden="true" />
                                <span className="ws-flex">{milestone.name}</span>
                                {milestone.targetDate ? (
                                  <span className="ws-meta">{milestone.targetDate}</span>
                                ) : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div className="pm-phase-group">
                        <h5>阶段功能（{phaseFeatures.length}）</h5>
                        {phaseFeatures.length === 0 ? (
                          <p className="ws-meta">该阶段还没有登记功能。</p>
                        ) : (
                          <ul className="pm-list">
                            {phaseFeatures.map((feature) => (
                              <li key={feature.id}>
                                <span className="ws-flex" title={feature.description || undefined}>
                                  {feature.title}
                                </span>
                                {feature.priority ? <span className="ws-badge">{feature.priority}</span> : null}
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </>
                  ) : (
                    <WorkspaceState kind="no-selection" title="选择一个阶段查看详情" density="block" />
                  )}
                </section>
              </div>
            )}
          </>
        )}
      </section>

      {planMode === "summary" && allFeatures.length > 0 ? (
        <section className="pm-section" aria-label="功能看板摘要">
          <h3>
            <KanbanSquare size={14} aria-hidden="true" /> 功能看板摘要
          </h3>
          <div className="pm-board">
            {FEATURE_COLUMNS.map((column) => {
              const items = allFeatures.filter((feature) => feature.status === column.key);
              if (items.length === 0) return null;
              return (
                <div className="pm-board-col" key={column.key}>
                  <h4>
                    {column.label}（{items.length}）
                  </h4>
                  <ul className="pm-list">
                    {items.slice(0, 6).map((feature) => (
                      <li key={feature.id}>
                        <span className="ws-flex" title={feature.description || undefined}>
                          {feature.title}
                        </span>
                        {feature.priority ? <span className="ws-badge">{feature.priority}</span> : null}
                      </li>
                    ))}
                  </ul>
                  {items.length > 6 ? (
                    <p className="ws-meta">另有 {items.length - 6} 项，在规划编辑器里查看。</p>
                  ) : null}
                </div>
              );
            })}
          </div>
          <p className="ws-meta">
            看板只是 `planning_features` 的只读摘要，不是第二套功能存储；修改请走规划编辑器。
          </p>
        </section>
      ) : null}

      {events.length === 0 ? null : (
        <section className="pm-section" aria-label="最近活动">
          <h3>最近活动</h3>
          <p className="ws-meta">
            项目事件来自同一份 `project_events` 快照，不是第二套活动日志；只展示最近 6 条。
          </p>
          <ul className="pm-list">
            {events.slice(0, 6).map((event) => (
              <li key={event.id}>
                <span className="ws-flex" title={event.summary}>
                  {event.summary || event.kind}
                </span>
                <span className="ws-meta">{event.createdAt.slice(0, 10)}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="ws-meta">
        最近更新：{formatLocalizedDateTime(root.updatedAt)} · 项目根 revision {root.revision}
        （计划 revision 独立计数，两者不可互换）
      </p>
    </div>
  );
}

// ── 子视图二：能力与资源 ────────────────────────────────────────────────

function CapabilityView({
  projectId,
  snapshot,
  loading,
  archived,
  onNotice,
  onRetry,
}: {
  projectId: string;
  snapshot: ProjectHubSnapshot | null;
  loading: boolean;
  archived: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
  onRetry: () => void;
}) {
  const [selectedCapabilityId, setSelectedCapabilityId] = useState<string | null>(null);

  const activeCapability = useMemo(() => {
    if (!snapshot) return null;
    return (
      snapshot.capabilities.find((c) => c.capabilityId === selectedCapabilityId) ??
      snapshot.capabilities[0] ??
      null
    );
  }, [snapshot, selectedCapabilityId]);

  if (loading && !snapshot) {
    return <WorkspaceState kind="loading" title="正在读取能力与资源" density="inline" />;
  }
  if (!snapshot) {
    return (
      <WorkspaceState
        kind="no-data"
        title="还没有可展示的项目快照"
        hint="能力需求与资源可用性来自项目根快照。"
        action={
          <button type="button" className="ws-btn" onClick={onRetry}>
            重新读取
          </button>
        }
      />
    );
  }

  return (
    <div className="pm-capability-grid">
      <aside className="pm-cap-list-pane" aria-label="能力清单">
        <h3>
          <Boxes size={14} aria-hidden="true" /> 能力需求与缺口
        </h3>
        {snapshot.capabilities.length === 0 ? (
          <p className="ws-meta">
            还没有能力需求。能力需求在创建项目时按目标推断并落库（`project_capability_requirements`），
            当前没有独立的编辑命令。
          </p>
        ) : (
          <div className="pm-cap-list">
            {snapshot.capabilities.map((capability) => {
              const level =
                capability.assessmentLevel && capability.assessmentLevel !== "unknown"
                  ? capability.assessmentLevel
                  : capability.mastery;
              const activeRow = capability.capabilityId === activeCapability?.capabilityId;
              return (
                <button
                  type="button"
                  key={capability.id}
                  className={`pm-cap${activeRow ? " is-active" : ""}`}
                  aria-pressed={activeRow}
                  onClick={() => setSelectedCapabilityId(capability.capabilityId)}
                >
                  <span className="pm-cap-head">
                    <strong>{capability.name}</strong>
                    <span className="ws-badge">{necessityLabel(capability.necessity)}</span>
                  </span>
                  <span className="ws-meta">
                    {level && level !== "unknown" ? masteryLabel(level) : "掌握程度待评估"}
                    {capability.category ? ` · ${capability.category}` : ""}
                  </span>
                  <span className="ws-meta">{capabilityResourceSummary(capability)}</span>
                  {capability.impact ? (
                    <small className="ws-meta">影响：{capability.impact}</small>
                  ) : null}
                </button>
              );
            })}
          </div>
        )}
      </aside>

      <ResourceSection
        projectId={projectId}
        capabilities={snapshot.capabilities}
        activeCapability={activeCapability}
        archived={archived}
        onNotice={onNotice}
      />
    </div>
  );
}

/**
 * 能力 ↔ 资源关联：真实读写。
 *
 * 只使用 `project_hub_resource_*`（`capability_resource_links`）：
 * 解绑只删除关联，不删除知识库 / Skill / MCP / Agent / 工作流本体。
 * 关联清单与候选清单是两组独立辅助数据，各自保留上次成功结果，互不拖垮。
 */
function ResourceSection({
  projectId,
  capabilities,
  activeCapability,
  archived,
  onNotice,
}: {
  projectId: string;
  capabilities: ProjectHubSnapshot["capabilities"];
  activeCapability: ProjectHubSnapshot["capabilities"][number] | null;
  archived: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
}) {
  const [links, setLinks] = useState<ProjectHubResourceLink[]>([]);
  const [linksLoading, setLinksLoading] = useState(false);
  const [linksError, setLinksError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<ProjectHubResourceCandidate[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [bindKind, setBindKind] = useState<string>("knowledge");
  const [bindCapabilityId, setBindCapabilityId] = useState<string>("");
  const linksSeq = useRef(0);
  const candidatesSeq = useRef(0);
  const projectIdRef = useRef(projectId);
  projectIdRef.current = projectId;

  const loadLinks = useCallback(async () => {
    const seq = ++linksSeq.current;
    setLinksLoading(true);
    setLinksError(null);
    try {
      const rows = await projectHubResourceLinks(projectId);
      if (seq !== linksSeq.current || projectIdRef.current !== projectId) return;
      if (!Array.isArray(rows)) {
        setLinksError("关联清单返回为空");
        return;
      }
      setLinks(rows);
    } catch (cause) {
      if (seq !== linksSeq.current || projectIdRef.current !== projectId) return;
      // 失败不是「没有资源」：保留上次成功清单，只给出可区分的错误态。
      setLinksError(errorMessage(cause));
    } finally {
      if (seq === linksSeq.current) setLinksLoading(false);
    }
  }, [projectId]);

  const loadCandidates = useCallback(async () => {
    const seq = ++candidatesSeq.current;
    setCandidatesLoading(true);
    setCandidatesError(null);
    try {
      const rows = await projectHubResourceCandidates(projectId, bindKind);
      if (seq !== candidatesSeq.current || projectIdRef.current !== projectId) return;
      if (!Array.isArray(rows)) {
        setCandidatesError("候选清单返回为空");
        return;
      }
      setCandidates(rows);
    } catch (cause) {
      if (seq !== candidatesSeq.current || projectIdRef.current !== projectId) return;
      setCandidatesError(errorMessage(cause));
    } finally {
      if (seq === candidatesSeq.current) setCandidatesLoading(false);
    }
  }, [projectId, bindKind]);

  useEffect(() => {
    void loadLinks();
  }, [loadLinks]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  // 项目切换：清掉上一项目的关联与候选，避免旧数据残留（首载不触发）。
  const prevProjectIdRef = useRef(projectId);
  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    linksSeq.current += 1;
    candidatesSeq.current += 1;
    setLinks([]);
    setLinksError(null);
    setCandidates([]);
    setCandidatesError(null);
    setBusyKey(null);
  }, [projectId]);

  const guardArchived = useCallback(() => {
    if (!archived) return false;
    onNotice("error", "项目已归档：请先恢复为进行中，再修改能力资源");
    return true;
  }, [archived, onNotice]);

  const bind = async (resourceId: string) => {
    if (guardArchived()) return;
    const capabilityId = bindCapabilityId || activeCapability?.capabilityId || capabilities[0]?.capabilityId;
    if (!capabilityId) {
      onNotice("error", "项目还没有能力需求，无法把资源绑定到能力");
      return;
    }
    const key = `bind:${resourceId}`;
    setBusyKey(key);
    try {
      await projectHubResourceLink(projectId, { capabilityId, resourceKind: bindKind, resourceId });
      if (projectIdRef.current !== projectId) return;
      await Promise.all([loadLinks(), loadCandidates()]);
      onNotice("ok", "资源已关联到能力（共享资源只建立关系，不复制本体）");
    } catch (cause) {
      onNotice("error", `关联失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const unlink = async (linkId: string) => {
    if (guardArchived()) return;
    const key = `unlink:${linkId}`;
    setBusyKey(key);
    try {
      await projectHubResourceUnlink(projectId, linkId);
      if (projectIdRef.current !== projectId) return;
      await loadLinks();
      onNotice("ok", "已解除关联（资源本体未删除）");
    } catch (cause) {
      onNotice("error", `解除关联失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const validate = async (linkId: string) => {
    if (guardArchived()) return;
    const key = `validate:${linkId}`;
    setBusyKey(key);
    try {
      await projectHubResourceValidate(projectId, linkId);
      if (projectIdRef.current !== projectId) return;
      await loadLinks();
      onNotice("ok", "可用性校验完成");
    } catch (cause) {
      // 校验失败要如实报错，不能伪装成 unavailable 或空列表。
      onNotice("error", `可用性校验失败：${errorMessage(cause)}`);
    } finally {
      if (projectIdRef.current === projectId) setBusyKey(null);
    }
  };

  const detailLinks = activeCapability
    ? links.filter((link) => link.capabilityId === activeCapability.capabilityId)
    : [];
  const activeCapabilityId = activeCapability?.capabilityId ?? "";

  return (
    <section className="pm-cap-detail-pane" aria-label="资源关联详情">
      {activeCapability ? (
        <div className="pm-cap-detail-head">
          <h4>{activeCapability.name}</h4>
          <p className="ws-meta">
            {activeCapability.description || "暂无能力说明"}
            {activeCapability.alternative ? ` · 备选：${activeCapability.alternative}` : ""}
          </p>
        </div>
      ) : (
        <WorkspaceState kind="no-selection" title="选择一项能力查看资源关联" density="block" />
      )}

      {linksError ? (
        <WorkspaceState
          kind="error"
          title="资源关联读取失败"
          hint={linksError}
          action={
            <button type="button" className="ws-btn" onClick={() => void loadLinks()}>
              重试
            </button>
          }
          testId="pm-resource-error"
        />
      ) : null}

      {!linksError && activeCapability ? (
        linksLoading && links.length === 0 ? (
          <p className="ws-meta" role="status">
            <Loader2 size={12} className="ws-spin" /> 正在读取关联资源…
          </p>
        ) : detailLinks.length === 0 ? (
          <WorkspaceState
            kind="no-selection"
            title="该能力还没有关联资源"
            hint="未关联不等于不可用：可在下方候选清单中选择知识库、Skill、MCP、Agent 或工作流建立关联。"
            testId="pm-capability-no-link"
          />
        ) : (
          <ul className="pm-list pm-resource-list">
            {detailLinks.map((link) => {
              const availability = resolveAvailabilityState(link.availability, link.detail);
              const meta = AVAILABILITY_META[availability];
              const busyThis =
                busyKey === `validate:${link.id}` || busyKey === `unlink:${link.id}`;
              return (
                <li key={link.id}>
                  <span className="ws-badge">{resourceKindLabel(link.resourceKind)}</span>
                  <span className="ws-flex">{link.label || link.resourceId}</span>
                  {link.scope === "global" ? <span className="ws-badge">共享</span> : null}
                  <span className={`ws-badge ${meta.badge}`}>{meta.label}</span>
                  <span className="ws-meta">
                    {link.capabilityName}
                    {link.lastCheckedAt ? ` · 校验于 ${link.lastCheckedAt.slice(0, 10)}` : " · 尚未校验"}
                    {link.detail ? ` · ${link.detail}` : ""}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    disabled={archived || busyThis}
                    onClick={() => void validate(link.id)}
                  >
                    校验
                  </button>
                  {/* 共享关联对其他项目可见，但解除权只属于创建者：不展示注定 403 的按钮。 */}
                  {link.projectId === projectId ? (
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      disabled={archived || busyThis}
                      onClick={() => void unlink(link.id)}
                    >
                      <Unlink size={12} aria-hidden="true" /> 解除
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )
      ) : null}

      <div className="pm-bind">
        <div className="field">
          <span>资源类型</span>
          <Select
            block
            ariaLabel="资源类型"
            value={bindKind}
            options={["knowledge", "skill", "mcp", "agent", "workflow"].map((kind) => ({
              value: kind,
              label: resourceKindLabel(kind),
            }))}
            onChange={(kind) => setBindKind(kind)}
            disabled={archived}
          />
        </div>
        <div className="field">
          <span>关联到能力</span>
          <Select
            block
            ariaLabel="关联到能力"
            value={bindCapabilityId || activeCapabilityId}
            options={[
              ...capabilities.map((capability) => ({
                value: capability.capabilityId,
                label: capability.name,
              })),
            ]}
            onChange={(capabilityId) => setBindCapabilityId(capabilityId)}
            disabled={archived}
          />
        </div>
      </div>

      {candidatesError ? (
        <WorkspaceState
          kind="error"
          title="候选资源读取失败"
          hint={candidatesError}
          action={
            <button type="button" className="ws-btn" onClick={() => void loadCandidates()}>
              重试
            </button>
          }
          testId="pm-candidates-error"
        />
      ) : null}

      {!candidatesError &&
        (candidatesLoading && candidates.length === 0 ? (
          <p className="ws-meta" role="status">
            <Loader2 size={12} className="ws-spin" /> 正在读取可关联资源…
          </p>
        ) : candidates.length === 0 ? (
          <p className="ws-meta">
            没有可关联的资源：{resourceKindLabel(bindKind)} 资源库当前为空，或都被过滤在当前项目作用域外。
          </p>
        ) : (
          <ul className="pm-list">
            {candidates.map((candidate) => {
              const availability = resolveAvailabilityState(candidate.availability, candidate.detail);
              return (
                <li key={`${candidate.kind}:${candidate.id}`}>
                  <span className="ws-flex">{candidate.label}</span>
                  <span className="ws-meta">
                    {resourceKindLabel(candidate.kind)} · {candidate.scope === "project" ? "项目内" : "全局"} ·{" "}
                    {AVAILABILITY_META[availability].label}
                  </span>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    disabled={archived || capabilities.length === 0 || busyKey === `bind:${candidate.id}`}
                    onClick={() => void bind(candidate.id)}
                  >
                    <Plus size={12} aria-hidden="true" /> 关联
                  </button>
                </li>
              );
            })}
          </ul>
        ))}

      <p className="ws-meta">
        这里的关联是「项目能力 ← 知识库 / Skill / MCP / Agent / 工作流」（`capability_resource_links`）。
        项目现场使用的笔记、Agent 会话与外部产物属于 `workspace_resource_links`，在项目设置与
        项目资源卡里维护，两者不合并。
      </p>
    </section>
  );
}

// ── 子视图三：交付与验收（只读）─────────────────────────────────────────

const DELIVERY_STATUS_LABELS: Record<string, string> = {
  accepted: "已验收",
  produced: "已产出",
  draft: "草稿",
  rejected: "已驳回",
};

function DeliveryView({
  snapshot,
  loading,
  onRetry,
}: {
  snapshot: ProjectHubSnapshot | null;
  loading: boolean;
  onRetry: () => void;
}) {
  if (loading && !snapshot) {
    return <WorkspaceState kind="loading" title="正在读取交付物" density="inline" />;
  }
  if (!snapshot) {
    return (
      <WorkspaceState
        kind="no-data"
        title="还没有可展示的项目快照"
        hint="交付物来自项目根快照里的 `project_deliverables`。"
        action={
          <button type="button" className="ws-btn" onClick={onRetry}>
            重新读取
          </button>
        }
      />
    );
  }
  const deliverables = snapshot.deliverables;
  const phaseName = (phaseId: string | null): string => {
    if (!phaseId) return "未关联阶段";
    const phase = snapshot.phases.find((item) => item.id === phaseId);
    return phase ? phase.name : "阶段已不存在（引用保留）";
  };
  const statusLabel = (status: string): string =>
    DELIVERY_STATUS_LABELS[status] ?? (status || "未登记");

  return (
    <section className="pm-section" aria-label="项目交付物">
      <h3>
        <FolderOpen size={14} aria-hidden="true" /> 项目交付物
      </h3>
      {/* 诚实边界：没有写入服务就不摆按钮。 */}
      <p className="ws-meta">
        当前只读：后端只提供交付物读取，没有新增 / 上传 / 验收 / 拒绝的写入命令。
        补齐写入能力属于独立功能任务（服务、事务、权限与测试），不在本次页面收敛里夹带。
      </p>

      {deliverables.length === 0 ? (
        <WorkspaceState
          kind="no-data"
          title="还没有登记交付物"
          hint="交付物由既有项目流程写入 `project_deliverables`；当前项目没有记录。"
          testId="pm-delivery-empty"
        />
      ) : (
        <div className="pm-delivery" role="table" aria-label="交付物清单">
          <div className="pm-delivery-row pm-delivery-head" role="row">
            <span role="columnheader">交付物</span>
            <span role="columnheader">类型</span>
            <span role="columnheader">状态</span>
            <span role="columnheader">阶段</span>
            <span role="columnheader">目标/证据</span>
            <span role="columnheader">时间</span>
          </div>
          {deliverables.map((item) => (
            <div className="pm-delivery-row" role="row" key={item.id}>
              <span role="cell" className="ws-flex" data-label="交付物" title={item.title}>
                {item.status === "accepted" ? (
                  <CheckCircle2 size={12} aria-hidden="true" />
                ) : (
                  <CircleDashed size={12} aria-hidden="true" />
                )}
                {item.title}
              </span>
              <span role="cell" data-label="类型">
                <span className="ws-badge">{item.kind || "未分类"}</span>
              </span>
              <span role="cell" data-label="状态">
                <span className="ws-badge">{statusLabel(item.status)}</span>
              </span>
              <span role="cell" className="ws-meta" data-label="阶段">
                {phaseName(item.phaseId)}
              </span>
              <span
                role="cell"
                className="ws-meta pm-ellipsis"
                data-label="目标/证据"
                title={item.targetPath || item.externalUrl || item.evidence || undefined}
              >
                {item.targetPath || item.externalUrl || "—"}
                {item.evidence ? ` · ${item.evidence}` : ""}
              </span>
              <span role="cell" className="ws-meta" data-label="时间">
                {item.acceptedAt?.slice(0, 10) ?? item.producedAt?.slice(0, 10) ?? "—"}
              </span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

// 保留唯一的项目根字段编辑口径提示：目标/描述/目标日期的写入在项目设置里，
// 走 `planning_update_project_root`（携带项目根 revision），不在这里另开写入口。
