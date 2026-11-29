//! 任务关联页（按效果图 50d02ef6 的版式：说明条 + 双指标 + 双列表格 + 关联规则）。
//!
//! 从 ProjectWorkspacePanel 拆出：筛选与搜索状态由本组件自持有，关联数据的读写
//! 仍由父级注入（父级负责 IPC、错误提示与项目切换守卫）。颜色只用语义 Token。

import { useMemo, useState } from "react";
import { Info, Layers, Link2, Loader2, Plus } from "lucide-react";

import type { WorkspaceTaskLink } from "../lib/contracts/models";
import type {
  TaskPickerState,
  TaskPickerStatus,
  WorkspaceLoadStatus,
} from "../workspace/useWorkspaceProjectContext";
import { WorkspaceState } from "../components/ui";
import { formatTaskDay, taskPriorityLabel } from "./projectPanelText";
import "./ProjectTaskLinksPanel.css";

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

  /** 读取失败且没有缓存数据：不能把「0 项 / 未关联」当成真实结果。 */
  const linkLoadFailed = status === "error" && links.length === 0;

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
            <div className="ws-links-stat">
              <span className="ws-links-stat-icon" aria-hidden="true"><Link2 size={16} /></span>
              <div className="ws-links-stat-copy">
                <span>已关联任务</span>
                <strong>{linkLoadFailed ? "—" : links.length}</strong>
              </div>
              <div className="ws-links-stat-split">
                <span>待办 {linkLoadFailed ? "—" : linkedStatusCounts.pending}</span>
                <span>已完成 {linkLoadFailed ? "—" : linkedStatusCounts.completed}</span>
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
                  {linkLoadFailed
                    ? "已关联任务读取失败"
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
                        {linkLoadFailed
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
                      onClick={() => void onRemoveLink(link.taskId)}
                      disabled={archived}
                      data-tip={archived ? "项目已归档，恢复后可解除关联" : undefined}
                    >
                      <Link2 size={12} /> 解除关联
                    </button>
                  </span>
                </div>
              ))}
              {status === "loading" && links.length === 0 && (
                <div className="ws-empty">
                  <Loader2 size={12} className="ws-spin" /> 正在加载已关联任务…
                </div>
              )}
              {linkLoadFailed && (
                <WorkspaceState
                  kind="error"
                  density="inline"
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
                <div className="ws-empty">
                  还没有关联任务。可在下方「可关联任务」中搜索并建立关联；原任务不会被复制或移动。
                </div>
              )}
              {!linkLoadFailed && links.length > 0 && filteredLinkedTasks.length === 0 && (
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
                      <button type="button" className="ws-btn ws-task-action" onClick={() => void onAddLink(t.id)}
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