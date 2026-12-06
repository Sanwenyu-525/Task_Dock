//! 项目工作空间「项目管理」公共模块（ADR-0027，2026-12-01；业务闭环 2026-12-04）。
//!
//! ## 定位
//! 项目工作空间是项目生命周期的唯一操作入口；本模块承接原先「项目中枢」里
//! **已经真实实现**的能力，而不是复制一套新业务：
//!
//! | 子视图 | 真实数据来源 | 能力边界 |
//! |---|---|---|
//! | 目标与计划 | `project_hub_get_project` 快照 + 结构化目标维护命令 + `PlanningWorkspace` | 目标可维护；计划编辑复用原组件 |
//! | 能力与资源 | `project_hub_capability_requirement_*` + `project_hub_resource_*` | 需求可维护；资源真实绑定/解绑/校验 |
//! | 交付与验收 | `project_hub_deliverable_*` + 快照里的交付物 | 登记、状态流转与验收记录 |
//!
//! ## 三条硬约束
//! 1. **不混身份**：`projectId` 永远是 `workspace_projects.id`；`planId` 只来自快照的
//!    `planId`（`planning_projects.id`），不互相冒充。
//! 2. **不伪造写能力**：每个可点击控件都调用真实后端命令；没有服务的能力不摆按钮。
//! 3. **不串项目**：快照请求带代际号，返回 `project.id` 必须等于请求的 projectId；
//!    切项目立即清空旧数据，迟到响应丢弃。
//!
//! 能力资源与工作空间资源是两套语义，本模块只碰前者；笔记 / Agent 会话 / 外部产物
//! 仍在项目资源卡与设置里。规范见 `docs/project-hub/13-项目管理业务闭环规范.md`。

import { useCallback, useEffect, lazy, Suspense, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CircleDashed,
  KanbanSquare,
  Layers,
  ListChecks,
  Loader2,
  Target,
} from "lucide-react";

import { projectHubGetProject, type ProjectHubSnapshot, type WorkspaceProject } from "../lib/bridge";
import { openPlanningFeature } from "../workspace/featureTaskNavigation";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";
import type { EntityRef } from "../lib/developmentLifecycle";
import { errorMessage } from "../lib/errors";
import { formatLocalizedDateTime } from "../i18n/format";
import { useUiStore } from "../store/useUiStore";
import { SectionTabs, WorkspaceState } from "../components/ui";
import ProjectPlanContainers from "./ProjectPlanContainers";
import CapabilityView from "./projectManagement/CapabilityView";
import DeliveryView from "./projectManagement/DeliveryView";
import GoalsSection from "./projectManagement/GoalsSection";
import { LifecycleWorkspace } from "./creative/development/lifecycle/LifecycleWorkspace";
import "./ProjectManagementPanel.css";

/**
 * 计划编辑器按需加载（`docs/ON_DEMAND_LOADING.md`）。
 *
 * `PlanningWorkspace` 会连带拉起 ProjectsView / PlanningEditors / 功能看板等
 * 整条规划 UI；它只在「目标与计划 → 编辑阶段与功能」时才会真正挂载，
 * 因此不做静态 import，避免每个项目的每个工作空间页面都为它付启动成本。
 */
const PlanningWorkspace = lazy(() => import("../components/roadmap/PlanningWorkspace"));

export type ProjectManagementView = "workItems" | "plan" | "capability" | "delivery";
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
const WORK_ITEMS_TAB = { key: "workItems", label: "工作项", icon: KanbanSquare } as const;

const FEATURE_COLUMNS: { key: string; label: string }[] = [
  { key: "planned", label: "待开始" },
  { key: "in_progress", label: "进行中" },
  { key: "review", label: "评审中" },
  { key: "completed", label: "已完成" },
  { key: "blocked", label: "受阻" },
  { key: "paused", label: "已暂停" },
];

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

export interface ProjectManagementPanelProps {
  project: WorkspaceProject;
  archived: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
  /** 跳到其他模块（如项目设置）；不传则按钮不出现。 */
  onSwitchModule?: (module: WorkspaceModuleId) => void;
  onOpenVisual?: (ref: EntityRef) => void;
  focusLifecycleObject?: { token: number; ref: EntityRef } | null;
  onLifecycleFocusConsumed?: (token: number) => void;
  visible?: boolean;
  /** 外部一次性定位：token 变化时切到指定子视图。 */
  viewRequest?: { token: number; view: ProjectManagementView } | null;
}

export default function ProjectManagementPanel({
  project,
  archived,
  onNotice,
  onSwitchModule,
  onOpenVisual,
  focusLifecycleObject,
  onLifecycleFocusConsumed,
  visible = true,
  viewRequest = null,
}: ProjectManagementPanelProps) {
  const projectId = project.id;
  const isDevelopment = project.kind === "development";
  const defaultView = isDevelopment ? "workItems" : "plan";
  const panelTitle = isDevelopment ? "研发管理" : "项目管理";
  useEffect(() => {
    if (visible && focusLifecycleObject?.ref.workspaceProjectId === projectId && isDevelopment) setView("workItems");
  }, [focusLifecycleObject, projectId, visible, isDevelopment]);
  const [snapshot, setSnapshot] = useState<ProjectHubSnapshot | null>(null);
  const [phase, setPhase] = useState<SnapshotPhase>("loading");
  /** 首次加载失败原因；与后台刷新失败（staleError）分开。 */
  const [firstError, setFirstError] = useState<string | null>(null);
  /** 后台刷新失败：保留上次成功快照，只叠加过期提示。 */
  const [staleError, setStaleError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState<ProjectManagementView>(defaultView);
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
    setView(defaultView);
    setPlanMode("summary");
  }, [projectId, defaultView]);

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
    if (!requestView || (requestView === "workItems" && !isDevelopment)) return;
    setView(requestView);
  }, [requestToken, requestView, isDevelopment]);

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
  const readOnly = archived || active?.project.status === "archived";
  /** 写操作成功后重取快照；保持当前子视图，不重置选择。 */
  const refreshAfterWrite = useCallback(async () => {
    await reload(projectIdRef.current);
  }, [reload]);

  return (
    <section className={`pm-panel${isDevelopment ? " pm-panel-development" : ""}`} aria-label={panelTitle}>
      <header className="pm-head">
        <div className="pm-head-title">
          <Target size={16} aria-hidden="true" />
          <h2>{panelTitle}</h2>
          {readOnly ? <span className="ws-badge ws-badge-unavailable">只读</span> : null}
        </div>
        {view !== "workItems" && <div className="pm-head-meta">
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
        </div>}
      </header>

      {view !== "workItems" && firstError ? (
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

      {view !== "workItems" && !firstError && staleError ? (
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

      <div className="pm-view-navigation">
        <SectionTabs
          items={(isDevelopment ? [WORK_ITEMS_TAB, ...VIEW_TABS] : VIEW_TABS).map((tab) => ({
            id: tab.key,
            label: tab.label,
            icon: tab.icon,
          }))}
          activeId={view}
          onChange={(id) => setView(id as ProjectManagementView)}
          aria-label={`${panelTitle}视图`}
          idPrefix="pm"
        />
      </div>

      {isDevelopment && <div id="pm-panel-workItems" className={view === "workItems" ? "pm-view" : undefined} role="tabpanel"
        aria-labelledby="pm-tab-workItems" hidden={view !== "workItems"}>
        <LifecycleWorkspace key={projectId} workspaceProjectId={projectId} active={visible && view === "workItems"} onOpenVisual={onOpenVisual}
          focusRequest={focusLifecycleObject} onFocusConsumed={onLifecycleFocusConsumed}
          archived={Boolean(readOnly)} onNotice={onNotice} onEvidence={onSwitchModule ? () => onSwitchModule("agents") : undefined}
          onPlans={(planId?: string, milestoneId?: string) => {
            if (planId) useUiStore.getState().requestRoadmapFocus({ projectId, planId, milestoneId });
            setPlanMode(planId ? "exact" : "summary");
            setView("plan");
          }}
          onOpenFeature={(ref) => {
            if (ref.workspaceProjectId !== projectId || !ref.planningProjectId) return;
            void openPlanningFeature({ workspaceProjectId: projectId, featureId: ref.id, planId: ref.planningProjectId },
              undefined, undefined, { enterCurrentProjectManagement: async (id) => id === projectIdRef.current })
              .then((opened) => { if (!opened && mountedRef.current) onNotice("error", "无法打开此功能的规划详情"); })
              .catch((cause) => { if (mountedRef.current) onNotice("error", errorMessage(cause)); });
          }} />
      </div>}

      {view !== "workItems" && <div
        id={`pm-panel-${view}`}
        role="tabpanel"
        aria-labelledby={`pm-tab-${view}`}
        className="pm-view"
      >
        {/* 首次读取失败时只呈现上方错误态与重试，不把「读不到」渲染成「没有数据」。 */}
        {firstError || (!active && phase !== "loading") ? null : (
          <>
            {view === "plan" ? (
              <PlanView
                snapshot={active}
                loading={phase === "loading" && !active}
                planMode={planMode}
                onPlanMode={setPlanMode}
                onSwitchModule={onSwitchModule}
                onRetry={() => setReloadToken((n) => n + 1)}
                readOnly={Boolean(readOnly)}
                onNotice={onNotice}
                onChanged={refreshAfterWrite}
                planContainers={active ? <ProjectPlanContainers projectId={projectId} projectRevision={active.project.revision}
                  activePlanId={active.project.activePlanId} readOnly={Boolean(readOnly)}
                  refreshToken={reloadToken} onRefreshSnapshot={() => reload(projectId)} /> : null}
              />
            ) : null}

            {view === "capability" ? (
              <CapabilityView
                projectId={projectId}
                capabilities={active?.capabilities ?? []}
                phases={phases}
                readOnly={Boolean(readOnly)}
                onNotice={onNotice}
                onChanged={refreshAfterWrite}
                loading={phase === "loading" && !active}
                onRetry={() => setReloadToken((n) => n + 1)}
              />
            ) : null}

            {view === "delivery" ? (
              <DeliveryView
                projectId={projectId}
                projectRoot={project.rootPath}
                deliverables={active?.deliverables ?? []}
                phases={phases}
                readOnly={Boolean(readOnly)}
                onNotice={onNotice}
                onChanged={refreshAfterWrite}
                loading={phase === "loading" && !active}
                onRetry={() => setReloadToken((n) => n + 1)}
              />
            ) : null}
          </>
        )}
      </div>}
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
  readOnly,
  onNotice,
  onChanged,
  planContainers,
}: {
  snapshot: ProjectHubSnapshot | null;
  loading: boolean;
  planMode: "summary" | "edit" | "exact";
  onPlanMode: (mode: "summary" | "edit") => void;
  onSwitchModule?: (module: WorkspaceModuleId) => void;
  onRetry: () => void;
  readOnly: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
  onChanged: () => Promise<void>;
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
    phases: allPhases,
    milestones: allMilestones,
    features: allFeatures,
    events,
    planId,
    risks,
  } = snapshot;
  const hasPlan = Boolean(root.activePlanId && planId);
  const completedPhases = orderedPhases.filter(
    (phase) => phaseStatuses.get(phase.id) === "completed",
  ).length;

  return (
    <div className="pm-plan">
      <section className="pm-section pm-project-basics" aria-label="项目基本信息">
        <h3>项目基本信息</h3>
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
        {onSwitchModule ? (
          <div>
            <button type="button" className="ws-btn" onClick={() => onSwitchModule("settings")}>
              去项目设置修改目标资料
            </button>
          </div>
        ) : null}
      </section>

      <GoalsSection
        projectId={root.id}
        goals={snapshot.goals}
        readOnly={readOnly}
        onNotice={onNotice}
        onChanged={onChanged}
      />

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
                    const progressLabel = [
                      phase.featureCount > 0 && `功能 ${phase.completedFeatureCount}/${phase.featureCount}`,
                      phase.taskCount > 0 && `任务 ${phase.completedTaskCount}/${phase.taskCount}`,
                    ].filter(Boolean).join(" · ");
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
                          <span className={`ws-badge ${meta.badge}`}>
                            {status === "completed" && phase.taskCount > phase.completedTaskCount ? "功能已完成" : meta.label}
                          </span>
                        </span>
                        <span className="ws-meta">
                          {progressLabel || "待评估"}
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
        </section>
      ) : null}

      {events.length === 0 ? null : (
        <section className="pm-section" aria-label="最近活动">
          <h3>最近活动</h3>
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

      {/* 计划摘要只在这里出现一次；顶部只保留阶段/里程碑/功能总量，避免重复展示。 */}
      {planMode === "summary" && hasPlan ? (
        <p className="ws-meta">
          计划阶段 {allPhases.length}（已完成 {completedPhases}）· 里程碑 {allMilestones.length} · 功能{" "}
          {allFeatures.length} · 最近更新 {formatLocalizedDateTime(root.updatedAt)}
        </p>
      ) : (
        <p className="ws-meta">最近更新：{formatLocalizedDateTime(root.updatedAt)}</p>
      )}
    </div>
  );
}
