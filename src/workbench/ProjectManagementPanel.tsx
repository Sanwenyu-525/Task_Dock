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
import { Boxes, ClipboardCheck, KanbanSquare, Layers, ListChecks, Package, RefreshCw, Target } from "lucide-react";
import Spinner from "../components/ui/Spinner";

import { projectHubGetProject, type ProjectHubSnapshot, type WorkspaceProject } from "../lib/bridge";
import { openPlanningFeature } from "../workspace/featureTaskNavigation";
import type { WorkspaceModuleId } from "../workspace/workspaceProfiles";
import type { EntityRef } from "../lib/developmentLifecycle";
import { errorMessage } from "../lib/errors";
import { activeTabGuard } from "../lib/tabGuard";
import { formatLocalizedDate, formatLocalizedDateTime } from "../i18n/format";
import { useUiStore } from "../store/useUiStore";
import { SectionTabs, WorkspaceState } from "../components/ui";
import ProjectPlanContainers from "./ProjectPlanContainers";
import CapabilityView from "./projectManagement/CapabilityView";
import DeliveryView from "./projectManagement/DeliveryView";
import { deliverableKindLabel } from "./projectManagement/labels";
import GoalsSection from "./projectManagement/GoalsSection";
import PlanGoalLinks from "./projectManagement/PlanGoalLinks";
import ProjectBasicsEditor from "./projectManagement/ProjectBasicsEditor";
import { PhaseCreateAction, PhaseDetailActions } from "./projectManagement/PlanPhaseEditor";
import { goalManagementCapabilities } from "./projectManagement/goalCapabilities";
import { LifecycleWorkspace } from "./creative/development/lifecycle/LifecycleWorkspace";
import { DevModuleHead } from "./creative/development/DevModuleHead";
import { saveViewPreference } from "./creative/development/lifecycle/lifecyclePreferences";
import "./ProjectManagementPanel.css";
import "./projectManagement/GoalPlan.css";

/**
 * 计划编辑器按需加载（`docs/ON_DEMAND_LOADING.md`）。
 *
 * `PlanningWorkspace` 会连带拉起 ProjectsView / PlanningEditors / 功能看板等
 * 整条规划 UI；它只在「目标与计划 → 编辑里程碑与功能」时才会真正挂载，
 * 因此不做静态 import，避免每个项目的每个工作空间页面都为它付启动成本。
 */
const PlanningWorkspace = lazy(() => import("../components/roadmap/PlanningWorkspace"));

const LifecycleQualityPage = lazy(() => import("./creative/development/lifecycle/LifecycleBusinessPages").then(module => ({ default: module.LifecycleQualityPage })));
const LifecycleReleasesPage = lazy(() => import("./creative/development/lifecycle/LifecycleBusinessPages").then(module => ({ default: module.LifecycleReleasesPage })));

export type ProjectManagementView = "workItems" | "plan" | "capability" | "delivery" | "quality" | "releases";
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
const DEV_VIEW_TABS = [WORK_ITEMS_TAB, ...VIEW_TABS,
  { key: "quality", label: "质量与验收", icon: ClipboardCheck },
  { key: "releases", label: "版本与发布", icon: Package },
] as const;
const isDevelopmentOnly = (view: ProjectManagementView) => view === "workItems" || view === "quality" || view === "releases";
const managementViewKey = (root: string) => "task-dock:lifecycle:" + root + ":managementView";

function readDevelopmentView(root: string): ProjectManagementView {
  try {
    const saved = localStorage.getItem(managementViewKey(root));
    const equivalent = DEV_VIEW_TABS.find(tab => tab.key === saved);
    if (equivalent) return equivalent.key;
    const legacy = localStorage.getItem("task-dock:lifecycle:" + root + ":view");
    if (legacy === "quality" || legacy === "releases") return legacy;
  } catch { /* 本机偏好不可用时仍可进入工作项。 */ }
  return "workItems";
}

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
  /** 外部一次性定位：token 变化时切到指定子视图；qualityFeatureId 为要打开的功能。 */
  viewRequest?: { token: number; view: ProjectManagementView; qualityFeatureId?: string } | null;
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
  const isNovel = project.kind === "novel";
  const initialView = () => isDevelopment ? readDevelopmentView(projectId) : "plan";
  const panelTitle = isDevelopment ? "研发管理" : "项目管理";
  const [snapshot, setSnapshot] = useState<ProjectHubSnapshot | null>(null);
  const [phase, setPhase] = useState<SnapshotPhase>("loading");
  /** 首次加载失败原因；与后台刷新失败（staleError）分开。 */
  const [firstError, setFirstError] = useState<string | null>(null);
  /** 后台刷新失败：保留上次成功快照，只叠加过期提示。 */
  const [staleError, setStaleError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [view, setView] = useState<ProjectManagementView>(initialView);
  const [qualityTarget, setQualityTarget] = useState<EntityRef | null>(null);
  const [releaseOrigin, setReleaseOrigin] = useState<{ projectId: string; id: string } | null>(null);
  /** 从「交付与验收」带入的新版本草稿预选；按 token 消费一次，切项目清空。 */
  const [releaseDraft, setReleaseDraft] = useState<{ token: number; items: readonly { kind: "deliverable"; id: string; title: string; detail: string }[] } | null>(null);
  const releaseDraftToken = useRef(0);
  const routeToken = useRef(0);
  const [releaseReturn, setReleaseReturn] = useState<{ projectId: string; token: number } | null>(null);
  const [feedbackTarget, setFeedbackTarget] = useState<{ token: number; ref: EntityRef } | null>(null);
  const [planMode, setPlanMode] = useState<"summary" | "edit" | "exact">("summary");
  const [planningOrigin, setPlanningOrigin] = useState<{ source: EntityRef } | null>(null);
  const [planningReturn, setPlanningReturn] = useState<{ token: number; ref: EntityRef; fullDetail: true } | null>(null);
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
    setView(isDevelopment ? readDevelopmentView(projectId) : "plan");
    setPlanMode("summary");
    setPlanningOrigin(null);
    setPlanningReturn(null);
    setQualityTarget(null);
    setReleaseOrigin(null);
    setReleaseDraft(null);
    setReleaseReturn(null);
    setFeedbackTarget(null);
  }, [projectId, isDevelopment]);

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
  const requestFeatureId = viewRequest?.qualityFeatureId;
  useEffect(() => {
    if (!requestView || (isDevelopmentOnly(requestView) && !isDevelopment)) return;
    setView(requestView);
    // 构建页只知道功能 ID：这里补上当前项目与规划计划，只定位到质量页的那条功能。
    if (requestView === "quality" && requestFeatureId) {
      setQualityTarget({ workspaceProjectId: projectId, kind: "feature", id: requestFeatureId, planningProjectId: null });
    } else if (requestView === "quality") {
      // 只要求进入质量页（如概览入口）：清掉上一次的定位，回到待办队列。
      setQualityTarget(null);
    }
  }, [requestToken, requestView, requestFeatureId, isDevelopment, projectId]);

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

  useEffect(() => {
    if (visible && focusLifecycleObject?.ref.workspaceProjectId === projectId && isDevelopment) setView("workItems");
  }, [focusLifecycleObject, projectId, visible, isDevelopment]);

  const openPlans = (planId?: string, milestoneId?: string) => {
    if (planId) useUiStore.getState().requestRoadmapFocus({ projectId, planId, milestoneId });
    else if (isDevelopment) saveViewPreference(managementViewKey(projectId), "plan");
    setPlanningOrigin(null);
    setPlanMode(planId ? "exact" : "summary");
    setView("plan");
  };
  const openFeature = (ref: EntityRef, source?: EntityRef) => {
    if (ref.workspaceProjectId !== projectId || !ref.planningProjectId) return;
    void openPlanningFeature({ workspaceProjectId: projectId, featureId: ref.id, planId: ref.planningProjectId },
      undefined, () => {
        if (mountedRef.current && projectIdRef.current === projectId) {
          setPlanningOrigin(source?.workspaceProjectId === projectId ? { source } : null);
        }
      }, { enterCurrentProjectManagement: async (id) => id === projectIdRef.current })
      .then((opened) => { if (!opened && mountedRef.current && projectIdRef.current === projectId) onNotice("error", "无法打开此功能的规划详情"); })
      .catch((cause) => { if (mountedRef.current && projectIdRef.current === projectId) onNotice("error", errorMessage(cause)); });
  };
  const navigate = (next: ProjectManagementView) => {
    // A deliberate click on the active tab may adopt a page opened by a deep link.
    if (isDevelopment) saveViewPreference(managementViewKey(projectId), next);
    if (next === view) return;
    setPlanningOrigin(null);
    setPlanningReturn(null);
    setQualityTarget(null);
    setReleaseOrigin(null);
    setReleaseReturn(null);
    setFeedbackTarget(null);
    setView(next);
  };

  // 快照归属二次校验：只有 project.id 与当前 projectId 一致才允许渲染。
  const active = snapshot?.project.id === projectId ? snapshot : null;
  const phases = active?.phases ?? [];
  const milestones = active?.milestones ?? [];
  const features = active?.features ?? [];
  const busy = phase === "loading" || refreshing;
  const readOnly = archived || active?.project.status === "archived";
  /**
   * 研发管理 → 工作项：模块标签已经标出「研发管理」，工作项视图栏自带刷新，
   * 这里不再重复一层同名页头；归档时仍保留页头，只读标识不能丢。
   */
  const showSnapshotView = view === "plan" || view === "capability" || view === "delivery";
  const showPanelHead = showSnapshotView || Boolean(readOnly);
  /** 写操作成功后重取快照；保持当前子视图，不重置选择。 */
  const refreshAfterWrite = useCallback(async () => {
    await reload(projectIdRef.current);
  }, [reload]);

  const snapshotActions = showSnapshotView && <div className="pm-head-meta">
    {active ? (
      <span className={isDevelopment ? "sr-only" : "ws-meta"}>
        阶段 {phases.length} · 里程碑 {milestones.length} · 功能 {features.length}
      </span>
    ) : phase === "loading" ? (
      <span className={isDevelopment ? "sr-only" : "ws-meta"} role="status">
        <Spinner size={12} /> 正在读取项目快照…
      </span>
    ) : null}
    {refreshing ? (
      <span className={isDevelopment ? "sr-only" : "ws-meta"} role="status">
        <Spinner size={12} /> 正在更新…
      </span>
    ) : null}
    {isDevelopment ? (
      // 开发空间内容列与右侧上下文栏同时可见，子页签已占满一行；刷新与工作项页一致收为图标按钮，
      // 避免裸文字「刷新」被挤到页签下方单独一行。
      <button
        type="button"
        className="icon-btn"
        aria-label="刷新项目快照"
        data-tip="刷新项目快照"
        disabled={busy}
        onClick={() => setReloadToken((n) => n + 1)}
      >
        <RefreshCw size={15} aria-hidden="true" />
      </button>
    ) : (
      <button
        type="button"
        className="ws-btn ws-btn-quiet"
        disabled={busy}
        onClick={() => setReloadToken((n) => n + 1)}
      >
        {refreshing ? "更新中…" : "刷新"}
      </button>
    )}
  </div>;

  return (
    <section className={`pm-panel${isDevelopment ? " pm-panel-development" : isNovel ? " pm-panel-novel" : ""}`} aria-label={panelTitle}>
      {isDevelopment && !readOnly ? (
        <DevModuleHead
          title={panelTitle}
          actions={(
            <button
              type="button"
              className="btn pm-module-refresh"
              aria-label="刷新项目快照"
              data-tip="刷新项目快照"
              disabled={busy}
              onClick={() => setReloadToken((n) => n + 1)}
            >
              <RefreshCw size={13} aria-hidden="true" /> {refreshing ? "更新中…" : "刷新快照"}
            </button>
          )}
        />
      ) : showPanelHead ? (<header className={isDevelopment && !readOnly ? "sr-only" : "pm-head"}>
        <div className="pm-head-title">
          {!isDevelopment && <Target size={16} aria-hidden="true" />}
          {isNovel ? (
            <div className="pm-head-copy">
              <h2>项目统筹</h2>
              <p className="pm-head-description">明确写作目标、安排阶段，跟踪交付进度。</p>
            </div>
          ) : <h2 className={isDevelopment ? "sr-only" : undefined}>{panelTitle}</h2>}
          {readOnly ? <span className="ws-badge ws-badge-unavailable">只读</span> : null}
        </div>
        {!isDevelopment && snapshotActions}
      </header>) : null}

      {showSnapshotView && firstError ? (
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

      {showSnapshotView && !firstError && staleError ? (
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
          items={(isDevelopment ? DEV_VIEW_TABS : VIEW_TABS).map((tab) => ({
            id: tab.key,
            label: tab.label,
            icon: tab.icon,
          }))}
          activeId={view}
          onChange={(id) => navigate(id as ProjectManagementView)}
          aria-label={`${panelTitle}视图`}
          idPrefix="pm"
        />
      </div>

      {isDevelopment && <div id="pm-panel-workItems" className={view === "workItems" ? "pm-view" : undefined} role="tabpanel"
        aria-labelledby="pm-tab-workItems" hidden={view !== "workItems"}>
        <LifecycleWorkspace key={projectId} workspaceProjectId={projectId} workspaceProjectTitle={project.name}
          active={visible && view === "workItems"} onOpenVisual={onOpenVisual}
          focusRequest={planningReturn ?? focusLifecycleObject ?? feedbackTarget}
          onFocusConsumed={(token) => {
            if (planningReturn?.token === token) setPlanningReturn(null);
            else if (token < 0) setFeedbackTarget((current) => current?.token === token ? null : current);
            else onLifecycleFocusConsumed?.(token);
          }}
          archived={Boolean(readOnly)} onNotice={onNotice}
          onPlans={openPlans} onOpenFeature={openFeature}
          onInspectQuality={(ref) => {
            if (ref.workspaceProjectId !== projectId || ref.kind !== "feature") return;
            setQualityTarget(ref);
            setView("quality");
          }}
          onOpenOriginRelease={(id) => {
            if (!id || projectIdRef.current !== projectId) return;
            setReleaseOrigin({ projectId, id });
            setView("releases");
          }}
          returnFromRelease={releaseReturn?.projectId === projectId ? releaseReturn : null}
          onReleaseReturnConsumed={(token) => setReleaseReturn((current) => current?.token === token ? null : current)} />
      </div>}

      {isDevelopment && (view === "quality" || view === "releases") &&
        <div id={"pm-panel-" + view} role="tabpanel" aria-labelledby={"pm-tab-" + view} className="pm-view">
          <Suspense fallback={<WorkspaceState kind="loading" title="正在加载研发管理页面" />}>
            {view === "quality" ? <LifecycleQualityPage key={projectId} root={projectId}
              active={visible} readOnly={Boolean(readOnly)} feature={qualityTarget}
              onFeature={openFeature} onPlans={openPlans}
              onCapability={() => setView("capability")}
              onEvidence={() => { if (onSwitchModule) onSwitchModule("agents"); else openPlans(); }} />
            : <LifecycleReleasesPage key={projectId} root={projectId} active={visible} readOnly={Boolean(readOnly)}
              releaseId={releaseOrigin?.projectId === projectId ? releaseOrigin.id : undefined}
              newDraftRequest={releaseDraft}
              onReturn={releaseOrigin?.projectId === projectId ? () => {
                setReleaseOrigin(null);
                setReleaseReturn({ projectId, token: ++routeToken.current });
                setView("workItems");
              } : undefined}
              onSelect={(ref) => {
                if (ref.workspaceProjectId !== projectId) return;
                setReleaseOrigin(null);
                setFeedbackTarget({ token: -(++routeToken.current), ref });
                setView("workItems");
              }} />}
          </Suspense>
        </div>}

      {showSnapshotView && <div
        id={`pm-panel-${view}`}
        role="tabpanel"
        aria-labelledby={`pm-tab-${view}`}
        className="pm-view"
      >
        {view === "plan" && isDevelopment && planningOrigin?.source.workspaceProjectId === projectId && <div className="lifecycle-actions">
          <button type="button" className="btn" onClick={() => {
            const guard = activeTabGuard();
            if (guard?.isBusy() || guard?.isDirty()) {
              onNotice("info", "请先保存或放弃规划中的修改，再返回来源需求。"); return;
            }
            setPlanningReturn({ token: Date.now(), ref: planningOrigin.source, fullDetail: true });
            setView("workItems");
          }}>返回来源需求</button>
          <span className="ws-meta">本次规划的来源需求，可返回核对原始目标与验收要求。</span>
        </div>}
        {/* 首次读取失败时只呈现上方错误态与重试，不把「读不到」渲染成「没有数据」。 */}
        {firstError || (!active && phase !== "loading") ? null : (
          <>
            {view === "plan" ? (
              <PlanView
                key={projectId}
                snapshot={active}
                loading={phase === "loading" && !active}
                planMode={planMode}
                compact={isNovel}
                onPlanMode={setPlanMode}
                onSwitchModule={onSwitchModule}
                onRetry={() => setReloadToken((n) => n + 1)}
                readOnly={Boolean(readOnly)}
                onNotice={onNotice}
                onChanged={refreshAfterWrite}
                renderPlanContainers={(summary) => (active ? <ProjectPlanContainers projectId={projectId} projectRevision={active.project.revision}
                  activePlanId={active.project.activePlanId} readOnly={Boolean(readOnly)}
                  refreshToken={reloadToken} onRefreshSnapshot={() => reload(projectId)} footerSummary={summary} /> : null)}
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
                onOpenIssue={isDevelopment ? (ref) => {
                  if (ref.workspaceProjectId !== projectId || projectIdRef.current !== projectId) return;
                  setFeedbackTarget({ token: -(++routeToken.current), ref });
                  setView("workItems");
                } : undefined}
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
                onOpenRelease={isDevelopment ? (item) => {
                  if (readOnly || projectIdRef.current !== projectId) return;
                  setReleaseDraft({
                    token: ++releaseDraftToken.current,
                    items: [{ kind: "deliverable", id: item.id, title: item.title, detail: deliverableKindLabel(item.kind) }],
                  });
                  setView("releases");
                } : undefined}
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
  compact,
  onPlanMode,
  onSwitchModule,
  onRetry,
  readOnly,
  onNotice,
  onChanged,
  renderPlanContainers,
}: {
  snapshot: ProjectHubSnapshot | null;
  loading: boolean;
  planMode: "summary" | "edit" | "exact";
  compact: boolean;
  onPlanMode: (mode: "summary" | "edit") => void;
  onSwitchModule?: (module: WorkspaceModuleId) => void;
  onRetry: () => void;
  readOnly: boolean;
  onNotice: (kind: ProjectManagementNoticeKind, text: string) => void;
  onChanged: () => Promise<void>;
  renderPlanContainers: (footerSummary: React.ReactNode) => React.ReactNode;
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
  // 计划起止时间由各计划阶段的日期聚合，不新增“计划日期”字段：
  // 阶段日期是真实执行安排，计划本身没有独立的起止字段。
  const phaseStartDates = orderedPhases
    .map((phase) => phase.startDate)
    .filter((date): date is string => Boolean(date))
    .sort();
  const phaseTargetDates = orderedPhases
    .map((phase) => phase.targetDate)
    .filter((date): date is string => Boolean(date))
    .sort();
  const planRange =
    phaseStartDates.length === 0 && phaseTargetDates.length === 0
      ? "未设阶段日期"
      : `${phaseStartDates[0] ?? "未设"} — ${phaseTargetDates.at(-1) ?? "未设"}`;
  const planSummary = hasPlan ? (
    <p className="ws-meta pm-plan-progress">
      计划时间范围：{planRange} · 阶段进度 {completedPhases}/{orderedPhases.length} 已完成 · 里程碑{" "}
      {allMilestones.length}
    </p>
  ) : null;

  return (
    <div className="pm-plan">
      <ProjectBasicsEditor
        project={root}
        goalCount={snapshot.goals.length}
        achievedGoalCount={snapshot.goals.filter((goal) => goal.status === "achieved").length}
        risks={risks}
        readOnly={readOnly}
        onNotice={onNotice}
        onChanged={onChanged}
        onOpenSettings={onSwitchModule ? () => onSwitchModule("settings") : undefined}
      />

      <GoalsSection
        projectId={root.id}
        goals={snapshot.goals}
        capabilities={goalManagementCapabilities(root.kind)}
        compact={compact}
        readOnly={readOnly}
        onNotice={onNotice}
        onChanged={onChanged}
      />

      <section className="pm-section pm-current-plan" aria-label="当前计划">
        <div className="pm-section-head">
          <h3>
            <Layers size={14} aria-hidden="true" /> 当前计划
          </h3>
          {hasPlan ? (
            <div className="pm-mode-switch" role="group" aria-label="规划视图" data-tab-appearance="segmented">
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-pressed={planMode === "summary"}
                onClick={() => onPlanMode("summary")}
              >
                摘要
              </button>
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                aria-pressed={planMode !== "summary"}
                onClick={() => onPlanMode("edit")}
              >
                编辑里程碑与功能
              </button>
            </div>
          ) : null}
        </div>

        {renderPlanContainers(planSummary)}
        {/* The snapshot only includes links for the active plan, not an exact navigation target. */}
        {planId && planMode !== "exact" ? (
          <PlanGoalLinks
            key={JSON.stringify([root.id, planId])}
            projectId={root.id}
            planId={planId}
            goals={snapshot.goals}
            selectedIds={snapshot.activePlanGoalIds}
            readOnly={readOnly}
            onNotice={onNotice}
            onChanged={onChanged}
          />
        ) : null}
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
          <div className="pm-phases-grid">
            <nav className="pm-phase-track" aria-label="阶段列表">
              {orderedPhases.length === 0 && <p className="ws-meta">当前计划还没有阶段。</p>}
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
                      {phase.startDate ? ` · 开始 ${phase.startDate}` : ""}
                    </span>
                  </button>
                );
              })}
              <PhaseCreateAction
                key={planId}
                planId={planId}
                readOnly={readOnly}
                onChanged={onChanged}
                onNotice={onNotice}
              />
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
                    <PhaseDetailActions
                      key={JSON.stringify([planId, activePhase.id])}
                      planId={planId}
                      phase={activePhase}
                      milestones={phaseMilestones}
                      readOnly={readOnly}
                      onChanged={onChanged}
                      onNotice={onNotice}
                    />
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
                <WorkspaceState kind="no-selection" title="暂无阶段详情" density="block" />
              )}
            </section>
          </div>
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
        <section className="pm-section pm-recent-activity" aria-label="最近活动">
          <h3>最近活动</h3>
          <ul className="pm-list">
            {events.slice(0, 6).map((event) => (
              <li key={event.id}>
                <span className="ws-flex" title={event.summary}>
                  {event.summary || event.kind}
                </span>
                <span className="ws-meta">{formatLocalizedDate(event.createdAt) || "—"}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* 计划摘要只在这里出现一次；顶部只保留阶段/里程碑/功能总量，避免重复展示。 */}
      {planMode === "summary" && hasPlan ? (
        <p className="ws-meta pm-summary-footer">
          计划阶段 {allPhases.length}（已完成 {completedPhases}）· 里程碑 {allMilestones.length} · 功能{" "}
          {allFeatures.length} · 最近更新 {formatLocalizedDateTime(root.updatedAt)}
        </p>
      ) : (
        <p className="ws-meta pm-summary-footer">最近更新：{formatLocalizedDateTime(root.updatedAt)}</p>
      )}
    </div>
  );
}
