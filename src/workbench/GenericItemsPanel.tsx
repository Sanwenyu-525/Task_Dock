//! 通用工作空间事项页（小说 / 漫剧 / 游戏 / 通用）：主栏白卡（页头 + 快速新增 +
//! 分组看板）与右栏概览白卡（小说写作节奏 / 阶段与状态 / 待推进），窄容器右栏进抽屉。
//!
//! 从 ProjectWorkspacePanel 拆出：筛选由本页持有，快速新增草稿归子组件；写操作经 props 回到父级，
//! 父级继续负责 IPC 代次保护、归档拦截与错误提示。颜色沿用项目语义 Token。
//!
//! 多 kind 兼容：小说专属的「写作节奏与全书目标」卡片仅在 kind === "novel" 渲染；
//! 其余结构、文案与状态分支对所有工作空间类型保持向后兼容。
//!
//! 2026-12-24 按 round37 统一原型接入：主/右双白卡，行内去掉阶段列
//! （阶段由分组头表达），右栏改为五状态计数 + 阶段条 + 待推进排序。
//! novel kind 的归档黄条由 NovelProgressArchiveBanner 在页内渲染，删除确认走
//! ConfirmDialog 的 novel 变体；其他 kind 仍保持原有页头提示与默认确认外观。

import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { VisualWorkspaceItemFocus } from "../components/visual-workbench/visualTargetNavigation";
import {
  ClipboardList,
  PanelRight,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";

import EmptyState from "../components/ui/EmptyState";
import Select from "../components/ui/Select";
import { ConfirmDialog, SearchField, WorkspaceState } from "../components/ui";
import type { WorkspaceItem, WorkspaceKind } from "../lib/contracts/models";
import type { WorkspaceLoadStatus } from "../workspace/useWorkspaceProjectContext";
import type { WorkspaceProjectContext } from "../workspace/workspaceProjectContextTypes";
import type { NovelOverviewStats } from "./creative/novel/types";
import { ITEM_STATUS_LABEL, formatWordCount } from "./projectPanelText";
import { useWorkspaceItemDeletion } from "./useWorkspaceItemDeletion";
import { developmentItemDeletionDetail } from "../workspace/workspaceItemDeletion";
import GenericItemsQuickAdd from "./GenericItemsQuickAdd";
import NovelProgressArchiveBanner, { NOVEL_CONFIRM_VARIANT } from "./NovelProgressParity";
import GameProductionItemEditor, { GameProductionItemSummary } from "./creative/game/GameProductionItemEditor";

export interface GenericItemsPanelProps {
  projectId: string;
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
  onSaveItem: WorkspaceProjectContext["saveItem"];
  onCycleItemStatus: (item: WorkspaceItem) => Promise<void>;
  onRemoveItem: WorkspaceProjectContext["removeItem"];
  /** 保留在 props 接口中以兼容调用方；统一原型的卡内「概览 ↗」链接已移除，本组件不消费。 */
  onOpenOverview: () => void;
  focusItem?: VisualWorkspaceItemFocus | null;
  onFocusItemConsumed?: (token: number) => void;
  /** 重新读取项目上下文（列表读取失败时的重试入口）。 */
  onRetry?: () => void;
  novelStats: NovelOverviewStats | null;
  novelStatsLoading: boolean;
  novelStatsError: string | null;
  onRetryNovelStats: () => void;
}

export default function GenericItemsPanel(props: GenericItemsPanelProps) {
  return <GenericItemsPanelContent key={props.projectId} {...props} />;
}

function GenericItemsPanelContent({
  projectId,
  items,
  status,
  error,
  archived,
  kind,
  itemsNoun,
  stageHint,
  emptyHint,
  onAddItem,
  onSaveItem,
  onCycleItemStatus,
  onRemoveItem,
  focusItem,
  onFocusItemConsumed,
  onRetry,
  novelStats,
  novelStatsLoading,
  novelStatsError,
  onRetryNovelStats,
}: GenericItemsPanelProps) {
  const [gameEditor, setGameEditor] = useState<WorkspaceItem | null | undefined>(undefined);
  const [itemStatusFilter, setItemStatusFilter] = useState("all");
  const [itemStageFilter, setItemStageFilter] = useState("all");
  const [itemQuery, setItemQuery] = useState("");
  const [railOpen, setRailOpen] = useState(false);
  const deletion = useWorkspaceItemDeletion(projectId, archived, onRemoveItem);
  const childCount = deletion.target?.impact.descendantsDeleted ?? 0;
  const gameLinkCount = deletion.target?.impact.gameLinksDeleted ?? 0;
  const titleInputRef = useRef<HTMLInputElement>(null);
  const focusedVisualRow = useRef<HTMLDivElement>(null);
  const railToggleRef = useRef<HTMLButtonElement>(null);
  const railId = useId();
  const consumedVisualItem = useRef(0);
  const [visualItemId, setVisualItemId] = useState<string | null>(null);
  const [visualItemNotice, setVisualItemNotice] = useState("");

  useEffect(() => {
    if (!focusItem || focusItem.token === consumedVisualItem.current) return;
    if (status === "idle" || status === "loading") return;
    consumedVisualItem.current = focusItem.token;
    const found = items.some((item) => item.id === focusItem.id);
    setVisualItemId(found ? focusItem.id : null);
    setVisualItemNotice(found ? "" : "关联事项不存在或未能读取。");
    if (found) {
      setItemStatusFilter("all");
      setItemStageFilter("all");
      setItemQuery("");
    }
    onFocusItemConsumed?.(focusItem.token);
  }, [focusItem, items, onFocusItemConsumed, status]);

  useEffect(() => {
    if (!visualItemId) return;
    const row = focusedVisualRow.current;
    row?.focus();
    row?.scrollIntoView?.({ block: "nearest" });
  }, [visualItemId]);

  // 窄容器抽屉：Esc 关闭并把焦点还给页头开关；遮罩点击走同一个关闭路径。
  function closeRail() {
    setRailOpen(false);
    railToggleRef.current?.focus();
  }
  useEffect(() => {
    if (!railOpen) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRail();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [railOpen]);

  function clearFilters() {
    setItemStatusFilter("all");
    setItemStageFilter("all");
    setItemQuery("");
  }

  function focusTitleInput() {
    if (kind === "game") { setGameEditor(null); return; }
    titleInputRef.current?.focus();
  }

  /** 首次读取失败且没有缓存数据：不能把「0 项」或空态当成真实结果。 */
  const loadFailed = status === "error" && items.length === 0;
  /** 已有事项的后台刷新失败：保留上次成功列表，给出 stale-error 提示与重试。 */
  const staleError = status === "error" && items.length > 0;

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
      if (itemStageFilter !== "all" && "stage:" + (item.stage || "") !== itemStageFilter) return false;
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

  /** 筛选后实际命中的事项数（分组内条目求和），用于「筛选 X / N 项」徽标。 */
  const filteredCount = useMemo(
    () => itemGroups.reduce((sum, group) => sum + group.items.length, 0),
    [itemGroups],
  );
  const filterActive = itemStatusFilter !== "all"
    || itemStageFilter !== "all"
    || itemQuery.trim() !== "";
  const countBadge = loadFailed
    ? "读取失败"
    : filterActive
      ? `筛选 ${filteredCount} / ${items.length} 项`
      : `共 ${items.length} 项`;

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

  /** 待推进：受阻 → 进行中 → 待办，同状态按更新时间倒序，最多 6 条。 */
  const focusItems = useMemo(() => {
    const rank = (status: string) =>
      status === "blocked" ? 0 : status === "doing" ? 1 : 2;
    return items
      .filter((item) => item.status === "blocked" || item.status === "doing" || item.status === "todo")
      .sort((a, b) => {
        const delta = rank(a.status) - rank(b.status);
        if (delta !== 0) return delta;
        return b.updatedAt.localeCompare(a.updatedAt);
      })
      .slice(0, 6);
  }, [items]);

  /** 全书目标完成率：没有目标或目标为 0 时不画假进度。 */
  const goalPercent = useMemo(() => {
    if (!novelStats || !novelStats.targetWords || novelStats.targetWords <= 0) return null;
    return Math.min(100, (novelStats.words / novelStats.targetWords) * 100);
  }, [novelStats]);

  const isNovel = kind === "novel";
  const railTitle = isNovel ? "写作概览" : "事项概览";
  const railAriaLabel = isNovel ? "写作节奏与阶段概览" : "事项概览";
  const toggleAriaLabel = isNovel ? "打开写作节奏与阶段概览" : "打开事项概览";

  const statusCounts = [
    { status: "todo", label: "待办", count: itemMetrics.todo },
    { status: "doing", label: "进行中", count: itemMetrics.active },
    { status: "blocked", label: "受阻", count: itemMetrics.blocked },
    { status: "done", label: "完成", count: itemMetrics.done },
    { status: "archived", label: "归档", count: itemMetrics.archived },
  ];

  return (
    <div
      className="ws-items-page"
      data-kind={kind}
      data-rail-open={railOpen ? "true" : "false"}
    >
      <section className="ws-items-main">
        <header className="ws-items-main-head">
          <h1>{itemsNoun}</h1>
          <button
            ref={railToggleRef}
            type="button"
            className="ws-items-rail-toggle"
            aria-label={toggleAriaLabel}
            aria-expanded={railOpen}
            aria-controls={railId}
            data-tip={isNovel ? "写作节奏与阶段概览" : undefined}
            onClick={() => setRailOpen((open) => !open)}
          >
            <PanelRight size={15} aria-hidden="true" />
            <span>概览</span>
          </button>
        </header>

        <div className="ws-items-main-body">
          {isNovel && archived && <NovelProgressArchiveBanner module="items" />}
          {deletion.error && <p className="ws-meta" role="alert">{deletion.error}</p>}

          {kind === "game" ? (
            <section className="ws-items-quick" aria-label="制作事项管理">
              <div className="ws-items-quick-head">
                <ClipboardList size={14} className="ws-items-quick-ic" aria-hidden="true" />
                <strong className="ws-items-quick-title">制作事项</strong>
              </div>
              <div className="ws-items-quick-form">
                <button
                  type="button"
                  className="ws-btn ws-btn-primary ws-items-add"
                  disabled={archived}
                  onClick={() => setGameEditor(null)}
                >
                  <Plus size={12} aria-hidden="true" /> 新建制作事项
                </button>
              </div>
            </section>
          ) : (
            <GenericItemsQuickAdd
              kind={kind}
              archived={archived}
              itemsNoun={itemsNoun}
              stageHint={stageHint}
              stages={itemStageOptions}
              titleInputRef={titleInputRef}
              onAddItem={onAddItem}
            />
          )}

          {kind === "game" && gameEditor !== undefined && (
            <GameProductionItemEditor
              key={gameEditor?.id ?? "new"}
              projectId={projectId}
              item={gameEditor}
              currentItem={gameEditor ? items.find((item) => item.id === gameEditor.id) : undefined}
              archived={archived}
              stages={itemStageOptions}
              onSave={onSaveItem}
              onClose={() => setGameEditor(undefined)}
            />
          )}

          <section className="ws-items-board" aria-label={`${itemsNoun}清单`}>
            <header className="ws-items-board-head">
              <div className="ws-items-board-title">
                <h2>事项清单</h2>
                <span className="ws-items-badge">{countBadge}</span>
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
                    ...itemStageOptions.map((stage) => ({ value: "stage:" + stage, label: stage })),
                  ]}
                  onChange={setItemStageFilter}
                  ariaLabel="事项阶段筛选"
                />
                <SearchField
                  value={itemQuery}
                  onChange={setItemQuery}
                  ariaLabel="搜索事项"
                  placeholder="搜索事项标题"
                  className="ws-items-search"
                />
              </div>
            </header>

            {staleError && (
              <WorkspaceState
                kind="stale-error"
                density="inline"
                title="更新失败，正在显示上次数据"
                hint={error ?? "重新读取后会替换为最新结果。"}
                action={
                  onRetry ? (
                    <button type="button" className="ws-btn" onClick={onRetry}>
                      <RefreshCw size={11} /> 重试
                    </button>
                  ) : undefined
                }
                testId="workspace-items-stale"
              />
            )}

            {visualItemNotice && <p role="alert" className="ws-meta">{visualItemNotice}</p>}

            <div className="ws-items-table" role="list" aria-label={itemsNoun}>
              {itemGroups.length > 0 && (
                <div className="ws-items-table-head" aria-hidden="true">
                  <span className="ws-items-col-title">事项</span>
                  <span className="ws-items-col-status">状态</span>
                  <span className="ws-items-col-date">更新</span>
                  <span className="ws-items-col-act">操作</span>
                </div>
              )}

              {itemGroups.map((group) => {
                const groupPercent = group.items.length
                  ? Math.round((group.done / group.items.length) * 100)
                  : 0;
                return (
                  <section
                    className="ws-items-group"
                    key={group.stage}
                    aria-label={`${group.stage}阶段`}
                  >
                    <div className="ws-items-group-head">
                      <strong className="ws-items-group-name">{group.stage}</strong>
                      <span className="ws-items-group-meta">
                        完成 {group.done}/{group.items.length}
                      </span>
                      <span
                        className="ws-items-group-prog"
                        role="progressbar"
                        aria-label={`${group.stage}完成度`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={groupPercent}
                      >
                        <i style={{ width: `${groupPercent}%` }} />
                      </span>
                    </div>
                    {group.items.map((it) => (
                      <div
                        key={it.id}
                        className="ws-items-table-row"
                        role="listitem"
                        data-game-focus={kind === "game" && visualItemId === it.id || undefined}
                        ref={visualItemId === it.id ? focusedVisualRow : undefined}
                        tabIndex={visualItemId === it.id ? -1 : undefined}
                      >
                        <span className="ws-items-row-title" data-tip={it.title}>
                          {kind === "game" ? (
                            <button
                              type="button"
                              className="game-production-item-title"
                              aria-label={`编辑制作事项「${it.title}」`}
                              disabled={archived}
                              onClick={() => setGameEditor(it)}
                            >
                              <span>{it.title}</span>
                              <GameProductionItemSummary item={it} />
                            </button>
                          ) : it.title}
                        </span>
                        <span className="ws-items-col-status">
                          <button
                            type="button"
                            className="ws-items-status-btn"
                            data-status={it.status}
                            onClick={() => void onCycleItemStatus(it)}
                            disabled={archived}
                            data-tip={
                              archived
                                ? "项目已归档，恢复后可切换状态"
                                : "点击切换状态：待办 → 进行中 → 受阻 → 完成 → 归档"
                            }
                            aria-label={`切换「${it.title}」状态，当前：${ITEM_STATUS_LABEL[it.status] ?? it.status}`}
                          >
                            {ITEM_STATUS_LABEL[it.status] ?? it.status}
                          </button>
                        </span>
                        <span className="ws-items-row-date">
                          {new Date(it.updatedAt).toLocaleDateString("zh-CN")}
                        </span>
                        <span className="ws-items-col-act">
                          <button
                            type="button"
                            className="ws-items-del"
                            onClick={() => void deletion.preview(it)}
                            disabled={archived || deletion.busyId !== null || deletion.target !== null}
                            aria-busy={deletion.busyId === it.id}
                            aria-label={`删除事项「${it.title}」`}
                            data-tip={archived ? "项目已归档，恢复后可删除事项" : "删除事项"}
                          >
                            <Trash2 size={13} />
                          </button>
                        </span>
                      </div>
                    ))}
                  </section>
                );
              })}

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
                  icon={<ClipboardList size={16} />}
                  title={`还没有${itemsNoun}`}
                  hint={isNovel ? undefined : emptyHint}
                  action={
                    <button
                      type="button"
                      className={
                        isNovel
                          ? "ws-btn ws-items-empty-add"
                          : "ws-btn ws-btn-primary ws-items-add"
                      }
                      disabled={archived}
                      data-tip={archived ? "项目已归档，恢复后可新增事项" : undefined}
                      onClick={focusTitleInput}
                    >
                      <Plus size={12} aria-hidden="true" /> 添加第一条
                    </button>
                  }
                  testId="workspace-items-empty"
                />
              )}
              {!loadFailed && status !== "loading" && items.length > 0 && itemGroups.length === 0 && (
                isNovel ? (
                  <EmptyState
                    size="sm"
                    icon={<Search size={16} />}
                    title="没有符合当前筛选的事项"
                    action={
                      <button
                        type="button"
                        className="ws-btn ws-items-empty-add"
                        onClick={clearFilters}
                      >
                        清除筛选
                      </button>
                    }
                    testId="workspace-items-no-results"
                  />
                ) : (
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
                )
              )}
            </div>
          </section>
        </div>
      </section>

      <aside
        className="ws-items-rail"
        id={railId}
        aria-label={railAriaLabel}
        tabIndex={-1}
      >
        <div className="ws-items-rail-head">
          <h2>{railTitle}</h2>
        </div>
        <div className="ws-items-rail-body">
          {isNovel && (
            <section className="ws-items-side-card ws-items-goal" aria-label="写作节奏与全书目标">
              <div className="ws-items-side-head">
                <h3>写作节奏与全书目标</h3>
              </div>
              {novelStatsLoading && !novelStats ? (
                <WorkspaceState kind="loading" density="inline" title="正在读取全书统计…" />
              ) : novelStatsError ? (
                <WorkspaceState
                  kind="error"
                  density="inline"
                  title="全书统计读取失败"
                  hint={novelStatsError}
                  action={
                    <button
                      type="button"
                      className="ws-btn ws-btn-quiet"
                      onClick={onRetryNovelStats}
                    >
                      <RefreshCw size={11} /> 重试
                    </button>
                  }
                />
              ) : novelStats ? (
                <>
                  <div className="ws-items-goal-figure">
                    <span className="ws-items-goal-num">
                      <strong>{formatWordCount(novelStats.words)}</strong>
                      <span>字</span>
                    </span>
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
                        data-tip={`${novelStats.lastChapter.volumeTitle ? `${novelStats.lastChapter.volumeTitle} / ` : ""}${novelStats.lastChapter.title}`}
                      >
                        最近：{novelStats.lastChapter.title}
                      </span>
                    )}
                  </div>
                </>
              ) : (
                <WorkspaceState kind="loading" density="inline" title="正在读取全书统计…" />
              )}
            </section>
          )}

          <section className="ws-items-side-card ws-items-workload" aria-label="阶段与状态概览">
            <div className="ws-items-side-head">
              <h3>阶段与状态概览</h3>
            </div>
            {loadFailed ? (
              <WorkspaceState
                kind="error"
                density="inline"
                title="阶段统计暂不可用"
                hint={error ?? "事项读取失败，无法计算阶段工作量。"}
              />
            ) : (
              <>
                <div className="ws-items-work-row">
                  <div
                    className="ws-items-donut"
                    style={
                      itemMetrics.percent > 0
                        ? {
                            background: `conic-gradient(var(--accent) 0 ${itemMetrics.percent}%, var(--surface-sunken) ${itemMetrics.percent}% 100%)`,
                          }
                        : undefined
                    }
                    aria-label={`事项完成率 ${Math.round(itemMetrics.percent)}%`}
                  >
                    <span>{Math.round(itemMetrics.percent)}%</span>
                  </div>
                  <div className="ws-items-work-stats">
                    {statusCounts.map((entry) => (
                      <div key={entry.status}>
                        <strong>{entry.count}</strong>
                        <span>{entry.label}</span>
                      </div>
                    ))}
                  </div>
                </div>
                <div className="ws-items-stage-bars">
                  {itemAllGroups.map((group) => {
                    const share = itemMetrics.total > 0
                      ? (group.items.length / itemMetrics.total) * 100
                      : 0;
                    return (
                      <div className="ws-items-stage-bar" key={group.stage}>
                        <span className="ws-items-stage-bar-name" data-tip={group.stage}>
                          {group.stage}
                        </span>
                        <span className="ws-items-stage-bar-count">{group.items.length} 项</span>
                        <span className="ws-items-stage-bar-track" aria-hidden="true">
                          <i
                            style={{ width: `${Math.max(share, group.items.length > 0 ? 4 : 0)}%` }}
                          />
                        </span>
                        <span className="ws-items-stage-bar-pct">{Math.round(share)}%</span>
                      </div>
                    );
                  })}
                  {itemAllGroups.length === 0 && (
                    <span className="ws-items-na">还没有阶段数据</span>
                  )}
                </div>
              </>
            )}
          </section>

          <section className="ws-items-side-card ws-items-focus" aria-label="待推进事项">
            <div className="ws-items-side-head">
              <h3>待推进事项</h3>
              {!loadFailed && focusItems.length > 0 && (
                <span className="ws-items-side-badge">{focusItems.length} 项</span>
              )}
            </div>
            {loadFailed ? (
              <WorkspaceState
                kind="error"
                density="inline"
                title="待推进事项不可用"
                hint={error ?? "事项读取失败，无法生成待推进列表。"}
              />
            ) : focusItems.length === 0 ? (
              <span className="ws-items-na">没有待推进事项</span>
            ) : (
              <div className="ws-items-focus-list">
                {focusItems.map((item) => (
                  <div className="ws-items-focus-row" key={item.id}>
                    <span
                      className="ws-items-focus-dot"
                      data-status={item.status}
                      aria-hidden="true"
                    />
                    <span className="ws-items-focus-title" data-tip={item.title}>
                      {item.title}
                    </span>
                    <span className="ws-items-focus-status" data-status={item.status}>
                      {ITEM_STATUS_LABEL[item.status] ?? item.status}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </aside>

      <button
        type="button"
        className="ws-items-rail-scrim"
        aria-label="关闭概览"
        tabIndex={-1}
        onClick={closeRail}
      />

      <ConfirmDialog
        open={deletion.target !== null}
        title="删除事项？"
        danger
        variant={isNovel ? NOVEL_CONFIRM_VARIANT : "default"}
        confirmLabel={childCount > 0 ? "删除事项和子项" : "删除事项"}
        detail={deletion.target && (
          `将删除「${deletion.target.target.title}」${childCount ? `及其 ${childCount} 个子事项` : ""}。` +
          (gameLinkCount ? `将解除 ${gameLinkCount} 条游戏对象关联，游戏对象会保留。` : "关联章节、人物等资料会保留。") +
          developmentItemDeletionDetail(deletion.target.impact)
        )}
        busy={deletion.busyId !== null}
        onCancel={deletion.cancel}
        onConfirm={() => void deletion.confirm()}
      />
    </div>
  );
}
