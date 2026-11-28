//! 开发事项（2026-11-28 按效果图重构）：五泳道看板 + 右侧事项详情栏。
//!
//! 数据口径：
//! - 泳道 = `workspace_items.status`（待办 / 进行中 / 受阻 / 已完成 / 归档），
//!   不引入效果图里的「待验证」状态（模型没有该状态，不伪造泳道）。
//! - 标签 = `stage` 按 ` / `、`、`、`+` 拆分（例如「前端 / 工作空间」两个标签）。
//! - 子任务进度 = 同项目内 `parentId` 指向本事项的子事项（真实父子关系）。
//! - 负责人 / 截止时间 / 预计工作量 / 附件：效果图有、模型没有，只有
//!   `metadataJson` 里确实写过对应键时才显示，不补默认值、不造假数据。
//! - 写操作只复用既有 `addItem` / `cycleItemStatus` / `removeItem`：
//!   没有「指定状态新建」「批量操作」「拖拽排序」「甘特排期」接口，对应入口保持禁用并给出原因。

import { useCallback, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertCircle,
  Archive,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  Circle,
  Clock,
  Filter,
  Gauge,
  Hash,
  Info,
  LayoutGrid,
  List,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Sparkles,
  Trash2,
  User,
} from "lucide-react";
import type { WorkspaceItem } from "../../../lib/bridge";
import {
  D1Card,
  D1Chip,
  D1DetailPane,
  D1Empty,
  D1Note,
  D1Stat,
  ITEM_BOARD_LANES,
  ITEM_STATUS_META,
  formatDateTime,
  formatMonthDay,
  itemCode,
  itemMetadata,
  itemTags,
  statusLabel,
  statusTone,
} from "./ui";
import type { DevPageProps } from "./pageProps";
import Select from "../../../components/ui/Select";
import "./d1.css";

const LANE_TONE: Record<string, "brand" | "info" | "danger" | "success" | "neutral"> = {
  todo: "brand",
  doing: "info",
  blocked: "danger",
  done: "success",
  archived: "neutral",
};

const LANE_ICON = {
  todo: Sparkles,
  doing: Clock,
  blocked: AlertCircle,
  done: CheckCircle2,
  archived: Archive,
} as const;

type ViewMode = "board" | "list" | "stats";

export default function ItemsPanel({
  project,
  archived,
  items,
  loadStatus,
  loadError,
  reload,
  onNotice,
  addItem,
  cycleItemStatus,
  removeItem,
}: DevPageProps) {
  const [view, setView] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState<"recent" | "oldest">("recent");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 详情栏默认展示第一条事项（与效果图一致）；手动关闭后不再自动占位。 */
  const [drawerClosed, setDrawerClosed] = useState(false);
  const [composer, setComposer] = useState<{ open: boolean; title: string; stage: string; lane: string }>(
    { open: false, title: "", stage: "", lane: "todo" },
  );
  const [busy, setBusy] = useState(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const stageOptions = useMemo(() => {
    const set = new Set<string>();
    for (const item of items) {
      for (const tag of itemTags(item)) set.add(tag);
      if (item.stage.trim()) set.add(item.stage.trim());
    }
    return [...set].sort((a, b) => a.localeCompare(b, "zh-CN"));
  }, [items]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, WorkspaceItem[]>();
    for (const item of items) {
      if (!item.parentId) continue;
      const list = map.get(item.parentId);
      if (list) list.push(item);
      else map.set(item.parentId, [item]);
    }
    return map;
  }, [items]);

  const visible = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = items.filter((item) => {
      if (keyword) {
        const haystack = `${item.title} ${item.stage} ${itemMetadata(item).note ?? ""}`.toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      if (stageFilter !== "all" && !itemTags(item).includes(stageFilter)) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      return true;
    });
    return filtered.sort((a, b) =>
      sort === "recent" ? b.updatedAt.localeCompare(a.updatedAt) : a.updatedAt.localeCompare(b.updatedAt),
    );
  }, [items, query, stageFilter, statusFilter, sort]);

  const lanes = useMemo(() => {
    return ITEM_BOARD_LANES.map((status) => {
      const laneItems = visible.filter((item) => item.status === status);
      return {
        status,
        label: ITEM_STATUS_META[status].label,
        tone: LANE_TONE[status] ?? "neutral",
        items: laneItems,
        total: items.filter((item) => item.status === status).length,
      };
    });
  }, [items, visible]);

  const counts = useMemo(() => {
    const base = { all: items.length, todo: 0, doing: 0, blocked: 0, done: 0, archived: 0 };
    for (const item of items) {
      if (item.status in base) base[item.status as keyof typeof base] += 1;
    }
    return base;
  }, [items]);

  const activeId = selectedId ?? (drawerClosed ? null : items[0]?.id ?? null);
  const selected = useMemo(
    () => items.find((item) => item.id === activeId) ?? null,
    [items, activeId],
  );

  const selectedChildren = selected ? childrenByParent.get(selected.id) ?? [] : [];

  const openComposer = useCallback((lane: string) => {
    setComposer({ open: true, title: "", stage: "", lane });
    window.setTimeout(() => titleRef.current?.focus(), 0);
  }, []);

  const submitComposer = useCallback(async () => {
    const title = composer.title.trim();
    if (!title || busy) return;
    setBusy(true);
    try {
      const result = await addItem({ title, stage: composer.stage.trim() });
      if (result === "ok") {
        setComposer({ open: false, title: "", stage: "", lane: "todo" });
        onNotice("ok", "已新增开发事项（新事项默认进入「待办」泳道）");
      } else if (result === "failed") {
        onNotice("error", "新增事项失败，请重试");
      }
    } finally {
      setBusy(false);
    }
  }, [addItem, busy, composer, onNotice]);

  const toggleStatus = useCallback(
    async (item: WorkspaceItem) => {
      if (archived) return;
      const result = await cycleItemStatus(item);
      if (result === "failed") onNotice("error", `切换「${item.title}」状态失败`);
    },
    [archived, cycleItemStatus, onNotice],
  );

  const remove = useCallback(
    async (item: WorkspaceItem) => {
      if (archived) return;
      const result = await removeItem(item);
      if (result === "ok") {
        if (selectedId === item.id) setSelectedId(null);
        onNotice("ok", `已删除事项「${item.title}」`);
      } else if (result === "failed") {
        onNotice("error", `删除「${item.title}」失败`);
      }
    },
    [archived, onNotice, removeItem, selectedId],
  );

  const stagePercent = useMemo(() => {
    const total = items.length;
    return stageOptions.map((stage) => {
      const count = items.filter((item) => itemTags(item).includes(stage)).length;
      return { stage, count, percent: total > 0 ? Math.round((count / total) * 100) : 0 };
    });
  }, [items, stageOptions]);

  return (
    <div className="d1-page" aria-label="开发事项">
      <div className="d1-cols" data-cols="5" aria-label="事项统计">
        <D1Stat icon={LayoutGrid} tone="brand" label="全部事项" value={loadStatus === "ready" ? counts.all : "—"} />
        <D1Stat icon={Clock} tone="info" label="进行中" value={loadStatus === "ready" ? counts.doing : "—"} />
        <D1Stat icon={CheckCircle2} tone="success" label="已完成" value={loadStatus === "ready" ? counts.done : "—"} />
        <D1Stat icon={AlertCircle} tone="danger" label="受阻" value={loadStatus === "ready" ? counts.blocked : "—"} />
        <D1Stat icon={Archive} tone="neutral" label="归档" value={loadStatus === "ready" ? counts.archived : "—"} />
      </div>

      {loadError ? (
        <D1Note
          tone="danger"
          icon={AlertCircle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void reload()}>
              重试
            </button>
          }
        >
          事项读取失败：{loadError}；统计显示「—」，不把未知当成 0。
        </D1Note>
      ) : null}

      {archived ? (
        <D1Note tone="warning" icon={Info}>
          项目已归档：事项只读，状态切换、删除与新建入口保持禁用。
        </D1Note>
      ) : null}

      <div className="d1-toolbar">
        <div className="d1-viewswitch" role="group" aria-label="事项视图">
          <button type="button" data-active={view === "board" ? "true" : "false"} onClick={() => setView("board")}>
            <LayoutGrid size={13} /> 看板
          </button>
          <button type="button" data-active={view === "list" ? "true" : "false"} onClick={() => setView("list")}>
            <List size={13} /> 列表
          </button>
          <button type="button" data-active={view === "stats" ? "true" : "false"} onClick={() => setView("stats")}>
            <Gauge size={13} /> 统计
          </button>
          <button
            type="button"
            disabled
            data-tip="事项模型没有排期字段（无开始/结束日期），甘特视图不提供假入口"
            aria-label="甘特视图（不可用）"
          >
            <CalendarDays size={13} /> 甘特
          </button>
        </div>
        <span className="d1-toolbar-spacer" />
        <button
          type="button"
          className="d1-btn"
          data-variant="primary"
          onClick={() => openComposer("todo")}
          disabled={archived}
          data-tip={archived ? "项目已归档，恢复后可新建事项" : undefined}
        >
          <Plus size={13} /> 新建事项
        </button>
        <button
          type="button"
          className="d1-btn"
          disabled
          data-tip="批量操作需要批量写接口，本轮未接入；可用单条状态切换"
          aria-label="批量操作（不可用）"
        >
          批量操作 <ChevronRight size={12} />
        </button>
        <button type="button" className="d1-icon-btn" aria-label="更多事项操作" disabled data-tip="更多操作尚未接入">
          <MoreHorizontal size={15} />
        </button>
      </div>

      <div className="d1-filterbar">
        <div className="d1-search">
          <Search size={14} aria-hidden="true" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索事项（标题 / 阶段 / 描述）"
            aria-label="搜索事项"
          />
        </div>
        <Select
          value={stageFilter}
          onChange={setStageFilter}
          options={[
            { value: "all", label: "阶段：全部" },
            ...stageOptions.map((stage) => ({ value: stage, label: `阶段：${stage}` })),
          ]}
          ariaLabel="事项阶段筛选"
        />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          options={[
            { value: "all", label: "状态：全部" },
            ...ITEM_BOARD_LANES.map((status) => ({
              value: status,
              label: `状态：${ITEM_STATUS_META[status].label}`,
            })),
          ]}
          ariaLabel="事项状态筛选"
        />
        <Select
          value={sort}
          onChange={(value) => setSort(value as "recent" | "oldest")}
          options={[
            { value: "recent", label: "更新时间：最近优先" },
            { value: "oldest", label: "更新时间：最早优先" },
          ]}
          ariaLabel="事项排序"
        />
        <button
          type="button"
          className="d1-icon-btn"
          aria-label="清空筛选"
          data-tip="清空搜索与筛选"
          onClick={() => {
            setQuery("");
            setStageFilter("all");
            setStatusFilter("all");
          }}
        >
          <Filter size={15} />
        </button>
      </div>

      {view === "board" ? (
        <div className="d1-items-split" style={{ display: "flex", gap: "var(--d1-gap)", minWidth: 0 }}>
          <div style={{ flex: "1 1 auto", minWidth: 0, overflowX: "auto" }}>
            <div className="d1-board" style={{ "--d1-lanes": 5 } as CSSProperties}>
              {lanes.map((lane) => {
                const LaneIcon = LANE_ICON[lane.status as keyof typeof LANE_ICON] ?? Circle;
                return (
                  <section className="d1-board-col" data-tone={lane.tone} key={lane.status} aria-label={`${lane.label}泳道`}>
                    <header className="d1-board-col-head">
                      <LaneIcon size={13} style={{ color: "var(--d1-tone)" }} aria-hidden="true" />
                      <span className="d1-board-col-title">{lane.label}</span>
                      <span className="d1-board-count">({lane.total})</span>
                      <button
                        type="button"
                        className="d1-icon-btn"
                        aria-label={`${lane.label}泳道操作`}
                        disabled
                        data-tip="泳道级排序 / 折叠尚未接入"
                      >
                        <MoreHorizontal size={14} />
                      </button>
                    </header>

                    <div className="d1-board-cards">
                      {lane.items.map((item) => {
                        const meta = itemMetadata(item);
                        const tags = itemTags(item);
                        const children = childrenByParent.get(item.id) ?? [];
                        const doneChildren = children.filter((c) => c.status === "done").length;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            className="d1-task-card"
                            data-selected={selected?.id === item.id ? "true" : undefined}
                            onClick={() => {
                              setSelectedId(item.id);
                              setDrawerClosed(false);
                            }}
                            aria-label={`事项 ${item.title}`}
                          >
                            <span className="d1-task-card-title">
                              <span className="d1-idchip">{itemCode(item)}</span>
                              <span title={item.title}>{item.title}</span>
                            </span>
                            {tags.length > 0 ? (
                              <span className="d1-tags">
                                {tags.map((tag) => (
                                  <span key={tag} className="d1-tag" data-tone={lane.tone}>{tag}</span>
                                ))}
                              </span>
                            ) : null}
                            <span className="d1-task-card-foot">
                              <span className="d1-task-card-meta">
                                <CheckCircle2 size={13} aria-hidden="true" />
                                {children.length > 0 ? `${doneChildren}/${children.length}` : "无子任务"}
                              </span>
                              <span
                                className="d1-task-card-date"
                                data-overdue={
                                  meta.dueAt && new Date(meta.dueAt).getTime() < Date.now() ? "true" : "false"
                                }
                                data-tip={meta.dueAt ? `截止 ${formatDateTime(meta.dueAt)}` : "未登记截止时间"}
                              >
                                {meta.dueAt ? formatMonthDay(meta.dueAt) : formatMonthDay(item.updatedAt)}
                              </span>
                            </span>
                          </button>
                        );
                      })}
                      {lane.items.length === 0 ? (
                        <div className="d1-card-sub" style={{ padding: "6px 2px" }}>本轮筛选下没有事项。</div>
                      ) : null}
                    </div>

                    {composer.open && composer.lane === lane.status ? (
                      <div className="d1-task-card" style={{ cursor: "default" }}>
                        <input
                          ref={titleRef}
                          className="d1-search"
                          style={{ padding: "0 var(--space-2)", height: 30, width: "100%" }}
                          value={composer.title}
                          onChange={(e) => setComposer((prev) => ({ ...prev, title: e.target.value }))}
                          placeholder="事项标题"
                          aria-label="新事项标题"
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void submitComposer();
                            if (e.key === "Escape") setComposer({ open: false, title: "", stage: "", lane: "todo" });
                          }}
                        />
                        <input
                          className="d1-search"
                          style={{ padding: "0 var(--space-2)", height: 30, width: "100%" }}
                          value={composer.stage}
                          onChange={(e) => setComposer((prev) => ({ ...prev, stage: e.target.value }))}
                          placeholder="阶段标签（可留空，多个用 / 分隔）"
                          aria-label="新事项阶段"
                        />
                        <div style={{ display: "flex", gap: "var(--space-1-5)" }}>
                          <button
                            type="button"
                            className="d1-btn"
                            data-size="sm"
                            data-variant="primary"
                            onClick={() => void submitComposer()}
                            disabled={busy || !composer.title.trim()}
                          >
                            {busy ? <Loader2 size={12} /> : <Plus size={12} />} 添加
                          </button>
                          <button
                            type="button"
                            className="d1-btn"
                            data-size="sm"
                            onClick={() => setComposer({ open: false, title: "", stage: "", lane: "todo" })}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="d1-board-add"
                        onClick={() => openComposer(lane.status)}
                        disabled={archived || lane.status !== "todo"}
                        data-tip={
                          archived
                            ? "项目已归档，恢复后可新建事项"
                            : lane.status !== "todo"
                              ? "新建事项固定进入「待办」泳道；再用状态切换调整"
                              : undefined
                        }
                      >
                        <Plus size={13} /> 添加事项
                      </button>
                    )}
                  </section>
                );
              })}
            </div>
          </div>

          {selected ? (
            <D1DetailPane
              label="事项详情"
              code={itemCode(selected)}
              meta={formatDateTime(selected.updatedAt)}
              onClose={() => {
                setSelectedId(null);
                setDrawerClosed(true);
              }}
            >
              <h2 className="d1-drawer-title">{selected.title}</h2>

              <button
                type="button"
                className="d1-btn"
                data-variant="soft"
                data-size="sm"
                style={{ alignSelf: "flex-start" }}
                onClick={() => void toggleStatus(selected)}
                disabled={archived}
                data-tip={archived ? "项目已归档，恢复后可切换状态" : "点击按 待办 → 进行中 → 受阻 → 已完成 → 归档 切换"}
              >
                <span className="d1-dot" data-tone={statusTone(selected.status)} aria-hidden="true" />
                {statusLabel(selected.status)} <ChevronRight size={12} />
              </button>

              <div className="d1-fields">
                <div className="d1-field">
                  <span className="d1-field-label"><Hash size={14} /> 阶段</span>
                  <span className="d1-field-value" data-muted={!selected.stage}>
                    {selected.stage || "未分阶段"}
                  </span>
                </div>
                {itemMetadata(selected).owner ? (
                  <div className="d1-field">
                    <span className="d1-field-label"><User size={14} /> 负责人</span>
                    <span className="d1-field-value">{itemMetadata(selected).owner}</span>
                  </div>
                ) : null}
                {itemMetadata(selected).dueAt ? (
                  <div className="d1-field">
                    <span className="d1-field-label"><CalendarDays size={14} /> 截止时间</span>
                    <span className="d1-field-value">{formatDateTime(itemMetadata(selected).dueAt)}</span>
                  </div>
                ) : null}
                {itemMetadata(selected).estimate ? (
                  <div className="d1-field">
                    <span className="d1-field-label"><Clock size={14} /> 预计工作量</span>
                    <span className="d1-field-value">{itemMetadata(selected).estimate}</span>
                  </div>
                ) : null}
                {itemTags(selected).length > 0 ? (
                  <div className="d1-field">
                    <span className="d1-field-label"><Sparkles size={14} /> 标签</span>
                    <span className="d1-field-value" style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {itemTags(selected).map((tag) => (
                        <D1Chip key={tag} tone="info" size="sm">{tag}</D1Chip>
                      ))}
                    </span>
                  </div>
                ) : null}
                <div className="d1-field">
                  <span className="d1-field-label"><CheckCircle2 size={14} /> 子任务</span>
                  <span className="d1-field-value">
                    {selectedChildren.length > 0
                      ? `${selectedChildren.filter((c) => c.status === "done").length}/${selectedChildren.length}`
                      : "无子任务"}
                  </span>
                </div>
                <div className="d1-field">
                  <span className="d1-field-label"><Clock size={14} /> 创建时间</span>
                  <span className="d1-field-value">{formatDateTime(selected.createdAt)}</span>
                </div>
              </div>

              <hr className="d1-divider" />

              <section className="d1-drawer-section" aria-label="事项描述">
                <span className="d1-section-title">事项描述</span>
                {itemMetadata(selected).note ? (
                  <p style={{ margin: 0, fontSize: "var(--font-size-secondary)", lineHeight: 1.75, color: "var(--color-text-secondary)", whiteSpace: "pre-wrap" }}>
                    {itemMetadata(selected).note}
                  </p>
                ) : (
                  <span style={{ fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
                    未填写描述（事项模型没有独立描述字段；若 metadataJson 写了 note 会在这里显示）。
                  </span>
                )}
              </section>

              <hr className="d1-divider" />

              <section className="d1-drawer-section" aria-label="子任务">
                <span className="d1-section-title">
                  子任务 <span className="d1-count">({selectedChildren.length})</span>
                  <button
                    type="button"
                    className="d1-icon-btn"
                    aria-label="新增子任务"
                    disabled
                    data-tip="新建子事项需要父事项字段，本轮未开放写入口"
                  >
                    <Plus size={14} />
                  </button>
                </span>
                {selectedChildren.length === 0 ? (
                  <span style={{ fontSize: "var(--font-size-12-5)", color: "var(--color-text-muted)" }}>
                    没有子事项。父子关系来自 `parent_id`，本轮不提供新建入口。
                  </span>
                ) : (
                  selectedChildren.map((child) => (
                    <div className="d1-subtask-row" key={child.id} data-done={child.status === "done" ? "true" : "false"}>
                      <button
                        type="button"
                        className="d1-check"
                        data-done={child.status === "done" ? "true" : "false"}
                        aria-label={`切换子事项「${child.title}」状态`}
                        disabled={archived}
                        onClick={() => void toggleStatus(child)}
                      >
                        {child.status === "done" ? <Check size={10} /> : null}
                      </button>
                      <span className="d1-subtask-text" title={child.title}>{child.title}</span>
                      <D1Chip tone={statusTone(child.status)} size="sm">{statusLabel(child.status)}</D1Chip>
                    </div>
                  ))
                )}
              </section>

              <div className="d1-drawer-tabs" role="tablist" aria-label="事项详情分区">
                {["动态", "关联", "附件", "备注"].map((tab) => (
                  <button key={tab} type="button" role="tab" data-active={tab === "动态" ? "true" : "false"} aria-selected={tab === "动态"} disabled>
                    {tab}
                  </button>
                ))}
              </div>
              <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)" }}>
                动态只记录创建 / 更新时间；关联、附件、备注在事项模型中没有对应表，本轮不渲染假内容。
              </span>

              <hr className="d1-divider" />
              <div className="d1-fields">
                <div className="d1-field">
                  <span className="d1-field-label"><Clock size={14} /> 更新</span>
                  <span className="d1-field-value">{formatDateTime(selected.updatedAt)}</span>
                </div>
              </div>
              <button
                type="button"
                className="d1-btn"
                data-variant="ghost"
                onClick={() => void remove(selected)}
                disabled={archived}
                data-tip={archived ? "项目已归档，恢复后可删除事项" : "删除这条事项"}
                style={{ alignSelf: "flex-start", color: "var(--color-error)" }}
              >
                <Trash2 size={13} /> 删除事项
              </button>
            </D1DetailPane>
          ) : null}
        </div>
      ) : view === "list" ? (
        <D1Card title="事项清单" ariaLabel="事项清单">
          <div className="d1-table" role="table" aria-label="开发事项列表">
            <div className="d1-table-head" role="row" style={{ "--d1-cols": "minmax(0,1fr) 130px 104px 88px 132px 84px" } as CSSProperties}>
              <span>事项</span>
              <span>阶段 / 标签</span>
              <span>状态</span>
              <span>子任务</span>
              <span>更新时间</span>
              <span>操作</span>
            </div>
            {visible.map((item) => {
              const children = childrenByParent.get(item.id) ?? [];
              return (
                <div key={item.id} className="d1-table-row" role="row" style={{ "--d1-cols": "minmax(0,1fr) 130px 104px 88px 132px 84px" } as CSSProperties}>
                  <span className="d1-cell" title={item.title}>{item.title}</span>
                  <span className="d1-cell" style={{ display: "flex", gap: "var(--space-1)", flexWrap: "wrap" }}>
                    {itemTags(item).length === 0 ? (
                      <span style={{ color: "var(--color-text-muted)", fontSize: "var(--font-size-caption)" }}>未分阶段</span>
                    ) : (
                      itemTags(item).map((tag) => <D1Chip key={tag} tone="neutral" plain size="sm">{tag}</D1Chip>)
                    )}
                  </span>
                  <span className="d1-cell">
                    <button
                      type="button"
                      className="d1-btn"
                      data-variant="soft"
                      data-size="sm"
                      onClick={() => void toggleStatus(item)}
                      disabled={archived}
                      aria-label={`切换「${item.title}」状态`}
                      data-tip="点击切换状态"
                    >
                      {statusLabel(item.status)}
                    </button>
                  </span>
                  <span className="d1-cell" data-mono="true">
                    {children.length > 0 ? `${children.filter((c) => c.status === "done").length}/${children.length}` : "—"}
                  </span>
                  <span className="d1-cell" data-muted="true">{formatDateTime(item.updatedAt)}</span>
                  <span className="d1-cell" style={{ display: "flex", gap: "var(--space-1)" }}>
                    <button
                      type="button"
                      className="d1-icon-btn"
                      aria-label={`打开「${item.title}」详情`}
                      onClick={() => {
                        setSelectedId(item.id);
                        setView("board");
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button
                      type="button"
                      className="d1-icon-btn"
                      aria-label={`删除事项「${item.title}」`}
                      onClick={() => void remove(item)}
                      disabled={archived}
                    >
                      <Trash2 size={13} />
                    </button>
                  </span>
                </div>
              );
            })}
            {visible.length === 0 ? (
              <div className="d1-table-empty">
                {items.length === 0 ? "还没有开发事项；用上方「新建事项」开始。" : "没有符合当前筛选的事项。"}
              </div>
            ) : null}
          </div>
        </D1Card>
      ) : (
        <div className="d1-cols" data-cols="2">
          <D1Card title="状态分布" ariaLabel="事项状态分布">
            {loadStatus === "ready" && items.length === 0 ? (
              <D1Empty>还没有事项，暂无可统计数据。</D1Empty>
            ) : (
              <div className="d1-ranking">
                {ITEM_BOARD_LANES.map((status) => {
                  const count = counts[status as keyof typeof counts] ?? 0;
                  const percent = counts.all > 0 ? Math.round((count / counts.all) * 100) : 0;
                  return (
                    <div className="d1-ranking-row" key={status} data-tone={LANE_TONE[status]}>
                      <span className="d1-ranking-name">{ITEM_STATUS_META[status].label}</span>
                      <span className="d1-meter" aria-hidden="true">
                        <span className="d1-meter-fill" style={{ width: `${percent}%` }} />
                      </span>
                      <span className="d1-ranking-pct">{count} 项 · {percent}%</span>
                    </div>
                  );
                })}
              </div>
            )}
          </D1Card>
          <D1Card title="阶段分布" ariaLabel="事项阶段分布">
            {stagePercent.length === 0 ? (
              <D1Empty>还没有阶段标签；新建事项时填写「阶段」后可统计。</D1Empty>
            ) : (
              <div className="d1-ranking">
                {stagePercent.map(({ stage, count, percent }) => (
                  <div className="d1-ranking-row" key={stage}>
                    <span className="d1-ranking-name" title={stage}>{stage}</span>
                    <span className="d1-meter" aria-hidden="true">
                      <span className="d1-meter-fill" style={{ width: `${percent}%` }} />
                    </span>
                    <span className="d1-ranking-pct">{count} 项 · {percent}%</span>
                  </div>
                ))}
              </div>
            )}
          </D1Card>
        </div>
      )}

      <span style={{ fontSize: "var(--font-size-caption)", color: "var(--color-text-muted)", paddingLeft: 2 }}>
        共 {items.length} 条事项 · 当前筛选 {visible.length} 条 · 项目 {project.name}
        {project.status === "archived" ? "（已归档，只读）" : ""}
      </span>
    </div>
  );
}
