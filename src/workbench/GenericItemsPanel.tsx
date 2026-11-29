//! 通用工作空间事项页（小说 / 漫剧 / 游戏 / 通用）：快速添加、按阶段分组的事项清单，
//! 右栏「阶段工作量 / 待推进 / 小说写作节奏」概览。
//!
//! 从 ProjectWorkspacePanel 拆出：输入与筛选状态由本组件持有；写操作经 props 回到父级，
//! 父级继续负责 IPC 代次保护、归档拦截与错误提示。颜色沿用项目语义 Token。

import { useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  ClipboardList,
  Loader2,
  Plus,
  RefreshCw,
  Trash2,
} from "lucide-react";

import EmptyState from "../components/ui/EmptyState";
import Select from "../components/ui/Select";
import { WorkspaceState } from "../components/ui";
import type { WorkspaceItem, WorkspaceKind } from "../lib/contracts/models";
import type { WorkspaceLoadStatus } from "../workspace/useWorkspaceProjectContext";
import type { NovelOverviewStats } from "./creative/novel/types";
import { ITEM_STATUS_LABEL, formatWordCount } from "./projectPanelText";

export interface GenericItemsPanelProps {
  items: WorkspaceItem[];
  status: WorkspaceLoadStatus;
  /** 读取失败原因；status=error 且无缓存数据时显示错误态而不是空态。 */
  error?: string | null;
  archived: boolean;
  kind: WorkspaceKind;
  /** 「写作事项 / 开发事项 / …」等由项目类型派生的名词。 */
  itemsNoun: string;
  /** 阶段输入框的占位提示，按类型给出示例。 */
  stageHint: string;
  /** 集合为空时的说明文案（按类型区分）。 */
  emptyHint: string;
  /** 新增事项：父级负责标题校验、归档拦截与 IPC，返回结果供本组件决定是否清空输入。 */
  onAddItem: (title: string, stage: string) => Promise<"ok" | "failed" | "stale" | undefined>;
  onCycleItemStatus: (item: WorkspaceItem) => Promise<void>;
  onRemoveItem: (item: WorkspaceItem) => Promise<void>;
  onOpenOverview: () => void;
  /** 重新读取项目上下文（列表读取失败时的重试入口）。 */
  onRetry?: () => void;
  novelStats: NovelOverviewStats | null;
  novelStatsLoading: boolean;
  novelStatsError: string | null;
  onRetryNovelStats: () => void;
}

export default function GenericItemsPanel({
  items,
  status,
  error,
  archived,
  kind,
  itemsNoun,
  stageHint,
  emptyHint,
  onAddItem,
  onCycleItemStatus,
  onRemoveItem,
  onOpenOverview,
  onRetry,
  novelStats,
  novelStatsLoading,
  novelStatsError,
  onRetryNovelStats,
}: GenericItemsPanelProps) {
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemStage, setNewItemStage] = useState("");
  const [itemStatusFilter, setItemStatusFilter] = useState("all");
  const [itemStageFilter, setItemStageFilter] = useState("all");
  const [itemQuery, setItemQuery] = useState("");
  const titleInputRef = useRef<HTMLInputElement>(null);

  function clearFilters() {
    setItemStatusFilter("all");
    setItemStageFilter("all");
    setItemQuery("");
  }

  function focusTitleInput() {
    titleInputRef.current?.focus();
  }

  /** 读取失败且没有缓存数据：不能把「0 项」或空态当成真实结果。 */
  const loadFailed = status === "error" && items.length === 0;

  /** 阶段筛选候选只来自当前项目真实存在的阶段，不造预设阶段。 */
  const itemStageOptions = useMemo(() => {
    const stages = new Set<string>();
    for (const item of items) if (item.stage) stages.add(item.stage);
    return Array.from(stages).sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [items]);

  /** 按阶段分组：筛选后仍保留阶段分组，空组不渲染。 */
  const itemGroups = useMemo(() => {
    const query = itemQuery.trim().toLowerCase();
    const filtered = items.filter((item) => {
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
    return Array.from(groups, ([stage, groupItems]) => ({
      stage,
      items: groupItems,
      done: groupItems.filter((item) => item.status === "done").length,
    }));
  }, [items, itemQuery, itemStatusFilter, itemStageFilter]);

  /** 右栏工作量按全量事项统计，不随表格筛选变化。 */
  const itemAllGroups = useMemo(() => {
    const groups = new Map<string, WorkspaceItem[]>();
    for (const item of items) {
      const stage = item.stage || "未分阶段";
      const bucket = groups.get(stage);
      if (bucket) bucket.push(item);
      else groups.set(stage, [item]);
    }
    return Array.from(groups, ([stage, groupItems]) => ({
      stage,
      items: groupItems,
      done: groupItems.filter((item) => item.status === "done").length,
    }));
  }, [items]);

  const itemMetrics = useMemo(() => {
    const total = items.length;
    const done = items.filter((item) => item.status === "done").length;
    return {
      total,
      done,
      active: items.filter((item) => item.status === "doing").length,
      blocked: items.filter((item) => item.status === "blocked").length,
      todo: items.filter((item) => item.status === "todo").length,
      archived: items.filter((item) => item.status === "archived").length,
      percent: total > 0 ? (done / total) * 100 : 0,
    };
  }, [items]);

  /** 全书目标完成率：没有目标或目标为 0 时不画假进度。 */
  const goalPercent = useMemo(() => {
    if (!novelStats || !novelStats.targetWords || novelStats.targetWords <= 0) return null;
    return Math.min(100, (novelStats.words / novelStats.targetWords) * 100);
  }, [novelStats]);

  const submit = async () => {
    const result = await onAddItem(newItemTitle, newItemStage);
    if (result === "ok") {
      setNewItemTitle("");
      setNewItemStage("");
    }
  };

  return (
        <div className="ws-items-page">
          <section className="ws-items-quick" aria-label={`快速添加${itemsNoun}`}>
            <div className="ws-items-quick-head">
              <span className="ws-items-quick-icon" aria-hidden="true">
                <ClipboardList size={16} />
              </span>
              <strong>快速添加{itemsNoun}</strong>
              <span className="ws-meta">按阶段归组，点击状态可依次切换</span>
            </div>
            <div className="ws-items-quick-form">
              <input
                ref={titleInputRef}
                className="ws-input ws-items-title"
                placeholder={`输入${itemsNoun}标题`}
                aria-label={`${itemsNoun}标题`}
                value={newItemTitle}
                onChange={(e) => setNewItemTitle(e.target.value)}
                disabled={archived}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
                }}
              />
              <input
                className="ws-input ws-items-stage"
                placeholder={stageHint}
                aria-label="阶段"
                list="ws-item-stage-options"
                value={newItemStage}
                onChange={(e) => setNewItemStage(e.target.value)}
                disabled={archived}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void submit();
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
                onClick={() => void submit()}
                disabled={archived || !newItemTitle.trim()}
                data-tip={archived ? "项目已归档，恢复后可新增事项" : "添加事项（Enter 也可提交）"}
              >
                <Plus size={12} /> 添加
              </button>
            </div>
          </section>

          <div className="ws-items-layout">
            <section className="ws-card ws-items-board" aria-label={`${itemsNoun}清单`}>
              <header className="ws-items-board-head">
                <div className="ws-items-board-title">
                  <h3>{itemsNoun}</h3>
                  <span className="ws-badge ws-badge-soft">
                    {loadFailed ? "读取失败" : `共 ${items.length} 项`}
                  </span>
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
                {itemGroups.length > 0 && (
                  <div className="ws-items-table-head" aria-hidden="true">
                    <span className="ws-items-col-title">事项</span>
                    <span className="ws-items-col-stage">阶段</span>
                    <span className="ws-items-col-status">状态</span>
                    <span className="ws-items-col-date">更新</span>
                    <span className="ws-items-col-action">操作</span>
                  </div>
                )}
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
                            onClick={() => void onCycleItemStatus(it)}
                            disabled={archived}
                            data-tip={
                              archived
                                ? "项目已归档，恢复后可切换状态"
                                : "点击切换状态：待办 → 进行中 → 受阻 → 完成 → 归档"
                            }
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
                            onClick={() => void onRemoveItem(it)}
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
                {status === "loading" && items.length === 0 && (
                  <WorkspaceState kind="loading" density="inline" title="正在加载事项…" />
                )}
                {loadFailed && (
                  <WorkspaceState
                    kind="error"
                    title={`${itemsNoun}读取失败`}
                    hint={error ?? "未能读取事项数据，请重试。"}
                    action={
                      onRetry ? (
                        <button type="button" className="ws-btn" onClick={onRetry}>
                          <RefreshCw size={11} /> 重试
                        </button>
                      ) : undefined
                    }
                    testId="workspace-items-error"
                  />
                )}
                {!loadFailed && status !== "loading" && items.length === 0 && (
                  <EmptyState
                    size="sm"
                    framed
                    title="从第一条开始"
                    hint={emptyHint}
                    action={
                      archived ? undefined : (
                        <button type="button" className="ws-btn ws-btn-primary" onClick={focusTitleInput}>
                          <Plus size={12} aria-hidden="true" /> 添加第一条
                        </button>
                      )
                    }
                    testId="workspace-items-empty"
                  />
                )}
                {!loadFailed && status !== "loading" && items.length > 0 && itemGroups.length === 0 && (
                  <WorkspaceState
                    kind="no-results"
                    title="没有符合当前筛选的事项"
                    hint="调整关键词、状态或阶段筛选后再试。"
                    action={
                      <button type="button" className="ws-btn" onClick={clearFilters}>
                        清除筛选
                      </button>
                    }
                    testId="workspace-items-no-results"
                  />
                )}
              </div>
            </section>

            <aside className="ws-items-rail" aria-label="事项概览">
              {kind === "novel" && (
                <section className="ws-card ws-items-goal" aria-label="写作节奏与全书目标">
                  <header className="ws-card-head">
                    <h3>写作节奏与全书目标</h3>
                    <button
                      type="button"
                      className="ws-items-goal-link"
                      onClick={() => onOpenOverview()}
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
                        onClick={onRetryNovelStats}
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
                      {goalPercent !== null && (
                        <div
                          className="ws-items-goal-track"
                          role="progressbar"
                          aria-label="全书目标完成率"
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={Math.round(goalPercent)}
                        >
                          <span
                            className="ws-items-goal-fill"
                            style={{ width: `${Math.max(goalPercent, 1)}%` }}
                          />
                        </div>
                      )}
                      <div className="ws-items-goal-meta">
                        {goalPercent !== null && (
                          <span>{Math.round(goalPercent)}% 完成</span>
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
                  <span className="ws-badge ws-badge-soft">
                    {loadFailed ? "读取失败" : `${itemMetrics.total} 项`}
                  </span>
                </header>
                {loadFailed ? (
                  <WorkspaceState
                    kind="error"
                    density="inline"
                    title="阶段统计暂不可用"
                    hint={error ?? "事项读取失败，无法计算阶段工作量。"}
                  />
                ) : (
                  <>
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
                  </>
                )}
              </section>

              <section className="ws-card ws-items-focus">
                <header className="ws-card-head">
                  <h3>待推进事项</h3>
                  <span className="ws-badge ws-badge-soft">
                    {loadFailed
                      ? "—"
                      : `${itemMetrics.active + itemMetrics.blocked + itemMetrics.todo} 项`}
                  </span>
                </header>
                <p className="ws-meta ws-items-focus-hint">按受阻 → 进行中 → 待办排序；只展示前 6 项。</p>
                <div className="ws-items-focus-list">
                  {loadFailed ? (
                    <WorkspaceState
                      kind="error"
                      density="inline"
                      title="待推进事项不可用"
                      hint={error ?? "事项读取失败，无法生成待推进列表。"}
                    />
                  ) : (
                    (() => {
                    const openItems = items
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
                    })()
                  )}
                </div>
              </section>
            </aside>
          </div>
        </div>
  );
}
