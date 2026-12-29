//! 开发事项（2026-11-28 按效果图重构）：五泳道看板 + 右侧事项详情栏。
//!
//! 数据口径：
//! - 泳道 = `workspace_items.status`（待办 / 进行中 / 受阻 / 已完成 / 归档），
//!   不引入效果图里的「待验证」状态（模型没有该状态，不伪造泳道）。
//! - 标签 = `stage` 按 ` / `、`、`、`+` 拆分（例如「前端 / 工作空间」两个标签）。
//! - 子事项进度 = 同项目内 `parentId` 指向本事项的子事项（真实父子关系）。
//! - 负责人 / 截止时间 / 预计工作量 / 附件：效果图有、模型没有，只有
//!   `metadataJson` 里确实写过对应键时才显示，不补默认值、不造假数据。
//! - 写操作只复用既有 `addItem` / `updateItem` / `cycleItemStatus` / `removeItem`：
//!   没有「指定状态新建」「批量操作」「拖拽排序」「甘特排期」能力，对应入口不渲染，
//!   不用永久禁用的按钮占位。
//! - 新建事项与子事项共用一个对话框，保存后默认进入待办。

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import {
  AlertCircle,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  Clock,
  FilterX,
  Gauge,
  Hash,
  Info,
  Layers,
  LayoutGrid,
  List,
  ListChecks,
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
  D1Empty,
  D1Note,
  D1TableEmptyRow,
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
import { useWorkspaceItemDeletion } from "../../useWorkspaceItemDeletion";
import { developmentItemDeletionDetail, type WorkspaceItemDeletePreview } from "../../../workspace/workspaceItemDeletion";
import ItemIssueLinks from "./ItemIssueLinks";
import ItemDetailDrawer from "./ItemDetailDrawer";
import { DevModuleHead } from "./DevModuleHead";
import Spinner from "../../../components/ui/Spinner";
import { ConfirmDialog, Dialog } from "../../../components/ui";
import Select from "../../../components/ui/Select";
import "./d1.css";
import "./itemsPanel.css";

const LANE_TONE: Record<string, "brand" | "info" | "danger" | "success" | "neutral"> = {
  todo: "brand",
  doing: "info",
  blocked: "danger",
  done: "success",
  archived: "neutral",
};

const STAGE_DONUT_TONES = ["brand", "info", "success", "warning", "danger", "neutral"] as const;

type ViewMode = "board" | "list" | "stats";

function matchesStage(item: WorkspaceItem, stage: string): boolean {
  return item.stage.trim() === stage || itemTags(item).includes(stage);
}

type DonutSegment = { key: string; label: string; count: number; percent: number; tone: string };

function DistributionDonut({ label, segments, className }: { label: string; segments: DonutSegment[]; className?: string }) {
  const total = segments.reduce((sum, segment) => sum + segment.count, 0);
  const radius = 60;
  const circumference = 2 * Math.PI * radius;
  const positive = segments.filter((segment) => segment.count > 0);
  const gap = positive.length > 1 ? 2.4 : 0;
  let offsetAcc = 0;
  const ariaDetail = positive.length
    ? positive.map((segment) => `${segment.label} ${segment.count} 项 ${segment.percent}%`).join("，")
    : "暂无事项";
  return (
    <div className={className ? `d1-donut ${className}` : "d1-donut"}>
      <div className="d1-donut-chart" role="img" aria-label={`${label}：${ariaDetail}`}>
        <svg viewBox="0 0 156 156" aria-hidden="true">
          <circle className="d1-donut-track" cx="78" cy="78" r={radius} />
          {positive.map((segment) => {
            const raw = (segment.count / total) * circumference;
            const length = Math.max(0.5, raw - gap);
            const offset = -offsetAcc;
            offsetAcc += raw;
            return (
              <circle
                key={segment.key}
                className="d1-donut-slice"
                data-tone={segment.tone}
                cx="78"
                cy="78"
                r={radius}
                strokeDasharray={`${length.toFixed(2)} ${(circumference - length).toFixed(2)}`}
                strokeDashoffset={offset.toFixed(2)}
                transform="rotate(-90 78 78)"
              />
            );
          })}
        </svg>
        <span className="d1-donut-center"><b>{total}</b><span>事项</span></span>
      </div>
      <div className="d1-donut-legend" role="list" aria-label={`${label}明细`}>
        {segments.map((segment) => (
          <div className="d1-donut-row" key={segment.key} data-tone={segment.tone} data-zero={segment.count === 0 || undefined} role="listitem">
            <span className="d1-donut-dot" aria-hidden="true" />
            <span className="d1-donut-name">{segment.label}</span>
            <span className="d1-donut-meta">{segment.count} 项 · {segment.percent}%</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ItemsPanel({
  project,
  projectId,
  archived,
  items,
  loadStatus,
  loadError,
  itemsStatus,
  itemsError,
  reload,
  onNotice,
  addItem,
  saveItem,
  updateItem,
  actionError,
  cycleItemStatus,
  removeItem,
  createItemRequest,
  onCreateItemConsumed,
}: DevPageProps) {
  const [view, setView] = useState<ViewMode>("board");
  const [query, setQuery] = useState("");
  const [stageFilter, setStageFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sort, setSort] = useState<"recent" | "oldest">("recent");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  /** 原型默认不自动选中事项：只有用户点开卡片/列表项才弹出右侧浮层抽屉。 */
  const [drawerClosed, setDrawerClosed] = useState(true);
  const [composer, setComposer] = useState<{
    title: string;
    stage: string;
    parent: WorkspaceItem | null;
    status: WorkspaceItem["status"];
  } | null>(null);
  const consumedRequest = useRef<number | undefined>(undefined);
  const [createFailed, setCreateFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editStage, setEditStage] = useState("");
  const [editStatus, setEditStatus] = useState<WorkspaceItem["status"]>("todo");
  const [editError, setEditError] = useState<string | null>(null);
  const projectVisitRef = useRef({ projectId });
  if (projectVisitRef.current.projectId !== projectId) projectVisitRef.current = { projectId };
  const mountedRef = useRef(true);
  const detailIdRef = useRef<string | null>(null);
  const editSessionRef = useRef(0);
  const editDraftVersionRef = useRef(0);
  const busyOwnerRef = useRef<{ visit: { projectId: string } } | null>(null);
  const lastResetVisitRef = useRef(projectVisitRef.current);
  const filtered = Boolean(query.trim()) || stageFilter !== "all" || statusFilter !== "all";

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const cancelEdit = useCallback(() => {
    editSessionRef.current += 1;
    setEditing(false);
    setEditError(null);
  }, []);

  const startBusy = useCallback(() => {
    const visit = projectVisitRef.current;
    if (busyOwnerRef.current?.visit === visit) return null;
    const owner = { visit };
    busyOwnerRef.current = owner;
    setBusy(true);
    return owner;
  }, []);

  const ownsBusy = useCallback((owner: NonNullable<typeof busyOwnerRef.current>) =>
    mountedRef.current && projectVisitRef.current === owner.visit && busyOwnerRef.current === owner, []);

  const finishBusy = useCallback((owner: NonNullable<typeof busyOwnerRef.current>) => {
    if (!ownsBusy(owner)) return;
    busyOwnerRef.current = null;
    setBusy(false);
  }, [ownsBusy]);

  useEffect(() => {
    // 正常壳层按 projectId 重挂本面板；同实例换项目时也不得继承旧写入或草稿。
    if (lastResetVisitRef.current === projectVisitRef.current) return;
    lastResetVisitRef.current = projectVisitRef.current;
    busyOwnerRef.current = null;
    setBusy(false);
    setComposer(null);
    setCreateFailed(false);
    detailIdRef.current = null;
    setSelectedId(null);
    setDrawerClosed(true);
    cancelEdit();
  }, [projectId, cancelEdit]);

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
      if (stageFilter !== "all" && !matchesStage(item, stageFilter)) return false;
      if (statusFilter !== "all" && item.status !== statusFilter) return false;
      return true;
    });
    return filtered.sort((a, b) =>
      sort === "recent" ? b.updatedAt.localeCompare(a.updatedAt) : a.updatedAt.localeCompare(b.updatedAt),
    );
  }, [items, query, stageFilter, statusFilter, sort]);

  const treeRows = useMemo(() => {
    const visibleIds = new Set(visible.map((item) => item.id));
    const byParent = new Map<string, WorkspaceItem[]>();
    for (const item of visible) {
      if (!item.parentId || !visibleIds.has(item.parentId)) continue;
      const list = byParent.get(item.parentId);
      if (list) list.push(item);
      else byParent.set(item.parentId, [item]);
    }
    const rows: Array<{ item: WorkspaceItem; depth: number }> = [];
    const visited = new Set<string>();
    const walk = (item: WorkspaceItem, depth: number) => {
      if (visited.has(item.id)) return;
      visited.add(item.id);
      rows.push({ item, depth });
      for (const child of byParent.get(item.id) ?? []) walk(child, depth + 1);
    };
    const roots = visible.filter((item) => !item.parentId || !visibleIds.has(item.parentId));
    for (const root of roots) walk(root, 0);
    // 防御循环父子关系：未访问到的节点仍以根级展示，不能从列表消失。
    for (const item of visible) if (!visited.has(item.id)) walk(item, 0);
    return rows;
  }, [visible]);

  const lanes = useMemo(() => {
    return ITEM_BOARD_LANES.map((status) => {
      const laneItems = visible.filter((item) => item.status === status);
      return {
        status,
        label: ITEM_STATUS_META[status].label,
        tone: LANE_TONE[status] ?? "neutral",
        items: laneItems,
        total: laneItems.length,
      };
    });
  }, [visible]);

  const selected = !drawerClosed && selectedId
    ? visible.find((item) => item.id === selectedId) ?? null
    : null;
  detailIdRef.current = selected?.id ?? null;

  // 选中项被筛选/搜索排除出可见集时彻底关闭抽屉，避免清空筛选后又自动弹回。
  useEffect(() => {
    if (selectedId && !visible.some((item) => item.id === selectedId)) {
      setSelectedId(null);
      setDrawerClosed(true);
    }
  }, [selectedId, visible]);

  const selectedChildren = selected ? childrenByParent.get(selected.id) ?? [] : [];

  // 切换事项时丢弃上一条的编辑草稿，避免把 A 的输入写到 B（后端仍会按 revision 校验）。
  useEffect(cancelEdit, [selected?.id, cancelEdit]);

  const beginEdit = useCallback((item: WorkspaceItem) => {
    editSessionRef.current += 1;
    editDraftVersionRef.current = 0;
    setEditTitle(item.title);
    setEditStage(item.stage);
    setEditStatus(item.status);
    setEditError(null);
    setSelectedId(item.id);
    setEditing(true);
  }, []);

  const saveEdit = useCallback(async () => {
    if (!selected || busy) return;
    const title = editTitle.trim();
    if (!title) {
      setEditError("事项标题不能为空");
      return;
    }
    const owner = startBusy();
    if (!owner) return;
    const session = editSessionRef.current;
    const draftVersion = editDraftVersionRef.current;
    const stillOwnsDraft = () => detailIdRef.current === selected.id &&
      editSessionRef.current === session && editDraftVersionRef.current === draftVersion;
    setEditError(null);
    try {
      const result = await updateItem(selected, {
        title,
        stage: editStage.trim(),
        status: editStatus,
      });
      if (!ownsBusy(owner)) return;
      if (result === "ok") {
        if (stillOwnsDraft()) cancelEdit();
        onNotice("ok", `已保存事项「${title}」`);
      } else if (result === "failed") {
        // 草稿不落地；具体错误（含 revision 冲突）由 actionError 展示，用户可重新加载或保留草稿。
        if (stillOwnsDraft()) setEditError("保存失败，草稿仍保留");
        else onNotice("error", `保存事项「${title}」失败`);
      }
    } finally {
      finishBusy(owner);
    }
  }, [busy, cancelEdit, editStage, editStatus, editTitle, finishBusy, onNotice, ownsBusy, selected, startBusy, updateItem]);

  const revisionConflict =
    editing &&
    Boolean(editError) &&
    /revision|版本|冲突|conflict/i.test(`${editError} ${actionError ?? ""}`);

  const openComposer = useCallback((parent: WorkspaceItem | null = null, status: WorkspaceItem["status"] = "todo") => {
    setCreateFailed(false);
    setComposer({ title: "", stage: "", parent, status });
  }, []);

  const openDetail = useCallback((id: string) => {
    detailIdRef.current = id;
    cancelEdit();
    setSelectedId(id);
    setDrawerClosed(false);
  }, [cancelEdit]);

  const closeDrawer = useCallback(() => {
    detailIdRef.current = null;
    cancelEdit();
    setDrawerClosed(true);
  }, [cancelEdit]);

  const clearFilters = useCallback(() => {
    setQuery("");
    setStageFilter("all");
    setStatusFilter("all");
  }, []);

  useEffect(() => {
    if (createItemRequest === undefined || createItemRequest === consumedRequest.current) return;
    consumedRequest.current = createItemRequest;
    if (!archived) openComposer();
    onCreateItemConsumed?.(createItemRequest);
  }, [archived, createItemRequest, onCreateItemConsumed, openComposer]);

  const submitComposer = useCallback(async () => {
    if (!composer || archived) return;
    const title = composer.title.trim();
    if (!title || busy) return;
    const owner = startBusy();
    if (!owner) return;
    setCreateFailed(false);
    try {
      // `addItem` 后端固定落 todo；只有泳道「添加事项」指定了非待办状态时走支持 status 的 `saveItem`。
      const result = composer.status !== "todo" && saveItem
        ? await saveItem({
            title,
            stage: composer.stage.trim() || null,
            parentId: composer.parent?.id ?? null,
            status: composer.status,
          })
        : await addItem({
            title,
            stage: composer.stage.trim(),
            parentId: composer.parent?.id ?? null,
          });
      if (!ownsBusy(owner)) return;
      if (result === "ok") {
        setComposer(null);
        onNotice("ok", composer.parent
          ? `已为「${composer.parent.title}」添加子事项「${title}」`
          : `已添加${statusLabel(composer.status)}事项「${title}」`);
      } else if (result === "failed") {
        setCreateFailed(true);
      }
    } finally {
      finishBusy(owner);
    }
  }, [addItem, archived, busy, composer, finishBusy, onNotice, ownsBusy, saveItem, startBusy]);

  const toggleStatus = useCallback(
    async (item: WorkspaceItem) => {
      if (archived) return;
      const result = await cycleItemStatus(item);
      if (result === "failed") onNotice("error", `切换「${item.title}」状态失败`);
    },
    [archived, cycleItemStatus, onNotice],
  );

  const removeChecked = useCallback(
    async (item: WorkspaceItem, preview: WorkspaceItemDeletePreview) => {
      if (archived) return "stale" as const;
      // Local descendants only close affected details after success.
      // The actual deletion scope comes from the confirmed IPC preview.
      const affected = new Set([item.id]);
      const queue = [item.id];
      for (let index = 0; index < queue.length; index++) {
        for (const child of childrenByParent.get(queue[index]) ?? []) {
          if (affected.has(child.id)) continue;
          affected.add(child.id);
          queue.push(child.id);
        }
      }
      const visit = projectVisitRef.current;
      const result = await removeItem(item, preview);
      if (!mountedRef.current || projectVisitRef.current !== visit) return result;
      if (result === "ok") {
        const currentDetailId = detailIdRef.current;
        if (currentDetailId && affected.has(currentDetailId)) {
          setSelectedId(null);
          closeDrawer();
        }
        onNotice("ok", `已删除事项「${item.title}」`);
      } else if (result === "failed") {
        onNotice("error", `删除「${item.title}」失败`);
      }
      return result;
    },
    [archived, childrenByParent, closeDrawer, onNotice, removeItem],
  );
  const deletion = useWorkspaceItemDeletion(projectId, archived, removeChecked);
  const deleteChildCount = deletion.target?.impact.descendantsDeleted ?? 0;
  const deleteDetail = deletion.target ? developmentItemDeletionDetail(deletion.target.impact) : "";

  // 预览或删除 A 时用户可能已经转到 B，不能用 A 的确认页覆盖 B 的草稿。
  const unrelatedDelete = !!selected && !!deletion.target && selected.id !== deletion.target.target.id;
  useEffect(() => {
    if (unrelatedDelete && !deletion.busyId) deletion.cancel();
  }, [unrelatedDelete, deletion.busyId, deletion.cancel]);

  const itemActions = (
    <>
      <Dialog
        open={!!composer}
        title={composer?.parent ? "添加子事项" : "新建事项"}
        size="sm"
        dismissOnScrim={false}
        onClose={() => { if (!busy) setComposer(null); }}
      >
        {composer && (
          <form className="d1-item-form" onKeyDown={(event) => {
            if (event.nativeEvent.isComposing && event.key === "Enter") event.preventDefault();
          }} onSubmit={(event) => {
            event.preventDefault();
            void submitComposer();
          }}>
            <span>{composer.parent ? `父事项 · ${composer.parent.title}` : `项目 · ${project.name}`} · 初始状态为{statusLabel(composer.status)}</span>
            <label className="field">
              <span>{composer.parent ? "子事项标题" : "事项标题"}</span>
              <input className="ws-input" data-autofocus aria-label={composer.parent ? "新子事项标题" : "新事项标题"}
                disabled={busy} value={composer.title} onChange={(event) => setComposer({ ...composer, title: event.target.value })} />
            </label>
            <label className="field">
              <span>阶段（选填）</span>
              <input className="ws-input" aria-label={composer.parent ? "新子事项阶段" : "新事项阶段"} placeholder="多个标签用 / 分隔"
                disabled={busy} value={composer.stage} onChange={(event) => setComposer({ ...composer, stage: event.target.value })} />
            </label>
            {createFailed && <span role="alert">{actionError || "添加失败，已保留输入，请重试。"}</span>}
            <div className="d1-item-form-actions">
              <button type="submit" className="btn primary" disabled={busy || archived || !composer.title.trim()}>
                {busy ? "添加中…" : composer.parent ? "添加子事项" : "添加"}
              </button>
              <button type="button" className="btn" disabled={busy} onClick={() => setComposer(null)}>取消</button>
            </div>
          </form>
        )}
      </Dialog>

      {/* Same confirmation container, now driven by the authoritative preview. */}
      <ConfirmDialog
        open={deletion.target !== null && !unrelatedDelete}
        danger
        title={deletion.target ? `删除「${deletion.target.target.title}」${deleteChildCount ? `及其 ${deleteChildCount} 个子事项` : ""}？` : "删除事项"}
        detail={deletion.target && (
          "此操作无法撤销。" +
          (deleteChildCount ? "子事项会随父事项一并删除。" : "") +
          (deletion.target.impact.gameLinksDeleted ? `将解除 ${deletion.target.impact.gameLinksDeleted} 条游戏对象关联（对象保留）。` : "") +
          deleteDetail
        )}
        confirmLabel="删除"
        busy={deletion.busyId !== null}
        onCancel={deletion.cancel}
        onConfirm={() => void deletion.confirm()}
      />
    </>
  );

  const stagePercent = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of visible) {
      const stages = new Set(itemTags(item));
      if (item.stage.trim()) stages.add(item.stage.trim());
      for (const stage of stages) totals.set(stage, (totals.get(stage) ?? 0) + 1);
    }
    return stageOptions.filter((stage) => totals.has(stage)).map((stage) => {
      const count = totals.get(stage)!;
      return { stage, count, percent: Math.round((count / visible.length) * 100) };
    }).sort((a, b) => b.count - a.count);
  }, [visible, stageOptions]);
  const statusSegments: DonutSegment[] = lanes.map(({ status, label, tone, total }) => ({
    key: status,
    label,
    count: total,
    percent: visible.length ? Math.round((total / visible.length) * 100) : 0,
    tone,
  }));
  const stageSegments: DonutSegment[] = stagePercent.map(({ stage, count, percent }, index) => ({
    key: stage,
    label: stage,
    count,
    percent,
    tone: STAGE_DONUT_TONES[index % STAGE_DONUT_TONES.length],
  }));

  const itemsState = itemsStatus ?? loadStatus;
  const itemsErrorText = itemsError ?? loadError;

  return (
    <div className="d1-page d1-metrics-page d1-items-page" aria-label="开发事项">
      <DevModuleHead
        title="开发事项"
        actions={
          <button
            type="button"
            className="d1-btn"
            data-variant="primary"
            data-size="sm"
            onClick={() => openComposer()}
            disabled={archived || busy}
            data-tip={archived ? "项目已归档，恢复后可新建事项" : undefined}
          >
            <Plus size={13} /> 新建事项
          </button>
        }
      />
      {view === "list" ? (
        <D1Card
          className="d1-items-status-summary"
          icon={Layers}
          title="按状态分布"
          ariaLabel="按状态分布"
          actions={<D1Chip tone="neutral" size="sm">{visible.length} 项</D1Chip>}
        >
          <DistributionDonut label="按状态分布" segments={statusSegments} className="d1-donut-compact" />
        </D1Card>
      ) : null}

      {!selected && itemActions}
      {!selected && deletion.error ? <D1Note tone="danger" icon={AlertCircle}>{deletion.error}</D1Note> : null}

      {itemsErrorText ? (
        <D1Note
          tone="danger"
          icon={AlertCircle}
          actions={
            <button type="button" className="d1-btn" data-size="sm" onClick={() => void reload()}>
              重试
            </button>
          }
        >
          事项读取失败：{itemsErrorText}
        </D1Note>
      ) : null}

      {archived ? (
        <D1Note tone="warning" icon={Info}>
          项目已归档，恢复后可以新建和修改事项。
        </D1Note>
      ) : null}

      <div className="d1-toolbar d1-items-viewbar">
        <div className="d1-viewswitch" role="group" aria-label="事项视图">
          <button type="button" className="d1-items-viewtab" aria-pressed={view === "board"} onClick={() => setView("board")}>
            <span className="ui-horizontal-tab-label">
              <LayoutGrid size={14} aria-hidden="true" /> 看板
            </span>
          </button>
          <button type="button" className="d1-items-viewtab" aria-pressed={view === "list"} onClick={() => setView("list")}>
            <span className="ui-horizontal-tab-label">
              <List size={14} aria-hidden="true" /> 列表
            </span>
          </button>
          <button type="button" className="d1-items-viewtab" aria-pressed={view === "stats"} onClick={() => setView("stats")}>
            <span className="ui-horizontal-tab-label">
              <Gauge size={14} aria-hidden="true" /> 统计
            </span>
          </button>
        </div>
        <span className="d1-toolbar-note">
          当前筛选 {itemsState === "ready" ? `${visible.length} / ${items.length}` : "—"} 项
        </span>
      </div>

      <div className="d1-filterbar d1-items-filterbar">
        <div className="d1-search">
          <Search size={14} aria-hidden="true" />
          <input
            className="input-embedded"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索事项（标题 / 阶段 / 备注）"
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
        {filtered && <button
          type="button"
          className="d1-btn"
          data-variant="ghost"
          data-size="sm"
          aria-label="清空筛选"
          data-tip="清空搜索与筛选"
          onClick={clearFilters}
        >
          <FilterX size={14} aria-hidden="true" /> 清空筛选
        </button>}
      </div>

      {itemsState !== "ready" ? (
        !itemsErrorText && <D1Empty>正在读取事项…</D1Empty>
      ) : view === "list" ? (
        <D1Card className="d1-items-list-card" ariaLabel="事项清单" pad="tight">
          <div className="d1-table d1-items-list-table" role="table" aria-label="开发事项列表">
            <div className="d1-table-head" role="row">
              <span role="columnheader">事项</span>
              <span role="columnheader">阶段</span>
              <span role="columnheader">状态</span>
              <span role="columnheader">子任务</span>
              <span role="columnheader">更新时间</span>
            </div>
            <div className="d1-item-rows" role="rowgroup">
              {treeRows.map(({ item, depth }) => {
                const children = childrenByParent.get(item.id) ?? [];
                return (
                  <div key={item.id} className="d1-table-row" role="row" data-interactive="true"
                    style={{ "--d1-item-depth": Math.min(depth, 5) } as CSSProperties}>
                    <div role="cell" className="d1-item-summary">
                      <button
                        type="button"
                        className="d1-items-list-title"
                        onClick={() => openDetail(item.id)}
                        data-tip={`打开「${item.title}」详情`}
                      >
                        <strong>{item.parentId ? "↳ " : ""}{item.title}</strong>
                      </button>
                    </div>
                    <span role="cell" className="d1-item-stage">
                      <span className="d1-tag d1-items-tag-stage">{item.stage || "未分阶段"}</span>
                    </span>
                    <span role="cell" className="d1-item-status">
                      <button
                        type="button"
                        className="d1-items-status-btn"
                        onClick={() => void toggleStatus(item)}
                        disabled={archived || (editing && selected?.id === item.id)}
                        aria-label={`切换「${item.title}」状态`}
                        data-tip={editing && selected?.id === item.id ? "请先保存或取消当前编辑" : "点击切换状态"}
                      >
                        <D1Chip tone={statusTone(item.status)} size="sm">{statusLabel(item.status)}</D1Chip>
                      </button>
                    </span>
                    <span role="cell" className="d1-item-children">
                      {children.length > 0
                        ? `${children.filter((c) => c.status === "done").length} / ${children.length}`
                        : "无子事项"}
                    </span>
                    <span role="cell" className="d1-item-updated">
                      <span>{formatDateTime(item.updatedAt)}</span>
                      <button
                        type="button"
                        className="d1-icon-btn d1-items-row-delete"
                        aria-label={`删除事项「${item.title}」`}
                        onClick={() => void deletion.preview(item)}
                        disabled={archived || deletion.busyId !== null || deletion.target !== null || (editing && selected?.id === item.id)}
                        data-tip="删除这条事项"
                      >
                        <Trash2 size={13} aria-hidden="true" />
                      </button>
                    </span>
                  </div>
                );
              })}
              {visible.length === 0 && !filtered ? (
                <D1TableEmptyRow columns={5}>
                  {archived ? "还没有开发事项。" : "还没有开发事项；用上方「新建事项」开始。"}
                </D1TableEmptyRow>
              ) : null}
            </div>
          </div>
          {visible.length === 0 && filtered ? (
            <div className="d1-items-list-empty">
              <span>没有匹配的事项</span>
              <button type="button" className="d1-btn" data-size="sm" onClick={clearFilters}>
                <FilterX size={14} aria-hidden="true" /> 清除筛选
              </button>
            </div>
          ) : null}
        </D1Card>
      ) : filtered && !visible.length ? (
        <D1Empty>没有符合当前筛选的事项。请调整搜索条件或清空筛选。</D1Empty>
      ) : view === "board" ? (
        <div className="d1-items-split">
          <div className="d1-items-board-main">
            <div className="d1-board">
              {lanes.map((lane) => (
                <section className="d1-board-col" data-tone={lane.tone} data-status={lane.status} key={lane.status} aria-label={`${lane.label}泳道`}>
                  <header className="d1-board-col-head">
                    <span className="d1-items-lane-dot" data-status={lane.status} aria-hidden="true" />
                    <span className="d1-board-col-title">{lane.label}</span>
                    <span className="d1-board-count">{lane.items.length}</span>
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
                          onClick={() => openDetail(item.id)}
                          aria-label={`事项 ${item.title}`}
                        >
                          <span className="d1-task-card-title" data-tip={item.title}>{item.title}</span>
                          {tags.length > 0 ? (
                            <span className="d1-tags">
                              {tags.map((tag, index) => (
                                <span
                                  key={tag}
                                  className={index === 0 ? "d1-tag d1-items-tag-stage" : "d1-tag d1-items-tag-outline"}
                                >
                                  {tag}
                                </span>
                              ))}
                            </span>
                          ) : null}
                          <span className="d1-task-card-foot">
                            <span className="d1-task-card-meta">
                              <ListChecks size={13} aria-hidden="true" />
                              {children.length > 0 ? `${doneChildren} / ${children.length} 子事项` : "无子事项"}
                            </span>
                            <span
                              className="d1-task-card-date"
                              data-overdue={
                                meta.dueAt && new Date(meta.dueAt).getTime() < Date.now() ? "true" : "false"
                              }
                              data-tip={meta.dueAt ? `截止 ${formatDateTime(meta.dueAt)} · 更新 ${formatDateTime(item.updatedAt)}` : `更新于 ${formatDateTime(item.updatedAt)}`}
                            >
                              {formatMonthDay(item.updatedAt)}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                    {lane.items.length === 0 ? (
                      <div className="d1-items-lane-empty">
                        {filtered ? "没有符合筛选的事项" : "此列暂无事项"}
                      </div>
                    ) : null}
                  </div>

                  <button
                    type="button"
                    className="d1-board-add"
                    disabled={busy || archived}
                    data-tip={archived ? "项目已归档，恢复后可新建事项" : `在「${lane.label}」中新建事项`}
                    onClick={() => openComposer(null, lane.status)}
                  >
                    <Plus size={13} aria-hidden="true" /> 添加事项
                  </button>
                </section>
              ))}
            </div>
          </div>
        </div>
      ) : (
        <div className="d1-cols d1-items-stats-grid" data-cols="2">
          <D1Card title="按阶段分布" ariaLabel="事项阶段分布"
            actions={<D1Chip tone="neutral" size="sm">{visible.length} 项</D1Chip>}>
            {visible.length === 0 ? (
              <D1Empty>还没有事项，暂无可统计数据。</D1Empty>
            ) : stageSegments.length === 0 ? (
              <D1Empty>当前事项没有阶段标签。</D1Empty>
            ) : (
              <DistributionDonut label="按阶段分布" segments={stageSegments} />
            )}
          </D1Card>
          <D1Card title="按状态分布" ariaLabel="事项状态分布"
            actions={<D1Chip tone="neutral" size="sm">{visible.length} 项</D1Chip>}>
            {visible.length === 0 ? (
              <D1Empty>还没有事项，暂无可统计数据。</D1Empty>
            ) : (
              <DistributionDonut label="按状态分布" segments={statusSegments} />
            )}
          </D1Card>
        </div>
      )}

      {selected ? (
        <ItemDetailDrawer
          open
          onClose={closeDrawer}
          header={
            <div className="d1-items-drawer-headmeta">
              <div className="d1-items-drawer-chips">
                <D1Chip tone="neutral" size="sm">开发事项</D1Chip>
                {selected.stage ? <D1Chip tone="neutral" size="sm">{selected.stage}</D1Chip> : null}
                <D1Chip tone={statusTone(selected.status)} size="sm">{statusLabel(selected.status)}</D1Chip>
                <span className="d1-idchip">{itemCode(selected)}</span>
              </div>
              <div className="d1-items-drawer-times">
                创建于 {formatDateTime(selected.createdAt)} · 最近更新 {formatDateTime(selected.updatedAt)}
              </div>
            </div>
          }
          footer={
            <div className="d1-item-drawer-foot">
              <button
                type="button"
                className="d1-btn"
                data-variant="danger"
                onClick={() => void deletion.preview(selected)}
                disabled={archived || editing || deletion.busyId !== null || deletion.target !== null}
                data-tip={archived ? "项目已归档，恢复后可删除事项" : "删除这条事项"}
              >
                <Trash2 size={13} aria-hidden="true" /> 删除事项
              </button>
              {editing ? (
                <div className="d1-item-drawer-foot-right">
                  <button
                    type="button"
                    className="d1-btn"
                    data-variant="primary"
                    onClick={() => void saveEdit()}
                    disabled={busy || archived || !editTitle.trim()}
                  >
                    {busy ? <Spinner size={12} /> : <Check size={12} aria-hidden="true" />} 保存
                  </button>
                  <button
                    type="button"
                    className="d1-btn"
                    onClick={cancelEdit}
                  >
                    取消
                  </button>
                </div>
              ) : (
                <div className="d1-item-drawer-foot-right">
                  <button type="button" className="d1-btn" data-variant="primary" onClick={closeDrawer}>
                    完成
                  </button>
                </div>
              )}
            </div>
          }
        >
          <div className="d1-item-drawer-content" aria-label="事项详情">
            {editing ? (
              <div className="d1-drawer-section d1-items-edit-section" aria-label="编辑事项">
                <label className="field">
                  <span>事项标题</span>
                  <input
                    className="ws-input"
                    value={editTitle}
                    onChange={(e) => { editDraftVersionRef.current += 1; setEditTitle(e.target.value); }}
                    aria-label="事项标题"
                    placeholder="事项标题"
                  />
                </label>
                <label className="field">
                  <span>阶段标签</span>
                  <input
                    className="ws-input"
                    value={editStage}
                    onChange={(e) => { editDraftVersionRef.current += 1; setEditStage(e.target.value); }}
                    aria-label="事项阶段"
                    placeholder="阶段标签（可留空，多个用 / 分隔）"
                  />
                </label>
                <div className="d1-items-edit-status">
                  <span className="d1-items-edit-label">事项状态</span>
                  <Select
                    value={editStatus}
                    onChange={(value) => { editDraftVersionRef.current += 1; setEditStatus(value as WorkspaceItem["status"]); }}
                    options={ITEM_BOARD_LANES.map((status) => ({
                      value: status,
                      label: ITEM_STATUS_META[status].label,
                    }))}
                    ariaLabel="事项状态"
                    size="sm"
                  />
                </div>
                {editError ? (
                  <D1Note tone="danger" icon={AlertCircle}>
                    {actionError ?? editError}
                    {revisionConflict ? (
                      <div className="d1-items-edit-conflict-actions">
                        <button
                          type="button"
                          className="d1-btn"
                          data-size="sm"
                          onClick={() => {
                            void reload();
                            cancelEdit();
                          }}
                        >
                          重新加载并放弃草稿
                        </button>
                        <button type="button" className="d1-btn" data-size="sm" onClick={() => setEditError(null)}>
                          保留草稿继续编辑
                        </button>
                      </div>
                    ) : null}
                  </D1Note>
                ) : null}
              </div>
            ) : (
              <div className="d1-items-drawer-titlerow">
                <h2 className="d1-drawer-title">{selected.title}</h2>
                <button
                  type="button"
                  className="d1-icon-btn"
                  aria-label="编辑事项"
                  disabled={archived}
                  data-tip={archived ? "项目已归档，恢复后可编辑" : "编辑标题、阶段与状态"}
                  onClick={() => beginEdit(selected)}
                >
                  <Pencil size={14} aria-hidden="true" />
                </button>
              </div>
            )}

            {!editing ? (
              <button
                type="button"
                className="d1-btn d1-items-status-cycle"
                data-variant="soft"
                data-size="sm"
                onClick={() => void toggleStatus(selected)}
                disabled={archived}
                data-tip={archived ? "项目已归档，恢复后可切换状态" : "点击按 待办 → 进行中 → 受阻 → 已完成 → 归档 切换"}
              >
                <span className="d1-dot" data-tone={statusTone(selected.status)} aria-hidden="true" />
                {statusLabel(selected.status)} <ChevronRight size={12} aria-hidden="true" />
              </button>
            ) : null}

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
                    <span className="d1-field-value d1-items-field-tags">
                      {itemTags(selected).map((tag) => (
                        <D1Chip key={tag} tone="neutral" size="sm">{tag}</D1Chip>
                      ))}
                    </span>
                  </div>
                ) : null}
                <div className="d1-field">
                  <span className="d1-field-label"><CheckCircle2 size={14} /> 子事项</span>
                  <span className="d1-field-value">
                    {selectedChildren.length > 0
                      ? `${selectedChildren.filter((c) => c.status === "done").length}/${selectedChildren.length}`
                      : "无子事项"}
                  </span>
                </div>
                <div className="d1-field">
                  <span className="d1-field-label"><Clock size={14} /> 创建时间</span>
                  <span className="d1-field-value">{formatDateTime(selected.createdAt)}</span>
                </div>
              </div>

              <section className="d1-drawer-section" aria-label="事项描述">
                <span className="d1-section-title">事项描述</span>
                {itemMetadata(selected).note ? (
                  <p className="d1-items-desc-text">
                    {itemMetadata(selected).note}
                  </p>
                ) : (
                  <span className="d1-items-muted-text">
                    未填写描述。
                  </span>
                )}
              </section>

              <section className="d1-drawer-section" aria-label="子事项">
                <span className="d1-section-title">
                  子事项 <span className="d1-count">({selectedChildren.length})</span>
                  <button
                    type="button"
                    className="d1-icon-btn"
                    aria-label="新增子事项"
                    disabled={archived || editing}
                    data-tip={archived ? "项目已归档，恢复后可新建子事项" : "以当前事项为父项新增子事项"}
                    onClick={() => openComposer(selected)}
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </span>
                {selectedChildren.length === 0 ? (
                  <span className="d1-items-muted-text">
                    {archived ? "暂无子事项。" : "点击「+」为当前事项添加子事项。"}
                  </span>
                ) : (
                  <div className="d1-items-subtask-list">
                    {selectedChildren.map((child) => (
                      <div className="d1-subtask-row" key={child.id} data-done={child.status === "done" ? "true" : "false"}>
                        <button
                          type="button"
                          className="d1-check"
                          data-done={child.status === "done" ? "true" : "false"}
                          aria-label={`切换子事项「${child.title}」状态`}
                          disabled={archived || editing}
                          onClick={() => void toggleStatus(child)}
                        >
                          {child.status === "done" ? <Check size={10} aria-hidden="true" /> : null}
                        </button>
                        <span className="d1-subtask-text" data-tip={child.title}>{child.title}</span>
                        <D1Chip tone={statusTone(child.status)} size="sm">{statusLabel(child.status)}</D1Chip>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <ItemIssueLinks
                workspaceProjectId={projectId}
                item={selected}
                archived={archived}
                onNotice={onNotice}
              />
          </div>
          {deletion.error && <p role="alert">{deletion.error}</p>}
          {itemActions}
        </ItemDetailDrawer>
      ) : null}
    </div>
  );
}
