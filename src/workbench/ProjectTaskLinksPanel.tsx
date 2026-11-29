//! 任务关联页（按效果图 50d02ef6 的版式：说明条 + 双指标 + 双列表格 + 关联规则）。
//!
//! 从 ProjectWorkspacePanel 拆出：筛选与搜索状态由本组件自持有，关联数据的读写
//! 仍由父级注入（父级负责 IPC、错误提示与项目切换守卫）。颜色只用语义 Token。

import { useMemo, useRef, useState } from "react";
import { Info, Link2, Loader2, Plus, RefreshCw } from "lucide-react";

import DataCard from "../components/ui/DataCard";
import EmptyState from "../components/ui/EmptyState";
import type { WorkspaceTaskLink } from "../lib/contracts/models";
import type {
  TaskPickerState,
  TaskPickerStatus,
  WorkspaceLoadStatus,
} from "../workspace/useWorkspaceProjectContext";
import { WorkspaceState } from "../components/ui";
import { formatTaskDay, taskPriorityLabel } from "./projectPanelText";
import "./ProjectTaskLinksPanel.css";

type LinkAction = "add" | "remove";

export interface ProjectTaskLinksPanelProps {
  links: WorkspaceTaskLink[];
  /** 可关联任务选择器（父级持有查询窗口，保证切页/切项目时统一取消）。 */
  picker: TaskPickerState;
  /** 项目上下文读取状态：失败且无缓存时显示错误态，不显示 0 计数。 */
  status?: WorkspaceLoadStatus;
  error?: string | null;
  archived: boolean;
  /** 「开发事项 / 写作 / 游戏制作…」等本类型的领域名词。 */
  subjectLabel: string;
  onAddLink: (taskId: string) => Promise<void> | void;
  onRemoveLink: (taskId: string) => Promise<void> | void;
  /** 重新读取项目上下文（已关联任务读取失败时的重试入口）。 */
  onRetry?: () => void;
}

export default function ProjectTaskLinksPanel({
  links,
  picker,
  status,
  error,
  archived,
  subjectLabel,
  onAddLink,
  onRemoveLink,
  onRetry,
}: ProjectTaskLinksPanelProps) {
  const [linkQuery, setLinkQuery] = useState("");
  const [linkStatusFilter, setLinkStatusFilter] = useState<TaskPickerStatus>("all");
  /** 关联 / 解除关联的在途任务：按钮显示进行中，并在页面上给出可播报状态。 */
  const [pendingLink, setPendingLink] = useState<{
    taskId: string;
    action: LinkAction;
    title: string;
  } | null>(null);
  const pickerSearchRef = useRef<HTMLInputElement>(null);
  const pendingRef = useRef(false);

  /** 读取失败且没有缓存数据：不能把「0 项 / 未关联」当成真实结果。 */
  const linkLoadFailed = status === "error" && links.length === 0;

  /** 首次读取 / 刷新且没有缓存时，计数未知，不能显示 0。 */
  const linkCountPending = linkLoadFailed || (status === "loading" && links.length === 0);

  async function runLinkAction(
    taskId: string,
    action: LinkAction,
    title: string,
    run: () => Promise<void> | void,
  ) {
    if (pendingRef.current) return;
    pendingRef.current = true;
    setPendingLink({ taskId, action, title });
    try {
      await run();
    } finally {
      pendingRef.current = false;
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

  return (
    <div className="ws-links-page">
          <div className="ws-links-banner">
            <Info size={15} aria-hidden="true" />
            <span>
              将{subjectLabel}与项目中的任务建立关联，便于统一跟踪进度；关联不会复制原任务，
              仍由原任务所在项目统一管理。
            </span>
          </div>

          <div className="ws-links-stats">
            <DataCard
              label="已关联任务"
              tone={linkLoadFailed ? "warning" : "accent"}
              loading={status === "loading" && links.length === 0}
              value={linkCountPending ? undefined : linkedStatusCounts.all}
              description={
                linkLoadFailed
                  ? "读取失败：数量未知，请先重试"
                  : status === "loading" && links.length === 0
                    ? "正在读取已关联任务…"
                    : `待办 ${linkedStatusCounts.pending} · 已完成 ${linkedStatusCounts.completed}（状态由任务系统维护）`
              }
              testId="links-stat-linked"
            />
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

          {pendingLink && (
            <p className="ws-links-feedback" role="status" aria-live="polite">
              <Loader2 size={12} className="ws-spin" aria-hidden="true" />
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
                <div className="ws-task-table-head" aria-hidden="true">
                  <span>任务名称</span>
                  <span>优先级</span>
                  <span>状态</span>
                  <span>截止 / 更新</span>
                  <span>操作</span>
                </div>
              )}
              {filteredLinkedTasks.map((link: WorkspaceTaskLink) => {
                const removing = pendingLink?.taskId === link.taskId && pendingLink.action === "remove";
                return (
                  <div key={link.taskId} className="ws-task-table-row" role="listitem" aria-busy={removing || undefined}>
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
                        onClick={() =>
                          void runLinkAction(link.taskId, "remove", link.title, () => onRemoveLink(link.taskId))
                        }
                        disabled={archived || removing || (pendingLink !== null && !removing)}
                        data-tip={archived ? "项目已归档，恢复后可解除关联" : "只解除关联，不会删除原任务"}
                      >
                        <Link2 size={12} /> {removing ? "解除中…" : "解除关联"}
                      </button>
                    </span>
                  </div>
                );
              })}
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
                      onClick={() => pickerSearchRef.current?.focus()}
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
                <input
                  ref={pickerSearchRef}
                  className="ws-input ws-task-search"
                  placeholder="搜索可关联任务（标题）"
                  aria-label="搜索可关联任务"
                  value={picker.query}
                  onChange={(e) => picker.setQuery(e.target.value)}
                />
              </div>
            </header>
            <div className="ws-task-table" role="list">
              {picker.tasks.length > 0 && (
                <div className="ws-task-table-head" aria-hidden="true">
                  <span>任务名称</span>
                  <span>优先级</span>
                  <span>状态</span>
                  <span>截止 / 更新</span>
                  <span>操作</span>
                </div>
              )}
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
              {picker.tasks.map((t) => {
                const adding = pendingLink?.taskId === t.id && pendingLink.action === "add";
                return (
                  <div key={t.id} className="ws-task-table-row" role="listitem" aria-busy={adding || undefined}>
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
                      <button
                        type="button"
                        className="ws-btn ws-task-action"
                        onClick={() => void runLinkAction(t.id, "add", t.title, () => onAddLink(t.id))}
                        disabled={archived || adding || (pendingLink !== null && !adding)}
                        data-tip={archived ? "项目已归档，恢复后可关联任务" : "只建立关联，不复制原任务"}
                      >
                        <Plus size={12} /> {adding ? "关联中…" : "关联"}
                      </button>
                    </span>
                  </div>
                );
              })}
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
                <p>解除关联只移除{subjectLabel}与任务的关联，不会删除任务，任务仍保留在任务系统中。</p>
              </div>
              <div className="ws-links-rule">
                <span className="ws-links-rule-index" aria-hidden="true">3</span>
                <p>关联任务与项目内的{subjectLabel}是两种不同的对象，不要把它们合并或互相替代。</p>
              </div>
            </div>
          </section>
        </div>
  );
}