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
import { openPath as openSystemPath } from "@tauri-apps/plugin-opener";
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ClipboardList,
  Code2,
  FolderKanban,
  FolderOpen,
  GitBranch,
  Info,
  Layers,
  Link2,
  Loader2,
  Pencil,
  Plus,
  RefreshCw,
  Settings2,
  Trash2,
} from "lucide-react";

import WorkbenchPageHeader from "./WorkbenchPageHeader";
import NovelManuscriptPanel from "./NovelManuscriptPanel";
// 小说专属概览摘要（第三轮）：仅 novel 项目渲染，通用项目概览不受影响。
import { NovelOverviewSummary } from "./creative/novel/NovelOverviewSummary";
import { novelOverviewStats } from "./creative/novel/ipc";
import type { NovelOverviewStats } from "./creative/novel/types";
import CreativeModuleHost from "./creative/CreativeModuleHost";
import OverviewPanel from "./creative/development/OverviewPanel";
import ItemsPanel from "./creative/development/ItemsPanel";
import type { DevPageProps } from "./creative/development/pageProps";
import type {
  CreativeModuleId,
  CreativeNavigationRequest,
  CreativeNavigationTarget,
} from "./creative/types";
import Select from "../components/ui/Select";
import CollapsibleSection from "../components/ui/CollapsibleSection";
import SectionNavigation from "../components/ui/SectionNavigation";
import WorkspaceNavigation from "./WorkspaceNavigation";
import { WorkbenchDetailFacts, WorkbenchPageDetail } from "./pageDetail";
import {
  agentSnapshot,
  workspaceProjectDelete,
  workspaceProjectSave,
  workspaceProjectSetStatus,
  type DevProject,
  type WorkspaceKind,
  type WorkspaceProject,
  type WorkspaceTaskLink,
  type WorkspaceItem,
} from "../lib/bridge";
import { errorMessage } from "../lib/errors";
import { pickFolder } from "../lib/filesWorkspace/folderPicker";
import { formatLocalizedDateTime } from "../i18n/format";
import {
  useWorkspaceDevContext,
  useWorkspaceProjectContext,
  useWorkspaceTaskPicker,
  type TaskPickerStatus,
} from "../workspace/useWorkspaceProjectContext";
import { scopeWorkspaceContext } from "../workspace/workspaceContextScope";
import ProjectLayoutEditor from "../workspace/ProjectLayoutEditor";
import { ProjectProgressCard, ProjectResourcesCard } from "../workspace/ProjectWorkspaceExtras";
import { workspaceProfileIcon } from "../workspace/workspaceProfileIcons";
import {
  CAPABILITY_STATE_LABEL,
  WORKSPACE_CAPABILITIES,
  WORKSPACE_PROFILES,
  canInvokeCapability,
  hasNavGroups,
  resolveModuleOrder,
  resolveNavGroups,
  resolveWorkspaceProfile,
  type WorkspaceCard,
  type WorkspaceModuleId,
  type WorkspaceNavGroupView,
  type WorkspaceProfile,
} from "../workspace/workspaceProfiles";
import "./ProjectWorkspacePanel.css";
// 沉浸态专属侧栏样式独立成文件：改动边界只覆盖 ADR-0013 的导航呈现。
import "./immersiveWorkspace.css";

const KIND_OPTIONS: { value: WorkspaceKind; label: string }[] = (
  Object.values(WORKSPACE_PROFILES) as WorkspaceProfile[]
).map((p) => ({ value: p.kind, label: p.label }));

const ITEM_STATUS_LABEL: Record<string, string> = {
  todo: "待办",
  doing: "进行中",
  blocked: "受阻",
  done: "完成",
  archived: "归档",
};

/** 任务关联表里的日期只到天，避免长格式把「截止 / 更新」列撑爆。 */
function formatTaskDay(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleDateString("zh-CN");
}

/** 任务优先级 1/2/3 → 高/中/低；其他值按原数字显示，不猜语义。 */
function taskPriorityLabel(priority: number): string {
  if (priority === 1) return "高";
  if (priority === 2) return "中";
  if (priority === 3) return "低";
  return String(priority);
}

/** 概览数字统一用千分位；小说口径只统计字数，不做万/亿缩写。 */
function formatWordCount(value: number): string {
  return Number.isFinite(value) ? Math.max(0, Math.round(value)).toLocaleString("zh-CN") : "0";
}

/**
 * 壳层自己渲染的通用模块（内容写在下面各 `activeModule === ...` 分支里）。
 * 其余模块都是专业领域模块，统一交给 `CreativeModuleHost` 按 `kind` 分桶装配：
 * 这样五条开发线只写自己的内容组件，不必改本文件。
 */
const BUILTIN_MODULES = new Set<WorkspaceModuleId>([
  "overview",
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

/** 共享模块里会复用的领域文案：避免在 JSX 里散落 kind 三元表达式，
 *  也避免 development 落入小说默认分支（写作 / 章节）。 */
const TASK_LINK_SUBJECT: Record<WorkspaceKind, string> = {
  development: "开发事项",
  game: "游戏制作",
  ai_comic: "漫剧制作",
  novel: "写作",
  general: "项目事项",
};

const SETTINGS_COOP_PROCESS: Record<WorkspaceKind, string> = {
  development: "开发流程",
  game: "游戏制作流程",
  ai_comic: "漫剧制作流程",
  novel: "写作流程",
  general: "项目流程",
};

export type ProjectPanelNoticeKind = "ok" | "error" | "info";
export type ProjectPanelNavResult = "switched" | "pending" | "blocked";

/** 导航键盘契约已收编进公共 SectionNavigation（<nav> + aria-current，
 *  方向键只移焦点、Enter/Space 原生激活），见 docs/ui-themes/15-section-navigation.md。 */

interface AgentSummary {
  running: number;
  waiting: number;
  failed: number;
  truncated: boolean;
  at: string;
}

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
  onNotice,
  registerProjectLeaveGuard,
  registerCloseModule,
  immersiveMode = false,
}: ProjectWorkspacePanelProps) {
  const selectedId = project?.id ?? null;
  const profile = useMemo(() => resolveWorkspaceProfile(project?.kind), [project?.kind]);
  const context = useWorkspaceProjectContext(selectedId, profile);
  // 首渲染隔离：项目切换那一帧不渲染上一个项目的数据。
  const ctx = scopeWorkspaceContext(context, selectedId, profile);
  const archived = project?.status === "archived";
  const devContext = useWorkspaceDevContext(project?.devProjectId ?? null);

  const [localModule, setLocalModule] = useState<WorkspaceModuleId | null>(null);
  /**
   * 对象级跨模块导航（P2-2）：壳层本地一次性请求，不写布局、不进全局 store。
   * 目标模块消费后清空；项目切换/切换失败/超时都会丢弃，避免返回时残留定位。
   */
  const [creativeNavigation, setCreativeNavigation] =
    useState<CreativeNavigationRequest | null>(null);
  /** 概览「继续写这一章」暂存的目标章节；正文面板消费后清空，普通切换模块不传。 */
  const [pendingManuscriptChapterId, setPendingManuscriptChapterId] = useState<string | null>(
    null,
  );
  const [moduleSaveFailed, setModuleSaveFailed] = useState(false);
  const [layoutEditorOpen, setLayoutEditorOpen] = useState(false);
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemStage, setNewItemStage] = useState("");
  const [itemStatusFilter, setItemStatusFilter] = useState("all");
  const [itemStageFilter, setItemStageFilter] = useState("all");
  const [itemQuery, setItemQuery] = useState("");
  /** 事项页右栏「写作节奏与全书目标」只读概览统计；失败不清零，保留重试入口。 */
  const [novelStats, setNovelStats] = useState<NovelOverviewStats | null>(null);
  const [novelStatsLoading, setNovelStatsLoading] = useState(false);
  const [novelStatsError, setNovelStatsError] = useState<string | null>(null);
  const [novelStatsNonce, setNovelStatsNonce] = useState(0);
  const [linkQuery, setLinkQuery] = useState("");
  const [linkStatusFilter, setLinkStatusFilter] = useState<TaskPickerStatus>("all");
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState("");
  const [editKind, setEditKind] = useState<WorkspaceKind>("general");
  const [editRoot, setEditRoot] = useState("");
  const [editDev, setEditDev] = useState("");
  const [editNote, setEditNote] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [agents, setAgents] = useState<AgentSummary | null>(null);
  const [agentLoading, setAgentLoading] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  /** 模块点击序号：异步保存完成后只让最后一次点击更新本地状态。 */
  const moduleClickSeqRef = useRef(0);
  /** 导航请求序号：同一毫秒内多次请求也必须得到不同 id。 */
  const creativeNavigationSeqRef = useRef(0);
  /** 正文模块注册的落盘回调；null 表示当前未挂载正文编辑器。 */
  const manuscriptFlushRef = useRef<(() => Promise<boolean>) | null>(null);
  const activeModuleRef = useRef<WorkspaceModuleId>("overview");

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 项目被归档时立即退出编辑表单，避免归档期间继续保存项目元数据。
  useEffect(() => {
    if (archived) setEditing(false);
  }, [archived]);

  const modules = useMemo(
    () => resolveModuleOrder(profile, ctx.layout),
    [profile, ctx.layout],
  );
  const activeModule: WorkspaceModuleId = useMemo(() => {
    const requested = localModule ?? ctx.layout.activeModule;
    return modules.some((m) => m.id === requested) ? requested : modules[0]?.id ?? "overview";
  }, [localModule, ctx.layout.activeModule, modules]);
  const activeModuleLabel =
    modules.find((module) => module.id === activeModule)?.label ?? activeModule;
  /** 被项目布局隐藏的模块数（只用于展示，不参与导航派生）。 */
  const hiddenModuleCount = Math.max(0, profile.modules.length - modules.length);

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
  /** 已关联任务使用自己的搜索/状态筛选；可关联任务沿用服务端查询条件。 */
  const filteredLinkedTasks = useMemo(() => {
    const query = linkQuery.trim().toLowerCase();
    return ctx.links.filter((link: WorkspaceTaskLink) => {
      if (query && !link.title.toLowerCase().includes(query)) return false;
      if (linkStatusFilter === "completed") return link.status === "completed";
      if (linkStatusFilter === "pending") return link.status !== "completed";
      return true;
    });
  }, [ctx.links, linkQuery, linkStatusFilter]);

  const linkedStatusCounts = useMemo(() => {
    const completed = ctx.links.filter((link) => link.status === "completed").length;
    return { all: ctx.links.length, completed, pending: ctx.links.length - completed };
  }, [ctx.links]);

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

  /** 事项页的阶段筛选候选：只来自当前项目真实存在的阶段，不造预设阶段。 */
  const itemStageOptions = useMemo(() => {
    const stages = new Set<string>();
    for (const item of ctx.items) if (item.stage) stages.add(item.stage);
    return Array.from(stages).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [ctx.items]);

  /** 按阶段分组的写作事项视图；筛选后仍保留阶段分组，空组不渲染。 */
  const itemGroups = useMemo(() => {
    const query = itemQuery.trim().toLowerCase();
    const filtered = ctx.items.filter((item) => {
      if (query && !item.title.toLowerCase().includes(query)) return false;
      if (itemStatusFilter !== "all" && item.status !== itemStatusFilter) return false;
      if (itemStageFilter !== "all" && (item.stage || "") !== itemStageFilter) return false;
      return true;
    });
    const groups = new Map<string, WorkspaceItem[]>();
    for (const item of filtered) {
      const stage = item.stage || "未分阶段";
      const bucket = groups.get(stage);
      if (bucket) bucket.push(item);
      else groups.set(stage, [item]);
    }
    return Array.from(groups, ([stage, items]) => ({
      stage,
      items,
      done: items.filter((item) => item.status === "done").length,
    }));
  }, [ctx.items, itemQuery, itemStatusFilter, itemStageFilter]);

  /** 右栏工作量按全量事项统计，不随表格筛选变化；只给当前筛选结果做表内分组。 */
  const itemAllGroups = useMemo(() => {
    const groups = new Map<string, WorkspaceItem[]>();
    for (const item of ctx.items) {
      const stage = item.stage || "未分阶段";
      const bucket = groups.get(stage);
      if (bucket) bucket.push(item);
      else groups.set(stage, [item]);
    }
    return Array.from(groups, ([stage, items]) => ({
      stage,
      items,
      done: items.filter((item) => item.status === "done").length,
    }));
  }, [ctx.items]);

  const itemMetrics = useMemo(() => {
    const total = ctx.items.length;
    const done = ctx.items.filter((item) => item.status === "done").length;
    const active = ctx.items.filter((item) => item.status === "doing").length;
    const blocked = ctx.items.filter((item) => item.status === "blocked").length;
    return {
      total,
      done,
      active,
      blocked,
      todo: ctx.items.filter((item) => item.status === "todo").length,
      archived: ctx.items.filter((item) => item.status === "archived").length,
      percent: total > 0 ? (done / total) * 100 : 0,
    };
  }, [ctx.items]);

  /** 全书目标完成率：没有目标或目标为 0 时返回 null，界面不画假进度。 */
  const novelGoalPercent = useMemo(() => {
    if (!novelStats || !novelStats.targetWords || novelStats.targetWords <= 0) return null;
    return Math.min(100, (novelStats.words / novelStats.targetWords) * 100);
  }, [novelStats]);

  /** 设置页能力卡的真实状态计数（来自声明式能力清单，不写死）。 */
  const capabilityStats = useMemo(() => {
    const counts: { available: number; limited: number; planned: number; unavailable: number } = {
      available: 0,
      limited: 0,
      planned: 0,
      unavailable: 0,
    };
    for (const id of profile.capabilities) {
      const state = WORKSPACE_CAPABILITIES[id]?.state;
      if (state && state in counts) counts[state] += 1;
    }
    const needsAttention = counts.limited + counts.planned + counts.unavailable;
    return { ...counts, total: profile.capabilities.length, needsAttention };
  }, [profile.capabilities]);

  activeModuleRef.current = activeModule;
  const registerManuscriptFlush = useCallback(
    (flush: (() => Promise<boolean>) | null) => {
      manuscriptFlushRef.current = flush;
    },
    [],
  );
  const projectLeaveGuardRef = useRef<() => Promise<boolean>>(async () => true);
  projectLeaveGuardRef.current = async () => {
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

  // 项目切换：清空模块覆盖与一次性交互状态（旧项目的编辑表单不得套到新项目）。
  useEffect(() => {
    setLocalModule(null);
    setModuleSaveFailed(false);
    setEditing(false);
    setConfirmDelete(false);
    setNewItemTitle("");
    setNewItemStage("");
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

  const switchModule = useCallback(
    async (m: WorkspaceModuleId): Promise<boolean> => {
      // 离开正文模块前必须先完成正文落盘；失败则不切换，保留原页面与草稿。
      if (m !== activeModule && activeModule === "manuscript") {
        const flush = manuscriptFlushRef.current;
        if (flush && !(await flush())) return false;
      }
      const seq = moduleClickSeqRef.current + 1;
      moduleClickSeqRef.current = seq;
      setLocalModule(m);
      const result = await context.saveModule(m);
      if (moduleClickSeqRef.current !== seq) return false;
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
    },
    [activeModule, context, onNotice],
  );

  const switchModuleRef = useRef(switchModule);
  switchModuleRef.current = switchModule;

  /** 目标模块消费后清除；只接受当前请求 id，避免迟到的消费清掉后续请求。 */
  const consumeCreativeNavigation = useCallback((requestId: string) => {
    setCreativeNavigation((current) => (current?.id === requestId ? null : current));
  }, []);

  /**
   * 一步完成「切模块 + 选中对象」。请求先落壳层状态再切换，目标模块（按
   * activeModule 以 key 重挂）挂载时即可读到；切换被正文 flush 拦下时撤回请求。
   */
  const navigateToCreative = useCallback(
    (target: CreativeNavigationTarget) => {
      const id = `${Date.now().toString(36)}-${++creativeNavigationSeqRef.current}`;
      const request: CreativeNavigationRequest = {
        id,
        target,
        createdAt: Date.now(),
      };
      setCreativeNavigation(request);
      void switchModule(target.moduleId as WorkspaceModuleId).then((switched) => {
        if (!switched) {
          setCreativeNavigation((current) => (current?.id === id ? null : current));
        }
      });
    },
    [switchModule],
  );

  // 项目切换立即作废旧请求：旧对象 ID 不得落到新项目；模块重挂后也不会补发。
  useEffect(() => {
    setCreativeNavigation(null);
  }, [selectedId]);

  // 目标对象不存在/未挂载时不能让请求无限期驻留；按 createdAt 计算剩余寿命，最多 20s。
  useEffect(() => {
    if (!creativeNavigation) return;
    const requestId = creativeNavigation.id;
    const remaining = Math.max(0, 20_000 - (Date.now() - creativeNavigation.createdAt));
    const timer = window.setTimeout(() => {
      setCreativeNavigation((current) => (current?.id === requestId ? null : current));
    }, remaining);
    return () => window.clearTimeout(timer);
  }, [creativeNavigation]);

  /**
   * 一级分组切换：所有模块跳转仍然统一经过 `switchModule`（含正文 flush 与
   * 布局保存），不直接 setLocalModule。分组内上次停留的模块仍可见时优先回到它。
   */
  const switchGroup = useCallback(
    (group: WorkspaceNavGroupView) => {
      if (group.modules.some((m) => m.id === activeModule)) return;
      const remembered = lastGroupModuleRef.current[group.id];
      const target = group.modules.some((m) => m.id === remembered)
        ? (remembered as WorkspaceModuleId)
        : group.defaultModule;
      void switchModule(target);
    },
    [activeModule, switchModule],
  );

  // 外部模块定位（如右栏「项目设置」）：只认 token 变化，避免 layout 变化
  // 反复把用户手动切换的模块重置回请求值。
  const moduleRequestToken = moduleRequest?.token ?? 0;
  useEffect(() => {
    if (!moduleRequest) return;
    if (!modules.some((m) => m.id === moduleRequest.module)) return;
    void switchModuleRef.current(moduleRequest.module);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 只在 token 变化时消费一次
  }, [moduleRequestToken]);

  const addItem = useCallback(async () => {
    if (!selectedId) return;
    if (archived) {
      onNotice("error", "项目已归档：请先恢复为进行中，再修改事项");
      return;
    }
    const title = newItemTitle.trim();
    if (!title) {
      onNotice("error", "事项标题不能为空");
      return;
    }
    const result = await context.addItem({ title, stage: newItemStage });
    if (result === "ok") {
      setNewItemTitle("");
      setNewItemStage("");
    } else if (result === "failed") {
      onNotice("error", "添加事项失败，内容仍保留在输入框");
    } else {
      onNotice("info", "项目已切换，本次输入未提交");
    }
  }, [selectedId, archived, newItemTitle, newItemStage, context, onNotice]);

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

  const removeItem = useCallback(
    async (item: Parameters<typeof context.removeItem>[0]) => {
      if (archived) {
        onNotice("error", "项目已归档：请先恢复为进行中，再删除事项");
        return;
      }
      const result = await context.removeItem(item);
      if (result === "failed") onNotice("error", "删除事项失败");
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
        return;
      }
      const result = await context.removeTaskLink(taskId);
      if (result === "failed") onNotice("error", "取消关联失败");
      if (result === "stale") onNotice("info", "项目已切换，本次关联未提交");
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

  const pickEditRoot = useCallback(async () => {
    const result = await pickFolder({
      title: "选择项目工作目录",
      defaultPath: editRoot || project?.rootPath || undefined,
    });
    if (result.status === "ok") {
      setEditRoot(result.path);
      return;
    }
    if (result.status === "invalid") {
      const reason =
        result.reason === "notFound"
          ? "目录不存在"
          : result.reason === "notDir"
            ? "选择的不是文件夹"
            : `无法读取目录${result.message ? `：${result.message}` : ""}`;
      onNotice("error", `未选择工作目录：${reason}`);
    }
  }, [editRoot, project, onNotice]);

  const saveEdit = useCallback(async () => {
    if (!project) return;
    if (project.status === "archived") {
      onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目信息");
      return;
    }
    const targetId = project.id;
    setBusy(true);
    try {
      await workspaceProjectSave({
        id: targetId,
        name: editName.trim() || project.name,
        kind: editKind,
        rootPath: editRoot.trim() || null,
        devProjectId: editDev.trim() || null,
        note: editNote.trim() || null,
      });
      await onProjectsChanged();
      if (selectedIdRef.current !== targetId) {
        onNotice("info", "上一项目的修改已保存；当前已切换到其他项目");
        return;
      }
      setEditing(false);
      await context.reload();
      onNotice("ok", "项目信息已保存");
    } catch (e) {
      onNotice("error", `保存项目失败：${errorMessage(e)}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [project, editName, editKind, editRoot, editDev, editNote, onProjectsChanged, context, onNotice]);

  const archiveToggle = useCallback(async () => {
    if (!project) return;
    const next = project.status === "archived" ? "active" : "archived";
    try {
      await workspaceProjectSetStatus(project.id, next);
      await onProjectsChanged();
      onNotice("ok", next === "archived" ? "已归档（数据与外部文件不受影响）" : "已恢复为进行中");
    } catch (e) {
      onNotice("error", `${next === "archived" ? "归档" : "恢复"}失败：${errorMessage(e)}`);
    }
  }, [project, onProjectsChanged, onNotice]);

  const deleteProject = useCallback(async () => {
    if (!project) return;
    setBusy(true);
    try {
      await workspaceProjectDelete(project.id);
      const list = await onProjectsChanged();
      const switched = await Promise.resolve(onSelectProject(list[0]?.id ?? null));
      if (switched === false) {
        onNotice("error", "项目已删除，但切换被正文保存守卫取消；请保存后重试");
        return;
      }
      setConfirmDelete(false);
      setEditing(false);
      onNotice("ok", "项目已删除；外部文件、全局任务与共享资源未受影响");
    } catch (e) {
      onNotice("error", `删除项目失败：${errorMessage(e)}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [project, onProjectsChanged, onSelectProject, onNotice]);

  const startEdit = useCallback(() => {
    if (!project) return;
    if (project.status === "archived") {
      onNotice("error", "项目已归档：请先恢复为进行中，再编辑项目信息");
      return;
    }
    setEditName(project.name);
    setEditKind(project.kind);
    setEditRoot(project.rootPath);
    setEditDev(project.devProjectId ?? "");
    setEditNote(project.note);
    setEditing(true);
    setConfirmDelete(false);
  }, [project, onNotice]);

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

  const itemCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const it of ctx.items) counts[it.status] = (counts[it.status] ?? 0) + 1;
    return counts;
  }, [ctx.items]);

  const cardBody = (card: WorkspaceCard) => {
    const cap = WORKSPACE_CAPABILITIES[card.capability];
    const contextReadFailed = (label: string, hasStaleData: boolean) => {
      const reason = ctx.error ?? "未知错误";
      return (
        <div className="ws-state" data-tone={hasStaleData ? "warn" : "error"}>
          <span className="ws-flex">
            {hasStaleData
              ? `上次成功数据；本次刷新失败：${reason}`
              : `${label}读取失败：${reason}`}
          </span>
          <button type="button" className="ws-btn ws-btn-quiet" onClick={() => void context.reload()}>
            重试
          </button>
        </div>
      );
    };
    // 「后续创作功能」是纯说明卡片：只列该类型 planned/unavailable 的能力，
    // 不带任何动作，因此在 planned 状态下也允许渲染；其余卡片仍受
    // canInvokeCapability 闸门约束（planned/unavailable 不得给出可点击入口）。
    if (card.body === "roadmap") {
      const pending = profile.capabilities
        .map((id) => WORKSPACE_CAPABILITIES[id])
        .filter((c) => c.state === "planned" || c.state === "unavailable");
      return (
        <>
          {pending.length === 0 && <div className="ws-empty">本类型暂无登记的计划能力</div>}
          {pending.map((c) => (
            <div key={c.id} className="ws-row">
              <span className="ws-flex">{c.label}</span>
              <span className="ws-badge">{CAPABILITY_STATE_LABEL[c.state]}</span>
            </div>
          ))}
          <div className="ws-meta">
            本阶段只接入项目类型与既有事项/任务关联；以上能力尚无适配器，不提供可点击入口。
          </div>
        </>
      );
    }
    const usable = canInvokeCapability(profile.kind, card.capability);
    if (!usable) {
      return (
        <div className="ws-state" data-tone="muted">
          <span className="ws-badge">{CAPABILITY_STATE_LABEL[cap.state]}</span>
          <span>{cap.fallback ?? "该能力当前不可用"}</span>
        </div>
      );
    }
    switch (card.body) {
      case "project":
        if (!project) return null;
        return (
          <>
            <div className="ws-row"><span>类型</span><strong>{profile.label}</strong></div>
            <div className="ws-row"><span>状态</span><strong>{project.status === "archived" ? "已归档" : "进行中"}</strong></div>
            <div className="ws-row"><span>事项</span><strong>{ctx.status === "ready" ? ctx.items.length : "—"}</strong></div>
            <div className="ws-row"><span>关联任务</span><strong>{ctx.status === "ready" ? ctx.links.length : "—"}</strong></div>
            <div className="ws-row">
              <span>工作目录</span>
              <span className="ws-path">{project.rootPath || "未设置"}</span>
              {project.rootPath && project.rootExists && (
                <button className="ws-btn" onClick={() => void openFolder(project.rootPath)}>
                  <FolderOpen size={12} /> 打开
                </button>
              )}
            </div>
            {project.rootPath && !project.rootExists && (
              <div className="ws-state" data-tone="error">工作目录不存在（登记仍保留，可重新指定路径）</div>
            )}
          </>
        );
      case "note":
        if (!project) return null;
        return project.note ? (
          <div className="ws-meta">{project.note}</div>
        ) : (
          <div className="ws-empty">未填写项目简介；可在「项目设置」的备注里补充。</div>
        );
      case "items": {
        const hasItems = ctx.items.length > 0;
        return (
          <>
            {(ctx.status === "loading" || ctx.status === "idle") && (
              <div className="ws-state" data-tone="muted">
                <Loader2 size={12} className="ws-spin" /> 正在加载事项…
              </div>
            )}
            {ctx.status === "error" && contextReadFailed(card.title, hasItems)}
            {ctx.status === "ready" && !hasItems && (
              <div className="ws-empty">暂无事项</div>
            )}
            {hasItems && ctx.items.slice(0, 6).map((it) => (
              <div key={it.id} className="ws-row">
                <span className="ws-flex" title={it.title}>{it.title}</span>
                {it.stage && <span className="ws-badge">{it.stage}</span>}
                <span className="ws-badge">{ITEM_STATUS_LABEL[it.status] ?? it.status}</span>
              </div>
            ))}
            {hasItems && (
              <div className="ws-meta">
                {Object.entries(itemCounts).map(([k, v]) => `${ITEM_STATUS_LABEL[k] ?? k} ${v}`).join(" · ")}
              </div>
            )}
          </>
        );
      }
      case "links": {
        const hasLinks = ctx.links.length > 0;
        return (
          <>
            {(ctx.status === "loading" || ctx.status === "idle") && (
              <div className="ws-state" data-tone="muted">
                <Loader2 size={12} className="ws-spin" /> 正在加载关联任务…
              </div>
            )}
            {ctx.status === "error" && contextReadFailed(card.title, hasLinks)}
            {ctx.status === "ready" && !hasLinks && (
              <div className="ws-empty">暂无关联任务</div>
            )}
            {hasLinks && ctx.links.slice(0, 6).map((l) => (
              <div key={l.taskId} className="ws-row">
                <span className="ws-flex" title={l.title}>{l.title}</span>
                <span className="ws-badge">{l.status}</span>
              </div>
            ))}
            {hasLinks && ctx.links.length > 6 && (
              <div className="ws-meta">共 {ctx.links.length} 条关联</div>
            )}
          </>
        );
      }
      case "devProject": {
        if (!project?.devProjectId) {
          return (
            <div className="ws-state" data-tone="muted">
              <span>未关联开发项目</span>
              <button className="ws-btn" onClick={() => void switchModule("settings")}>去关联</button>
            </div>
          );
        }
        return (
          <>
            <div className="ws-fact-list">
              <div className="ws-fact">
                <span>状态</span>
                <strong>{project.status === "archived" ? "已归档" : "进行中"}</strong>
              </div>
              <div className="ws-fact">
                <span>关联仓库</span>
                <strong>{devContext.devProject?.name ?? project.devProjectName ?? "（已失效）"}</strong>
              </div>
              <div className="ws-fact">
                <span>工作目录</span>
                {project.rootPath ? (
                  <span className="ws-path ws-path-clamp" data-tip={project.rootPath}>{project.rootPath}</span>
                ) : (
                  <strong>未设置</strong>
                )}
              </div>
              <div className="ws-fact">
                <span>最近更新</span>
                <strong>{formatLocalizedDateTime(project.updatedAt)}</strong>
              </div>
            </div>
            {devContext.status === "missing" && (
              <div className="ws-state" data-tone="error">{devContext.reason}</div>
            )}
            {devContext.status === "error" && (
              <div className="ws-state" data-tone="error">读取开发项目失败：{devContext.error}</div>
            )}
            {devContext.devProject && !devContext.devProject.exists && (
              <div className="ws-state" data-tone="error">开发项目根目录不存在</div>
            )}
            <div className="ws-dev-actions">
              <button className="ws-btn ws-btn-primary" onClick={() => void openDevWorkbench()}>
                <GitBranch size={12} /> 在开发工作台打开
              </button>
              {devContext.status === "ready" && (
                <button className="ws-btn" onClick={() => void devContext.refresh()}>
                  <RefreshCw size={12} /> 重新探测
                </button>
              )}
            </div>
          </>
        );
      }
      case "git": {
        const probe = devContext.probe;
        if (probe?.status === "ok") {
          const branchText = probe.detached ? "detached HEAD" : probe.branch ?? "（未知）";
          return (
            <>
              <div className="ws-fact-list">
                <div className="ws-fact">
                  <span>当前分支</span>
                  <strong>{branchText}</strong>
                </div>
                <div className="ws-fact">
                  <span>当前 HEAD</span>
                  <strong className="ws-fact-num">{probe.headSha ? probe.headSha.slice(0, 8) : "未读取"}</strong>
                </div>
                <div className="ws-fact">
                  <span>未提交改动</span>
                  <strong className={probe.dirtyCount !== null && probe.dirtyCount > 0 ? "ws-fact-warn" : undefined}>
                    {probe.dirtyCount === null ? "未统计" : `${probe.dirtyCount} 处`}
                  </strong>
                </div>
              </div>
              <div className="ws-meta">
                只读探测 · {new Date(probe.probedAt).toLocaleTimeString()}
                {probe.isWorktree ? " · linked worktree" : ""}
                {devContext.devProject ? ` · ${devContext.devProject.rootPath}` : ""}
              </div>
            </>
          );
        }
        return (
          <>
            <div className="ws-state" data-tone={gitSummary.tone}>{gitSummary.text}</div>
            {devContext.probe && (
              <div className="ws-meta">
                探测于 {new Date(devContext.probe.probedAt).toLocaleTimeString()}
                {devContext.devProject ? ` · ${devContext.devProject.rootPath}` : ""}
              </div>
            )}
          </>
        );
      }
      case "agents":
        return (
          <>
            {agentLoading && (
              <div className="ws-state" data-tone="muted"><Loader2 size={12} className="ws-spin" /> 正在读取 Agent 实时快照…</div>
            )}
            {agentError && <div className="ws-state" data-tone="error">读取失败：{agentError}</div>}
            {agents && !agentLoading && (
              <>
                <div className="ws-agent-grid">
                  <div><strong>{agents.running}</strong><span>运行中</span></div>
                  <div><strong>{agents.waiting}</strong><span>等待</span></div>
                  <div><strong>{agents.failed}</strong><span>失败</span></div>
                </div>
                <div className="ws-meta">
                  来源：AgentHub 实时快照（只读）· {agents.at}
                  {agents.truncated ? " · 明细已截断，计数为全量" : ""}
                </div>
              </>
            )}
            <button className="ws-btn" onClick={() => void loadAgents()} disabled={agentLoading}>
              <RefreshCw size={12} /> 刷新
            </button>
          </>
        );
      case "acceptance":
        return (
          <>
            <div className="ws-state" data-tone="muted">{cap.fallback}</div>
            <button className="ws-btn" onClick={() => onNavigateWorkbench()}>
              <ArrowUpRight size={12} /> 去开发工作台验收
            </button>
          </>
        );
      case "progress": {
        const episodes = ctx.items.filter((it) => it.stage.toLowerCase() === "episode");
        const shots = ctx.items.filter((it) => it.stage.toLowerCase() === "shot");
        return (
          <>
            <div className="ws-row"><span>剧集（stage=episode）</span><strong>{episodes.length}</strong></div>
            <div className="ws-row"><span>镜头（stage=shot）</span><strong>{shots.length}</strong></div>
            {shots.length === 0 && episodes.length === 0 && (
              <div className="ws-empty">在「剧集与镜头」里用阶段 episode / shot 建条目</div>
            )}
            {shots.slice(0, 6).map((it) => (
              <div key={it.id} className="ws-row">
                <span className="ws-flex" title={it.title}>{it.title}</span>
                <span className="ws-badge">{ITEM_STATUS_LABEL[it.status] ?? it.status}</span>
              </div>
            ))}
            <div className="ws-meta">{cap.fallback}</div>
          </>
        );
      }
      case "build":
      case "assets":
      case "characters":
      case "generate":
      default:
        return (
          <div className="ws-state" data-tone="muted">
            <span className="ws-badge">{CAPABILITY_STATE_LABEL[cap.state]}</span>
            <span>{cap.fallback ?? "未接入"}</span>
          </div>
        );
    }
  };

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
          <div className="ws-state" data-tone="error">
            工作目录不存在（登记仍保留，可在项目设置中重新指定）
          </div>
        )}

        {selectedId && (
          <NovelOverviewSummary
            projectId={selectedId}
            projectName={project.name}
            projectNote={project.note}
            archived={project.status === "archived"}
            items={ctx.items}
            itemsStatus={ctx.status}
            onOpenManuscript={(chapterId) => {
              // 先暂存目标章节，再走统一模块切换（沿用正文 flush 与布局保存）。
              setPendingManuscriptChapterId(chapterId ?? null);
              void switchModule("manuscript");
            }}
            onOpenModule={(moduleId) => void switchModule(moduleId)}
          />
        )}
      </section>
    );
  };


  if (!project) {
    return (
      <section className="wb-project wb-project-empty ui-page-frame" aria-label="项目工作空间">
        <WorkbenchPageHeader
          icon={FolderKanban}
          title="项目工作空间"
          subtitle="项目只用于组织专业模块（开发 / 游戏 / AI 漫剧 / 小说 / 通用）"
        />
        <div className="wb-empty-state">
          <span className="wb-empty-icon" aria-hidden="true">
            <FolderKanban size={24} />
          </span>
          <h3 className="wb-empty-title">还没有工作空间项目</h3>
          <p className="wb-empty-desc">
            项目只用于把开发、游戏、AI 漫剧、小说等专业模块组织在一起。任务、Agent、收集与暂存、剪贴板、开发工作台都不需要项目即可使用。
          </p>
          <div className="wb-empty-actions">
            <button className="ws-btn ws-btn-primary" onClick={onCreateProject}>
              <Plus size={12} /> 新建项目
            </button>
          </div>
        </div>
      </section>
    );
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
    onNotice,
    onOpenDevWorkbench,
    onNavigateWorkbench,
    openFolder: async (path) => {
      await openFolder(path);
    },
    addItem: ctx.addItem,
    cycleItemStatus: ctx.cycleItemStatus,
    removeItem: ctx.removeItem,
  };

  return (
    <section
      className={`wb-project ui-page-frame${immersiveMode ? " wb-project-immersive" : ""}${profile.kind === "development" ? " wb-project-dev" : ""}`}
      aria-label="项目工作空间"
      aria-busy={ctx.status === "loading"}
    >
      {/* 沉浸模式的专属侧栏：只换导航呈现，内容区仍是同一套业务分支。 */}
      {immersiveMode && (
        <WorkspaceNavigation
          profile={profile}
          modules={modules}
          activeModule={activeModule}
          groupedNav={groupedNav}
          navGroups={navGroups}
          activeGroup={activeGroup}
          onSelectModule={(module) => void switchModule(module)}
          onSelectGroup={switchGroup}
          onOpenLayoutEditor={() => setLayoutEditorOpen(true)}
        />
      )}
      <div className="wb-project-main">
      {/* 项目页头（2026-11-15 统一为 WorkbenchPageHeader）：项目名作标题、
          登记信息作副标题、类型与状态作 meta，避免「页面标题 + 项目名」两层大标题。 */}
      <WorkbenchPageHeader
        icon={workspaceProfileIcon(profile.icon)}
        title={project.name}
        meta={
          <>
            <span className="ws-badge ws-badge-soft">{profile.label}</span>
            <span className={`ws-badge ws-badge-${project.status === "archived" ? "planned" : "available"}`}>
              {project.status === "archived" ? "已归档" : "进行中"}
            </span>
          </>
        }
        subtitle={
          profile.kind === "development" ? (
            <span className="d1-hero-meta">
              <span className="d1-hero-goal" data-tip={project.note || undefined}>
                {project.note ? `目标：${project.note}` : "目标：未填写（可在「设置」补充项目概要）"}
              </span>
              <span className="d1-hero-split" aria-hidden="true" />
              <span className="d1-hero-path">
                <FolderOpen size={13} aria-hidden="true" />
                <span className="d1-hero-path-text" data-tip={project.rootPath || undefined}>
                  工作目录：{project.rootPath || "未设置"}
                </span>
              </span>
            </span>
          ) : (
            <>
              事项 {ctx.items.length} · 关联任务 {ctx.links.length}
              {project.rootPath ? (
                <>
                  {" · 根目录 "}
                  <span className="ws-header-path" data-tip={project.rootPath}>
                    {project.rootPath}
                  </span>
                </>
              ) : (
                " · 未设置根目录"
              )}
            </>
          )
        }
        actions={
          project.devProjectId ? (
            <button className="ws-btn" onClick={onNavigateWorkbench}>
              <ArrowUpRight size={12} /> 开发工作台
            </button>
          ) : null
        }
      />
      {archived && (
        <div className="ws-notice" data-tone="info">
          该项目已归档，事项、任务关联和项目信息只读；恢复为进行中后可继续修改与日常使用。
        </div>
      )}
      {ctx.error && (
        <div className="ws-notice" data-tone="error" role="alert">
          <AlertCircle size={13} />
          <span>读取项目数据失败：{ctx.error}</span>
          <button className="ws-btn" onClick={() => void context.reload()}>重试</button>
        </div>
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
          <div className="ws-tabs ui-toolbar-row">
            <SectionNavigation
              items={
                groupedNav
                  ? navGroups.map((group) => ({ id: group.id, label: group.label }))
                  : modules.map((m) => ({ id: m.id, label: m.label }))
              }
              activeId={groupedNav ? activeGroup?.id ?? "" : activeModule}
              onSelect={(id) => {
                if (groupedNav) {
                  const group = navGroups.find((g) => g.id === id);
                  if (group) switchGroup(group);
                } else {
                  // id 来自上方 modules 列表，域就是 WorkspaceModuleId
                  void switchModule(id as WorkspaceModuleId);
                }
              }}
              aria-label="工作空间模块"
            />
            {ctx.status === "loading" && (
              <span className="ws-tab-loading"><Loader2 size={12} className="ws-spin" /> 加载中</span>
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
        <div className="ws-meta" data-tone="warn">当前模块位置未保存成功（仅影响下次打开时的默认模块）</div>
      )}

      {activeModule === "overview" &&
        profile.kind !== "ai_comic" &&
        (profile.kind === "novel" ? (
          renderNovelOverview()
        ) : profile.kind === "development" ? (
          <OverviewPanel {...devPageProps} />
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
                        <Loader2 size={12} className="ws-spin" /> 正在加载…
                      </div>
                    ) : (
                      cardBody(card)
                    )}
                  </section>
                );
              })}
            </div>
          </>
        ))}

      {activeModule === "items" &&
        (profile.kind === "development" ? (
          <ItemsPanel {...devPageProps} />
        ) : (
        <div className="ws-items-page">
          <section className="ws-items-quick" aria-label={`快速添加${ITEMS_NOUN[profile.kind]}`}>
            <span className="ws-items-quick-icon" aria-hidden="true">
              <ClipboardList size={18} />
            </span>
            <div className="ws-items-quick-head">
              <strong>快速添加{ITEMS_NOUN[profile.kind]}</strong>
              <span className="ws-meta">按阶段归组，点击状态可切换</span>
            </div>
            <div className="ws-items-quick-form">
              <input
                className="ws-input ws-items-title"
                placeholder="输入事项标题"
                aria-label="事项标题"
                value={newItemTitle}
                onChange={(e) => setNewItemTitle(e.target.value)}
                disabled={archived}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void addItem();
                }}
              />
              <input
                className="ws-input ws-items-stage"
                placeholder={STAGE_HINT[profile.kind]}
                aria-label="阶段"
                list="ws-item-stage-options"
                value={newItemStage}
                onChange={(e) => setNewItemStage(e.target.value)}
                disabled={archived}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void addItem();
                }}
              />
              <datalist id="ws-item-stage-options">
                {itemStageOptions.map((stage) => (
                  <option key={stage} value={stage} />
                ))}
              </datalist>
              <button
                type="button"
                className="ws-btn ws-btn-primary ws-items-add"
                onClick={() => void addItem()}
                disabled={archived || !newItemTitle.trim()}
                data-tip={archived ? "项目已归档，恢复后可新增事项" : undefined}
              >
                <Plus size={12} /> 添加
              </button>
            </div>
          </section>

          <div className="ws-items-layout">
            <section className="ws-card ws-items-board" aria-label={`${ITEMS_NOUN[profile.kind]}清单`}>
              <header className="ws-items-board-head">
                <div className="ws-items-board-title">
                  <h3>{ITEMS_NOUN[profile.kind]}</h3>
                  <span className="ws-badge ws-badge-soft">共 {ctx.items.length} 项</span>
                </div>
                <div className="ws-items-filters">
                  <Select
                    value={itemStatusFilter}
                    options={[
                      { value: "all", label: "全部状态" },
                      { value: "todo", label: "待办" },
                      { value: "doing", label: "进行中" },
                      { value: "blocked", label: "受阻" },
                      { value: "done", label: "完成" },
                      { value: "archived", label: "归档" },
                    ]}
                    onChange={setItemStatusFilter}
                    ariaLabel="事项状态筛选"
                  />
                  <Select
                    value={itemStageFilter}
                    options={[
                      { value: "all", label: "全部阶段" },
                      ...itemStageOptions.map((stage) => ({ value: stage, label: stage })),
                    ]}
                    onChange={setItemStageFilter}
                    ariaLabel="事项阶段筛选"
                  />
                  <input
                    className="ws-input ws-items-search"
                    placeholder="搜索事项标题"
                    aria-label="搜索事项"
                    value={itemQuery}
                    onChange={(e) => setItemQuery(e.target.value)}
                  />
                </div>
              </header>

              <div className="ws-items-table" role="list">
                <div className="ws-items-table-head" aria-hidden="true">
                  <span className="ws-items-col-title">事项</span>
                  <span className="ws-items-col-stage">阶段</span>
                  <span className="ws-items-col-status">状态</span>
                  <span className="ws-items-col-date">更新</span>
                  <span className="ws-items-col-action">操作</span>
                </div>
                {itemGroups.map((group) => (
                  <section className="ws-items-group" key={group.stage} aria-label={`${group.stage}阶段`}>
                    <div className="ws-items-group-head">
                      <span className="ws-items-group-mark" aria-hidden="true" />
                      <strong>{group.stage}</strong>
                      <span className="ws-badge ws-badge-soft">{group.items.length}</span>
                      <span className="ws-meta">
                        完成 {group.done}/{group.items.length}
                      </span>
                    </div>
                    {group.items.map((it) => (
                      <div key={it.id} className="ws-items-table-row" role="listitem">
                        <span className="ws-items-col-title" title={it.title}>{it.title}</span>
                        <span className="ws-items-col-stage">
                          {it.stage ? <span className="ws-badge ws-item-stage">{it.stage}</span> : <span className="ws-meta">未分阶段</span>}
                        </span>
                        <span className="ws-items-col-status">
                          <button
                            type="button"
                            className="ws-btn ws-status-btn ws-item-status-chip"
                            data-status={it.status}
                            onClick={() => void cycleItemStatus(it)}
                            disabled={archived}
                            data-tip={archived ? "项目已归档，恢复后可切换状态" : "点击切换状态"}
                            aria-label={`切换「${it.title}」状态`}
                          >
                            {ITEM_STATUS_LABEL[it.status] ?? it.status}
                          </button>
                        </span>
                        <span className="ws-items-col-date ws-meta">
                          {new Date(it.updatedAt).toLocaleDateString("zh-CN")}
                        </span>
                        <span className="ws-items-col-action">
                          <button
                            type="button"
                            className="ws-btn ws-btn-quiet"
                            onClick={() => void removeItem(it)}
                            disabled={archived}
                            aria-label={`删除事项「${it.title}」`}
                            data-tip={archived ? "项目已归档，恢复后可删除事项" : "删除事项"}
                          >
                            <Trash2 size={12} />
                          </button>
                        </span>
                      </div>
                    ))}
                  </section>
                ))}
                {ctx.status === "loading" && <div className="ws-empty">正在加载事项…</div>}
                {ctx.status !== "loading" && ctx.items.length === 0 && (
                  <div className="ws-empty">{ITEMS_EMPTY_HINT[profile.kind]}</div>
                )}
                {ctx.status !== "loading" && ctx.items.length > 0 && itemGroups.length === 0 && (
                  <div className="ws-empty">没有符合当前筛选的事项。</div>
                )}
              </div>
            </section>

            <aside className="ws-items-rail" aria-label="事项概览">
              {profile.kind === "novel" && (
                <section className="ws-card ws-items-goal" aria-label="写作节奏与全书目标">
                  <header className="ws-card-head">
                    <h3>写作节奏与全书目标</h3>
                    <button
                      type="button"
                      className="ws-items-goal-link"
                      onClick={() => void switchModule("overview")}
                    >
                      概览 <ArrowUpRight size={11} />
                    </button>
                  </header>
                  {novelStatsLoading && !novelStats ? (
                    <div className="ws-items-goal-state">
                      <Loader2 size={12} className="ws-spin" /> 正在读取全书统计…
                    </div>
                  ) : novelStatsError ? (
                    <div className="ws-items-goal-state" data-tone="error">
                      <span title={novelStatsError}>全书统计读取失败</span>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet"
                        onClick={() => setNovelStatsNonce((value) => value + 1)}
                      >
                        <RefreshCw size={11} /> 重试
                      </button>
                    </div>
                  ) : novelStats ? (
                    <>
                      <div className="ws-items-goal-figure">
                        <div>
                          <strong>{formatWordCount(novelStats.words)}</strong>
                          <span>字</span>
                        </div>
                        <span className="ws-items-goal-recent">
                          近 7 天更新 {formatWordCount(novelStats.recentWords)} 字 ·{" "}
                          {novelStats.recentChapters} 章
                        </span>
                      </div>
                      <div className="ws-items-goal-target">
                        <span>全书目标</span>
                        <strong>
                          {novelStats.targetWords && novelStats.targetWords > 0
                            ? `${formatWordCount(novelStats.targetWords)} 字`
                            : "未设置"}
                        </strong>
                      </div>
                      {novelGoalPercent !== null && (
                        <div
                          className="ws-items-goal-track"
                          role="progressbar"
                          aria-label="全书目标完成率"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(novelGoalPercent)}
                        >
                          <span
                            className="ws-items-goal-fill"
                            style={{ width: `${Math.max(novelGoalPercent, 1)}%` }}
                          />
                        </div>
                      )}
                      <div className="ws-items-goal-meta">
                        {novelGoalPercent !== null && (
                          <span>{Math.round(novelGoalPercent)}% 完成</span>
                        )}
                        <span>
                          {novelStats.volumes} 卷 · {novelStats.chapters} 章
                        </span>
                        {novelStats.lastChapter && (
                          <span
                            className="ws-items-goal-last"
                            title={`${novelStats.lastChapter.volumeTitle ? `${novelStats.lastChapter.volumeTitle} / ` : ""}${novelStats.lastChapter.title}`}
                          >
                            最近：{novelStats.lastChapter.title}
                          </span>
                        )}
                      </div>
                    </>
                  ) : (
                    <div className="ws-items-goal-state">
                      <Loader2 size={12} className="ws-spin" /> 正在读取全书统计…
                    </div>
                  )}
                </section>
              )}

              <section className="ws-card ws-items-workload">
                <header className="ws-card-head">
                  <h3>阶段工作量概览</h3>
                  <span className="ws-badge ws-badge-soft">{itemMetrics.total} 项</span>
                </header>
                <div className="ws-items-donut-row">
                  <div
                    className="ws-items-donut"
                    style={{
                      background: `conic-gradient(var(--accent) 0 ${itemMetrics.percent}%, var(--color-bg-hover) ${itemMetrics.percent}% 100%)`,
                    }}
                    aria-label={`事项完成率 ${Math.round(itemMetrics.percent)}%`}
                  >
                    <span>{Math.round(itemMetrics.percent)}%</span>
                  </div>
                  <div className="ws-items-workload-stats">
                    <div><strong>{itemMetrics.total}</strong><span>事项总数</span></div>
                    <div><strong>{itemMetrics.done}</strong><span>已完成</span></div>
                    <div><strong>{itemMetrics.active}</strong><span>进行中</span></div>
                    <div><strong>{itemMetrics.blocked}</strong><span>受阻</span></div>
                  </div>
                </div>
                <div className="ws-items-stage-bars">
                  {itemAllGroups.map((group) => {
                    const share = itemMetrics.total > 0 ? (group.items.length / itemMetrics.total) * 100 : 0;
                    return (
                      <div className="ws-items-stage-bar" key={group.stage}>
                        <span className="ws-items-stage-name" title={group.stage}>{group.stage}</span>
                        <span className="ws-items-stage-count">{group.items.length} 项</span>
                        <span className="ws-items-stage-track" aria-hidden="true">
                          <span
                            className="ws-items-stage-fill"
                            style={{ width: `${Math.max(share, group.items.length > 0 ? 4 : 0)}%` }}
                          />
                        </span>
                        <span className="ws-items-stage-pct">{Math.round(share)}%</span>
                      </div>
                    );
                  })}
                  {itemAllGroups.length === 0 && <span className="ws-meta">还没有阶段数据。</span>}
                </div>
              </section>

              <section className="ws-card ws-items-focus">
                <header className="ws-card-head">
                  <h3>待推进事项</h3>
                  <span className="ws-badge ws-badge-soft">
                    {itemMetrics.active + itemMetrics.blocked + itemMetrics.todo} 项
                  </span>
                </header>
                <p className="ws-meta ws-items-focus-hint">按受阻 → 进行中 → 待办排序；只展示前 6 项。</p>
                <div className="ws-items-focus-list">
                  {(() => {
                    const openItems = ctx.items
                      .filter((item) => item.status === "blocked" || item.status === "doing" || item.status === "todo")
                      .sort((a, b) => {
                        const rank = (status: string) =>
                          status === "blocked" ? 0 : status === "doing" ? 1 : 2;
                        const delta = rank(a.status) - rank(b.status);
                        if (delta !== 0) return delta;
                        return b.updatedAt.localeCompare(a.updatedAt);
                      })
                      .slice(0, 6);
                    if (openItems.length === 0) {
                      return <span className="ws-meta">没有待推进事项。</span>;
                    }
                    return openItems.map((item) => (
                      <div className="ws-items-focus-row" key={item.id}>
                        <span className="ws-items-focus-dot" data-status={item.status} aria-hidden="true" />
                        <span className="ws-items-focus-title" title={item.title}>{item.title}</span>
                        <span className="ws-item-stage">{item.stage || "未分阶段"}</span>
                        <span className="ws-item-status-chip" data-status={item.status}>
                          {ITEM_STATUS_LABEL[item.status] ?? item.status}
                        </span>
                      </div>
                    ));
                  })()}
                </div>
              </section>
            </aside>
          </div>
        </div>
        ))}

      {activeModule === "manuscript" && project && (
        <NovelManuscriptPanel
          key={project.id}
          projectId={project.id}
          archived={project.status === "archived"}
          onNotice={onNotice}
          registerFlush={registerManuscriptFlush}
          initialChapterId={pendingManuscriptChapterId}
          onInitialChapterApplied={() => setPendingManuscriptChapterId(null)}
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
          navigationRequest={creativeNavigation}
          onNavigationConsumed={consumeCreativeNavigation}
          navigateTo={navigateToCreative}
        />
      )}

      {activeModule === "links" && (
        <div className="ws-links-page">
          <div className="ws-links-banner">
            <Info size={15} aria-hidden="true" />
            <span>
              将{TASK_LINK_SUBJECT[profile.kind]}与项目中的任务建立关联，便于统一跟踪进度；关联不会复制原任务，
              仍由原任务所在项目统一管理。
            </span>
          </div>

          <div className="ws-links-stats">
            <div className="ws-links-stat">
              <span className="ws-links-stat-icon" aria-hidden="true"><Link2 size={16} /></span>
              <div className="ws-links-stat-copy">
                <span>已关联任务</span>
                <strong>{ctx.links.length}</strong>
              </div>
              <div className="ws-links-stat-split">
                <span>待办 {linkedStatusCounts.pending}</span>
                <span>已完成 {linkedStatusCounts.completed}</span>
              </div>
            </div>
            <div className="ws-links-stat">
              <span className="ws-links-stat-icon" aria-hidden="true"><Layers size={16} /></span>
              <div className="ws-links-stat-copy">
                <span>可关联任务（当前查询结果）</span>
                <strong>{picker.tasks.length}</strong>
              </div>
            </div>
          </div>

          <div className="ws-links-grid">
          <section className="ws-card ws-task-card" aria-label="已关联任务">
            <header className="ws-task-card-head">
              <div className="ws-task-card-title">
                <h3>已关联任务</h3>
                <span className="ws-meta">
                  已关联 {ctx.links.length} 项：待办 {linkedStatusCounts.pending} / 已完成 {linkedStatusCounts.completed}
                </span>
              </div>
              <div className="ws-task-toolbar">
                <div className="ws-task-segments" role="group" aria-label="已关联任务状态筛选">
                  {(["all", "pending", "completed"] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className="ws-task-segment"
                      data-active={linkStatusFilter === status ? "true" : "false"}
                      aria-pressed={linkStatusFilter === status}
                      onClick={() => setLinkStatusFilter(status)}
                    >
                      {status === "all" ? "全部" : status === "pending" ? "待办" : "已完成"}
                      <span>{status === "all" ? linkedStatusCounts.all : linkedStatusCounts[status]}</span>
                    </button>
                  ))}
                </div>
                <input
                  className="ws-input ws-task-search"
                  placeholder="在已关联任务中搜索…"
                  aria-label="搜索已关联任务"
                  value={linkQuery}
                  onChange={(e) => setLinkQuery(e.target.value)}
                />
              </div>
            </header>
            <div className="ws-task-table" role="list">
              <div className="ws-task-table-head" aria-hidden="true">
                <span>任务名称</span>
                <span>优先级</span>
                <span>状态</span>
                <span>截止 / 更新</span>
                <span>操作</span>
              </div>
              {filteredLinkedTasks.map((link: WorkspaceTaskLink) => (
                <div key={link.taskId} className="ws-task-table-row" role="listitem">
                  <span className="ws-task-name" title={link.title}>
                    <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                    <span>{link.title}</span>
                  </span>
                  <span>
                    <span className="ws-task-priority" data-level={link.priority}>
                      {taskPriorityLabel(link.priority)}
                    </span>
                  </span>
                  <span>
                    <span className="ws-task-status" data-status={link.status}>
                      {link.status === "completed" ? "已完成" : link.status === "pending" ? "待办" : link.status}
                    </span>
                  </span>
                  <span className="ws-task-date">
                    {link.dueAt ? `截止 ${formatTaskDay(link.dueAt)}` : `更新 ${formatTaskDay(link.createdAt)}`}
                  </span>
                  <span>
                    <button
                      type="button"
                      className="ws-btn ws-task-action"
                      onClick={() => void removeTaskLink(link.taskId)}
                      disabled={archived}
                      data-tip={archived ? "项目已归档，恢复后可解除关联" : undefined}
                    >
                      <Link2 size={12} /> 解除关联
                    </button>
                  </span>
                </div>
              ))}
              {ctx.links.length === 0 && (
                <div className="ws-empty">
                  还没有关联任务。可在下方「可关联任务」中搜索并建立关联；原任务不会被复制或移动。
                </div>
              )}
              {ctx.links.length > 0 && filteredLinkedTasks.length === 0 && (
                <div className="ws-empty">没有符合当前搜索 / 状态筛选的已关联任务。</div>
              )}
            </div>
          </section>

          <section className="ws-card ws-task-card" aria-label="可关联任务">
            <header className="ws-task-card-head">
              <div className="ws-task-card-title">
                <h3>可关联任务</h3>
                <span className="ws-meta">当前结果 {picker.tasks.length} 项</span>
              </div>
              <div className="ws-task-toolbar">
                <div className="ws-task-segments" role="group" aria-label="可关联任务状态筛选">
                  {(["all", "pending", "completed"] as const).map((status) => (
                    <button
                      key={status}
                      type="button"
                      className="ws-task-segment"
                      data-active={picker.status === status ? "true" : "false"}
                      aria-pressed={picker.status === status}
                      onClick={() => picker.setStatus(status as TaskPickerStatus)}
                    >
                      {status === "all" ? "全部" : status === "pending" ? "待办" : "已完成"}
                      <span>
                        {status === "all"
                          ? picker.tasks.length
                          : picker.tasks.filter((t) => t.status === status).length}
                      </span>
                    </button>
                  ))}
                </div>
                <input
                  className="ws-input ws-task-search"
                  placeholder="搜索可关联任务（标题）"
                  aria-label="搜索可关联任务"
                  value={picker.query}
                  onChange={(e) => picker.setQuery(e.target.value)}
                />
              </div>
            </header>
            <div className="ws-task-table" role="list">
              <div className="ws-task-table-head" aria-hidden="true">
                <span>任务名称</span>
                <span>优先级</span>
                <span>状态</span>
                <span>截止 / 更新</span>
                <span>操作</span>
              </div>
              {picker.loading && (
                <div className="ws-empty"><Loader2 size={12} className="ws-spin" /> 正在查询任务…</div>
              )}
              {picker.error && <div className="ws-notice" data-tone="error">查询任务失败：{picker.error}</div>}
              {!picker.loading &&
                picker.tasks.map((t) => (
                  <div key={t.id} className="ws-task-table-row" role="listitem">
                    <span className="ws-task-name" title={t.title}>
                      <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                      <span>{t.title}</span>
                    </span>
                    <span>
                      <span className="ws-task-priority" data-level={t.priority}>
                        {taskPriorityLabel(t.priority)}
                      </span>
                    </span>
                    <span>
                      <span className="ws-task-status" data-status={t.status}>
                        {t.status === "completed" ? "已完成" : "待办"}
                      </span>
                    </span>
                    <span className="ws-task-date">
                      {t.due_at ? `截止 ${formatTaskDay(t.due_at)}` : `更新 ${formatTaskDay(t.updated_at)}`}
                    </span>
                    <span>
                      <button type="button" className="ws-btn ws-task-action" onClick={() => void addTaskLink(t.id)}
                        disabled={archived}
                        data-tip={archived ? "项目已归档，恢复后可关联任务" : undefined}
                      >
                        <Plus size={12} /> 关联
                      </button>
                    </span>
                  </div>
                ))}
              {!picker.loading && !picker.error && picker.tasks.length === 0 && (
                <div className="ws-empty">没有匹配的可关联任务（已排除已关联项）。</div>
              )}
            </div>
            <div className="ws-task-footer">
              {picker.canLoadMore && (
                <button type="button" className="ws-btn" onClick={picker.loadMore}>加载更多（最多 200 条）</button>
              )}
              <button type="button" className="ws-btn" onClick={picker.reload}>重新查询</button>
              <span className="ws-meta">
                {picker.atWindowLimit
                  ? "已到 200 条查询上限：更早的任务请用搜索定位（不会漏掉匹配结果）"
                  : "按需查询，不一次加载全部历史任务"}
              </span>
            </div>
          </section>
          </div>

          <section className="ws-card ws-links-rules" aria-label="关联规则">
            <header className="ws-card-head">
              <h3>关联规则</h3>
            </header>
            <div className="ws-links-rules-grid">
              <div className="ws-links-rule">
                <span className="ws-links-rule-index" aria-hidden="true">1</span>
                <p>原任务始终由任务系统管理，包括任务内容、状态、负责人、截止时间等。</p>
              </div>
              <div className="ws-links-rule">
                <span className="ws-links-rule-index" aria-hidden="true">2</span>
                <p>解除关联只移除{TASK_LINK_SUBJECT[profile.kind]}与任务的关联，不会删除任务，任务仍保留在任务系统中。</p>
              </div>
              <div className="ws-links-rule">
                <span className="ws-links-rule-index" aria-hidden="true">3</span>
                <p>关联任务与项目内的{TASK_LINK_SUBJECT[profile.kind]}是两种不同的对象，不要把它们合并或互相替代。</p>
              </div>
            </div>
          </section>
        </div>
      )}
      {activeModule === "settings" && (
        <div className="ws-settings">
          <div className="ws-settings-col">
          <section className="ws-card ws-settings-info">
            <header className="ws-card-head ws-settings-info-head">
              <div className="ws-settings-info-title">
                <h3>项目信息</h3>
                <span className="ws-meta">基础信息与关联设置；修改后用于任务、资源与{SETTINGS_COOP_PROCESS[profile.kind]}的协同。</span>
              </div>
              {!editing && (
                <button
                  type="button"
                  className="ws-btn ws-settings-edit"
                  onClick={startEdit}
                  disabled={archived}
                  data-tip={archived ? "项目已归档，恢复后可编辑项目信息" : undefined}
                >
                  <Pencil size={12} /> 编辑
                </button>
              )}
            </header>
            {!editing ? (
              <>
                <div className="ws-settings-info-body">
                  <span className="ws-settings-info-icon" aria-hidden="true"><Code2 size={22} /></span>
                  <div className="ws-fact-list ws-settings-facts">
                  <div className="ws-fact"><span>名称</span><strong>{project.name}</strong></div>
                  <div className="ws-fact"><span>类型</span><strong>{profile.label}</strong></div>
                  <div className="ws-fact">
                    <span>状态</span>
                    <span className="ws-settings-status" data-status={project.status}>
                      {project.status === "archived" ? "已归档" : "进行中"}
                    </span>
                  </div>
                  <div className="ws-fact">
                    <span>工作目录</span>
                    <span className="ws-fact-inline">
                      {project.rootPath ? (
                        <>
                          <span className="ws-path ws-path-clamp" data-tip={project.rootPath}>{project.rootPath}</span>
                          {project.rootExists && (
                            <button
                              type="button"
                              className="ws-btn ws-settings-inline-btn"
                              onClick={() => void openFolder(project.rootPath)}
                            >
                              <FolderOpen size={12} /> 打开目录
                            </button>
                          )}
                        </>
                      ) : (
                        <strong>未设置</strong>
                      )}
                    </span>
                  </div>
                  <div className="ws-fact"><span>关联开发项目</span><strong>{project.devProjectName ?? "未关联"}</strong></div>
                  <div className="ws-fact ws-fact-note">
                    <span>概要</span>
                    {project.note ? (
                      <p className="ws-note-text">{project.note}</p>
                    ) : (
                      <span className="ws-meta">未填写备注。</span>
                    )}
                  </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                <input className="ws-input" value={editName} placeholder="项目名称" aria-label="项目名称" onChange={(e) => setEditName(e.target.value)} />
                <div className="ws-gap" />
                <Select
                  value={editKind}
                  options={KIND_OPTIONS}
                  onChange={(v) => setEditKind(v as WorkspaceKind)}
                  block
                  ariaLabel="工作空间类型"
                />
                <div className="ws-gap" />
                <div className="wb-path-picker">
                  <div
                    className="ws-input wb-path-value"
                    data-empty={editRoot ? "false" : "true"}
                    data-tip={editRoot || undefined}
                  >
                    {editRoot || "尚未选择目录"}
                  </div>
                  <button type="button" className="ws-btn" onClick={() => void pickEditRoot()}>
                    <FolderOpen size={12} /> 选择目录
                  </button>
                  {editRoot && (
                    <button
                      type="button"
                      className="ws-btn"
                      aria-label="清除工作目录"
                      onClick={() => setEditRoot("")}
                    >
                      清除
                    </button>
                  )}
                </div>
                <div className="ws-gap" />
                <Select
                  value={editDev}
                  options={devProjects.map((d) => ({
                    value: d.id,
                    label: `${d.name}${d.exists ? "" : "（目录失效）"}`,
                    hint: d.rootPath,
                  }))}
                  onChange={(v) => setEditDev(v)}
                  block
                  placeholder="不关联开发项目"
                  ariaLabel="关联开发项目"
                />
                <div className="ws-meta">Git 探测与开发工作台都使用这里登记的开发项目根目录。</div>
                <div className="ws-gap" />
                <textarea
                  className="ws-textarea"
                  placeholder="备注"
                  aria-label="项目备注"
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                />
                <div className="ws-form-actions">
                  <button type="button" className="ws-btn ws-btn-primary" disabled={busy} onClick={() => void saveEdit()}>
                    <CheckCircle2 size={12} /> 保存
                  </button>
                  <button type="button" className="ws-btn" onClick={() => setEditing(false)}>取消</button>
                  {devProjects.length === 0 && (
                    <button type="button" className="ws-btn" onClick={() => void onRefreshDevProjects()}>
                      <RefreshCw size={12} /> 刷新开发项目
                    </button>
                  )}
                </div>
              </>
            )}
          </section>

          <section className="ws-card ws-settings-cap" aria-label="能力与实现说明">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>能力与范围（{profile.label}）</h3>
                <span className="ws-meta">本项目启用的工作空间能力；状态来自声明式能力清单，入口按状态闸门渲染。</span>
              </div>
              <span className="ws-badge ws-badge-soft">声明式</span>
            </header>
            <div className="ws-settings-cap-grid">
              {profile.capabilities.map((id) => {
                const cap = WORKSPACE_CAPABILITIES[id];
                return (
                  <span
                    className="ws-settings-cap-chip"
                    key={id}
                    data-state={cap.state}
                    data-tip={`${cap.summary}（${CAPABILITY_STATE_LABEL[cap.state]}）`}
                  >
                    <CheckCircle2 size={13} aria-hidden="true" />
                    {cap.label}
                  </span>
                );
              })}
              <span className="ws-settings-cap-chip" data-state="dashed" data-tip="自定义能力尚未接入">
                <Plus size={13} aria-hidden="true" /> 自定义能力（0）
              </span>
            </div>
            <div className="ws-meta ws-settings-cap-foot">
              可用 {capabilityStats.available} · 受限 {capabilityStats.limited} · 计划中 {capabilityStats.planned} · 未接入 {capabilityStats.unavailable}
              ；完整能力与配置入口在「能力中心」。
            </div>
            <CollapsibleSection
              className="ws-cap-section ws-settings-cap-details"
              title="完整能力清单"
              description={`共 ${capabilityStats.total} 项能力，按声明式清单逐项列出。`}
              badge={
                capabilityStats.needsAttention > 0 ? (
                  <span className="ws-badge ws-badge-limited">{capabilityStats.needsAttention} 项需关注</span>
                ) : (
                  <span className="ws-badge ws-badge-available">全部可用</span>
                )
              }
              defaultExpanded={false}
            >
              <div className="ws-cap-list">
                {profile.capabilities.map((id) => {
                  const cap = WORKSPACE_CAPABILITIES[id];
                  return (
                    <div className="ws-cap" key={id}>
                      <div className="ws-cap-head">
                        <strong>{cap.label}</strong>
                        <span className={`ws-badge ws-badge-${cap.state}`}>{CAPABILITY_STATE_LABEL[cap.state]}</span>
                      </div>
                      <div className="ws-meta">{cap.summary}</div>
                      <div className="ws-meta">实现：{cap.provider}</div>
                      {cap.condition && <div className="ws-meta">条件：{cap.condition}</div>}
                      {cap.fallback && cap.state !== "available" && (
                        <div className="ws-meta" data-tone="warn">降级：{cap.fallback}</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </CollapsibleSection>
          </section>

          {/* 成员与权限：本机单用户是事实，角色/权限矩阵未接入，不摆演示成员。 */}
          <section className="ws-card ws-settings-members" aria-label="成员与权限">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>成员与权限</h3>
                <span className="ws-meta">本机单用户项目；成员邀请与角色权限依赖账号体系。</span>
              </div>
              <span className="ws-badge ws-badge-soft">单用户</span>
            </header>
            <div className="ws-settings-member-table" role="table" aria-label="项目成员与权限">
              <div className="ws-settings-member-head" role="row" aria-hidden="true">
                <span>成员</span>
                <span>角色</span>
                <span>主要职责</span>
                <span>权限范围</span>
              </div>
              <div className="ws-settings-member-row" role="row">
                <span className="ws-settings-member-name">
                  <span className="ws-settings-member-avatar" aria-hidden="true">我</span>
                  <strong>我（项目负责人）</strong>
                </span>
                <span><span className="ws-badge ws-badge-available">负责人</span></span>
                <span className="ws-meta">项目规划、事项拆分、验收结论</span>
                <span className="ws-meta">管理 / 编辑</span>
              </div>
              <div className="ws-settings-member-row" data-muted="true" role="row">
                <span className="ws-settings-member-name">
                  <span className="ws-settings-member-avatar" aria-hidden="true">—</span>
                  <strong>其他成员</strong>
                </span>
                <span><span className="ws-badge ws-badge-soft">未接入</span></span>
                <span className="ws-meta">没有账号体系与成员接口，多角色分工不在本页伪造。</span>
                <span className="ws-meta">未接入</span>
              </div>
            </div>
          </section>
          </div>

          <div className="ws-settings-col">
          {/* 仓库与目录配置：只列已登记开发项目，分支/Worktree 清单未接入就如实说明。 */}
          <section className="ws-card ws-settings-repos" aria-label="仓库与目录配置">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>仓库与目录配置</h3>
                <span className="ws-meta">Git 探测、构建台账与开发工作台都使用这里的根目录。</span>
              </div>
              <div className="ws-settings-repo-actions">
                <button type="button" className="ws-btn" disabled data-tip="添加仓库需要 dev_project 写接口，本轮未接入">
                  添加仓库
                </button>
                <button type="button" className="ws-btn" disabled data-tip="Worktree 清单需要新的只读接口，本轮未接入">
                  管理 Worktree
                </button>
              </div>
            </header>
            {devProjects.length === 0 ? (
              <div className="ws-meta">还没有登记开发项目；在上方「项目信息 → 关联开发项目」中选择或新建。</div>
            ) : (
              <div className="ws-settings-repo-list">
                {devProjects.map((repo) => (
                  <div className="ws-settings-repo-row" key={repo.id}>
                    <span className="ws-settings-repo-icon" aria-hidden="true">{repo.name.slice(0, 1).toUpperCase()}</span>
                    <div className="ws-settings-repo-copy">
                      <strong>
                        {repo.name}
                        {repo.id === project.devProjectId ? <span className="ws-meta">（已关联）</span> : null}
                      </strong>
                      <span className="ws-path ws-path-clamp" data-tip={repo.rootPath}>{repo.rootPath}</span>
                    </div>
                    <span className="ws-settings-repo-branch" data-tip="分支与领先/落后需要新的只读接口，本轮未接入">
                      <GitBranch size={12} aria-hidden="true" /> 分支未读取
                    </span>
                    <span className={`ws-badge ${repo.exists ? "ws-badge-available" : "ws-badge-limited"}`}>
                      {repo.exists ? "已连接" : "目录失效"}
                    </span>
                    <button
                      type="button"
                      className="ws-btn ws-settings-inline-btn"
                      disabled={!repo.exists}
                      onClick={() => void openFolder(repo.rootPath)}
                    >
                      <FolderOpen size={12} /> 打开目录
                    </button>
                  </div>
                ))}
              </div>
            )}
            <div className="ws-meta">分支同步与 Worktree 清单需要新的只读接口；本页不猜领先/落后数字。</div>
          </section>

          {/* 工作空间配置：原型五项都需要独立设置键，本轮不新增契约，只如实标归属。 */}
          <section className="ws-card ws-settings-workspace" aria-label="工作空间配置">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>工作空间配置</h3>
                <span className="ws-meta">这五项没有项目级设置键；由全局「设置」统一维护，本页只说明归属。</span>
              </div>
              <span className="ws-badge ws-badge-soft">只读</span>
            </header>
            <div className="ws-settings-config-list">
              {[
                ["自动关联 Git 分支", "按当前分支自动标记开发事项与构建记录", "未接入"],
                ["构建产物存放目录", "台账只登记路径与校验值，不复制产物", "未接入"],
                ["测试报告存放目录", "检查记录引用台账 task check 的结果", "未接入"],
                ["最大构建记录保留", "保留策略与清理在全局设置里维护", "全局设置"],
                ["任务与开发事项联动", "关联任务与开发事项是两种对象，不互相替代", "未接入"],
              ].map(([label, desc, state]) => (
                <div className="ws-settings-config-row" key={label}>
                  <span className="ws-settings-config-label">{label}</span>
                  <span className="ws-meta">{desc}</span>
                  <span className="ws-badge ws-badge-soft">{state}</span>
                </div>
              ))}
            </div>
          </section>

          {/* 数据与安全：写清真实边界与归属，开关仍只在全局设置里，避免两套口径。 */}
          <section className="ws-card ws-settings-security" aria-label="数据与安全">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>数据与安全</h3>
                <span className="ws-meta">工作空间只读消费数据；备份、剪贴板过滤等开关在全局「设置」维护。</span>
              </div>
              <span className="ws-badge ws-badge-soft">本机存储</span>
            </header>
            <div className="ws-settings-security-list">
              {[
                ["项目数据", "事项、关联与实例布局由本机 SQLite 管理；本页不展示数据库路径。", "本机"],
                ["Git 探测", "只读探测，超时即降级；探测快照仅存本机，不跨机同步、不作验收依据。", "只读"],
                ["敏感信息保护", "剪贴板管线负责排除应用与敏感过滤，日志不记录正文与完整路径。", "全局设置"],
                ["备份与保留", "自动备份、保留天数与构建记录上限在全局设置中配置，本页不提供第二套开关。", "全局设置"],
              ].map(([label, desc, state]) => (
                <div className="ws-settings-security-row" key={label}>
                  <span className="ws-settings-security-label">{label}</span>
                  <span className="ws-meta">{desc}</span>
                  <span className="ws-badge ws-badge-soft">{state}</span>
                </div>
              ))}
            </div>
          </section>

          <ProjectResourcesCard
            projectId={selectedId}
            archived={project.status === "archived"}
            onNotice={(message, kind) =>
              onNotice(kind === "success" ? "ok" : kind === "error" ? "error" : "info", message)
            }
          />

          <section className="ws-card ws-settings-danger" aria-label="项目管理">
            <header className="ws-card-head">
              <div className="ws-settings-info-title">
                <h3>项目管理</h3>
                <span className="ws-meta">归档或删除项目，建议在项目完成或不再维护时使用。</span>
              </div>
            </header>
            <div className="ws-settings-danger-grid">
              <div className="ws-settings-danger-item">
                <span className="ws-settings-danger-icon" aria-hidden="true"><FolderKanban size={17} /></span>
                <div className="ws-settings-danger-copy">
                  <strong>归档项目</strong>
                  <p>将项目标记为已归档，停止日常维护，但保留全部数据，可随时恢复。</p>
                </div>
                <button type="button" className="ws-btn" disabled={busy} onClick={() => void archiveToggle()}>
                  <FolderKanban size={12} />
                  {project.status === "archived" ? "恢复为进行中" : "归档项目"}
                </button>
              </div>
              <div className="ws-settings-danger-item" data-tone="danger">
                <span className="ws-settings-danger-icon" aria-hidden="true"><Trash2 size={17} /></span>
                <div className="ws-settings-danger-copy">
                  <strong>删除项目</strong>
                  <p>永久删除项目及其配置；不影响已关联资源的原始文件，但此操作不可恢复。</p>
                </div>
                {!confirmDelete ? (
                  <button type="button" className="ws-btn ws-btn-danger" onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={12} /> 删除项目
                  </button>
                ) : (
                  <div className="ws-confirm" role="alertdialog" aria-label="确认删除项目">
                    <AlertCircle size={14} />
                    <span>删除后不可恢复；项目下的事项、任务关联与各专业模块数据将一并删除。</span>
                    <button type="button" className="ws-btn ws-btn-danger" disabled={busy} onClick={() => void deleteProject()}>
                      确认删除
                    </button>
                    <button type="button" className="ws-btn" onClick={() => setConfirmDelete(false)}>取消</button>
                  </div>
                )}
              </div>
            </div>
          </section>
          </div>
        </div>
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
    </section>
  );
}
