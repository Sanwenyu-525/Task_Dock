//! 任务关联页（按效果图 50d02ef6 的版式：说明条 + 双指标 + 双列表格 + 关联规则）。
//!
//! 从 ProjectWorkspacePanel 拆出：筛选与搜索状态由本组件自持有，关联数据的读写
//! 仍由父级注入（父级负责 IPC、错误提示与项目切换守卫）。颜色只用语义 Token。

import { type ReactNode, type Ref, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Layers, Link2, Plus, RefreshCw, Search } from "lucide-react";
import Spinner from "../components/ui/Spinner";

import DataCard from "../components/ui/DataCard";
import EmptyState from "../components/ui/EmptyState";
import type { WorkspaceKind, WorkspaceTaskLink } from "../lib/contracts/models";
import { TASK_LINK_BLOCKED_BY_FEATURE, TASK_LINK_BLOCKED_BY_ISSUE } from "../lib/errors";
import { duplicateTaskTitles, taskCode, taskLabel } from "../lib/taskDisplay";
import type { EntityRef } from "../lib/developmentLifecycle";
import type {
  TaskPickerState,
  TaskPickerStatus,
  WorkspaceLoadStatus,
  WorkspaceActionResult,
} from "../workspace/useWorkspaceProjectContext";
import { ConfirmDialog, SearchField, WorkspaceState } from "../components/ui";
import { formatTaskDay, taskPriorityLabel } from "./projectPanelText";
import { Dialog } from "../components/ui";
import { TaskFeatureLinks } from "../components/context/TaskFeatureLinks";
import { TaskIssueBlockers } from "./TaskIssueBlockers";
import { DevModuleHead } from "./creative/development/DevModuleHead";
import { D1Stat } from "./creative/development/ui";
import "./ProjectTaskLinksPanel.css";
import "./creative/development/linksDev.css";

type LinkAction = "add" | "remove";

/** D1 统一任务来源行：由开发工作空间摘要提供，结构兼容 DwsTaskRef。 */
export interface ProjectTaskSourceRow {
  taskId: string;
  title: string;
  status: string;
  priority: number;
  dueAt: string | null;
  linkOrigins: string[];
  planPhaseId: string | null;
  planPhaseCurrent: boolean;
}

const TASK_SOURCE_LABELS: Record<string, string> = {
  plan: "计划关联",
  workspace_link: "工作空间",
  manual: "研发证据",
};

/** 任务状态文案：已知值中文映射，未知值原样展示，不猜语义。 */
function taskStatusText(status: string): string {
  if (status === "completed") return "已完成";
  if (status === "pending") return "待办";
  return status;
}

export interface ProjectTaskLinksPanelProps {
  links: WorkspaceTaskLink[];
  workspaceProjectId?: string;
  projectName?: string;
  /** 工作空间类型：development 时启用开发原型布局；未传时回退到来源字段判定。 */
  projectKind?: WorkspaceKind;
  /** D1 专用：三来源统一后的项目任务集合；其他工作空间不传。 */
  sourceTasks?: ProjectTaskSourceRow[];
  sourceStatus?: WorkspaceLoadStatus;
  sourceError?: string | null;
  /** 可关联任务选择器（父级持有查询窗口，保证切页/切项目时统一取消）。 */
  picker: TaskPickerState;
  /** 项目上下文读取状态：失败且无缓存时显示错误态，不显示 0 计数。 */
  status?: WorkspaceLoadStatus;
  error?: string | null;
  /** 单独的写操作错误，不污染读取状态。 */
  actionError?: string | null;
  /** 写操作稳定业务码：恢复入口只按码判断，不匹配中文文案。 */
  actionErrorCode?: string | null;
  archived: boolean;
  /** 「开发事项 / 写作 / 游戏制作…」等本类型的领域名词。 */
  subjectLabel: string;
  onAddLink: (taskId: string) => Promise<void> | void;
  onRemoveLink: (taskId: string) => Promise<WorkspaceActionResult | void> | WorkspaceActionResult | void;
  /** 重新读取项目上下文（已关联任务读取失败时的重试入口）。 */
  onRetry?: () => void;
  onOpenLifecycleObject?: (ref: EntityRef) => void;
}

function TaskLinkRows({ label, dateLabel, children, listRef }: {
  label: string; dateLabel: string; children: ReactNode; listRef?: Ref<HTMLDivElement>;
}) {
  return (
    <div ref={listRef} className="ws-task-table-scroll" role="list" aria-label={label} tabIndex={0}>
      <div className="ws-task-table-head" aria-hidden="true">
        <span>任务名称</span>
        <span>优先级</span>
        <span>状态</span>
        <span>{dateLabel}</span>
        <span>操作</span>
      </div>
      {children}
    </div>
  );
}

export default function ProjectTaskLinksPanel({
  links,
  workspaceProjectId,
  projectName,
  projectKind,
  sourceTasks,
  sourceStatus,
  sourceError,
  picker,
  status,
  error,
  actionError,
  actionErrorCode,
  archived,
  subjectLabel,
  onAddLink,
  onRemoveLink,
  onRetry,
  onOpenLifecycleObject,
}: ProjectTaskLinksPanelProps) {
  const [linkQuery, setLinkQuery] = useState("");
  const [linkStatusFilter, setLinkStatusFilter] = useState<TaskPickerStatus>("all");
  /** 关联 / 解除关联的在途任务：按钮显示进行中，并在页面上给出可播报状态。 */
  const [pendingLink, setPendingLink] = useState<{
    taskId: string;
    action: LinkAction;
    title: string;
  } | null>(null);
  const inFlight = useRef(false);
  const [failedRemoval, setFailedRemoval] = useState<{ taskId: string; title: string } | null>(null);
  /** 解除关联二次确认：确认前不调用写接口。 */
  const [confirmUnlink, setConfirmUnlink] = useState<{ taskId: string; title: string } | null>(null);
  const [showBlockers, setShowBlockers] = useState(false);
  // 恢复入口只看稳定业务码：后端文案调整不得改变入口是否出现。
  const hasBlockers = Boolean(
    failedRemoval &&
      workspaceProjectId &&
      actionErrorCode === TASK_LINK_BLOCKED_BY_FEATURE,
  );
  const hasIssueBlockers = Boolean(failedRemoval && workspaceProjectId && actionErrorCode === TASK_LINK_BLOCKED_BY_ISSUE);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const loadMoreButtonRef = useRef<HTMLButtonElement>(null);
  const availableListRef = useRef<HTMLDivElement>(null);
  const pickerResultsRef = useRef<HTMLDivElement>(null);
  const loadMoreGuard = useRef(false);
  const [requestedPage, setRequestedPage] = useState<{
    scope: string;
    limit: number;
    tasks: TaskPickerState["tasks"];
  } | null>(null);
  const pickerScope = JSON.stringify([workspaceProjectId, picker.query, picker.status, sourceTasks !== undefined]);
  const keepingLoadMore = requestedPage?.scope === pickerScope;

  useLayoutEffect(() => {
    if (!requestedPage) return;
    if (keepingLoadMore) {
      // A changed limit only starts the read. A successful result replaces the rows, even
      // when React batches the intermediate loading state or all returned tasks are linked.
      if (picker.loading || picker.error || picker.limit <= requestedPage.limit || picker.tasks === requestedPage.tasks) return;
      if (!picker.canLoadMore && document.activeElement === loadMoreButtonRef.current) {
        (availableListRef.current ?? pickerResultsRef.current)?.focus();
      }
    }
    loadMoreGuard.current = false;
    setRequestedPage(null);
  }, [requestedPage, keepingLoadMore, picker.loading, picker.error, picker.limit, picker.tasks, picker.canLoadMore]);

  function loadMorePickerTasks() {
    if (loadMoreGuard.current || keepingLoadMore || picker.loading || !picker.canLoadMore) return;
    loadMoreGuard.current = true;
    setRequestedPage({ scope: pickerScope, limit: picker.limit, tasks: picker.tasks });
    picker.loadMore();
  }

  /** 读取失败且没有缓存数据：不能把「0 项 / 未关联」当成真实结果。 */
  const linkLoadFailed = status === "error" && links.length === 0;

  /** 首次读取 / 刷新且没有缓存时，计数未知，不能显示 0。 */
  const linkCountPending = linkLoadFailed || (status === "loading" && links.length === 0);
  /** 可关联查询失败且无结果：分段计数同样显示「—」，不伪装成 0。 */
  const pickerCountPending = Boolean(picker.error && picker.tasks.length === 0);
  const refreshing = status === "loading" || picker.loading || sourceStatus === "loading";

  /** 顶部刷新：重读已关联任务上下文，并重新查询可关联任务窗口。 */
  function refreshAll() {
    onRetry?.();
    picker.reload();
  }

  async function runLinkAction(
    taskId: string,
    action: LinkAction,
    title: string,
    run: () => Promise<WorkspaceActionResult | void> | WorkspaceActionResult | void,
  ) {
    // Keep the single contextual write-error slot tied to exactly one operation.
    if (inFlight.current) return;
    inFlight.current = true;
    setFailedRemoval(null);
    setShowBlockers(false);
    setPendingLink({ taskId, action, title });
    try {
      const result = await run();
      if (action === "remove" && result === "failed") setFailedRemoval({ taskId, title });
    } finally {
      inFlight.current = false;
      setPendingLink(null);
    }
  }

  function clearLinkedFilters() {
    setLinkQuery("");
    setLinkStatusFilter("all");
  }

  function clearPickerFilters() {
    picker.setQuery("");
    picker.setStatus("all");
  }

  const filteredLinkedTasks = useMemo(() => {
    const query = linkQuery.trim().toLowerCase();
    return links.filter((link) => {
      if (query && !link.title.toLowerCase().includes(query)) return false;
      if (linkStatusFilter === "completed") return link.status === "completed";
      if (linkStatusFilter === "pending") return link.status !== "completed";
      return true;
    });
  }, [links, linkQuery, linkStatusFilter]);

  const linkedStatusCounts = useMemo(() => {
    const completed = links.filter((link) => link.status === "completed").length;
    return { all: links.length, completed, pending: links.length - completed };
  }, [links]);

  const sourceRows = sourceTasks ?? [];
  // 同一任务可能同时出现在来源汇总与已关联列表，先按真实 ID 去重。
  const duplicateTitles = useMemo(() => {
    const titles = new Map<string, string>();
    for (const task of sourceTasks ?? []) titles.set(task.taskId, task.title);
    for (const task of links) titles.set(task.taskId, task.title);
    for (const task of picker.tasks) titles.set(task.id, task.title);
    return duplicateTaskTitles([...titles.values()]);
  }, [links, picker.tasks, sourceTasks]);
  const labelFor = (title: string, id: string) => taskLabel(title, id, duplicateTitles.has(title));
  const codeFor = (title: string, id: string) => duplicateTitles.has(title)
    ? <code className="ws-task-short-id" data-tip={id}>#{taskCode(id)}</code> : null;
  const sourceLoadFailed = sourceStatus === "error" && sourceRows.length === 0;
  const sourcePending = sourceStatus === "loading" && sourceRows.length === 0;
  const sourceCounts = useMemo(() => {
    let plan = 0;
    let workspace = 0;
    let manual = 0;
    for (const task of sourceRows) {
      if (task.linkOrigins.includes("plan")) plan += 1;
      if (task.linkOrigins.includes("workspace_link")) workspace += 1;
      if (task.linkOrigins.includes("manual")) manual += 1;
    }
    return { all: sourceRows.length, plan, workspace, manual };
  }, [sourceRows]);

  const isDevProject = sourceTasks !== undefined || sourceStatus !== undefined;
  const devProto = projectKind === "development" || (projectKind === undefined && isDevProject);

  function openUnlinkConfirm(taskId: string, title: string) {
    setConfirmUnlink({ taskId, title });
  }

  function cancelUnlink() {
    // 确认后的解除在途时不允许用取消关闭弹窗（弹窗确认后即关闭，此守卫为兜底）。
    if (pendingLink?.action === "remove") return;
    setConfirmUnlink(null);
  }

  function confirmUnlinkAction() {
    if (!confirmUnlink) return;
    const snapshot = confirmUnlink;
    setConfirmUnlink(null);
    void runLinkAction(snapshot.taskId, "remove", snapshot.title, () => onRemoveLink(snapshot.taskId));
  }

  const unlinkDetail = confirmUnlink
    ? subjectLabel === "写作"
      ? `将解除本书稿与「${confirmUnlink.title}」的关联。任务仍保留在任务系统，不会删除或修改原任务。`
      : `将解除本项目的${subjectLabel}与「${confirmUnlink.title}」的关联。任务仍保留在任务系统，不会删除或修改原任务。`
    : null;

  if (devProto) {
    const devTotalCount = sourceCounts.all || links.length + picker.tasks.length;
    const sourceKindCount = [sourceCounts.plan, sourceCounts.workspace, sourceCounts.manual]
      .filter((count) => count > 0).length;
    const originChips = (taskId: string) => {
      const sourceTask = sourceRows.find((row) => row.taskId === taskId);
      const origins = sourceTask ? sourceTask.linkOrigins : [];
      return origins.map((origin) => (
        <span key={origin} className="d1-link-origin-chip">
          {TASK_SOURCE_LABELS[origin] ?? origin}
        </span>
      ));
    };

    return (
      <section className="ws-links-page ws-links-dev-proto" aria-label="任务关联">
        {hasIssueBlockers && failedRemoval && (
          <div className="ws-links-banner" role="status">
            <span>{actionError}</span>
            <button type="button" className="btn sm" onClick={() => setShowBlockers(true)}>查看阻塞的需求与 Bug</button>
          </div>
        )}
        {hasIssueBlockers && failedRemoval && showBlockers && (
          <Dialog open title="阻塞任务解除的需求与 Bug" onClose={() => setShowBlockers(false)}>
            <TaskIssueBlockers workspaceProjectId={workspaceProjectId!} taskId={failedRemoval.taskId} onOpen={onOpenLifecycleObject
              ? (ref) => { setShowBlockers(false); onOpenLifecycleObject(ref); } : undefined} />
          </Dialog>
        )}
        {hasBlockers && failedRemoval && (
          <div className="ws-links-banner" role="status">
            <span>{actionError ?? `「${failedRemoval.title}」仍关联功能。先解除指定关系，再返回这里手动解除任务关联。`}</span>
            <button type="button" className="btn sm" onClick={() => setShowBlockers(true)}>查看阻塞的关联功能</button>
          </div>
        )}
        {hasBlockers && failedRemoval && showBlockers && (
          <Dialog open title="阻塞任务解除的功能关系" onClose={() => setShowBlockers(false)}>
            <TaskFeatureLinks taskId={failedRemoval.taskId} workspaceProjectId={workspaceProjectId}
              projectName={projectName} recovery onNavigate={() => setShowBlockers(false)} />
          </Dialog>
        )}

        <DevModuleHead
          title="任务关联"
          actions={
            <button
              type="button"
              className="btn"
              onClick={() => {
                pickerSearchRef.current?.focus();
                pickerSearchRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
              }}
            >
              <Search size={13} aria-hidden="true" /> 查找任务
            </button>
          }
        />

        <div className="d1-links-kpis" role="group" aria-label="任务关联统计">
          <D1Stat
            icon={Link2}
            label="已关联任务"
            value={linkCountPending ? "—" : links.length}
            tone="info"
          />
          <D1Stat
            icon={Plus}
            label="可关联任务"
            value={pickerCountPending ? "—" : picker.tasks.length}
            tone="violet"
            ariaLabel="可关联任务（当前已加载候选窗口）"
          />
          <D1Stat
            icon={Layers}
            label="来源分布"
            value={<>{sourceKindCount} <small className="d1-links-kpi-unit">类来源</small></>}
            note={`计划 ${sourceCounts.plan} · 工作空间 ${sourceCounts.workspace} · 研发证据 ${sourceCounts.manual}`}
            tone="neutral"
          />
        </div>

        <section className="ws-card ws-task-card ws-links-sources" aria-label="项目任务来源">
          <header className="ws-task-card-head">
            <div className="ws-task-card-title">
              <Layers size={15} aria-hidden="true" className="d1-links-source-title-icon" />
              <h3>项目任务来源</h3>
            </div>
            <span className="ws-meta">
              {sourcePending
                ? "正在读取计划、工作空间和研发证据中的任务…"
                : sourceLoadFailed
                  ? "统一任务来源读取失败，数量未知"
                  : `共 ${sourceCounts.all} 项 · 计划 ${sourceCounts.plan} · 工作空间 ${sourceCounts.workspace} · 研发证据 ${sourceCounts.manual}`}
            </span>
          </header>
          <div className="ws-task-table" role="list" aria-label="统一项目任务来源列表">
            {sourcePending && (
              <WorkspaceState kind="loading" density="inline" title="正在读取统一任务来源…" />
            )}
            {sourceStatus === "error" && sourceRows.length > 0 && (
              <WorkspaceState
                kind="stale-error"
                density="inline"
                title="更新失败，显示上次统一任务来源"
                hint={sourceError ?? "重新读取后会替换为最新结果。"}
                action={
                  onRetry ? (
                    <button type="button" className="ws-btn" onClick={onRetry}>
                      重试
                    </button>
                  ) : undefined
                }
              />
            )}
            {sourceLoadFailed && (
              <WorkspaceState
                kind="error"
                density="inline"
                title="统一任务来源读取失败"
                hint={sourceError ?? "无法确认计划、工作空间与研发证据关联。"}
                action={
                  onRetry ? (
                    <button type="button" className="ws-btn" onClick={onRetry}>
                      重试
                    </button>
                  ) : undefined
                }
              />
            )}
            {!sourcePending && !sourceLoadFailed && sourceRows.length === 0 && (
              <WorkspaceState
                kind="no-data"
                density="inline"
                title="还没有任何来源的项目任务"
                hint="计划、工作空间和研发证据中都没有关联任务。"
              />
            )}
            {sourceRows.length > 0 && (
              <>
                <div className="ws-task-table-head ws-task-source-row" aria-hidden="true">
                  <span>任务名称</span>
                  <span>来源</span>
                  <span>状态</span>
                  <span>计划阶段</span>
                  <span>优先级 / 截止</span>
                </div>
                {sourceRows.map((task) => {
                  const missing = task.status === "missing";
                  return (
                    <div
                      key={task.taskId}
                      className="ws-task-table-row ws-task-source-row"
                      role="listitem"
                    >
                      <span className="ws-task-name" data-tip={task.title}>
                        <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                        {!missing && codeFor(task.title, task.taskId)}
                        <span>{missing ? `任务已删除（${task.taskId}）` : task.title}</span>
                      </span>
                      <span className="ws-task-sources">
                        <span className="ws-task-field-label" aria-hidden="true">来源</span>
                        {task.linkOrigins.map((origin) => (
                          <span className="ws-task-source-chip" key={origin}>
                            {TASK_SOURCE_LABELS[origin] ?? origin}
                          </span>
                        ))}
                      </span>
                      <span>
                        <span className="ws-task-field-label" aria-hidden="true">状态</span>
                        <span className="ws-task-source-chip" data-state={missing ? "missing" : task.status === "completed" ? "done" : "pending"}>
                          {missing ? "任务缺失" : task.status === "completed" ? "已完成" : "待办"}
                        </span>
                      </span>
                      <span className="ws-meta" data-tip={task.planPhaseId ?? undefined}>
                        <span className="ws-task-field-label" aria-hidden="true">计划阶段</span>
                        {task.planPhaseId
                          ? task.planPhaseCurrent
                            ? "当前计划阶段"
                            : "历史计划阶段"
                          : "—"}
                      </span>
                      <span className="ws-task-date">
                        <span className="ws-task-field-label" aria-hidden="true">优先级 / 截止</span>
                        {taskPriorityLabel(task.priority)}
                        {task.dueAt ? ` · ${formatTaskDay(task.dueAt)}` : ""}
                      </span>
                    </div>
                  );
                })}
              </>
            )}
          </div>
          <p className="ws-links-source-note">
            同一任务的多个来源合并显示。要解除计划中的关联，请前往「目标与计划」。
          </p>
        </section>

        {pendingLink && (
          <p className="ws-links-feedback" role="status" aria-live="polite">
            <Spinner size={12} aria-hidden="true" />
            {pendingLink.action === "add"
              ? `正在关联「${pendingLink.title}」…`
              : `正在解除关联「${pendingLink.title}」…`}
          </p>
        )}

        <div className="ws-links-sharedbar">
          <SearchField
            inputRef={pickerSearchRef}
            value={linkQuery}
            onChange={(value) => {
              setLinkQuery(value);
              picker.setQuery(value);
            }}
            ariaLabel="搜索任务"
            placeholder="搜索任务标题、ID 或来源"
            disabled={archived}
            className="ws-links-shared-search"
          />
          <div className="ws-links-shared-actions">
            <span className="ws-meta">已关联 {links.length} / {devTotalCount}</span>
            <button
              type="button"
              className="d1-btn d1-links-refresh"
              disabled={refreshing}
              onClick={refreshAll}
              data-tip="重新读取已关联任务与可关联任务"
            >
              <RefreshCw size={12} aria-hidden="true" />
              {refreshing ? "刷新中…" : "刷新"}
            </button>
          </div>
        </div>

        <div className="ws-links-grid ws-links-dev-grid">
          <section
            className="ws-links-card ws-links-card-linked d1-link-card"
            aria-label="已关联任务"
            data-testid="links-stat-linked"
          >
            <header className="d1-link-card-head">
              <div className="d1-link-card-title">
                <Link2 size={15} aria-hidden="true" />
                <h3>已关联任务</h3>
              </div>
              <span className="d1-link-count">{linkCountPending ? "—" : filteredLinkedTasks.length} 个</span>
            </header>
            <div className="ws-links-segments d1-link-segs" role="group" aria-label="已关联任务状态筛选">
              {(["all", "pending", "completed"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className="ws-links-seg d1-link-seg-btn"
                  aria-pressed={linkStatusFilter === filter}
                  onClick={() => setLinkStatusFilter(filter)}
                >
                  {filter === "all" ? "全部" : filter === "pending" ? "待办" : "已完成"}{" "}
                  <span>
                    {linkCountPending
                      ? "—"
                      : linkedStatusCounts[filter]}
                  </span>
                </button>
              ))}
            </div>
            <div className="ws-links-card-body d1-link-card-body">
              {status === "loading" && links.length > 0 && (
                <WorkspaceState kind="refreshing" density="inline" title="正在更新已关联任务…" />
              )}
              {status === "error" && links.length > 0 && (
                <WorkspaceState
                  kind="stale-error"
                  density="inline"
                  title="更新失败，正在显示上次数据"
                  hint={error ?? "重新读取后会替换为最新结果。"}
                  action={
                    onRetry ? (
                      <button type="button" className="ws-btn" onClick={onRetry}>
                        重试
                      </button>
                    ) : undefined
                  }
                />
              )}

              {filteredLinkedTasks.length > 0 && (
                <div className="d1-link-rows" role="list" aria-label="已关联任务列表" tabIndex={0}>
                  {filteredLinkedTasks.map((link: WorkspaceTaskLink) => {
                    const removing = pendingLink?.taskId === link.taskId && pendingLink.action === "remove";
                    const label = labelFor(link.title, link.taskId);
                    return (
                      <div key={link.taskId} className="d1-link-task" role="listitem" aria-busy={removing || undefined}>
                        <div className="d1-link-main">
                          <div className="d1-link-title" title={link.title} data-tip={link.title}>{link.title}</div>
                          <div className="d1-link-sub">
                            <span className="d1-link-id">{taskCode(link.taskId)}</span>
                            {originChips(link.taskId)}
                            <span>关联于 {formatTaskDay(link.createdAt)}</span>
                          </div>
                        </div>
                        <span className="ws-links-status d1-link-status" data-status={link.status}>
                          {taskStatusText(link.status)}
                        </span>
                        <button
                          type="button"
                          className="ws-links-act ws-links-act-unlink d1-link-act"
                          onClick={() => openUnlinkConfirm(link.taskId, label)}
                          aria-label={duplicateTitles.has(link.title) ? `解除关联：${label}` : undefined}
                          disabled={archived || removing}
                          data-tip={archived ? "项目已归档，恢复后可解除关联" : "只解除关联，不会删除原任务"}
                        >
                          {removing ? "解除中…" : "解除关联"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {status === "loading" && links.length === 0 && (
                <WorkspaceState kind="loading" title="正在加载已关联任务…" />
              )}
              {linkLoadFailed && (
                <WorkspaceState
                  kind="error"
                  title="已关联任务读取失败"
                  hint={error ?? "未能读取任务关联数据，请重试。"}
                  action={
                    onRetry ? (
                      <button type="button" className="ws-btn" onClick={onRetry}>
                        重试
                      </button>
                    ) : undefined
                  }
                  testId="workspace-links-error"
                />
              )}
              {!linkLoadFailed && status !== "loading" && links.length === 0 && (
                <EmptyState
                  size="sm"
                  framed={false}
                  title="还没有关联任务"
                  hint="关联后可以在这里统一查看任务状态；关联不会复制或移动原任务，任务仍由任务系统统一管理。"
                  action={
                    <button
                      type="button"
                      className="ws-btn"
                      disabled={archived}
                      onClick={() => pickerSearchRef.current?.focus()}
                      data-tip={archived ? "项目已归档，恢复后可关联任务" : "在可关联任务中选择"}
                    >
                      去选择任务
                    </button>
                  }
                  testId="workspace-links-empty"
                />
              )}
              {!linkLoadFailed && links.length > 0 && filteredLinkedTasks.length === 0 && (
                <WorkspaceState
                  kind="no-results"
                  title="没有符合当前筛选的已关联任务"
                  hint="调整搜索关键词或状态筛选后再试。"
                  action={
                    <button
                      type="button"
                      className="ws-btn"
                      onClick={() => {
                        clearLinkedFilters();
                        picker.setQuery("");
                      }}
                    >
                      清除筛选
                    </button>
                  }
                  testId="workspace-links-no-results"
                />
              )}
            </div>
          </section>

          <section
            className="ws-links-card ws-links-card-avail d1-link-card"
            aria-label="可关联任务"
            data-testid="links-stat-available"
          >
            <header className="d1-link-card-head">
              <div className="d1-link-card-title">
                <Plus size={15} aria-hidden="true" />
                <h3>可关联任务</h3>
              </div>
              <span className="d1-link-count">{pickerCountPending ? "—" : picker.tasks.length} 个</span>
            </header>
            <div className="ws-links-segments d1-link-segs" role="group" aria-label="可关联任务状态筛选">
              {(["all", "pending", "completed"] as const).map((filter) => (
                <button
                  key={filter}
                  type="button"
                  className="ws-links-seg d1-link-seg-btn"
                  aria-pressed={picker.status === filter}
                  onClick={() => picker.setStatus(filter as TaskPickerStatus)}
                >
                  {filter === "all" ? "全部" : filter === "pending" ? "待办" : "已完成"}{" "}
                  <span>
                    {pickerCountPending
                      ? "—"
                      : filter === "all"
                        ? picker.tasks.length
                        : picker.tasks.filter((task) => task.status === filter).length}
                  </span>
                </button>
              ))}
            </div>
            <div ref={pickerResultsRef} className="ws-links-card-body d1-link-card-body" tabIndex={-1}>
              {picker.loading && picker.tasks.length === 0 && (
                <WorkspaceState kind="loading" title="正在查询任务…" />
              )}
              {picker.loading && picker.tasks.length > 0 && (
                <WorkspaceState kind="refreshing" density="inline" title="正在更新查询结果…" />
              )}
              {picker.error && picker.tasks.length === 0 && (
                <WorkspaceState
                  kind="error"
                  title="查询任务失败"
                  hint={picker.error}
                  action={
                    <button type="button" className="ws-btn" onClick={picker.reload}>
                      重新查询
                    </button>
                  }
                  testId="workspace-picker-error"
                />
              )}
              {picker.error && picker.tasks.length > 0 && (
                <WorkspaceState
                  kind="stale-error"
                  density="inline"
                  title="更新失败，正在显示上次查询结果"
                  hint={picker.error}
                  action={
                    <button type="button" className="ws-btn" onClick={picker.reload}>
                      重新查询
                    </button>
                  }
                />
              )}

              {picker.tasks.length > 0 && (
                <div ref={availableListRef} className="d1-link-rows" role="list" aria-label="可关联任务列表" tabIndex={0}>
                  {picker.tasks.map((task) => {
                    const adding = pendingLink?.taskId === task.id && pendingLink.action === "add";
                    const label = labelFor(task.title, task.id);
                    return (
                      <div key={task.id} className="d1-link-task" role="listitem" aria-busy={adding || undefined}>
                        <div className="d1-link-main">
                          <div className="d1-link-title" title={task.title} data-tip={task.title}>{task.title}</div>
                          <div className="d1-link-sub">
                            <span className="d1-link-id">{taskCode(task.id)}</span>
                            {originChips(task.id)}
                            <span>优先级 {taskPriorityLabel(task.priority)}</span>
                            <span>
                              {task.due_at
                                ? `截止 ${formatTaskDay(task.due_at)}`
                                : `更新于 ${formatTaskDay(task.updated_at)}`}
                            </span>
                          </div>
                        </div>
                        <span className="ws-links-status d1-link-status" data-status={task.status}>
                          {taskStatusText(task.status)}
                        </span>
                        <button
                          type="button"
                          className="ws-links-act ws-links-act-add d1-link-act"
                          aria-label={duplicateTitles.has(task.title) ? `关联：${label}` : undefined}
                          onClick={() => void runLinkAction(task.id, "add", label, () => onAddLink(task.id))}
                          disabled={archived || adding}
                          data-tip={archived ? "项目已归档，恢复后可关联任务" : "只建立关联，不复制原任务"}
                        >
                          <Plus size={12} aria-hidden="true" />
                          {adding ? "关联中…" : "关联"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {!picker.loading && !picker.error && picker.tasks.length === 0 && (
                picker.query.trim() || linkQuery.trim() || picker.status !== "all" ? (
                  <WorkspaceState
                    kind="no-results"
                    title="没有符合当前搜索 / 筛选的可关联任务"
                    hint="调整关键词或状态筛选后再试；已关联的任务不会重复出现。"
                    action={
                      <button
                        type="button"
                        className="ws-btn"
                        onClick={() => {
                          clearPickerFilters();
                          setLinkQuery("");
                        }}
                      >
                        清除筛选
                      </button>
                    }
                    testId="workspace-picker-no-results"
                  />
                ) : (
                  <EmptyState
                    size="sm"
                    framed={false}
                    title="没有可关联的任务"
                    hint="当前任务系统里还没有可关联的任务。请先到任务页创建任务；已关联的任务不会重复出现在这里。"
                    action={
                      <button type="button" className="ws-btn" onClick={picker.reload}>
                        <RefreshCw size={11} aria-hidden="true" /> 重新查询
                      </button>
                    }
                    testId="workspace-picker-empty"
                  />
                )
              )}
            </div>

            <footer className="ws-links-card-foot d1-link-card-foot">
              <span className="ws-links-foot-scope ws-meta">
                {picker.atWindowLimit
                  ? "已到 200 条查询上限：更早的任务请用搜索定位（不会漏掉匹配结果）"
                  : "按需查询，不一次加载全部历史任务"}
              </span>
              {(picker.canLoadMore || keepingLoadMore) && (
                <button
                  ref={loadMoreButtonRef}
                  type="button"
                  className="ws-btn"
                  aria-disabled={keepingLoadMore || picker.loading || undefined}
                  onClick={loadMorePickerTasks}
                >
                  加载更多（最多 200 条）
                </button>
              )}
              <button type="button" className="ws-btn" onClick={picker.reload}>重新查询</button>
            </footer>
          </section>
        </div>

        <ConfirmDialog
          open={confirmUnlink !== null}
          title="解除任务关联？"
          danger
          confirmLabel="解除关联"
          cancelLabel="取消"
          busy={pendingLink?.action === "remove" && pendingLink.taskId === confirmUnlink?.taskId}
          detail={unlinkDetail}
          onCancel={cancelUnlink}
          onConfirm={confirmUnlinkAction}
        />
      </section>
    );
  }
  return (
    <section className="ws-links-page" aria-label="任务关联">
      <DevModuleHead
        title="任务关联"
        actions={
          <button
            type="button"
            className="btn"
            onClick={() => {
              const input = document.querySelector<HTMLInputElement>(".ws-links-page .ws-task-search input");
              input?.focus();
              input?.scrollIntoView({ behavior: "smooth", block: "center" });
            }}
          >
            <Search size={13} aria-hidden="true" /> 查找任务
          </button>
        }
      />
      {hasIssueBlockers && failedRemoval && <div className="ws-links-banner" role="status">
        <span>{actionError}</span>
        <button type="button" className="btn sm" onClick={() => setShowBlockers(true)}>查看阻塞的需求与 Bug</button>
      </div>}
      {hasIssueBlockers && failedRemoval && showBlockers && <Dialog open title="阻塞任务解除的需求与 Bug" onClose={() => setShowBlockers(false)}>
        <TaskIssueBlockers workspaceProjectId={workspaceProjectId!} taskId={failedRemoval.taskId} onOpen={onOpenLifecycleObject
          ? (ref) => { setShowBlockers(false); onOpenLifecycleObject(ref); } : undefined} />
      </Dialog>}
      {hasBlockers && failedRemoval && <div className="ws-links-banner" role="status">
        <span>{actionError ?? `「${failedRemoval.title}」仍关联功能。先解除指定关系，再返回这里手动解除任务关联。`}</span>
        <button type="button" className="btn sm" onClick={() => setShowBlockers(true)}>查看阻塞的关联功能</button>
      </div>}
      {hasBlockers && failedRemoval && showBlockers && <Dialog open title="阻塞任务解除的功能关系" onClose={() => setShowBlockers(false)}>
        <TaskFeatureLinks taskId={failedRemoval.taskId} workspaceProjectId={workspaceProjectId}
          projectName={projectName} recovery onNavigate={() => setShowBlockers(false)} />
      </Dialog>}
          <div className="ws-links-stats">
            <div className="ws-links-stat" data-kind="linked">
              <span className="ws-links-stat-icon" aria-hidden="true"><Link2 size={16} /></span>
              <DataCard
                label="已关联任务"
                loading={status === "loading" && links.length === 0}
                value={linkCountPending ? undefined : linkedStatusCounts.all}
                description={
                  linkLoadFailed
                    ? "读取失败：数量未知，请先重试"
                    : status === "loading" && links.length === 0
                      ? "正在读取已关联任务…"
                      : `待办 ${linkedStatusCounts.pending} · 已完成 ${linkedStatusCounts.completed}`
                }
                testId="links-stat-linked"
              />
            </div>
            <div className="ws-links-stat" data-kind="available">
              <span className="ws-links-stat-icon" aria-hidden="true"><Plus size={16} /></span>
              <DataCard
                label="可关联任务"
                value={picker.error ? undefined : picker.tasks.length}
                loading={picker.loading && picker.tasks.length === 0}
                description={
                  picker.error
                    ? "查询失败：数量未知"
                    : picker.loading
                      ? picker.tasks.length > 0
                        ? "正在更新，显示上次查询结果"
                        : "正在查询当前筛选结果…"
                      : "当前搜索 / 状态筛选结果，已排除已关联任务"
                }
                testId="links-stat-available"
              />
            </div>
            <div className="ws-links-stat" data-kind="sources">
              <span className="ws-links-stat-icon" aria-hidden="true"><Layers size={16} /></span>
              <DataCard
                label="来源分布"
                value={
                  <span className="ws-links-stat-value">
                    {[sourceCounts.plan, sourceCounts.workspace, sourceCounts.manual].filter((n) => n > 0).length}
                    <small> 类来源</small>
                  </span>
                }
                description={`计划 ${sourceCounts.plan} · 工作空间 ${sourceCounts.workspace} · 研发证据 ${sourceCounts.manual}`}
                testId="links-stat-sources"
              />
            </div>
          </div>

          {sourceStatus !== undefined && (
            <section className="ws-card ws-task-card" aria-label="项目任务来源">
              <header className="ws-task-card-head">
                <div className="ws-task-card-title">
                  <h3>项目任务来源</h3>
                  <span className="ws-meta">
                    {sourcePending
                      ? "正在读取计划、工作空间和研发证据中的任务…"
                      : sourceLoadFailed
                        ? "统一任务来源读取失败，数量未知"
                        : `共 ${sourceCounts.all} 项 · 计划 ${sourceCounts.plan} · 工作空间 ${sourceCounts.workspace} · 研发证据 ${sourceCounts.manual}`}
                  </span>
                </div>
              </header>
              <div className="ws-task-table" role="list" aria-label="统一项目任务来源列表">
                {sourcePending && (
                  <WorkspaceState kind="loading" density="inline" title="正在读取统一任务来源…" />
                )}
                {sourceStatus === "error" && sourceRows.length > 0 && (
                  <WorkspaceState
                    kind="stale-error"
                    density="inline"
                    title="更新失败，显示上次统一任务来源"
                    hint={sourceError ?? "重新读取后会替换为最新结果。"}
                    action={
                      onRetry ? (
                        <button type="button" className="ws-btn" onClick={onRetry}>
                          重试
                        </button>
                      ) : undefined
                    }
                  />
                )}
                {sourceLoadFailed && (
                  <WorkspaceState
                    kind="error"
                    density="inline"
                    title="统一任务来源读取失败"
                    hint={sourceError ?? "无法确认计划、工作空间与研发证据关联。"}
                    action={
                      onRetry ? (
                        <button type="button" className="ws-btn" onClick={onRetry}>
                          重试
                        </button>
                      ) : undefined
                    }
                  />
                )}
                {!sourcePending && !sourceLoadFailed && sourceRows.length === 0 && (
                  <WorkspaceState
                    kind="no-data"
                    density="inline"
                    title="还没有任何来源的项目任务"
                    hint="计划、工作空间和研发证据中都没有关联任务。"
                  />
                )}
                {sourceRows.length > 0 && (
                  <>
                    <div className="ws-task-table-head ws-task-source-row" aria-hidden="true">
                      <span>任务名称</span>
                      <span>来源</span>
                      <span>状态</span>
                      <span>计划阶段</span>
                      <span>优先级 / 截止</span>
                    </div>
                    {sourceRows.map((task) => {
                      const missing = task.status === "missing";
                      return (
                        <div
                          key={task.taskId}
                          className="ws-task-table-row ws-task-source-row"
                          role="listitem"
                        >
                          <span className="ws-task-name" data-tip={task.title}>
                            <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                            {!missing && codeFor(task.title, task.taskId)}
                            <span>{missing ? `任务已删除（${task.taskId}）` : task.title}</span>
                          </span>
                          <span className="ws-task-sources">
                            <span className="ws-task-field-label" aria-hidden="true">来源</span>
                            {task.linkOrigins.map((origin) => (
                              <span className="ws-task-source-chip" key={origin}>
                                {TASK_SOURCE_LABELS[origin] ?? origin}
                              </span>
                            ))}
                          </span>
                          <span>
                            <span className="ws-task-field-label" aria-hidden="true">状态</span>
                            <span className="ws-task-source-chip" data-state={missing ? "missing" : task.status === "completed" ? "done" : "pending"}>
                              {missing ? "任务缺失" : task.status === "completed" ? "已完成" : "待办"}
                            </span>
                          </span>
                          <span className="ws-meta" data-tip={task.planPhaseId ?? undefined}>
                            <span className="ws-task-field-label" aria-hidden="true">计划阶段</span>
                            {task.planPhaseId
                              ? task.planPhaseCurrent
                                ? "当前计划阶段"
                                : "历史计划阶段"
                              : "—"}
                          </span>
                          <span className="ws-task-date">
                            <span className="ws-task-field-label" aria-hidden="true">优先级 / 截止</span>
                            {taskPriorityLabel(task.priority)}
                            {task.dueAt ? ` · ${formatTaskDay(task.dueAt)}` : ""}
                          </span>
                        </div>
                      );
                    })}
                  </>
                )}
              </div>
              <p className="ws-links-source-note">
                同一任务的多个来源合并显示。要解除计划中的关联，请前往「目标与计划」。
              </p>
            </section>
          )}

          <div className="ws-links-toolbar-row">
            <span className="ws-meta">已关联 {linkedStatusCounts.all} / {linkedStatusCounts.all + picker.tasks.length}</span>
            <button
              type="button"
              className="ws-btn ws-btn-quiet ws-links-refresh"
              disabled={refreshing}
              onClick={refreshAll}
              data-tip="重新读取已关联任务与可关联任务"
            >
              <RefreshCw size={12} aria-hidden="true" />
              {refreshing ? "刷新中…" : "刷新"}
            </button>
          </div>

          {pendingLink && (
            <p className="ws-links-feedback" role="status" aria-live="polite">
              <Spinner size={12} aria-hidden="true" />
              {pendingLink.action === "add"
                ? `正在关联「${pendingLink.title}」…`
                : `正在解除关联「${pendingLink.title}」…`}
            </p>
          )}

          <div className="ws-links-grid">
          <section className="ws-card ws-task-card" aria-label="已关联任务">
            <header className="ws-task-card-head">
              <div className="ws-task-card-title">
                <h3>已关联任务</h3>
                <span className="ws-meta">
                  {linkLoadFailed
                    ? "已关联任务读取失败"
                    : status === "loading" && links.length === 0
                      ? "正在读取已关联任务…"
                      : `已关联 ${links.length} 项：待办 ${linkedStatusCounts.pending} / 已完成 ${linkedStatusCounts.completed}`}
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
                      <span>
                        {linkCountPending
                          ? "—"
                          : status === "all"
                            ? linkedStatusCounts.all
                            : linkedStatusCounts[status]}
                      </span>
                    </button>
                  ))}
                </div>
                <SearchField
                  value={linkQuery}
                  onChange={setLinkQuery}
                  ariaLabel="搜索已关联任务"
                  placeholder="在已关联任务中搜索…"
                  disabled={archived}
                  className="ws-task-search"
                />
              </div>
            </header>
            <div className="ws-task-table">
              {status === "loading" && links.length > 0 && (
                <WorkspaceState kind="refreshing" density="inline" title="正在更新已关联任务…" />
              )}
              {status === "error" && links.length > 0 && (
                <WorkspaceState
                  kind="stale-error"
                  density="inline"
                  title="更新失败，正在显示上次数据"
                  hint={error ?? "重新读取后会替换为最新结果。"}
                  action={
                    onRetry ? (
                      <button type="button" className="ws-btn" onClick={onRetry}>
                        重试
                      </button>
                    ) : undefined
                  }
                />
              )}
              {filteredLinkedTasks.length > 0 && (
                <TaskLinkRows label="已关联任务列表" dateLabel="截止 / 关联">
                  {filteredLinkedTasks.map((link: WorkspaceTaskLink) => {
                    const removing = pendingLink?.taskId === link.taskId && pendingLink.action === "remove";
                    const label = labelFor(link.title, link.taskId);
                    return (
                      <div key={link.taskId} className="ws-task-table-row" role="listitem" aria-busy={removing || undefined}>
                        <span className="ws-task-name" data-tip={link.title}>
                          <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                          {codeFor(link.title, link.taskId)}
                          <span>{link.title}</span>
                        </span>
                        <span>
                          <span className="ws-task-field-label" aria-hidden="true">优先级</span>
                          <span className="ws-task-priority" data-level={link.priority}>
                            {taskPriorityLabel(link.priority)}
                          </span>
                        </span>
                        <span>
                          <span className="ws-task-field-label" aria-hidden="true">状态</span>
                          <span className="ws-task-status" data-status={link.status}>
                            {link.status === "completed" ? "已完成" : link.status === "pending" ? "待办" : link.status}
                          </span>
                        </span>
                        <span className="ws-task-date">
                          {link.dueAt ? `截止 ${formatTaskDay(link.dueAt)}` : `关联于 ${formatTaskDay(link.createdAt)}`}
                        </span>
                        <span>
                          <button
                            type="button"
                            className="ws-btn ws-task-action"
                            onClick={() =>
                              void runLinkAction(link.taskId, "remove", label, () => onRemoveLink(link.taskId))
                            }
                            aria-label={duplicateTitles.has(link.title) ? `解除关联：${label}` : undefined}
                            disabled={archived || removing}
                            data-tip={archived ? "项目已归档，恢复后可解除关联" : "只解除关联，不会删除原任务"}
                          >
                            <Link2 size={12} /> {removing ? "解除中…" : "解除关联"}
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </TaskLinkRows>
              )}
              {status === "loading" && links.length === 0 && (
                <WorkspaceState kind="loading" density="inline" title="正在加载已关联任务…" />
              )}
              {linkLoadFailed && (
                <WorkspaceState
                  kind="error"
                  title="已关联任务读取失败"
                  hint={error ?? "未能读取任务关联数据，请重试。"}
                  action={
                    onRetry ? (
                      <button type="button" className="ws-btn" onClick={onRetry}>
                        重试
                      </button>
                    ) : undefined
                  }
                  testId="workspace-links-error"
                />
              )}
              {!linkLoadFailed && status !== "loading" && links.length === 0 && (
                <EmptyState
                  size="sm"
                  framed
                  title="还没有关联任务"
                  hint="关联后可以在这里统一查看任务状态；关联不会复制或移动原任务，任务仍由任务系统统一管理。"
                  action={
                    <button
                      type="button"
                      className="ws-btn"
                      disabled={archived}
                      onClick={() => pickerSearchRef.current?.focus()}
                      data-tip={archived ? "项目已归档，恢复后可关联任务" : "在右侧可关联任务中选择"}
                    >
                      去选择任务
                    </button>
                  }
                  testId="workspace-links-empty"
                />
              )}
              {!linkLoadFailed && links.length > 0 && filteredLinkedTasks.length === 0 && (
                <WorkspaceState
                  kind="no-results"
                  title="没有符合当前筛选的已关联任务"
                  hint="调整搜索关键词或状态筛选后再试。"
                  action={
                    <button type="button" className="ws-btn" onClick={clearLinkedFilters}>
                      清除筛选
                    </button>
                  }
                  testId="workspace-links-no-results"
                />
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
                <SearchField
                  inputRef={pickerSearchRef}
                  value={picker.query}
                  onChange={picker.setQuery}
                  ariaLabel="搜索可关联任务"
                  placeholder="搜索可关联任务（标题）"
                  disabled={archived}
                  className="ws-task-search"
                />
              </div>
            </header>
            <div ref={pickerResultsRef} className="ws-task-table" role="region" aria-label="可关联任务查询结果" tabIndex={-1}>
              {picker.loading && picker.tasks.length === 0 && (
                <WorkspaceState kind="loading" density="inline" title="正在查询任务…" />
              )}
              {picker.loading && picker.tasks.length > 0 && (
                <WorkspaceState kind="refreshing" density="inline" title="正在更新查询结果…" />
              )}
              {picker.error && picker.tasks.length === 0 && (
                <WorkspaceState
                  kind="error"
                  title="查询任务失败"
                  hint={picker.error}
                  action={
                    <button type="button" className="ws-btn" onClick={picker.reload}>
                      重新查询
                    </button>
                  }
                  testId="workspace-picker-error"
                />
              )}
              {picker.error && picker.tasks.length > 0 && (
                <WorkspaceState
                  kind="stale-error"
                  density="inline"
                  title="更新失败，正在显示上次查询结果"
                  hint={picker.error}
                  action={
                    <button type="button" className="ws-btn" onClick={picker.reload}>
                      重新查询
                    </button>
                  }
                />
              )}
              {picker.tasks.length > 0 && (
                <TaskLinkRows label="可关联任务列表" dateLabel="截止 / 更新" listRef={availableListRef}>
                  {picker.tasks.map((t) => {
                    const adding = pendingLink?.taskId === t.id && pendingLink.action === "add";
                    const label = labelFor(t.title, t.id);
                    return (
                      <div key={t.id} className="ws-task-table-row" role="listitem" aria-busy={adding || undefined}>
                        <span className="ws-task-name" data-tip={t.title}>
                          <span className="ws-task-name-icon" aria-hidden="true"><Link2 size={13} /></span>
                          {codeFor(t.title, t.id)}
                          <span>{t.title}</span>
                        </span>
                        <span>
                          <span className="ws-task-field-label" aria-hidden="true">优先级</span>
                          <span className="ws-task-priority" data-level={t.priority}>
                            {taskPriorityLabel(t.priority)}
                          </span>
                        </span>
                        <span>
                          <span className="ws-task-field-label" aria-hidden="true">状态</span>
                          <span className="ws-task-status" data-status={t.status}>
                            {t.status === "completed" ? "已完成" : "待办"}
                          </span>
                        </span>
                        <span className="ws-task-date">
                          {t.due_at ? `截止 ${formatTaskDay(t.due_at)}` : `更新 ${formatTaskDay(t.updated_at)}`}
                        </span>
                        <span>
                          <button
                            type="button"
                            className="ws-btn ws-task-action"
                            aria-label={duplicateTitles.has(t.title) ? `关联：${label}` : undefined}
                            onClick={() => void runLinkAction(t.id, "add", label, () => onAddLink(t.id))}
                            disabled={archived || adding}
                            data-tip={archived ? "项目已归档，恢复后可关联任务" : "只建立关联，不复制原任务"}
                          >
                            <Plus size={12} /> {adding ? "关联中…" : "关联"}
                          </button>
                        </span>
                      </div>
                    );
                  })}
                </TaskLinkRows>
              )}
              {!picker.loading && !picker.error && picker.tasks.length === 0 && (
                picker.query.trim() || picker.status !== "all" ? (
                  <WorkspaceState
                    kind="no-results"
                    title="没有符合当前搜索 / 筛选的可关联任务"
                    hint="调整关键词或状态筛选后再试；已关联的任务不会重复出现。"
                    action={
                      <button type="button" className="ws-btn" onClick={clearPickerFilters}>
                        清除筛选
                      </button>
                    }
                    testId="workspace-picker-no-results"
                  />
                ) : (
                  <EmptyState
                    size="sm"
                    framed
                    title="没有可关联的任务"
                    hint="当前任务系统里还没有可关联的任务。请先到任务页创建任务；已关联的任务不会重复出现在这里。"
                    action={
                      <button type="button" className="ws-btn" onClick={picker.reload}>
                        <RefreshCw size={11} aria-hidden="true" /> 重新查询
                      </button>
                    }
                    testId="workspace-picker-empty"
                  />
                )
              )}
            </div>
            <div className="ws-task-footer">
              {(picker.canLoadMore || keepingLoadMore) && (
                <button ref={loadMoreButtonRef} type="button" className="ws-btn"
                  aria-disabled={keepingLoadMore || picker.loading || undefined} onClick={loadMorePickerTasks}>
                  加载更多（最多 200 条）
                </button>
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
                <p>解除关联只移除{subjectLabel}与任务的关联，不会删除任务，任务仍保留在任务系统中。</p>
              </div>
              <div className="ws-links-rule">
                <span className="ws-links-rule-index" aria-hidden="true">3</span>
                <p>关联任务与项目内的{subjectLabel}是两种不同的对象，不要把它们合并或互相替代。</p>
              </div>
            </div>
          </section>
    </section>
  );
}
