//! 工作台首页（U0）v2：不依赖任何项目即可使用的入口页。
//!
//! 只展示**真实数据**：任务统计、今日重点（到期/逾期 + 最近待办）、Agent 快照、
//! 工作空间项目、暂存架资源统计、工作流进度。效果图中的示例数字、项目名与头像
//! 一律不硬编码；区块空态如实显示，不放假图表、不造假状态。
//!
//! 2026-11-15 第二轮构图：
//! - 宽内容区按效果图排成「今日重点 2 + 当前项目 4 / Agent 2 + 最近任务 2 +
//!   资源 2 / 快速操作 2 + 工作流 4」；窄内容区回落两列并保持同一阅读顺序。
//! - 右栏职责收敛为「选中对象的上下文」：只投送今日重点任务详情与需要处理项；
//!   项目、Agent 汇总仍留在中央，避免同一项目名在中央与右栏各出现一次。
//! - 资源概览用 `shelf_stats` 的真实计数；读取失败时显示不可用，不画假趋势。

import { useEffect, useMemo, useState } from "react";
import type { FocusEvent, MouseEvent } from "react";
import {
  CalendarClock,
  CalendarDays,
  Clipboard,
  FileText,
  Folder,
  FolderPlus,
  HardDrive,
  Image as ImageIcon,
  Inbox,
  LayoutDashboard,
  Link2,
  ListTodo,
  Plus,
  Sun,
  Type,
  Workflow,
  Zap,
} from "lucide-react";

import AgentIcon, { type IconComponent } from "../components/ui/AgentIcon";
import TextNavigationButton from "../components/ui/TextNavigationButton";
import { useLocale } from "../hooks/useLocale";
import { useTaskNavigation } from "../hooks/useTaskNavigation";
import { useTasksStore } from "../store/useTasksStore";
import { useAgentsStore } from "../store/useAgentsStore";
import { useWorkflowsStore } from "../store/useWorkflowsStore";
import { useActionsStore } from "../store/useActionsStore";
import { useShelfStore } from "../store/useShelfStore";
import { formatLocalizedDate, formatLocalizedDateTime, formatLocalizedRelative } from "../i18n/format";
import { resolveWorkspaceProfile } from "../workspace/workspaceProfiles";
import { shelfStats, type ShelfStats, type ShelfKind, type Task, type WorkspaceProject } from "../lib/bridge";
import { clearTip, syncTruncatedTip } from "../lib/nameTip";
import { useWorkbenchPageActive } from "../lib/windowHost";
import type { WorkbenchRoute } from "../lib/workbenchLayout";
import type { MessageKey } from "../i18n/messages";
import { WorkbenchDetailFacts, WorkbenchPageDetail } from "./pageDetail";
import "./WorkbenchHome.css";

interface Props {
  projects: WorkspaceProject[];
  projectsLoading: boolean;
  onNavigate: (route: WorkbenchRoute) => void;
  onSelectProjectAndOpen: (id: string) => void;
  onCreateProject: () => void;
  /** 顶栏/宫格「新建任务」：进任务页并弹出快速添加。 */
  onQuickAddTask: () => void;
}

const RESOURCE_KINDS = [
  { kind: "file", countKey: "file_count", labelKey: "shelf.kind.file", icon: FileText },
  { kind: "image", countKey: "image_count", labelKey: "shelf.kind.image", icon: ImageIcon },
  { kind: "folder", countKey: "folder_count", labelKey: "shelf.kind.folder", icon: Folder },
  { kind: "link", countKey: "link_count", labelKey: "shelf.kind.link", icon: Link2 },
  { kind: "text", countKey: "text_count", labelKey: "shelf.kind.text", icon: Type },
] as const satisfies ReadonlyArray<{ kind: ShelfKind; countKey: keyof ShelfStats; labelKey: MessageKey; icon: IconComponent }>;

const QUICK_TILES: Array<{
  route: WorkbenchRoute | null;
  action?: "task" | "project";
  labelKey: MessageKey;
  icon: IconComponent;
}> = [
  { route: null, action: "task", labelKey: "workbench.createTask", icon: Plus },
  { route: "agents", labelKey: "workbench.quickNewAgent", icon: AgentIcon },
  { route: "shelf", labelKey: "workbench.quickUploadResource", icon: Clipboard },
  { route: "workflows", labelKey: "workbench.quickRunWorkflow", icon: Workflow },
  { route: "inbox", labelKey: "workbench.openCollection", icon: Inbox },
  { route: null, action: "project", labelKey: "workbench.createProject", icon: FolderPlus },
];

/** due_at（ISO 或 null）→ 展示 chip：已逾期 / 今天 / 明天 / 短日期。 */
function dueChip(
  value: string | null,
  now: Date,
): { key: MessageKey | null; text: string; tone: "is-overdue" | "is-today" | "" } | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const day = 86_400_000;
  const diff = startOfDay(date) - startOfDay(now);
  if (diff < 0)
    return { key: "workbench.taskDueOverdue", text: "", tone: "is-overdue" };
  if (diff === 0) return { key: "workbench.taskDueToday", text: "", tone: "is-today" };
  if (diff === day) return { key: "workbench.taskDueTomorrow", text: "", tone: "" };
  return {
    key: null,
    text: formatLocalizedDate(date, { month: "numeric", day: "numeric" }),
    tone: "",
  };
}

function agentStatusTone(status: string): string {
  if (status === "running") return "is-running";
  if (status === "waiting") return "is-waiting";
  if (status === "failed") return "is-failed";
  return "";
}

/**
 * 首页本地时钟：只在整点边界推进一次（跨午夜自然覆盖）。
 *
 * 为什么需要：问候语（<12 / <18）、日期文案与「今日重点」筛选都依赖当前时间。
 * 之前 `now = new Date()` 只在渲染时取一次，而 `focusTasks` 的 useMemo 虽然闭包了
 * `now` 却只依赖 `tasks`——页面开着跨过午夜后，日期与「今日/逾期」判定会永久停在
 * 昨天的快照上。这里不轮询：只安排一个到下一个整点的 timeout，卸载即清除；
 * 每小时一次的重渲染对首页可忽略。
 */
function useLocalNow(active: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: number;
    const schedule = () => {
      const current = new Date();
      const next = new Date(current);
      next.setMinutes(60, 0, 0);
      setNow(current);
      timer = window.setTimeout(schedule, next.getTime() - current.getTime());
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [active]);
  return now;
}

/**
 * 名称提示：只有真的被省略号截断时才挂 `data-tip`（值=完整名称）。
 *
 * 悬停与键盘（Tab）聚焦都能看到全名；未截断不弹浮层，避免噪声。判定与写入走
 * `lib/nameTip`，必须在 mouseenter / focus 里同步写入——全局 `TooltipLayer` 的
 * 冒泡监听才能读到。事件挂在**按钮**上（而不是标题 span），这样键盘聚焦按钮也
 * 能拿到全名，且不改变原有点击行为。
 */
function nameTipProps(selector: string, text: string) {
  return {
    onMouseEnter: (event: MouseEvent<HTMLButtonElement>) =>
      syncTruncatedTip(event.currentTarget, selector, text),
    onFocus: (event: FocusEvent<HTMLButtonElement>) =>
      syncTruncatedTip(event.currentTarget, selector, text),
    onMouseLeave: (event: MouseEvent<HTMLButtonElement>) => clearTip(event.currentTarget),
    onBlur: (event: FocusEvent<HTMLButtonElement>) => clearTip(event.currentTarget),
  };
}

/** 同名行优先展示简短且唯一的描述，其余用稳定 ID 辨识。 */
function TaskRowName({ task, peers }: { task: Task; peers: Task[] }) {
  const sameTitle = peers.filter((item) => item.title === task.title);
  if (sameTitle.length < 2) return <span className="wb-row-title">{task.title}</span>;
  const description = task.description?.trim() ?? "";
  const hint = description && description.length <= 60
    && sameTitle.filter((item) => item.description?.trim() === description).length === 1
    ? description
    : `任务 ID：${task.id}`;
  return (
    <span className="wb-row-name">
      <span className="wb-row-title">{task.title}</span>{" "}
      <span className="wb-row-hint">{hint}</span>
    </span>
  );
}

export default function WorkbenchHome({
  projects,
  projectsLoading,
  onNavigate,
  onSelectProjectAndOpen,
  onCreateProject,
  onQuickAddTask,
}: Props) {
  const { t } = useLocale();
  const active = useWorkbenchPageActive() ?? true;
  const { openTask, openingTaskId, feedback } = useTaskNavigation();
  const stats = useTasksStore((s) => s.stats);
  const tasks = useTasksStore((s) => s.tasks);
  const snapshot = useAgentsStore((s) => s.snapshot);
  const snapshotError = useAgentsStore((s) => s.snapshotError);
  const loadAgents = useAgentsStore((s) => s.load);
  const workflows = useWorkflowsStore((s) => s.workflows);
  const activeRunDetail = useWorkflowsStore((s) => s.activeRunDetail);
  const loadWorkflows = useWorkflowsStore((s) => s.loadWorkflows);
  const refreshActive = useWorkflowsStore((s) => s.refreshActive);
  const actionFeed = useActionsStore((s) => s.feed?.items ?? null);

  // Agent 快照由工作台实时同步，首页只在可见且缺少快照时补读。
  const needsSnapshot = active && !snapshot;
  useEffect(() => {
    if (needsSnapshot) void loadAgents();
  }, [needsSnapshot, loadAgents]);

  // 首页常驻。每次进入时刷新概览，离开后停止后续请求并丢弃迟到的统计。
  const [shelf, setShelf] = useState<ShelfStats | "failed" | null>(null);
  useEffect(() => {
    if (!active) return;
    let alive = true;
    setShelf(null);
    void loadWorkflows().then(() => {
      if (alive) void refreshActive();
    });
    void shelfStats().then(
      (value) => { if (alive) setShelf(value); },
      () => { if (alive) setShelf("failed"); },
    );
    return () => {
      alive = false;
    };
  }, [active, loadWorkflows, refreshActive]);

  const agentSums = snapshot?.live_summary;
  const running =
    agentSums?.running ?? snapshot?.runs.filter((r) => r.status === "running").length ?? 0;
  const waiting =
    agentSums?.waiting ?? snapshot?.sessions.filter((s) => s.status === "waiting").length ?? 0;
  const failed =
    agentSums?.failed ?? snapshot?.runs.filter((r) => r.status === "failed").length ?? 0;

  const now = useLocalNow(active);
  const hour = now.getHours();
  const greetingKey: MessageKey =
    hour < 12
      ? "workbench.homeGreetingMorning"
      : hour < 18
        ? "workbench.homeGreetingAfternoon"
        : "workbench.homeGreetingEvening";

  // 日期走 Task Dock 的 i18n 格式化（跟随应用语言），不用系统默认语言。
  const today = formatLocalizedDate(now, {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "long",
  });
  // 本地日键：跨午夜后驱动「今日重点」重算（useMemo 不能只依赖 tasks）。
  const dayKey = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;

  // 今日重点：今日到期 + 逾期优先，不足 3 条时用最近的待办补位（行内 chip 如实标注）。
  const focusTasks = useMemo(() => {
    const pending = tasks.filter((task: Task) => task.status === "pending");
    const withDue = pending
      .filter((task) => task.due_at)
      .sort((a, b) => String(a.due_at).localeCompare(String(b.due_at)));
    const urgent = withDue.filter((task) => {
      const chip = dueChip(task.due_at, now);
      return chip?.tone === "is-overdue" || chip?.tone === "is-today";
    });
    if (urgent.length >= 3) return urgent.slice(0, 5);
    const rest = withDue.filter((task) => !urgent.includes(task));
    return [...urgent, ...rest].slice(0, 5);
    // `dayKey` 进依赖：闭包里的 `now` 必须在换日后的首次渲染里重算，
    // 否则「今日到期」会一直按昨天的日期快照筛选（跨午夜陷阱）。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, dayKey]);

  // 最近任务：按更新时间倒序（含已完成，状态徽标如实标注）。
  const recentTasks = useMemo(
    () =>
      [...tasks]
        .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
        .slice(0, 5),
    [tasks],
  );

  // Agent 会话：按最近活动倒序，最多 4 行（真实状态，不伪造运行态）。
  const recentSessions = useMemo(
    () =>
      [...(snapshot?.sessions ?? [])]
        .sort((a, b) => String(b.last_seen_at).localeCompare(String(a.last_seen_at)))
        .slice(0, 4),
    [snapshot],
  );

  // 工作流：进行中的运行（真实步数）+ 最近运行过的工作流（按 last_run_at）。
  const activeWorkflow = useMemo(() => {
    if (!activeRunDetail) return null;
    const wf = workflows?.find((item) => item.id === activeRunDetail.workflow_id);
    return wf ? { name: wf.name, detail: activeRunDetail } : null;
  }, [activeRunDetail, workflows]);
  const recentWorkflows = useMemo(
    () =>
      [...(workflows ?? [])]
        .filter((item) => item.last_run_at)
        .sort((a, b) => String(b.last_run_at).localeCompare(String(a.last_run_at)))
        .slice(0, 2),
    [workflows],
  );

  const focusTask = focusTasks[0] ?? null;
  function openResourceKind(kind: ShelfKind) {
    const { clearSelection, setDetail, setFilter } = useShelfStore.getState();
    // The overview counts the whole shelf, so earlier search/group/favorite narrowing
    // and selected row details must not mask the chosen category.
    clearSelection();
    setDetail(null);
    void setFilter({ kind, search: "", group_id: "all", favorite_only: false });
    onNavigate("shelf");
  }

  return (
    <div className="wb-home ui-page-frame">
      <header className="wb-home-head">
        <div className="wb-home-head-main">
          <span className="wb-home-greeting-icon" aria-hidden="true">
            <Sun size={20} />
          </span>
          <div className="wb-home-head-text">
            {/* 稳定的页面级标题（供导航/测试锚定）；问候语是主视觉文案。 */}
            <h2 className="sr-only">{t("workbench.home")}</h2>
            <p className="wb-home-greeting" role="presentation">
              {t(greetingKey)}
            </p>
            <p className="wb-home-sub">{t("workbench.homeWelcome")}</p>
          </div>
        </div>
        <span className="wb-home-date">
          <CalendarDays size={13} aria-hidden="true" />
          <span className="wb-home-date-text">{today}</span>
        </span>
      </header>

      {feedback && <p className="wb-inline-warn" role="status">{feedback.message}</p>}

      {snapshotError && (
        <p className="wb-inline-warn" role="status">
          {t("workbench.agentSnapshotError", { error: snapshotError })}
        </p>
      )}

      <div className="wb-home-grid ui-adaptive-grid">
        <section className="wb-panel wb-panel--focus ui-list-card" aria-labelledby="wb-home-focus">
          <div className="wb-panel-head">
            <h3 id="wb-home-focus">
              <CalendarClock size={14} aria-hidden="true" /> {t("workbench.homeFocusTitle")}
            </h3>
            <span className="wb-panel-count">{focusTasks.length}</span>
          </div>
          {focusTasks.length === 0 ? (
            <p className="wb-muted">{t("workbench.homeFocusEmpty")}</p>
          ) : (
            <ul className="wb-rowlist ui-list-card-content" tabIndex={0}>
              {focusTasks.map((task) => {
                const chip = dueChip(task.due_at, now);
                return (
                  <li key={task.id}>
                    <button
                      type="button"
                      className="wb-row"
                      onClick={() => void openTask(task.id)}
                      disabled={openingTaskId === task.id}
                      {...nameTipProps(".wb-row-title", task.title)}
                    >
                      <TaskRowName task={task} peers={focusTasks} />
                      {(task.priority === 0 || task.priority === 1) && (
                        <span className={`wb-pri-chip is-p${task.priority}`}>P{task.priority}</span>
                      )}
                      {chip && (
                        <span className={`wb-due-chip ${chip.tone}`.trim()}>
                          {chip.key ? t(chip.key) : chip.text}
                        </span>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <section className="wb-panel wb-panel--projects ui-list-card" aria-labelledby="wb-home-projects">
          <div className="wb-panel-head">
            <h3 id="wb-home-projects">
              <LayoutDashboard size={14} aria-hidden="true" /> {t("workbench.projectsTitle")}
            </h3>
            <TextNavigationButton className="wb-panel-more" onClick={() => onNavigate("workspace")}>
              {t("workbench.viewAll")}
            </TextNavigationButton>
          </div>
          {projectsLoading && <p className="wb-muted">{t("common.loading")}</p>}
          {!projectsLoading && projects.length === 0 && (
            <p className="wb-muted">{t("workbench.noProjects")}</p>
          )}
          {projects.length > 0 && (
            <div className="wb-project-cards ui-list-card-content" tabIndex={0}>
              {projects.slice(0, 6).map((project) => {
                const profile = resolveWorkspaceProfile(project.kind);
                return (
                  <button
                    key={project.id}
                    type="button"
                    className="wb-pcard"
                    onClick={() => onSelectProjectAndOpen(project.id)}
                    {...nameTipProps(".wb-pcard-name span", project.name)}
                  >
                    <span className="wb-pcard-name">
                      <span>{project.name}</span>
                      <span className="ws-badge ws-badge-soft">{profile.label}</span>
                    </span>
                    <span className="wb-pcard-meta">
                      {t("workbench.projectMeta", {
                        items: project.itemCount,
                        links: project.taskLinkCount,
                      })}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        <section className="wb-panel wb-panel--agents ui-list-card" aria-labelledby="wb-home-agents">
          <div className="wb-panel-head">
            <h3 id="wb-home-agents">
              <AgentIcon size={14} aria-hidden="true" /> {t("workbench.homeAgentsTitle")}
            </h3>
            <TextNavigationButton className="wb-panel-more" onClick={() => onNavigate("agents")}>
              {t("workbench.viewAllAgents")}
            </TextNavigationButton>
          </div>
          <p className="wb-muted">
            {t("workbench.stat.agents")} {running} · {t("workbench.agentWaiting")} {waiting} ·{" "}
            {t("workbench.agentFailed")} {failed}
          </p>
          {recentSessions.length === 0 ? (
            <p className="wb-muted">{t("workbench.homeAgentsEmpty")}</p>
          ) : (
            <ul className="wb-rowlist ui-list-card-content" tabIndex={0}>
              {recentSessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    className="wb-agent-row"
                    onClick={() => onNavigate("agents")}
                    {...nameTipProps(
                      ".wb-row-title",
                      session.title || session.external_id,
                    )}
                  >
                    <span className="wb-row-title">{session.title || session.external_id}</span>
                    <span className={`wb-status-chip ${agentStatusTone(session.status)}`.trim()}>
                      {session.status}
                    </span>
                    <span className="wb-row-meta">
                      {formatLocalizedRelative(session.last_seen_at, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="wb-panel wb-panel--recent ui-list-card" aria-labelledby="wb-home-recent">
          <div className="wb-panel-head">
            <h3 id="wb-home-recent">
              <ListTodo size={14} aria-hidden="true" /> {t("workbench.homeRecentTitle")}
            </h3>
            <span className="wb-panel-count">
              {t("workbench.stat.pending")} {stats?.pending ?? "—"}
            </span>
          </div>
          {recentTasks.length === 0 ? (
            <p className="wb-muted">{t("workbench.homeRecentEmpty")}</p>
          ) : (
            <ul className="wb-rowlist ui-list-card-content" tabIndex={0}>
              {recentTasks.map((task) => (
                <li key={task.id}>
                  <button
                    type="button"
                    className={`wb-row${task.status === "completed" ? " is-done" : ""}`}
                    onClick={() => void openTask(task.id)}
                    disabled={openingTaskId === task.id}
                    {...nameTipProps(".wb-row-title", task.title)}
                  >
                    <TaskRowName task={task} peers={recentTasks} />
                    <span className="wb-row-meta">
                      {task.status === "completed"
                        ? t("workbench.taskStatusCompleted")
                        : t("workbench.taskStatusPending")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="wb-panel wb-panel--resources" aria-labelledby="wb-home-resources">
          <div className="wb-panel-head">
            <h3 id="wb-home-resources">
              <HardDrive size={14} aria-hidden="true" /> {t("resource.overview.title")}
            </h3>
            <TextNavigationButton className="wb-panel-more" onClick={() => onNavigate("shelf")}>
              {t("nav.collection")}
            </TextNavigationButton>
          </div>
          {shelf === "failed" ? (
            <p className="wb-muted">{t("workbench.homeResourcesUnavailable")}</p>
          ) : !shelf ? (
            <p className="wb-muted">{t("common.loading")}</p>
          ) : (
            <>
              <p className="wb-resource-total">
                <strong>{shelf.total}</strong>
                <span>{t("nav.collection")}</span>
              </p>
              <div className="wb-resource-grid">
                {RESOURCE_KINDS.map(({ kind, countKey, labelKey, icon: Icon }) => (
                  <button type="button" className="wb-resource-row" key={kind}
                    aria-label={`${t(labelKey)} ${shelf[countKey]}`}
                    onClick={() => openResourceKind(kind)}>
                    <span className="wb-resource-ico">
                      <Icon size={13} aria-hidden="true" />
                    </span>
                    <span>{t(labelKey)}</span>
                    <strong>{shelf[countKey]}</strong>
                  </button>
                ))}
              </div>
            </>
          )}
        </section>

        <section className="wb-panel wb-panel--quick" aria-labelledby="wb-home-quick">
          <div className="wb-panel-head">
            <h3 id="wb-home-quick">
              <Zap size={14} aria-hidden="true" /> {t("workbench.homeQuick")}
            </h3>
          </div>
          <div className="wb-quick-tiles">
            {QUICK_TILES.map((tile) => {
              const Icon = tile.icon;
              return (
                <button
                  key={tile.labelKey}
                  type="button"
                  className="wb-quick-tile"
                  onClick={() => {
                    if (tile.route) onNavigate(tile.route);
                    else if (tile.action === "task") onQuickAddTask();
                    else onCreateProject();
                  }}
                >
                  <span className="wb-quick-ico">
                    <Icon size={15} aria-hidden="true" />
                  </span>
                  <span>{t(tile.labelKey)}</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="wb-panel wb-panel--workflows ui-list-card" aria-labelledby="wb-home-workflows">
          <div className="wb-panel-head">
            <h3 id="wb-home-workflows">
              <Workflow size={14} aria-hidden="true" /> {t("workbench.homeWorkflowTitle")}
            </h3>
            <TextNavigationButton className="wb-panel-more" onClick={() => onNavigate("workflows")}>
              {t("workbench.viewAll")}
            </TextNavigationButton>
          </div>
          {!workflows || workflows.length === 0 ? (
            <p className="wb-muted">{t("workbench.homeWorkflowEmpty")}</p>
          ) : (
            <div className="ui-list-card-content" tabIndex={0}>
              {activeWorkflow && (
                <button
                  type="button"
                  className="wb-wf-row"
                  onClick={() => onNavigate("workflows")}
                  {...nameTipProps(".wb-wf-name", activeWorkflow.name)}
                >
                  <span className="wb-wf-top">
                    <span className="wb-wf-name">{activeWorkflow.name}</span>
                    <span
                      className={`wb-status-chip ${
                        activeWorkflow.detail.status === "paused" ? "is-waiting" : "is-running"
                      }`.trim()}
                    >
                      {activeWorkflow.detail.status === "paused"
                        ? t("workbench.homeWorkflowPaused", {
                            completed: activeWorkflow.detail.completed_steps,
                            total: activeWorkflow.detail.total_steps,
                          })
                        : t("workbench.homeWorkflowActive", {
                            completed: activeWorkflow.detail.completed_steps,
                            total: activeWorkflow.detail.total_steps,
                          })}
                    </span>
                  </span>
                  <span className="wb-wf-bar">
                    <i
                      style={{
                        width: activeWorkflow.detail.total_steps
                          ? `${Math.round(
                              (activeWorkflow.detail.completed_steps /
                                activeWorkflow.detail.total_steps) *
                                100,
                            )}%`
                          : "0%",
                      }}
                    />
                  </span>
                </button>
              )}
              {recentWorkflows.map((workflow) => (
                <button
                  key={workflow.id}
                  type="button"
                  className="wb-wf-row"
                  onClick={() => onNavigate("workflows")}
                  {...nameTipProps(".wb-wf-name", workflow.name)}
                >
                  <span className="wb-wf-top">
                    <span className="wb-wf-name">{workflow.name}</span>
                    <span className="wb-wf-meta">
                      {workflow.last_run_at
                        ? formatLocalizedRelative(workflow.last_run_at, now)
                        : ""}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* 右栏只承担「选中对象的上下文」：今日重点任务详情 + 真实待处理项。
          中央已经展示了项目名与 Agent 汇总，这里不再重复。 */}
      {focusTask && (
        <WorkbenchPageDetail
          title={t("workbench.homeFocusDetails")}
          actions={
            <TextNavigationButton className="wb-panel-more" onClick={() => void openTask(focusTask.id)} disabled={openingTaskId === focusTask.id}>
              {t("nav.tasks")}
            </TextNavigationButton>
          }
        >
          <p className="wb-detail-title">
            <span>{focusTask.title}</span>
          </p>
          {focusTask.description && (
            <p className="wb-detail-desc">{focusTask.description}</p>
          )}
          <WorkbenchDetailFacts
            rows={[
              {
                label: t("workbench.contextTaskStatus"),
                value:
                  focusTask.status === "completed"
                    ? t("workbench.taskStatusCompleted")
                    : t("workbench.taskStatusPending"),
              },
              {
                label: t("workbench.contextPriority"),
                value: `P${focusTask.priority}`,
              },
              {
                label: t("workbench.contextDue"),
                value: focusTask.due_at
                  ? formatLocalizedDateTime(focusTask.due_at)
                  : t("workbench.taskNoDue"),
              },
            ]}
          />
        </WorkbenchPageDetail>
      )}
      {actionFeed && actionFeed.length > 0 && (
        <WorkbenchPageDetail title={t("workbench.contextRecentActivity")}>
          {actionFeed.slice(0, 4).map((item) => (
            <div key={item.id} className="wb-activity-row">
              <span
                className={`wb-activity-dot${item.priority <= 1 ? "" : " is-muted"}`}
                aria-hidden="true"
              />
              <span className="wb-activity-body">
                <span className="wb-activity-title">{item.title}</span>
                <span className="wb-activity-meta">
                  {formatLocalizedRelative(item.occurred_at)}
                </span>
              </span>
            </div>
          ))}
        </WorkbenchPageDetail>
      )}
    </div>
  );
}
