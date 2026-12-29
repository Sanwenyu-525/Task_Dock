//! 项目工作空间内容面板（U0）：从旧 `WorkspaceApp` 迁移出的**内容区**。
//!
//! 与旧实现的差异（架构收敛，不是重写业务）：
//! - 不再自带窗口顶栏与项目列表侧栏：全局导航、项目选择器、右栏都由
//!   `WorkbenchShell` 统一提供，避免出现第二套导航外壳；
//! - 「在开发工作台打开」不再跨窗口请求主窗口：同一个工作台窗口内直接写
//!   `workbench_current_project` 并切到开发工作台路由，结果由 shell 的导航门禁返回；
//! - 项目 CRUD 仍走原有 `workspace_project_*` 命令；删除后由 shell 选择回退项目。
//!
//! 数据一致性约束保持不变：切换项目立即清空并只接受当前代次结果（数据层
//! `useWorkspaceProjectContext` + `scopeWorkspaceContext`），写操作以点击时的项目
//! 为目标，切走后不写入新项目。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { openPath as openSystemPath } from "@tauri-apps/plugin-opener";
import { FolderOpen, GitBranch, Link2, Plus, Settings2 } from "lucide-react";
import Spinner from "../components/ui/Spinner";

import NovelManuscriptPanel from "./NovelManuscriptPanel";
// 小说专属概览摘要（第三轮）：仅 novel 项目渲染，通用项目概览不受影响。
import { NovelOverviewSummary } from "./creative/novel/NovelOverviewSummary";
import { NovelWorkspaceAutoScan } from "./creative/novel/NovelWorkspaceAutoScan";
import { novelOverviewStats } from "./creative/novel/ipc";
import type { NovelOverviewStats } from "./creative/novel/types";
import CreativeModuleHost from "./creative/CreativeModuleHost";
import ProjectManagementPanel, { consumeManagementViewRequest, type ProjectManagementView, type ProjectManagementViewAck,
  type ProjectManagementViewRequest } from "./ProjectManagementPanel";
// 通用项目沿用跨领域摘要，专业概览各自读取所属领域数据。
import ProjectHubDomainSummary from "../components/roadmap/ProjectHubDomainSummary";
import OverviewPanel from "./creative/development/OverviewPanel";
import { DevModuleHead } from "./creative/development/DevModuleHead";
import GameOverview from "./creative/game/overview/GameOverview";
import ItemsPanel from "./creative/development/ItemsPanel";
import type { DevPageProps } from "./creative/development/pageProps";
import type { CreativeModuleId, ManuscriptReturnTarget } from "./creative/types";
import { ConfirmDialog, SectionNavigation, WorkspaceState } from "../components/ui";
import { activeModuleGuard, type ModuleGuardEntry } from "../lib/moduleGuard";
import WorkspaceNavigation from "./WorkspaceNavigation";
import { manuscriptObjectNavigation, useWorkspaceCreativeNavigation } from "./useWorkspaceCreativeNavigation";
import { useProjectManuscriptIssueReturn } from "./creative/novel/useRevisionChapterNavigation";
import {
  workspaceModuleIcon,
  workspaceNavGroupIcon,
} from "./workspaceModuleIcons";
import { WorkbenchDetailFacts, WorkbenchPageDetail } from "./pageDetail";
import {
  agentSnapshot,
  planningListFeatures,
  planningListProjects,
  type DevProject,
  type WorkspaceKind,
  type WorkspaceProject,
} from "../lib/bridge";
import { errorMessage } from "../lib/errors";
import { formatLocalizedDateTime } from "../i18n/format";
import {
  useWorkspaceDevContext,
  useWorkspaceProjectContext,
  useWorkspaceTaskPicker,
} from "../workspace/useWorkspaceProjectContext";
import { scopeWorkspaceContext } from "../workspace/workspaceContextScope";
import ProjectLayoutEditor from "../workspace/ProjectLayoutEditor";
import GenericItemsPanel from "./GenericItemsPanel";
import ProjectOverviewCards, { type AgentSummary } from "./ProjectOverviewCards";
import ProjectWorkspaceEmpty from "./ProjectWorkspaceEmpty";
import ProjectWorkspaceHeader from "./ProjectWorkspaceHeader";
import { useProjectWorkFolderChange } from "./ProjectWorkFolderChange";
import ProjectSettingsPanel from "./ProjectSettingsPanel";
import VisualWorkbenchPanel, { type VisualWorkbenchPanelProps } from "../components/visual-workbench/VisualWorkbenchPanel";
import ProjectTaskLinksPanel from "./ProjectTaskLinksPanel";
import { openPlanningFeature } from "../workspace/featureTaskNavigation";
import { dwsDevelopmentSummary } from "./creative/development/ipc";
import type { DwsTaskRef } from "./creative/development/types";
import { TASK_LINK_SUBJECT } from "./projectPanelText";
import { ProjectProgressCard } from "../workspace/ProjectWorkspaceExtras";
import {
  WORKBENCH_IMMERSIVE_TOGGLE_EVENT,
  WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH,
  WORKSPACE_NAV_WIDTH_EXPANDED,
  WORKSPACE_NAV_WIDTH_RAIL,
  setWorkbenchWorkspaceNavCollapsed,
  useWorkbenchLayout,
} from "../lib/workbenchLayout";
import {
  CAPABILITY_STATE_LABEL,
  WORKSPACE_CAPABILITIES,
  hasNavGroups,
  resolveModuleOrder,
  resolveNavGroups,
  resolveWorkspaceProfile,
  type WorkspaceModuleId,
  type WorkspaceNavGroupView,
} from "../workspace/workspaceProfiles";
import "./ProjectWorkspacePanel.css";
// 沉浸态专属侧栏样式独立成文件：改动边界只覆盖 ADR-0013 的导航呈现。
import "./immersiveWorkspace.css";
import "./creative/development/developmentShell.css";



/**
 * 壳层自己渲染的通用模块（内容写在下面各 `activeModule === ...` 分支里）。
 * 其余模块都是专业领域模块，统一交给 `CreativeModuleHost` 按 `kind` 分桶装配：
 * 这样五条开发线只写自己的内容组件，不必改本文件。
 */
const BUILTIN_MODULES = new Set<WorkspaceModuleId>([
  "overview",
  // 公共项目管理（ADR-0027）：五种 Profile 共用，壳层自己渲染，
  // 不进入专业领域注册表（CreativeModuleHost）。
  "projectManagement",
  // Visual Workbench P0：五种 Profile 共用；不进入 CreativeModuleHost。
  "visuals",
  "manuscript",
  "items",
  "links",
  "settings",
]);

const STAGE_HINT: Record<WorkspaceKind, string> = {
  development: "阶段（如 api / ui / 联调）",
  game: "阶段（如 关卡 / 系统 / 美术）",
  ai_comic: "阶段（episode 或 shot）",
  novel: "阶段（如 章节 / 卷 / 人物）",
  general: "阶段（可空）",
};

/** 事项模块的标题与空态文案随工作空间类型切换，避免开发项目出现「写作事项 / 章节」。 */
const ITEMS_NOUN: Record<WorkspaceKind, string> = {
  development: "开发事项",
  game: "游戏事项",
  ai_comic: "漫剧事项",
  novel: "写作事项",
  general: "事项",
};

const ITEMS_EMPTY_HINT: Record<WorkspaceKind, string> = {
  development: "还没有开发事项。上方填写标题（可附阶段，如 api / ui / 联调）即可添加。",
  game: "还没有游戏事项。上方填写标题（可附阶段，如 关卡 / 系统 / 美术）即可添加。",
  ai_comic: "还没有漫剧事项。上方填写标题（可附阶段，如 episode / shot）即可添加。",
  novel: "还没有写作事项。上方填写标题（可附阶段，如 章节 / 卷 / 线索）即可添加。",
  general: "还没有事项。上方填写标题（可附阶段，可选）即可添加。",
};



export type ProjectPanelNoticeKind = "ok" | "error" | "info";
export type ProjectPanelNavResult = "switched" | "pending" | "blocked";

/** 一次进行中的「放弃模块内未保存修改？」确认。 */
interface PendingModuleLeave {
  guard: ModuleGuardEntry;
  promise: Promise<boolean>;
  settle: (ok: boolean) => void;
}

/** 导航键盘契约已收编进公共 SectionNavigation（<nav> + aria-current，
 *  方向键只移焦点、Enter/Space 原生激活），见 docs/ui-themes/15-section-navigation.md。 */

export interface ProjectWorkspacePanelProps {
  project: WorkspaceProject | null;
  devProjects: DevProject[];
  /** 重新读取项目列表（创建/保存/归档/删除后由 shell 统一持有列表）。 */
  onProjectsChanged: () => Promise<WorkspaceProject[]>;
  /** 选择项目（null = 无项目）。 */
  onSelectProject: (id: string | null) => Promise<boolean> | void;
  onRefreshDevProjects: () => Promise<void>;
  /** 切到开发工作台路由；返回值来自 shell 的导航门禁。 */
  onNavigateWorkbench: () => ProjectPanelNavResult;
  /** 打开开发工作台事务（项目上下文提交/回滚由 shell 统一处理）。 */
  onOpenDevWorkbench: (devProjectId: string) => void;
  /** 打开「新建项目」弹层（唯一实现在 shell）。 */
  onCreateProject: () => void;
  /** 外部请求切到某模块（如右栏「项目设置」）；token 变化触发一次。 */
  moduleRequest?: { token: number; module: WorkspaceModuleId } | null;
  /** 协作中心一次性定位：切到 visuals 后由 VisualWorkbenchPanel 打开该文档。 */
  visualDocumentRequest?: VisualWorkbenchPanelProps["focusDocumentRequest"];
  /** 定位请求处理完毕（成功或失败）后通知 shell 清空。 */
  onVisualDocumentConsumed?: (token: number) => void;
  onNotice: (kind: ProjectPanelNoticeKind, text: string) => void;
  /**
   * 向统一工作台注册「项目切换离开前」守卫：正文模块有脏稿时，项目选择必须先
   * await 落盘；返回 false 则取消本次项目切换。壳层只保存回调，不重建导航状态机。
   */
  registerProjectLeaveGuard?: (guard: (() => Promise<boolean>) | null) => void;
  /**
   * 向壳层注册「当前模块」读取器：关闭诊断需要知道卡在哪个模块（正文/概览/…）。
   * 只读模块 ID，不含正文或项目数据；壳层关闭协调器安装一次、经 ref 调用。
   */
  registerCloseModule?: (read: (() => string) | null) => void;
  /**
   * 向壳层登记「本页不要通用上下文栏」。正文模块自带「本章资料」右栏，再叠一层
   * 通用上下文栏会把正文压到无法停靠资料栏；登记后壳层整栏不渲染，页面也就不会
   * 再向宿主投送详情卡。只在本页生效，不写回用户的 `detailOpen` 偏好。
   */
  registerDetailSuppressed?: (suppressed: boolean) => void;
  /**
   * 沉浸模式（ADR-0013）：壳层算出的有效呈现，只决定导航怎么摆。
   * true 时显示 Profile 驱动的纵向专属导航并隐藏横向模块导航；
   * 模块状态、切换事务和业务内容完全共用同一条实现。
   */
  immersiveMode?: boolean;
}

export default function ProjectWorkspacePanel({
  project,
  devProjects,
  onProjectsChanged,
  onSelectProject,
  onRefreshDevProjects,
  onNavigateWorkbench,
  onOpenDevWorkbench,
  onCreateProject,
  moduleRequest = null,
  visualDocumentRequest = null,
  onVisualDocumentConsumed,
  onNotice,
  registerProjectLeaveGuard,
  registerCloseModule,
  registerDetailSuppressed,
  immersiveMode = false,
}: ProjectWorkspacePanelProps) {
  const selectedId = project?.id ?? null;
  const profile = useMemo(() => resolveWorkspaceProfile(project?.kind), [project?.kind]);
  const context = useWorkspaceProjectContext(selectedId, profile);
  // 首渲染隔离：项目切换那一帧不渲染上一个项目的数据。
  const ctx = scopeWorkspaceContext(context, selectedId, profile);
  const archived = project?.status === "archived";
  const workFolderChange = useProjectWorkFolderChange({ project, onProjectsChanged, reload: () => context.reload(), onNotice });
  const devContext = useWorkspaceDevContext(project?.devProjectId ?? null);

  const [localModule, setLocalModule] = useState<WorkspaceModuleId | null>(null);
  const createItemSequence = useRef(0);
  const [createItemRequest, setCreateItemRequest] = useState<{ projectId: string; token: number } | null>(null);
  const [linkDevProjectId, setLinkDevProjectId] = useState<string | null>(null);
  const [visualBack, setVisualBack] = useState<{
    projectId: string;
    documentId: string;
    destination: "items" | "projectManagement";
  } | null>(null);
  const [visualItemFocus, setVisualItemFocus] =
    useState<{ projectId: string; id: string; token: number } | null>(null);
  const [visualReturnFocus, setVisualReturnFocus] =
    useState<{ projectId: string; documentId: string; token: number } | null>(null);
  const visualObjectToken = useRef(0);
  const [graphReturnProject, setGraphReturnProject] = useState<string | null>(null);
  const [lifecycleObjectFocus, setLifecycleObjectFocus] = useState<{
    token: number; ref: import("../lib/developmentLifecycle").EntityRef;
  } | null>(null);
  const lifecycleFocusToken = useRef(0);
  const [lifecycleReturnProject, setLifecycleReturnProject] = useState<string | null>(null);
  /** 外围页面一次性定位；项目身份防止切项目首帧串入旧请求。 */
  const [managementViewRequest, setManagementViewRequest] = useState<ProjectManagementViewRequest | null>(null);
  const managementViewToken = useRef(0);
  const onManagementViewConsumed = useCallback((ack: ProjectManagementViewAck) => {
    setManagementViewRequest((current) => consumeManagementViewRequest(current, ack));
  }, []);
  useEffect(() => {
    setCreateItemRequest(null);
    setLinkDevProjectId(null);
    setVisualBack(null);
    setVisualItemFocus(null);
    setVisualReturnFocus(null);
    setGraphReturnProject(null);
    setLifecycleObjectFocus(null);
    setLifecycleReturnProject(null);
    setManagementViewRequest(null);
  }, [selectedId]);
  /** 概览「继续写这一章」暂存的目标章节；正文面板消费后清空，普通切换模块不传。 */
  const [pendingManuscriptChapterId, setPendingManuscriptChapterId] = useState<string | null>(
    null,
  );
  const [storyPlanningEntry, setStoryPlanningEntry] = useState<{ projectId: string; initialTab: "outline" } | null>(null);
  const [moduleSaveFailed, setModuleSaveFailed] = useState(false);
  /** 非正文模块有未保存表单时的离开确认文案；null = 未在询问。 */
  const [moduleLeaveLabel, setModuleLeaveLabel] = useState<string | null>(null);
  const [layoutEditorOpen, setLayoutEditorOpen] = useState(false);
  /**
   * 专属导航折叠（2026-11-29）：偏好落在 `workbench_layout.workspaceNavCollapsed`
   * （复用工作台唯一的布局持久化），组件内只保留一次乐观草稿；写入失败回滚并提示。
   */
  const workbenchLayout = useWorkbenchLayout();
  const [navCollapsedDraft, setNavCollapsedDraft] = useState<boolean | null>(null);
  /** 最新一次折叠操作的乐观值；连续点击时不能被旧请求的回调清掉。 */
  const navCollapsedDraftRef = useRef<boolean | null>(null);
  /** 折叠写入请求序号：只有最新请求可以清除草稿或回滚界面。 */
  const navCollapsedSeqRef = useRef(0);
  const navCollapsed = navCollapsedDraft ?? workbenchLayout.workspaceNavCollapsed;
  const toggleNavCollapsed = useCallback(() => {
    const next = !(navCollapsedDraftRef.current ?? workbenchLayout.workspaceNavCollapsed);
    const seq = ++navCollapsedSeqRef.current;
    navCollapsedDraftRef.current = next;
    setNavCollapsedDraft(next);
    void setWorkbenchWorkspaceNavCollapsed(next)
      .then(() => {
        // 旧请求完成不能清除后发操作已经写入的乐观状态。
        if (seq !== navCollapsedSeqRef.current) return;
        navCollapsedDraftRef.current = null;
        setNavCollapsedDraft(null);
      })
      .catch((error: unknown) => {
        // 只有当前有效请求失败才回滚；过期失败不覆盖最新操作。
        if (seq !== navCollapsedSeqRef.current) return;
        navCollapsedDraftRef.current = null;
        setNavCollapsedDraft(null);
        onNotice("error", `导航折叠状态未保存：${errorMessage(error)}`);
      });
  }, [onNotice, workbenchLayout.workspaceNavCollapsed]);
  /** 主列是沉浸态唯一页面滚动容器；模块切换时回到顶部，不继承上一页的位置。 */
  const mainRef = useRef<HTMLDivElement | null>(null);
  /** 事项页右栏「写作节奏与全书目标」只读概览统计；失败不清零，保留重试入口。 */
  const [novelStats, setNovelStats] = useState<NovelOverviewStats | null>(null);
  const [novelStatsLoading, setNovelStatsLoading] = useState(false);
  const [novelStatsError, setNovelStatsError] = useState<string | null>(null);
  const [novelStatsNonce, setNovelStatsNonce] = useState(0);
  const [agents, setAgents] = useState<AgentSummary | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const selectedIdRef = useRef<string | null>(selectedId);
  /** 项目访问代次：A→B→A 后，前一次 A 的在途导航也已失效。 */
  const projectVisitRef = useRef(0);
  if (selectedIdRef.current !== selectedId) projectVisitRef.current += 1;
  selectedIdRef.current = selectedId;
  /** 模块点击序号：异步保存完成后只让最后一次点击更新本地状态。 */
  const moduleClickSeqRef = useRef(0);
  /** 进行中的模块离开确认：并发切换复用同一次询问，避免叠加多个对话框。 */
  const moduleLeaveRef = useRef<PendingModuleLeave | null>(null);
  /** 正文模块注册的落盘回调；null 表示当前未挂载正文编辑器。 */
  const manuscriptFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  const visualLeaveRef = useRef<(() => Promise<boolean>) | null>(null);
  const activeModuleRef = useRef<WorkspaceModuleId>("overview");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      // 卸载时释放仍在等待离开确认的调用方（模块切换 / 项目切换），不让 Promise 悬空。
      const pending = moduleLeaveRef.current;
      moduleLeaveRef.current = null;
      pending?.settle(false);
    };
  }, []);


  const modules = useMemo(
    () => resolveModuleOrder(profile, ctx.layout),
    [profile, ctx.layout],
  );
  const activeModule: WorkspaceModuleId = useMemo(() => {
    const requested = localModule ?? ctx.layout.activeModule;
    return modules.some((m) => m.id === requested) ? requested : modules[0]?.id ?? "overview";
  }, [localModule, ctx.layout.activeModule, modules]);
  const [manuscriptIssueReturn, setManuscriptIssueReturn, clearManuscriptOrigin] = useProjectManuscriptIssueReturn(selectedId, activeModule === "manuscript");
  const activeModuleLabel =
    modules.find((module) => module.id === activeModule)?.label ?? activeModule;
  /** 被项目布局隐藏的模块数（只用于展示，不参与导航派生）。 */
  const hiddenModuleCount = Math.max(0, profile.modules.length - modules.length);
  /** D1 任务关联页的统一三来源任务（计划 + 工作空间 + D1 证据），只在开发项目 links 页读取。 */
  const [devSources, setDevSources] = useState<{
    projectId: string;
    status: "loading" | "ready" | "error";
    tasks: DwsTaskRef[];
    error: string | null;
  } | null>(null);
  const [devSourceReloadKey, setDevSourceReloadKey] = useState(0);

  // 切项目的首次渲染早于 effect，不把上一项目的三来源数据交给新页面。
  const currentDevSources = devSources?.projectId === selectedId ? devSources : null;
  useEffect(() => {
    if (profile.kind !== "development" || activeModule !== "links" || !selectedId) {
      setDevSources(null);
      return;
    }
    let active = true;
    setDevSources({ projectId: selectedId, status: "loading", tasks: [], error: null });
    void dwsDevelopmentSummary(selectedId)
      .then(({ summary }) => {
        if (!active) return;
        if (summary.projectId !== selectedId) {
          setDevSources({ projectId: selectedId, status: "error", tasks: [],
            error: "统一任务来源与当前项目不一致，请重试。" });
          return;
        }
        setDevSources({ projectId: selectedId, status: "ready", tasks: summary.tasks ?? [], error: null });
      })
      .catch((error: unknown) => {
        if (!active) return;
        setDevSources({ projectId: selectedId, status: "error", tasks: [], error: errorMessage(error) });
      });
    return () => { active = false; };
  }, [activeModule, profile.kind, selectedId, devSourceReloadKey]);

  // 沉浸态：主列是唯一页面滚动容器；模块/项目切换时回到顶部，避免继承上一页位置。
  // Global 模式的主列不滚动（滚动仍由 `.tab-content-workspace` 承担），这里不做处理。
  useEffect(() => {
    if (!immersiveMode) return;
    const main = mainRef.current;
    if (main) main.scrollTop = 0;
  }, [immersiveMode, activeModule, selectedId]);

  // 展示层导航分组（只有小说声明；其他类型返回空数组，继续平铺导航）。
  const groupedNav = hasNavGroups(profile);
  const navGroups = useMemo(
    () => resolveNavGroups(profile, ctx.layout),
    [profile, ctx.layout],
  );
  const activeGroup = useMemo(
    () => navGroups.find((group) => group.modules.some((m) => m.id === activeModule)) ?? null,
    [navGroups, activeModule],
  );
  // 正文与场景共享写作工作台外框；子模块只决定各自内部布局。
  const novelWritingGroup = profile.kind === "novel" && activeGroup?.id === "manuscript";
  /** 小说项目模块入口最多（10 个），整项目共用单行工具条，避免「布局」被挤到第二行。 */
  const novelNav = profile.kind === "novel";
  /** 记住每个分组上次停留的子模块：在「设定/推进」间往返不会总跳回第一个。 */
  const lastGroupModuleRef = useRef<Record<string, WorkspaceModuleId>>({});
  useEffect(() => {
    if (!activeGroup) return;
    lastGroupModuleRef.current[activeGroup.id] = activeModule;
  }, [activeGroup, activeModule]);

  const picker = useWorkspaceTaskPicker(
    activeModule === "links" && Boolean(selectedId),
    ctx.links.map((l) => l.taskId),
  );

  /**
   * 事项页右栏的全书统计：只在小说项目的「推进 · 写作事项」页按需读取。
   * 与概览页共用同一聚合命令，但项目切换/离开模块后到达的结果一律丢弃；
   * 失败只显示错误与重试，不把字数或目标改成 0。
   */
  useEffect(() => {
    if (profile.kind !== "novel" || activeModule !== "items" || !selectedId) {
      setNovelStatsLoading(false);
      setNovelStatsError(null);
      return;
    }
    let cancelled = false;
    const scopedProjectId = selectedId;
    setNovelStats(null);
    setNovelStatsLoading(true);
    setNovelStatsError(null);
    void novelOverviewStats(scopedProjectId)
      .then((stats) => {
        if (cancelled || selectedIdRef.current !== scopedProjectId) return;
        setNovelStats(stats);
      })
      .catch((error: unknown) => {
        if (cancelled || selectedIdRef.current !== scopedProjectId) return;
        setNovelStatsError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled && selectedIdRef.current === scopedProjectId) setNovelStatsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [profile.kind, activeModule, selectedId, novelStatsNonce]);



  activeModuleRef.current = activeModule;
  const registerManuscriptFlush = useCallback(
    (flush: (() => Promise<boolean>) | null) => {
      manuscriptFlushRef.current = flush;
    },
    [],
  );
  /**
   * 询问活动模块守卫是否放弃未保存修改。返回 true = 可以离开（无脏数据或用户确认）；
   * false = 用户取消。并发离开请求复用同一个 Promise，只弹一次确认框。
   */
  const registerVisualLeaveGuard = useCallback((guard: (() => Promise<boolean>) | null) => {
    visualLeaveRef.current = guard;
  }, []);

  const confirmModuleLeave = useCallback((): Promise<boolean> => {
    if (activeModuleRef.current === "visuals" && visualLeaveRef.current) return visualLeaveRef.current();
    const guard = activeModuleGuard();
    if (!guard || !guard.isDirty()) return Promise.resolve(true);
    if (moduleLeaveRef.current) return moduleLeaveRef.current.promise;
    let settle!: (ok: boolean) => void;
    const promise = new Promise<boolean>((resolve) => {
      settle = resolve;
    });
    moduleLeaveRef.current = { guard, promise, settle };
    setModuleLeaveLabel(guard.label());
    return promise;
  }, []);

  /** 结束这次确认：ok=true 时执行守卫的 discard（明确放弃），随后放行等待方。 */
  const settleModuleLeave = useCallback((ok: boolean) => {
    const pending = moduleLeaveRef.current;
    moduleLeaveRef.current = null;
    setModuleLeaveLabel(null);
    if (!pending) return;
    if (ok) pending.guard.discard();
    pending.settle(ok);
  }, []);

  const projectLeaveGuardRef = useRef<() => Promise<boolean>>(async () => true);
  projectLeaveGuardRef.current = async () => {
    // 非正文模块的显式保存表单同样不能随项目切换静默丢弃。
    if (!(await confirmModuleLeave())) return false;
    if (activeModuleRef.current !== "manuscript") return true;
    const flush = manuscriptFlushRef.current;
    return flush ? flush() : true;
  };
  // 壳层切换项目前调用该守卫；失败时项目选择取消，正文面板与草稿保持原状。
  useEffect(() => {
    if (!registerProjectLeaveGuard) return;
    registerProjectLeaveGuard(() => projectLeaveGuardRef.current());
    return () => registerProjectLeaveGuard(null);
  }, [registerProjectLeaveGuard]);
  // 关闭诊断上下文：只暴露模块 ID（不含正文），壳层在关闭事务开始时读取。
  useEffect(() => {
    if (!registerCloseModule) return;
    registerCloseModule(() => activeModuleRef.current);
    return () => registerCloseModule(null);
  }, [registerCloseModule]);

  // 写作组的正文和场景都自带资料栏。组内切换不切换通用上下文栏，避免整个页帧重新居中。
  // 离开写作组或卸载后恢复外壳，用户偏好不被写回。
  useEffect(() => {
    registerDetailSuppressed?.(novelWritingGroup);
  }, [registerDetailSuppressed, novelWritingGroup]);
  useEffect(() => () => registerDetailSuppressed?.(false), [registerDetailSuppressed]);

  // 项目切换：清空模块覆盖与一次性交互状态（旧项目的编辑表单不得套到新项目）。
  useEffect(() => {
    setLocalModule(null);
    setModuleSaveFailed(false);
    // 目标章节只属于上一个项目：切项目必须丢弃，避免把 A 的章节带到 B。
    setPendingManuscriptChapterId(null);
  }, [selectedId]);

  const loadAgents = useCallback(async () => {
    setAgentLoading(true);
    setAgentError(null);
    try {
      const snap = await agentSnapshot();
      if (!mountedRef.current) return;
      const sums = snap.live_summary;
      setAgents({
        running: sums?.running ?? snap.runs.filter((r) => r.status === "running").length,
        waiting: sums?.waiting ?? snap.sessions.filter((s) => s.status === "waiting").length,
        failed: sums?.failed ?? snap.runs.filter((r) => r.status === "failed").length,
        truncated: Boolean(sums?.sessions_truncated || sums?.runs_truncated),
        at: new Date().toLocaleTimeString(),
      });
    } catch (e) {
      if (mountedRef.current) setAgentError(errorMessage(e));
    } finally {
      if (mountedRef.current) setAgentLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  // 数据层提示「写入已落到上一个项目」时如实转达。
  useEffect(() => {
    if (!ctx.lastStaleNotice) return;
    onNotice("info", ctx.lastStaleNotice);
    ctx.clearStaleNotice();
  }, [ctx.lastStaleNotice, ctx, onNotice]);

  /**
   * 模块切换事务（唯一所有者）。返回 `true` = 目标模块已成为当前页；
   * `false` = 守卫取消、正文 flush 失败、被后发点击取代或事务意外异常。
   *
   * 异常出口：守卫/flush/保存任一环节意外 reject 时，在此统一转为 `false` 并
   * 给出可追踪提示，调用方（分组导航、模块列表、跨模块请求）永远收到布尔结果，
   * 不会产生未处理的 Promise rejection。保存阶段抛出时撤回乐观模块，使页面与
   * 导航展开都回到最近确认的模块。
   */
  const switchModule = useCallback(
    async (m: WorkspaceModuleId, stillCurrent?: () => boolean, settingsSection?: "devProject", persist = true): Promise<boolean> => {
      const visit = projectVisitRef.current;
      const isCurrentVisit = () => mountedRef.current && projectVisitRef.current === visit;
      let optimistic = false;
      let seq = -1;
      try {
        if (!persist && !modules.some(module => module.id === m)) {
          onNotice("info", "目标模块已隐藏，请先恢复该入口。");
          return false;
        }
        if (m !== activeModule) {
          // 非正文模块的显式保存表单：切走会卸载内容区，脏数据必须先确认放弃。
          if (!(await confirmModuleLeave()) || !isCurrentVisit()) return false;
          // 离开正文模块前必须先完成正文落盘；失败则不切换，保留原页面与草稿。
          if (activeModule === "manuscript") {
            const flush = manuscriptFlushRef.current;
            if (flush && !(await flush())) return false;
          }
        }
        // 等待守卫期间，来源还可能关闭详情、切项目或请求另一张画布。
        if (!isCurrentVisit() || (stillCurrent && !stillCurrent())) return false;
        seq = moduleClickSeqRef.current + 1;
        moduleClickSeqRef.current = seq;
        setLinkDevProjectId(settingsSection === "devProject" ? selectedIdRef.current : null);
        if (m !== "items") setCreateItemRequest(null);
        setLocalModule(m);
        optimistic = true;
        // 仅临时的世界观反查与返回来源不写布局；保留原来的主动导航与守卫语义。
        if (!persist) {
          if (m !== "manuscript") clearManuscriptOrigin();
          return true;
        }
        const result = await context.saveModule(m);
        if (!isCurrentVisit()) return false;
        if (moduleClickSeqRef.current !== seq) return false;
        if (m !== "manuscript") clearManuscriptOrigin();
        if (result === "failed") {
          setModuleSaveFailed(true);
          onNotice("error", "模块位置未保存：下次打开会回到上次成功保存的模块");
        } else if (result === "stale") {
          setModuleSaveFailed(false);
        } else {
          setModuleSaveFailed(false);
          setLocalModule(null);
        }
        return true;
      } catch (e) {
        // 卸载后不得继续 setState / 提示；后发点击已接管时不回滚最新界面。
        if (!isCurrentVisit()) return false;
        if (optimistic && seq === moduleClickSeqRef.current) {
          setLocalModule(null);
          setModuleSaveFailed(false);
        }
        onNotice("error", `模块切换失败：${errorMessage(e)}`);
        return false;
      }
    },
    [activeModule, confirmModuleLeave, context, onNotice, clearManuscriptOrigin, modules],
  );

  const onLinkDevProject = () => {
    if (!modules.some((module) => module.id === "settings")) {
      onNotice("info", "「设置」已隐藏，请先在模块布局中显示它。");
      return;
    }
    void switchModule("settings", () => selectedIdRef.current === selectedId, "devProject");
  };
  const onCreateItem = async () => {
    if (!modules.some((module) => module.id === "items")) {
      onNotice("info", "「开发事项」已隐藏，请先在模块布局中显示它。");
      return;
    }
    const current = () => selectedIdRef.current === selectedId;
    if (!selectedId || !(await switchModule("items", current)) || !current()) return;
    setCreateItemRequest({ projectId: selectedId, token: ++createItemSequence.current });
  };
  const visualBackHere = visualBack?.projectId === selectedId ? visualBack : null;
  const graphCanvasOpen = !!graphReturnProject && graphReturnProject === selectedId && activeModule === "visuals";
  const visitedGraphCanvas = useRef(false);
  useEffect(() => {
    if (graphCanvasOpen) {
      visitedGraphCanvas.current = true;
    } else if (visitedGraphCanvas.current) {
      visitedGraphCanvas.current = false;
      setGraphReturnProject(null);
    }
  }, [graphCanvasOpen]);
  const visualItemHere = visualItemFocus?.projectId === selectedId ? visualItemFocus : null;
  const visualReturnHere = visualReturnFocus?.projectId === selectedId ? visualReturnFocus : null;
  const visitedVisualDestination = useRef<typeof visualBack>(null);
  useEffect(() => {
    if (!visualBackHere) {
      visitedVisualDestination.current = null;
      return;
    }
    if (activeModule === visualBackHere.destination) {
      visitedVisualDestination.current = visualBackHere;
    } else if (visitedVisualDestination.current === visualBackHere) {
      // Manual departure after the target opened must restore the ordinary module on next entry.
      setVisualBack(null);
      setVisualItemFocus(null);
    }
  }, [activeModule, visualBackHere]);
  const focusWorkspaceItem = async (id: string, documentId?: string): Promise<boolean> => {
    if (!selectedId || !(await switchModule("items")) || selectedIdRef.current !== selectedId) return false;
    // A linked item can have been added by another window since this list loaded.
    // Reload the project list before the destination can treat the cache miss as final.
    if (ctx.status !== "loading" && !ctx.items.some((item) => item.id === id)) void ctx.reload();
    setVisualBack(documentId === undefined ? null : { projectId: selectedId, documentId, destination: "items" });
    setVisualItemFocus({ projectId: selectedId, id, token: ++visualObjectToken.current });
    return true;
  };
  const focusVisualPlanningFeature = async (
    featureId: string,
    planId: string | undefined,
    documentId: string,
    isVisualCurrent: () => boolean,
  ): Promise<boolean> => {
    if (!selectedId || !isVisualCurrent()) return false;
    if (!planId) throw new Error("关联功能缺少所属计划，无法定位。");
    const isCurrent = () =>
      mountedRef.current && selectedIdRef.current === selectedId
      && activeModuleRef.current === "visuals" && isVisualCurrent();
    // Check the exact plan before reading its features or committing navigation.
    const plans = await planningListProjects(true);
    if (!isCurrent()) return false;
    if (!plans.some((plan) => plan.id === planId && plan.workspace_project_id === selectedId)) {
      throw new Error("关联计划不存在或不属于当前项目。");
    }
    const features = await planningListFeatures(planId);
    if (!isCurrent()) return false;
    if (!features.some((feature) => feature.id === featureId && feature.project_id === planId)) {
      throw new Error("关联功能已不存在或不属于此计划。");
    }
    return openPlanningFeature(
      { workspaceProjectId: selectedId, featureId, planId },
      undefined,
      () => {
        if (mountedRef.current && selectedIdRef.current === selectedId) {
          setVisualBack({ projectId: selectedId, documentId, destination: "projectManagement" });
        }
      },
      {
        enterCurrentProjectManagement: async (projectId) => {
          if (projectId !== selectedId || !isCurrent()) return false;
          // switchModule already owns the editor guard. Do not prompt twice.
          if (!await switchModule("projectManagement", isCurrent)) return false;
          // The old Viewer can be unmounted now; only the project still matters.
          return mountedRef.current && selectedIdRef.current === projectId;
        },
      },
    );
  };
  const returnToVisualDocument = async () => {
    if (!visualBackHere || !(await switchModule("visuals")) ||
        selectedIdRef.current !== visualBackHere.projectId) return;
    setVisualReturnFocus({
      projectId: visualBackHere.projectId,
      documentId: visualBackHere.documentId,
      token: ++visualObjectToken.current,
    });
    setVisualItemFocus(null);
    setVisualBack(null);
  };

  const switchModuleRef = useRef(switchModule);
  switchModuleRef.current = switchModule;
  useEffect(() => {
    if (activeModule !== "storyPlanning") setStoryPlanningEntry(null);
  }, [activeModule, selectedId]);
  const openStoryOutline = () => {
    if (!selectedId) return;
    const entry = { projectId: selectedId, initialTab: "outline" as const };
    setStoryPlanningEntry(entry);
    void switchModule("storyPlanning").then((switched) => {
      if (!switched) setStoryPlanningEntry((current) => current === entry ? null : current);
    });
  };

  /**
   * 专业模块请求「跳到正文并定位章节」（如出版页正文预览）。
   *
   * 复用概览页的待跳章节机制：先暂存 ID，再走统一模块切换（含草稿守卫与布局保存），
   * 切换被取消时撤回暂存，避免下次普通进入正文突然跳章。
   */
  const openManuscriptChapter = useCallback(
    (chapterId: string | null, target?: ManuscriptReturnTarget) => {
      const projectId = selectedIdRef.current;
      const issueReturn = chapterId && target && projectId
        ? { projectId, chapterId, target }
        : null;
      setManuscriptIssueReturn(issueReturn);
      setPendingManuscriptChapterId(chapterId);
      void switchModule("manuscript", () => selectedIdRef.current === projectId).then((switched) => {
        if (switched) return;
        setManuscriptIssueReturn((current) => current === issueReturn ? null : current);
        setPendingManuscriptChapterId((current) => (current === chapterId ? null : current));
      });
    },
    [switchModule],
  );

  const { creativeNavigation, navigateToCreative, consumeCreativeNavigation } = useWorkspaceCreativeNavigation(
    selectedId,
    switchModule,
    openManuscriptChapter,
  );

  /**
   * 一级分组切换：所有模块跳转仍然统一经过 `switchModule`（含正文 flush 与
   * 布局保存），不直接 setLocalModule。分组内上次停留的模块仍可见时优先回到它。
   */
  const switchGroup = useCallback(
    async (group: WorkspaceNavGroupView): Promise<boolean> => {
      if (group.modules.some((m) => m.id === activeModule)) return true;
      const remembered = lastGroupModuleRef.current[group.id];
      const target = group.modules.some((m) => m.id === remembered)
        ? (remembered as WorkspaceModuleId)
        : group.defaultModule;
      // 把 switchModule 的真实事务结果（守卫取消 / flush 失败 / 成功）交给导航层，
      // 由导航决定保留还是回滚乐观展开；不能丢弃 Promise。
      return switchModule(target);
    },
    [activeModule, switchModule],
  );

  /**
   * 外围页面进入研发管理的指定子视图：先走统一模块切换事务（含守卫与布局保存），
   * 成功后再下发一次性 viewRequest，避免切模块失败时残留错误的视图定位。
   */
  const openManagementView = useCallback((view: ProjectManagementView, qualityFeatureRef?: import("../lib/developmentLifecycle").EntityRef) => {
    const projectId = selectedIdRef.current;
    if (!projectId) return;
    if (qualityFeatureRef && (view !== "quality" || qualityFeatureRef.workspaceProjectId !== projectId
      || qualityFeatureRef.kind !== "feature" || !qualityFeatureRef.id || !qualityFeatureRef.planningProjectId)) return;
    const visit = projectVisitRef.current;
    const isCurrentVisit = () => mountedRef.current && selectedIdRef.current === projectId && projectVisitRef.current === visit;
    void switchModule("projectManagement", isCurrentVisit).then((opened) => {
      if (!opened || !isCurrentVisit()) return;
      setManagementViewRequest({ projectId, token: ++managementViewToken.current, view, qualityFeatureRef });
    });
  }, [switchModule]);

  // 外部模块定位（如右栏「项目设置」）：只认 token 变化，避免 layout 变化
  // 反复把用户手动切换的模块重置回请求值。
  const moduleRequestToken = moduleRequest?.token ?? 0;
  useEffect(() => {
    if (!moduleRequest) return;
    if (!modules.some((m) => m.id === moduleRequest.module)) return;
    void switchModuleRef.current(moduleRequest.module);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 token 变化时消费一次
  }, [moduleRequestToken]);

  /** 新增事项：本组件只做参数转发与结果回传，归档/校验/提示仍集中在壳层。 */
  const addItem = useCallback(
    async (rawTitle: string, rawStage: string): Promise<"ok" | "failed" | "stale" | undefined> => {
      if (!selectedId) return undefined;
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再修改事项");
        return undefined;
      }
      const title = rawTitle.trim();
      if (!title) {
        onNotice("error", "事项标题不能为空");
        return undefined;
      }
      const result = await context.addItem({ title, stage: rawStage });
      if (result === "failed") onNotice("error", "添加事项失败，内容仍保留在输入框");
      if (result === "stale") onNotice("info", "项目已切换，本次输入未提交");
      return result;
    },
    [selectedId, archived, context, onNotice],
  );

  const saveItem = useCallback(
    async (input: Parameters<typeof context.saveItem>[0]) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再保存事项");
        return "failed" as const;
      }
      const result = await context.saveItem(input);
      if (result === "failed") onNotice("error", "保存事项失败，内容仍保留在编辑区");
      if (result === "stale") onNotice("info", "项目已切换，本次修改未提交");
      return result;
    },
    [archived, context, onNotice],
  );

  const updateItem = useCallback(
    async (
      item: Parameters<typeof context.updateItem>[0],
      patch: Parameters<typeof context.updateItem>[1],
    ) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再编辑事项");
        return "failed" as const;
      }
      const result = await context.updateItem(item, patch);
      if (result === "failed") onNotice("error", "更新事项失败，草稿仍保留");
      if (result === "stale") onNotice("info", "项目已切换，本次修改未提交");
      return result;
    },
    [archived, context, onNotice],
  );

  const cycleItemStatus = useCallback(
    async (item: Parameters<typeof context.cycleItemStatus>[0]) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再修改事项状态");
        return;
      }
      const result = await context.cycleItemStatus(item);
      if (result === "failed") onNotice("error", "修改事项状态失败");
      if (result === "stale") onNotice("info", "项目已切换，本次操作未提交");
    },
    [context, onNotice, archived],
  );

  const addTaskLink = useCallback(
    async (taskId: string) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再关联任务");
        return;
      }
      const result = await context.addTaskLink(taskId);
      if (result === "failed") onNotice("error", "关联任务失败");
      if (result === "stale") onNotice("info", "项目已切换，本次关联未提交");
    },
    [context, onNotice, archived],
  );

  const removeTaskLink = useCallback(
    async (taskId: string) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再解除任务关联");
        return "failed" as const;
      }
      const result = await context.removeTaskLink(taskId);
      if (result === "failed") onNotice("error", "取消关联失败");
      if (result === "stale") onNotice("info", "项目已切换，本次关联未提交");
      return result;
    },
    [context, onNotice, archived],
  );

  const openFolder = useCallback(
    async (path: string) => {
      if (!path) return;
      try {
        await openSystemPath(path);
      } catch (e) {
        onNotice("error", `打开目录失败：${errorMessage(e)}`);
      }
    },
    [onNotice],
  );

  const openDevWorkbench = useCallback(() => {
    if (!project) return;
    if (!project.devProjectId) {
      onNotice("error", "该项目未关联开发项目；请先在项目设置里关联");
      return;
    }
    // 上下文提交与导航在同一事务里由 shell 处理：取消/失败不改变当前开发项目。
    onOpenDevWorkbench(project.devProjectId);
  }, [project, onOpenDevWorkbench, onNotice]);


  const gitSummary = useMemo(() => {
    const probe = devContext.probe;
    if (!project?.devProjectId) return { tone: "muted" as const, text: "未关联开发项目" };
    if (!devContext.devProject) {
      return {
        tone: "error" as const,
        text: devContext.reason ?? (devContext.error ? `读取失败：${devContext.error}` : "正在读取开发项目…"),
      };
    }
    if (!probe) {
      return {
        tone: "muted" as const,
        text: devContext.status === "loading" ? "正在探测 Git…" : devContext.reason ?? "未获取到 Git 摘要",
      };
    }
    switch (probe.status) {
      case "ok": {
        const parts = [
          probe.detached ? "detached HEAD" : `分支 ${probe.branch ?? "（未知）"}`,
          probe.dirtyCount === null ? "未提交变更数未统计" : `未提交 ${probe.dirtyCount}`,
        ];
        if (probe.isWorktree) parts.push("worktree");
        return { tone: "ok" as const, text: parts.join(" · ") };
      }
      case "not_a_repo":
        return { tone: "warn" as const, text: "开发项目根目录不是 Git 仓库（请检查登记的路径）" };
      case "git_unavailable":
        return { tone: "warn" as const, text: "未检测到可用的 Git 命令" };
      case "path_missing":
        return { tone: "error" as const, text: "开发项目根目录不存在" };
      default:
        return { tone: "muted" as const, text: `未知状态：${String(probe.status)}` };
    }
  }, [project?.devProjectId, devContext]);


  /**
   * 小说概览（2026-11-27，按效果图重构）：概览自身承载书籍 Hero、全书指标、
   * 创作进度、卷章结构、最近编辑、下一步重点与快速操作；不再在下方重复
   * 「项目信息 / 写作事项 / 任务关联」三张通用卡片。事项与关联仍由导航进入。
   */
  const renderNovelOverview = () => {
    if (!project) return null;
    return (
      <section className="ws-overview ws-overview-novel" aria-label="小说工作空间概览">
        {project.rootPath && !project.rootExists && (
          // 工作目录丢失是「错误 + 旧登记仍在」，不是空数据：说明保留哪部分事实，
          // 并指向项目设置里的重新指定入口，不提供无效按钮。
          <WorkspaceState
            kind="error"
            density="inline"
            title="工作目录不存在"
            hint="项目登记仍保留，可在项目设置中重新指定路径"
            testId="novel-overview-root-missing"
          />
        )}

        {selectedId && (
          <NovelOverviewSummary
            projectId={selectedId}
            projectName={project.name}
            projectNote={project.note}
            archived={project.status === "archived"}
            items={ctx.items}
            itemsStatus={ctx.itemsStatus}
            itemsError={ctx.itemsError}
            onReloadItems={() => void ctx.reload()}
            onOpenManuscript={(chapterId) => openManuscriptChapter(chapterId ?? null)}
            onOpenModule={(moduleId) => void switchModule(moduleId)}
          />
        )}
      </section>
    );
  };


  if (!project) {
    return <ProjectWorkspaceEmpty onCreateProject={onCreateProject} />;
  }

  /**
   * 开发工作空间七页统一入参（2026-11-28 七页效果图重构）：只装壳层**已持有**的事实。
   * 页面自身不反查项目、不发第二套读取；写操作仍走 ctx 的代次保护。
   */
  const devPageProps: DevPageProps = {
    project,
    projectId: project.id,
    archived,
    items: ctx.items,
    links: ctx.links,
    loadStatus: ctx.status || "idle",
    loadError: ctx.error,
    itemsStatus: ctx.itemsStatus,
    itemsError: ctx.itemsError,
    linksStatus: ctx.linksStatus,
    linksError: ctx.linksError,
    reload: ctx.reload,
    devProject: devContext.devProject,
    devProbe: devContext.probe,
    devStatus: devContext.status,
    devError: devContext.error,
    refreshDev: () => void devContext.refresh(),
    agents,
    agentLoading,
    agentError,
    reloadAgents: () => void loadAgents(),
    switchModule: (id) => void switchModule(id as WorkspaceModuleId),
    onOpenManagementView: openManagementView,
    onNotice,
    onOpenDevWorkbench,
    onNavigateWorkbench,
    openFolder: async (path) => {
      await openFolder(path);
    },
    addItem: ctx.addItem,
    saveItem,
    updateItem,
    actionError: ctx.actionError,
    cycleItemStatus: ctx.cycleItemStatus,
    removeItem: ctx.removeItem,
  };

  // 展开态跟随全局导航的宽度偏好，但收在「名称仍放得下」的下限 180px
  // 与专属导航上限 216px 之间；图标轨固定 72px。低于 180 时全局导航已经
  // 收成图标轨，专属导航若跟着收窄会隐藏名称却没有 collapsed 的 tooltip。
  const workspaceNavWidth = navCollapsed
    ? WORKSPACE_NAV_WIDTH_RAIL
    : Math.min(
        Math.max(workbenchLayout.navWidth, WORKBENCH_NAV_LABELS_COMPACT_BELOW_WIDTH),
        WORKSPACE_NAV_WIDTH_EXPANDED,
      );

  // 小说项目「推进」组（写作事项 / 任务关联）按统一原型（round37/round38）呈现：
  // 沉浸态下这两页没有项目页头，内容区直接从页卡开始（归档提示改在页内渲染同款黄色条）。
  // 只限沉浸态 + 小说项目这两页；Global 非沉浸模式保留页头与旧布局，其他 kind / 模块不变。
  const novelProgressFlatPage =
    immersiveMode
    && profile.kind === "novel"
    && (activeModule === "items" || activeModule === "links");

  return (
    <section
      className={`wb-project ui-page-frame${immersiveMode ? " wb-project-immersive" : ""}${profile.kind === "development" ? " wb-project-dev" : ""}${profile.kind === "novel" ? " wb-project-novel" : ""}${novelWritingGroup ? " wb-project-novel-writing" : ""}${immersiveMode && profile.kind === "novel" && activeModule === "manuscript" ? " wb-project-focus-novel" : ""}${immersiveMode && profile.kind === "novel" && activeModule === "scenePlanning" ? " wb-project-focus-novel-scene" : ""}${novelProgressFlatPage ? " wb-project-novel-progress" : ""}`}
      aria-label="项目工作空间"
      aria-busy={ctx.status === "loading"}
      style={
        immersiveMode
          ? ({
              "--ws-nav-width": `${workspaceNavWidth}px`,
            } as CSSProperties)
          : undefined
      }
    >
      <NovelWorkspaceAutoScan active={Boolean(project) && profile.kind === "novel"} projectId={project?.id} archived={archived} workspaceRootPath={project?.rootPath ?? null} />
      {/* 沉浸模式的专属侧栏：只换导航呈现，内容区仍是同一套业务分支。 */}
      {immersiveMode && (
        <WorkspaceNavigation
          // 项目切换必须重置导航本地展开状态：同一分组/模块 ID 在新项目里
          // 也应回到「当前分组已展开」，不能继承上一个项目的收起状态。
          key={`${selectedId}:${profile.kind}`}
          profile={profile}
          modules={modules}
          activeModule={activeModule}
          groupedNav={groupedNav}
          navGroups={navGroups}
          activeGroup={activeGroup}
          navStatus={
            ctx.navStatus ??
            (ctx.status === "loading"
              ? "loading"
              : ctx.status === "error"
                ? "error"
                : "ready")
          }
          navError={
            ctx.navError ??
            (ctx.navStatus === "error" || (!ctx.navStatus && ctx.status === "error")
              ? ctx.error
              : null)
          }
          onRetryNav={() => void context.reload()}
          onSelectModule={(module) => void switchModule(module)}
          onSelectGroup={switchGroup}
          onOpenLayoutEditor={() => setLayoutEditorOpen(true)}
          collapsed={navCollapsed}
          onToggleCollapsed={toggleNavCollapsed}
        />
      )}
      <div className="wb-project-main" ref={mainRef}>
      {!novelProgressFlatPage && (
      <ProjectWorkspaceHeader
        project={project}
        profile={profile}
        showDevWorkbenchAction={profile.kind !== "development"}
        itemsCount={ctx.items.length}
        linksCount={ctx.links.length}
        archived={archived}
        loadError={ctx.error}
        onReload={() => void context.reload()}
        onNavigateWorkbench={onNavigateWorkbench}
        onOpenSettings={() => void switchModule("settings")}
        onEditRootFolder={workFolderChange.choose}
        onOpenRootFolder={
          project.rootPath
            ? () => {
                if (project.rootPath) void openFolder(project.rootPath);
              }
            : undefined
        }
      />
      )}

      {/* 导航语义：一级是分组（或平铺模块）入口，二级是组内模块入口，选中态用
          aria-current="page"；布局按钮是普通操作，独立于导航容器。导航项来自
          navGroups / modules 数据结构，不写死。键盘：Tab 逐个聚焦、Enter/Space
          原生激活、方向键/Home/End 只移焦点（内置于 SectionNavigation，
          docs/ui-themes/15-section-navigation.md）。 */}
      {/* 沉浸模式已有纵向专属侧栏，横向模块导航整体收起，避免两套导航同时出现；
          Global 模式保持原工具栏（含加载态与「布局」入口）。 */}
      {!immersiveMode && (
        <>
          <div data-game-overview={profile.kind === "game" && activeModule === "overview" || undefined}
            className={`ws-tabs ui-toolbar-row${novelNav ? " ws-tabs--novel" : ""}${novelWritingGroup ? " ws-tabs--novel-writing" : ""}`}>
            <SectionNavigation
              items={
                groupedNav
                  ? navGroups.map((group) => ({
                      id: group.id,
                      label: group.label,
                      icon: workspaceNavGroupIcon(group.id),
                      // 只有多子项分组可折叠；单模块分组本身就是唯一页面。
                      expanded:
                        group.modules.length > 1
                          ? group.id === activeGroup?.id
                          : undefined,
                    }))
                  : modules.map((m) => ({
                      id: m.id,
                      label: m.label,
                      icon: workspaceModuleIcon(m.id),
                    }))
              }
              activeId={groupedNav ? activeGroup?.id ?? "" : activeModule}
              // 当前分组只表达「包含当前页面」；二级条才是唯一选中页。
              // 单模块分组没有二级条，仍按叶子页表达选中。
              activeRole={
                groupedNav && activeGroup && activeGroup.modules.length > 1
                  ? "group"
                  : "page"
              }
              onSelect={(id) => {
                if (groupedNav) {
                  const group = navGroups.find((g) => g.id === id);
                  if (group) void switchGroup(group);
                } else {
                  // id 来自上方 modules 列表，域就是 WorkspaceModuleId
                  void switchModule(id as WorkspaceModuleId);
                }
              }}
              wheelScroll
              aria-label="工作空间模块"
            />
            {ctx.status === "loading" && (
              <span className="ws-tab-loading"><Spinner size={12} /> 加载中</span>
            )}
            <span className="ws-tabs-spacer" />
            <button
              type="button"
              className="ws-btn ws-btn-quiet ws-layout-trigger"
              aria-label="编辑模块布局"
              data-tip="排序 / 显隐（按项目保存）"
              onClick={() => setLayoutEditorOpen(true)}
            >
              <Settings2 size={13} aria-hidden="true" />
              布局
            </button>
          </div>
          {groupedNav && activeGroup && activeGroup.modules.length > 1 && (
            <SectionNavigation
              items={activeGroup.modules.map((m) => ({ id: m.id, label: m.label }))}
              activeId={activeModule}
              onSelect={(id) => void switchModule(id as WorkspaceModuleId)}
              aria-label={`${activeGroup.label}子模块`}
              className={novelWritingGroup ? "ws-novel-writing-subnav" : undefined}
              wheelScroll={novelNav}
              size="sm"
            />
          )}
        </>
      )}
      <ProjectLayoutEditor
        open={layoutEditorOpen}
        profile={profile}
        layout={ctx.layout}
        archived={project.status === "archived"}
        onClose={() => setLayoutEditorOpen(false)}
        onSave={(layout) => context.saveLayout(layout)}
        onNotice={(message, kind) =>
          onNotice(kind === "success" ? "ok" : kind === "error" ? "error" : "info", message)
        }
      />
      {moduleSaveFailed && (
        <div className="ws-meta" data-tone="warn">
          当前模块位置未保存成功（仅影响下次打开时的默认模块）
          {ctx.actionError ? `：${ctx.actionError}` : ""}
        </div>
      )}

      {activeModule === "overview" &&
        profile.kind !== "ai_comic" &&
        (profile.kind === "novel" ? (
          renderNovelOverview()
        ) : profile.kind === "development" ? (
          // 项目身份作为组件身份：切项目立即销毁旧概览的风险/构建/交接/计划本地状态，
          // 首帧不会展示上一项目数据；请求代次保护仍在 OverviewPanel 内保留。
          <OverviewPanel key={`dev-overview:${devPageProps.projectId}`} {...devPageProps}
            onCreateItem={onCreateItem} onLinkDevProject={onLinkDevProject} />
        ) : profile.kind === "game" ? (
          <GameOverview key={project.id} project={project} ctx={ctx}
            onSwitchModule={(id) => void switchModule(id)} onOpenItem={(id) => void focusWorkspaceItem(id)}
            onOpenDevWorkbench={() => void openDevWorkbench()} />
        ) : (
          <>
            <section className="ws-overview" aria-label="项目概览与快捷入口">
              <div className="ws-overview-stats">
                <div className="ws-stat">
                  <strong>{ctx.items.length}</strong>
                  <span>事项</span>
                </div>
                <div className="ws-stat">
                  <strong>{ctx.items.filter((it) => it.status === "done").length}</strong>
                  <span>已完成</span>
                </div>
                <div className="ws-stat">
                  <strong>{ctx.links.length}</strong>
                  <span>关联任务</span>
                </div>
                <div className="ws-stat">
                  <strong>
                    {
                      ctx.items.filter((it) => {
                        const status = it.status as string;
                        return status === "doing" || status === "in_progress";
                      }).length
                    }
                  </strong>
                  <span>进行中</span>
                </div>
              </div>
              <div className="ws-overview-actions">
                <button type="button" className="ws-btn" onClick={() => void switchModule("items")}>
                  <Plus size={12} /> 新增事项
                </button>
                <button type="button" className="ws-btn" onClick={() => void switchModule("links")}>
                  <Link2 size={12} /> 关联任务
                </button>
                {project?.devProjectId && (
                  <button
                    type="button"
                    className="ws-btn ws-btn-primary"
                    onClick={() => onOpenDevWorkbench(project.devProjectId!)}
                  >
                    <GitBranch size={12} /> 开发工作台
                  </button>
                )}
                {project?.rootPath && project.rootExists && (
                  <button type="button" className="ws-btn" onClick={() => void openFolder(project.rootPath)}>
                    <FolderOpen size={12} /> 打开目录
                  </button>
                )}
              </div>
              {project && (
                <p className="ws-overview-meta">
                  创建于 {formatLocalizedDateTime(project.createdAt)} · 最近更新{" "}
                  {formatLocalizedDateTime(project.updatedAt)}
                </p>
              )}
            </section>
            <ProjectProgressCard
              projectId={selectedId}
              archived={project.status === "archived"}
            />
            <div className="ws-overview-grid ui-adaptive-grid">
              {profile.homeCards.map((card) => {
                const cap = WORKSPACE_CAPABILITIES[card.capability];
                return (
                  <section className="ws-card" key={card.id} aria-label={card.title}>
                    <header className="ws-card-head">
                      <h3>{card.title}</h3>
                      <span className={`ws-badge ws-badge-${cap.state}`}>{CAPABILITY_STATE_LABEL[cap.state]}</span>
                    </header>
                    {ctx.status === "loading" && card.body !== "agents" && card.body !== "git" ? (
                      <div className="ws-state" data-tone="muted">
                        <Spinner size={12} /> 正在加载…
                      </div>
                    ) : (
                      <ProjectOverviewCards
                        card={card}
                        ctx={ctx}
                        project={project}
                        profile={profile}
                        devContext={devContext}
                        gitSummary={gitSummary}
                        agents={agents}
                        agentLoading={agentLoading}
                        agentError={agentError}
                        onReloadAgents={() => void loadAgents()}
                        onOpenFolder={(path) => void openFolder(path)}
                        onSwitchModule={(id) => void switchModule(id as WorkspaceModuleId)}
                        onOpenDevWorkbench={() => void openDevWorkbench()}
                        onNavigateWorkbench={onNavigateWorkbench}
                      />
                    )}
                  </section>
                );
              })}
            </div>
            {project && profile.kind === "general" ? (
              <ProjectHubDomainSummary
                projectId={project.id}
                projectKind={profile.kind}
                projectArchived={project.status === "archived"}
              />
            ) : null}
          </>
        ))}

      {visualBackHere && activeModule === visualBackHere.destination && (
        <div className="ui-toolbar-row">
          <button className="btn ghost small" type="button" onClick={() => void returnToVisualDocument()}>
            返回关联画布
          </button>
        </div>
      )}

      {(activeModule === "projectManagement" || graphCanvasOpen) && project && (
        <div hidden={graphCanvasOpen} style={graphCanvasOpen ? undefined : { display: "contents" }}>
        {lifecycleReturnProject === project.id && !graphCanvasOpen && <button className="btn ghost small" type="button"
          onClick={() => void switchModule("links").then((opened) => { if (opened) setLifecycleReturnProject(null); })}>返回任务关联</button>}
        <ProjectManagementPanel
          key={project.id}
          project={project}
          archived={project.status === "archived"}
          onNotice={onNotice}
          onSwitchModule={(id) => void switchModule(id)}
          visible={!graphCanvasOpen}
          focusLifecycleObject={lifecycleObjectFocus}
          onLifecycleFocusConsumed={(token) => setLifecycleObjectFocus((current) => current?.token === token ? null : current)}
          viewRequest={managementViewRequest?.projectId === project.id ? managementViewRequest : null}
          onViewRequestConsumed={onManagementViewConsumed}
          onOpenVisual={(ref) => {
            if (ref.workspaceProjectId !== project.id || ref.kind !== "visual") return;
            setGraphReturnProject(project.id);
            setVisualReturnFocus({ projectId: project.id, documentId: ref.id, token: ++visualObjectToken.current });
            void switchModule("visuals").then((opened) => {
              if (!opened && selectedIdRef.current === project.id) {
                setGraphReturnProject(null);
                setVisualReturnFocus(null);
              }
            });
          }}
        />
        </div>
      )}

      {graphCanvasOpen && (
        <div className="ui-toolbar-row">
          <button type="button" className="btn ghost small" onClick={() => void switchModule("projectManagement")}>
            返回研发关系图
          </button>
        </div>
      )}

      {activeModule === "visuals" && project && (
        <VisualWorkbenchPanel
          key={project.id}
          workspaceProjectId={project.id}
          projectName={project.name}
          focusDocumentRequest={visualReturnHere
            ? { ...visualReturnHere, origin: "linked-return" }
            : visualDocumentRequest}
          onFocusConsumed={(token) => {
            if (visualReturnHere?.token === token) {
              setVisualReturnFocus((current) => current?.token === token ? null : current);
            } else {
              onVisualDocumentConsumed?.(token);
            }
          }}
          registerLeaveGuard={registerVisualLeaveGuard}
          onOpenWorkspaceItem={focusWorkspaceItem}
          onOpenPlanningFeature={focusVisualPlanningFeature}
          immersiveMode={immersiveMode}
          onToggleImmersive={() => window.dispatchEvent(new Event(WORKBENCH_IMMERSIVE_TOGGLE_EVENT))}
          renderHeader={profile.kind === "development" ? ({ tools }) => (
            <DevModuleHead
              title="设计画布"
              actions={tools}
            />
          ) : undefined}
        />
      )}

      {activeModule === "items" &&
        (profile.kind === "development" && visualBackHere?.destination !== "items" ? (
          // 切项目重建事项面板，清空选中、筛选和草稿，避免旧事项跨项目写入。
          <ItemsPanel key={`dev-items:${devPageProps.projectId}`} {...devPageProps}
            createItemRequest={createItemRequest?.projectId === project.id ? createItemRequest.token : undefined}
            onCreateItemConsumed={(token) => setCreateItemRequest((pending) => pending?.token === token ? null : pending)} />
        ) : (
          <GenericItemsPanel
            projectId={project.id}
            focusItem={visualItemHere}
            onFocusItemConsumed={(token) => {
              setVisualItemFocus((current) => current?.token === token ? null : current);
            }}
            items={ctx.items}
            status={ctx.status}
            error={ctx.error}
            archived={archived}
            kind={profile.kind}
            itemsNoun={ITEMS_NOUN[profile.kind]}
            stageHint={STAGE_HINT[profile.kind]}
            emptyHint={ITEMS_EMPTY_HINT[profile.kind]}
            onAddItem={addItem}
            onSaveItem={saveItem}
            onCycleItemStatus={cycleItemStatus}
            onRemoveItem={context.removeItem}
            onOpenOverview={() => void switchModule("overview")}
            onRetry={() => void context.reload()}
            novelStats={novelStats}
            novelStatsLoading={novelStatsLoading}
            novelStatsError={novelStatsError}
            onRetryNovelStats={() => setNovelStatsNonce((value) => value + 1)}
          />
        ))}

      {activeModule === "manuscript" && project && (
        <NovelManuscriptPanel
          key={project.id}
          projectId={project.id}
          archived={project.status === "archived"}
          rootPath={project.rootPath ?? null}
          rootExists={project.rootExists}
          onNotice={onNotice}
          registerFlush={registerManuscriptFlush}
          initialChapterId={pendingManuscriptChapterId}
          onInitialChapterApplied={() => setPendingManuscriptChapterId(null)}
          onOpenOutline={openStoryOutline}
          {...manuscriptObjectNavigation(project.id, manuscriptIssueReturn, navigateToCreative, setManuscriptIssueReturn)}
          immersiveMode={immersiveMode}
        />
      )}

      {/* 专业领域模块（人物 / 世界观 / 资源 / 构建 / 剧集 / 分镜 / 里程碑 /
          资料 / Git / Agent）：按 kind 从注册表取实现；key 带项目 ID，
          切项目即重挂，杜绝跨项目残留状态。 */}
      {project && (activeModule === "overview" ? profile.kind === "ai_comic" : !BUILTIN_MODULES.has(activeModule)) && (
        <CreativeModuleHost
          key={`${project.id}:${activeModule}`}
          moduleId={activeModule as CreativeModuleId}
          kind={profile.kind}
          projectId={project.id}
          projectName={project.name}
          archived={project.status === "archived"}
          rootPath={project.rootPath || null}
          rootExists={project.rootExists}
          devProjectId={project.devProjectId}
          onNotice={onNotice}
          // 开发工作台导航统一交给壳层事务（不在专业模块里另写一套跳转）。
          onOpenDevWorkbench={onOpenDevWorkbench}
          switchModule={(id) => switchModule(id as WorkspaceModuleId)}
          {...(profile.kind === "development" && (activeModule === "git" || activeModule === "builds") ? { onLinkDevProject } : {})}
          // 构建与验收 → 质量与验收：只带功能 ID，由研发管理按项目门禁解析引用。
          {...(profile.kind === "development" && activeModule === "builds"
            ? { onOpenQualityFeature: (ref: import("../lib/developmentLifecycle").EntityRef) => openManagementView("quality", ref) }
            : {})}
          // 仅运行时透传的专业模块扩展（不进入 CreativeModuleProps 公共契约）：
          // 出版页「正文预览 / 新建」需要跳正文并定位章节。
          {...{ openManuscriptChapter, confirmModuleLeave, ...(storyPlanningEntry?.projectId === project.id ? { initialTab: storyPlanningEntry.initialTab } : {}) }}
          navigationRequest={creativeNavigation}
          onNavigationConsumed={consumeCreativeNavigation}
          navigateTo={navigateToCreative}
        />
      )}

      {activeModule === "links" && selectedId && (
        <ProjectTaskLinksPanel
          key={selectedId}
          workspaceProjectId={selectedId}
          projectName={project?.name}
          projectKind={profile.kind}
          links={ctx.links}
          sourceTasks={profile.kind === "development" ? currentDevSources?.tasks ?? [] : undefined}
          sourceStatus={profile.kind === "development" ? currentDevSources?.status ?? "loading" : undefined}
          sourceError={profile.kind === "development" ? currentDevSources?.error : undefined}
          picker={picker}
          status={ctx.status}
          error={ctx.error}
          actionError={ctx.actionError}
          actionErrorCode={ctx.actionErrorCode}
          archived={archived}
          subjectLabel={TASK_LINK_SUBJECT[profile.kind]}
          onAddLink={addTaskLink}
          onRemoveLink={removeTaskLink}
          onOpenLifecycleObject={profile.kind === "development" ? (ref) => {
            if (ref.workspaceProjectId !== selectedId) return;
            void switchModule("projectManagement").then((opened) => {
              if (!opened || selectedIdRef.current !== ref.workspaceProjectId) return;
              setLifecycleReturnProject(ref.workspaceProjectId);
              setLifecycleObjectFocus({ token: ++lifecycleFocusToken.current, ref });
            });
          } : undefined}
          onRetry={() => {
            void context.reload();
            if (profile.kind === "development") setDevSourceReloadKey((key) => key + 1);
          }}
        />
      )}
      {activeModule === "settings" && project && (
        <ProjectSettingsPanel
          key={project.id}
          initialSection={linkDevProjectId === project.id ? "devProject" : undefined}
          onNavigateWorkbench={onNavigateWorkbench}
          project={project}
          archived={archived}
          profile={profile}
          layout={ctx.layout}
          onSaveLayout={(nextLayout) => context.saveLayout(nextLayout)}
          onOpenLayoutEditor={() => setLayoutEditorOpen(true)}
          onSwitchModule={(id) => void switchModule(id)}
          devProjects={devProjects}
          onNotice={onNotice}
          onProjectsChanged={onProjectsChanged}
          onSelectProject={onSelectProject}
          beforeDelete={confirmModuleLeave}
          onRefreshDevProjects={onRefreshDevProjects}
          onReloadContext={() => context.reload()}
          isCurrentProject={() => selectedIdRef.current === project.id}
          openFolder={openFolder}
        />
      )}
      {/* P1：右侧上下文栏按当前模块投送专业信息（Portal 到外壳详情宿主）。
          只呈现真实可算出的字段；统计未就绪/失败时如实说明，不补占位数字。
          仅在沉浸模式投送，Global 模式的右栏行为保持原样。 */}
      {immersiveMode && (
        <WorkbenchPageDetail
          title={`${profile.label}工作空间`}
          actions={
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              aria-label="编辑模块布局"
              data-tip="排序 / 显隐（按项目保存）"
              onClick={() => setLayoutEditorOpen(true)}
            >
              <Settings2 size={12} aria-hidden="true" />
              布局
            </button>
          }
        >
          <WorkbenchDetailFacts
            rows={[
              {
                label: "项目类型",
                value: `${profile.label} · 可见 ${modules.length} / 共 ${profile.modules.length} 个模块`,
              },
              { label: "当前模块", value: activeModuleLabel },
              {
                label: "模块布局",
                value: hiddenModuleCount > 0 ? `已隐藏 ${hiddenModuleCount} 项` : "默认顺序",
              },
              profile.kind === "novel" && novelStats
                ? {
                    label: "篇幅",
                    value: `${novelStats.volumes} 卷 / ${novelStats.chapters} 章 / ${novelStats.words.toLocaleString("zh-CN")} 字`,
                  }
                : null,
              profile.kind === "novel" && novelStats
                ? {
                    label: "设定",
                    value: `${novelStats.characters} 人物 / ${novelStats.locations} 地点 / ${novelStats.worldviews} 世界观`,
                  }
                : null,
            ]}
          />
          {novelStatsLoading && <p className="ws-meta">正在读取专业统计…</p>}
          {novelStatsError && (
            <p className="ws-meta">专业统计读取失败：{novelStatsError}</p>
          )}
        </WorkbenchPageDetail>
      )}
      </div>
      {workFolderChange.dialog}
      <ConfirmDialog
        open={moduleLeaveLabel !== null}
        title="放弃未保存的修改？"
        confirmLabel="放弃并离开"
        cancelLabel="继续编辑"
        danger
        detail={
          moduleLeaveLabel
            ? `「${moduleLeaveLabel}」还有未保存的修改；离开后这些修改会丢失。`
            : undefined
        }
        onCancel={() => settleModuleLeave(false)}
        onConfirm={() => settleModuleLeave(true)}
      />
    </section>
  );
}
