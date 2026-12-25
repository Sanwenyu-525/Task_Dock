/**
 * 结构化项目目标维护（目标与计划子视图的「结构化目标」区块）。
 *
 * 复用既有 `project_goals` 数据与 `project_goal_links` 弱引用，不新建目标表；
 * 项目根目标（`workspace_projects.goal`）不在这里编辑，由页面顶部「项目目标概览」
 * 直接写项目根聚合（ADR-0011：项目根是唯一事实来源）。
 *
 * 数据边界：
 * - 目标状态/优先级/日期/当前值走行级 `expectedRevision` 乐观并发；
 * - 关联玩家需求 / 制作事项是弱引用：来源删除后如实显示「来源已删除」，不伪造标题；
 * - 进度只在「目标值 + 当前值」都真实存在时计算，没有数据就不显示百分比。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronUp, Pencil, Plus, Target, Trash2 } from "lucide-react";
import { useCreateFocus } from "./useCreateFocus";

import {
  projectHubGoalCreate,
  projectHubGoalDelete,
  projectHubGoalUpdate,
  workspaceItemList,
  type ProjectGoalInput,
  type ProjectGoalPatch,
  type ProjectHubGoal,
} from "../../lib/bridge";
import {
  GAME_LIFECYCLE_STAGE_LABELS,
  GAME_LIFECYCLE_STAGES,
  PROJECT_GOAL_KINDS,
  PROJECT_GOAL_PRIORITIES,
  PROJECT_GOAL_STATUSES,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { ConfirmDialog, DatePicker, Select, WorkspaceState } from "../../components/ui";
import { listRequirements } from "../creative/game/requirements/api";
import type { GoalManagementCapabilities } from "./goalCapabilities";
import { goalKindLabel, goalStatusLabel, matchesQuery } from "./labels";
import { parseOptionalNumber, parseSortOrder } from "./numericInput";

export type GoalNoticeKind = "ok" | "error" | "info";

interface LinkCandidate {
  id: string;
  title: string;
}

type CandidateSource = "requirement" | "item";

type CandidateState =
  | { status: "idle" | "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; rows: LinkCandidate[]; complete: boolean };

const EMPTY_CANDIDATES: Record<CandidateSource, CandidateState> = {
  requirement: { status: "idle" },
  item: { status: "idle" },
};

interface GoalDraft {
  title: string;
  note: string;
  kind: string;
  metric: string;
  targetValue: string;
  currentValue: string;
  unit: string;
  status: string;
  priority: string;
  targetDate: string;
  lifecycleStageKey: string;
  parentId: string;
  sortOrder: string;
  requirementIds: string[];
  itemIds: string[];
}

function emptyDraft(): GoalDraft {
  return {
    title: "",
    note: "",
    kind: "goal",
    metric: "",
    targetValue: "",
    currentValue: "",
    unit: "",
    status: "active",
    priority: "P1",
    targetDate: "",
    lifecycleStageKey: "",
    parentId: "",
    sortOrder: "",
    requirementIds: [],
    itemIds: [],
  };
}

function draftFromGoal(goal: ProjectHubGoal): GoalDraft {
  return {
    title: goal.title,
    note: goal.note,
    kind: goal.kind,
    metric: goal.metric,
    targetValue: goal.targetValue == null ? "" : String(goal.targetValue),
    currentValue: goal.currentValue == null ? "" : String(goal.currentValue),
    unit: goal.unit,
    status: goal.status,
    priority: goal.priority || "P1",
    targetDate: goal.targetDate ?? "",
    lifecycleStageKey: goal.lifecycleStageKey ?? "",
    parentId: goal.parentId ?? "",
    sortOrder: String(goal.sortOrder),
    requirementIds: goal.links
      .filter((link) => link.targetKind === "requirement")
      .map((link) => link.targetId),
    itemIds: goal.links.filter((link) => link.targetKind === "item").map((link) => link.targetId),
  };
}

/** 把草稿转成创建输入；空的可选字段一律省略或传 null，不写哨兵值。 */
type DraftResult<T> = { ok: true; value: T } | { ok: false; message: string };

function toCreateInput(draft: GoalDraft, capabilities: GoalManagementCapabilities): DraftResult<ProjectGoalInput> {
  const target = parseOptionalNumber(draft.targetValue, "目标值");
  if (!target.ok) return target;
  const current = parseOptionalNumber(draft.currentValue, "当前值");
  if (!current.ok) return current;
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      title: draft.title,
      note: draft.note,
      kind: draft.kind as ProjectGoalInput["kind"],
      metric: draft.metric,
      // 非法数字在这里已经被拦下：绝不把 NaN 序列化成 null。
      targetValue: target.value,
      currentValue: current.value,
      unit: draft.unit,
      status: draft.status as ProjectGoalInput["status"],
      priority: draft.priority,
      targetDate: draft.targetDate || null,
      ...(capabilities.gameLifecycleStage ? { lifecycleStageKey: draft.lifecycleStageKey } : {}),
      parentId: draft.parentId === "" ? null : draft.parentId,
      // 新增时留空 = 由后端追加到末尾（null），不是 0。
      sortOrder: sort.value,
      ...(capabilities.playerRequirements ? { requirementIds: draft.requirementIds } : {}),
      ...(capabilities.productionItems ? { itemIds: draft.itemIds } : {}),
    },
  };
}

function toPatch(draft: GoalDraft, expectedRevision: number, capabilities: GoalManagementCapabilities): DraftResult<ProjectGoalPatch> {
  const target = parseOptionalNumber(draft.targetValue, "目标值");
  if (!target.ok) return target;
  const current = parseOptionalNumber(draft.currentValue, "当前值");
  if (!current.ok) return current;
  const sort = parseSortOrder(draft.sortOrder);
  if (!sort.ok) return sort;
  return {
    ok: true,
    value: {
      expectedRevision,
      title: draft.title,
      note: draft.note,
      kind: draft.kind as ProjectGoalPatch["kind"],
      metric: draft.metric,
      // 空输入 = 显式清空（null）；非空非法值上面已拒绝。
      targetValue: target.value,
      currentValue: current.value,
      unit: draft.unit,
      status: draft.status as ProjectGoalPatch["status"],
      priority: draft.priority,
      targetDate: draft.targetDate || null,
      ...(capabilities.gameLifecycleStage ? { lifecycleStageKey: draft.lifecycleStageKey } : {}),
      parentId: draft.parentId === "" ? null : draft.parentId,
      ...(capabilities.playerRequirements ? { requirementIds: draft.requirementIds } : {}),
      ...(capabilities.productionItems ? { itemIds: draft.itemIds } : {}),
      // 编辑时留空 = 保持当前排序：补丁不带 sortOrder，不再写死成 0。
      ...(sort.value == null ? {} : { sortOrder: sort.value }),
    },
  };
}

/** 计算目标的缩进层级（仅用于展示层级，不改数据）。 */
function goalDepths(goals: readonly ProjectHubGoal[]): Map<string, number> {
  const byId = new Map(goals.map((goal) => [goal.id, goal]));
  const depths = new Map<string, number>();
  for (const goal of goals) {
    let depth = 0;
    let cursor = goal.parentId;
    const seen = new Set<string>([goal.id]);
    while (cursor && byId.has(cursor) && !seen.has(cursor) && depth < 16) {
      seen.add(cursor);
      depth += 1;
      cursor = byId.get(cursor)?.parentId ?? null;
    }
    depths.set(goal.id, depth);
  }
  return depths;
}

/** 进度只在目标值 / 当前值都存在且目标值 > 0 时计算；不用具假数字撑页面。 */
function goalProgress(goal: ProjectHubGoal): { percent: number; label: string } | null {
  if (goal.targetValue == null || goal.currentValue == null || goal.targetValue <= 0) return null;
  const percent = Math.max(0, Math.min(100, (goal.currentValue / goal.targetValue) * 100));
  const unit = goal.unit ? ` ${goal.unit}` : "";
  return { percent, label: `${goal.currentValue}/${goal.targetValue}${unit}` };
}

function formatNumber(value: number | null): string {
  if (value == null) return "未记录";
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function stageLabel(key: string): string {
  if (!key) return "";
  return GAME_LIFECYCLE_STAGE_LABELS[key] ?? key;
}

function linkKindLabel(kind: string): string {
  if (kind === "requirement") return "玩家需求";
  if (kind === "item") return "制作事项";
  return kind;
}

export interface GoalsSectionProps {
  projectId: string;
  goals: readonly ProjectHubGoal[];
  capabilities: GoalManagementCapabilities;
  readOnly: boolean;
  onNotice: (kind: GoalNoticeKind, text: string) => void;
  onChanged: () => Promise<void> | void;
  compact?: boolean;
  /** 嵌入开发空间「结构化目标」卡片内：不重复筛选条，渲染紧凑进度项。 */
  embedded?: boolean;
}

export default function GoalsSection(props: GoalsSectionProps) {
  const { projectId, capabilities } = props;
  return <ScopedGoalsSection key={JSON.stringify([projectId, capabilities.gameLifecycleStage,
    capabilities.playerRequirements, capabilities.productionItems])} {...props} />;
}

function ScopedGoalsSection({
  projectId,
  goals,
  capabilities,
  readOnly,
  onNotice,
  onChanged,
  compact = false,
  embedded = false,
}: GoalsSectionProps) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [priorityFilter, setPriorityFilter] = useState("all");
  const [editor, setEditor] = useState<{ mode: "create" } | { mode: "edit"; goal: ProjectHubGoal } | null>(
    null,
  );
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [draft, setDraft] = useState<GoalDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [quickBusyId, setQuickBusyId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProjectHubGoal | null>(null);
  const [candidates, setCandidates] = useState(EMPTY_CANDIDATES);
  const candidatesSeq = useRef({ requirement: 0, item: 0 });
  useEffect(() => () => {
    candidatesSeq.current.requirement += 1;
    candidatesSeq.current.item += 1;
  }, []);

  const depths = useMemo(() => goalDepths(goals), [goals]);
  const visible = useMemo(
    () =>
      goals.filter((goal) => {
        if (statusFilter !== "all" && goal.status !== statusFilter) return false;
        if (priorityFilter !== "all" && goal.priority !== priorityFilter) return false;
        return matchesQuery([goal.title, goal.note, goal.metric, goal.unit], query);
      }),
    [goals, query, statusFilter, priorityFilter],
  );

  const loadCandidates = useCallback(async (source: CandidateSource) => {
    if (source === "requirement" ? !capabilities.playerRequirements : !capabilities.productionItems) return;
    const seq = ++candidatesSeq.current[source];
    setCandidates((current) => ({ ...current, [source]: { status: "loading" } }));
    const settle = (result: CandidateState) => {
      if (seq === candidatesSeq.current[source]) {
        setCandidates((current) => ({ ...current, [source]: result }));
      }
    };
    try {
      if (source === "requirement") {
        const page = await listRequirements(projectId);
        settle({ status: "ready", rows: page.requirements, complete: page.requirements.length === page.total });
      } else {
        const page = await workspaceItemList(projectId);
        settle({ status: "ready", rows: page.items, complete: true });
      }
    } catch (cause) {
      settle({ status: "error", message: errorMessage(cause) });
    }
  }, [projectId, capabilities.playerRequirements, capabilities.productionItems]);

  function openCandidates() {
    void loadCandidates("requirement");
    void loadCandidates("item");
  }

  const createFocus = useCreateFocus(editor?.mode === "create", saving);
  const openCreate = (event: React.MouseEvent<HTMLButtonElement>) => {
    if (editor?.mode === "edit" || !createFocus.begin(event.currentTarget)) return;
    setFormError(null);
    setDraft(emptyDraft());
    setEditor({ mode: "create" });
    openCandidates();
  };

  const openEdit = (goal: ProjectHubGoal) => {
    setFormError(null);
    setDraft(draftFromGoal(goal));
    setEditor({ mode: "edit", goal });
    openCandidates();
  };

  const closeEditor = () => {
    if (saving) return;
    setEditor(null);
    setFormError(null);
  };

  const submit = async () => {
    if (!editor || saving) return;
    // 先做本地数值校验：非法数字不得提交，更不得序列化成 null 误清空目标值。
    const payload =
      editor.mode === "create"
        ? toCreateInput(draft, capabilities)
        : toPatch(draft, editor.goal.revision, capabilities);
    if (!payload.ok) {
      setFormError(payload.message);
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      if (editor.mode === "create") {
        await projectHubGoalCreate(projectId, payload.value as ProjectGoalInput);
        onNotice("ok", "已新增目标");
      } else {
        await projectHubGoalUpdate(projectId, editor.goal.id, payload.value as ProjectGoalPatch);
        onNotice("ok", "已保存目标修改");
      }
      if (editor.mode === "create") createFocus.saved();
      setEditor(null);
      await onChanged();
    } catch (cause) {
      // 失败保留草稿，不静默丢弃用户输入。
      setFormError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  /** 行内快速改状态 / 优先级：与表单同一命令、同一乐观并发令牌。 */
  const quickUpdate = async (
    goal: ProjectHubGoal,
    patch: Omit<ProjectGoalPatch, "expectedRevision">,
    message: string,
  ) => {
    if (quickBusyId) return;
    setQuickBusyId(goal.id);
    try {
      await projectHubGoalUpdate(projectId, goal.id, { ...patch, expectedRevision: goal.revision });
      onNotice("ok", message);
      await onChanged();
    } catch (cause) {
      onNotice("error", `更新目标失败：${errorMessage(cause)}`);
    } finally {
      setQuickBusyId(null);
    }
  };

  const confirmDelete = async () => {
    if (!pendingDelete || saving) return;
    setSaving(true);
    try {
      const outcome = await projectHubGoalDelete(
        projectId,
        pendingDelete.id,
        pendingDelete.revision,
      );
      setPendingDelete(null);
      onNotice(
        "ok",
        outcome.cascadedChildren > 0
          ? `已删除目标及其 ${outcome.cascadedChildren} 个子目标`
          : "已删除目标",
      );
      await onChanged();
    } catch (cause) {
      onNotice("error", `删除目标失败：${errorMessage(cause)}`);
    } finally {
      setSaving(false);
    }
  };

  const toggleLink = (field: "requirementIds" | "itemIds", id: string) => {
    const next = draft[field].includes(id)
      ? draft[field].filter((value) => value !== id)
      : [...draft[field], id];
    setDraft({ ...draft, [field]: next });
  };

  const renderLinkPicker = (field: "requirementIds" | "itemIds", kind: CandidateSource) => {
    const selected = draft[field];
    const state = candidates[kind];
    const rows = state.status === "ready" ? state.rows : [];
    const unavailableIds = selected.filter((id) => !rows.some((row) => row.id === id));
    const label = linkKindLabel(kind);
    return (
      <div className="pm-field pm-field-wide">
        <span>关联{label}</span>
        <div className="pm-goal-link-picker" role="group" aria-label={`关联${label}`}>
          {state.status === "loading" ? <span className="ws-meta" role="status">正在读取{label}候选…</span> : null}
          {state.status === "error" ? (
            <div>
              <p className="ws-meta" role="alert">{label}候选读取失败：{state.message}</p>
              <button type="button" className="ws-btn ws-btn-quiet" disabled={saving}
                onClick={() => void loadCandidates(kind)}>重试读取{label}</button>
            </div>
          ) : null}
          {state.status === "ready" && state.complete && rows.length === 0 ? (
            <span className="ws-meta">本项目还没有{label}。</span>
          ) : null}
          {state.status === "ready" && !state.complete ? (
            <span className="ws-meta">当前只显示部分候选，未列出的关联不会自动移除。</span>
          ) : null}
          {rows.map((row) => (
            <label key={row.id} className="pm-goal-link-option">
              <input type="checkbox" checked={selected.includes(row.id)} disabled={saving}
                onChange={() => toggleLink(field, row.id)} />
              <span>{row.title}</span>
            </label>
          ))}
          {unavailableIds.map((id) => {
            const missing = state.status === "ready" && state.complete;
            const prior = editor?.mode === "edit"
              ? editor.goal.links.find((link) => link.targetKind === kind && link.targetId === id)?.title
              : undefined;
            return (
              <label key={id} className={`pm-goal-link-option${missing ? " is-orphan" : ""}`}>
                <input type="checkbox" checked disabled={saving} onChange={() => toggleLink(field, id)} />
                <span>{missing ? "来源已删除" : (prior ?? "已选关联") + "（尚未核对）"}（{id.slice(0, 8)}）</span>
              </label>
            );
          })}
        </div>
        <span className="ws-meta">弱引用：来源删除后不会自动清除，可在这里取消关联。</span>
      </div>
    );
  };

  const renderExpandedDetail = (goal: ProjectHubGoal) => {
    const backlinks = goal.links.filter((link) =>
      (link.targetKind === "requirement" && capabilities.playerRequirements)
      || (link.targetKind === "item" && capabilities.productionItems));
    return (
      <div className="pm-goal-detail" role="group" aria-label={`目标详情：${goal.title}`}>
        {goal.note ? <p className="pm-goal-detail-note">{goal.note}</p> : null}
        <dl className="pm-goal-facts">
          <div><dt>衡量指标</dt><dd>{goal.metric || "未设置"}</dd></div>
          <div><dt>当前 / 目标</dt><dd>{formatNumber(goal.currentValue)} / {formatNumber(goal.targetValue)}{goal.unit ? ` ${goal.unit}` : ""}</dd></div>
          <div><dt>目标日期</dt><dd>{goal.targetDate || "未设置"}</dd></div>
        </dl>
        {(capabilities.playerRequirements || capabilities.productionItems) && backlinks.length > 0 ? (
          <p className="ws-meta">已关联来源 {backlinks.length} 项</p>
        ) : null}
      </div>
    );
  };

  return (
    <section className={`pm-section pm-structured-goals${embedded ? " pm-goal-embedded" : ""}`} aria-label="结构化目标">
      <div className="pm-section-head">
        <h3>
          <Target size={14} aria-hidden="true" /> 结构化目标
        </h3>
        {!readOnly && (!compact || goals.length > 0) ? (
          <button ref={createFocus.header} type="button" className="ws-btn" disabled={editor?.mode === "edit" || saving} onClick={openCreate}>
            <Plus size={12} aria-hidden="true" /> 新增目标
          </button>
        ) : readOnly && embedded ? <span className="ws-meta">只读</span> : null}
      </div>

      {embedded && goals.length > 0 ? (
        <ul className="pm-goal-embedded-list">
          {goals.map((goal) => {
            const progress = goalProgress(goal);
            const percent = progress ? Math.round(progress.percent) : 0;
            const expanded = expandedId === goal.id;
            return (
              <li key={goal.id} className="pm-goal-embedded-item">
                <div className="pm-goal-embedded-row">
                  <button type="button" className="pm-goal-embedded-title" aria-expanded={expanded}
                    aria-label={`查看目标详情：${goal.title}`} onClick={() => setExpandedId(expanded ? null : goal.id)}>
                    {goal.title}
                  </button>
                  <span className="pm-goal-embedded-pct">{progress ? `${percent}%` : "未记录"}</span>
                  {!readOnly ? (
                    <>
                      <button type="button" className="ws-btn ws-btn-quiet pm-goal-edit"
                        aria-label={`编辑目标：${goal.title}`} disabled={Boolean(editor)}
                        onClick={() => openEdit(goal)}>
                        <Pencil size={12} aria-hidden="true" />
                      </button>
                      <button type="button" className="ws-btn ws-btn-quiet pm-goal-delete"
                        aria-label={`删除目标：${goal.title}`} disabled={Boolean(editor)}
                        onClick={() => setPendingDelete(goal)}>
                        <Trash2 size={12} aria-hidden="true" />
                      </button>
                    </>
                  ) : null}
                </div>
                {progress ? (
                  <div className="pm-goal-embedded-track" aria-label={`目标进度 ${percent}%`}>
                    <span style={{ width: `${percent}%` }} />
                  </div>
                ) : null}
                <div className="pm-goal-embedded-sub">
                  {goal.note || (progress ? progress.label : goalStatusLabel(goal.status))}
                </div>
                {expanded ? renderExpandedDetail(goal) : null}
              </li>
            );
          })}
        </ul>
      ) : goals.length === 0 ? (
        !editor && (
          <WorkspaceState
            kind="no-data"
            title="还没有结构化目标"
            hint="把项目目标拆成可衡量、可跟踪的条目；每个目标可以设置优先级、目标日期、衡量指标和当前进度。"
            density="inline"
            action={
              readOnly ? undefined : (
                <button ref={createFocus.empty} type="button" className="ws-btn" onClick={openCreate}>
                  新增第一个目标
                </button>
              )
            }
            testId="pm-goals-empty"
          />
        )
      ) : (
        <>
          <div className="pm-filters">
            <label className="pm-filter">
              <span>搜索</span>
              <input
                type="search"
                className="ws-input"
                value={query}
                placeholder="标题、说明或指标"
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <div className="pm-filter">
              <span>状态</span>
              <Select
                block
                ariaLabel="按状态筛选目标"
                value={statusFilter}
                options={[
                  { value: "all", label: "全部状态" },
                  ...PROJECT_GOAL_STATUSES.map((status) => ({
                    value: status,
                    label: goalStatusLabel(status),
                  })),
                ]}
                onChange={setStatusFilter}
              />
            </div>
            <div className="pm-filter">
              <span>优先级</span>
              <Select
                block
                ariaLabel="按优先级筛选目标"
                value={priorityFilter}
                options={[
                  { value: "all", label: "全部优先级" },
                  ...PROJECT_GOAL_PRIORITIES.map((priority) => ({
                    value: priority,
                    label: priority,
                  })),
                ]}
                onChange={setPriorityFilter}
              />
            </div>
          </div>

          {visible.length === 0 ? (
            <WorkspaceState
              kind="no-results"
              title="没有符合筛选条件的目标"
              hint="筛选无结果不等于没有目标。"
              density="inline"
              action={
                <button
                  type="button"
                  className="ws-btn ws-btn-quiet"
                  onClick={() => {
                    setQuery("");
                    setStatusFilter("all");
                    setPriorityFilter("all");
                  }}
                >
                  清空筛选
                </button>
              }
              testId="pm-goals-filtered-empty"
            />
          ) : (
            <ul className="pm-list pm-goal-list">
              {visible.map((goal) => {
                const progress = goalProgress(goal);
                const expanded = expandedId === goal.id;
                const backlinks = goal.links.filter((link) =>
                  (link.targetKind === "requirement" && capabilities.playerRequirements)
                  || (link.targetKind === "item" && capabilities.productionItems));
                return (
                  <li
                    key={goal.id}
                    className="pm-goal-item pm-goal-row"
                    style={{ paddingInlineStart: `calc(var(--space-2) * ${depths.get(goal.id) ?? 0})` }}
                  >
                    <span className={`ws-badge ${goal.status === "achieved" ? "ws-badge-available" : ""}`}>
                      {goalStatusLabel(goal.status)}
                    </span>
                    <span className="ws-badge ws-badge-soft" aria-label={`优先级 ${goal.priority}`}>
                      {goal.priority || "P1"}
                    </span>
                    <button
                      type="button"
                      className="ws-flex pm-goal-title pm-goal-toggle"
                      aria-expanded={expanded}
                      aria-label={`${expanded ? "收起" : "查看"}目标详情：${goal.title}`}
                      onClick={() => setExpandedId(expanded ? null : goal.id)}
                    >
                      <span className="pm-ellipsis">{goal.title}</span>
                      {goal.kind === "subgoal" ? (
                        <span className="ws-meta"> · {goalKindLabel(goal.kind)}</span>
                      ) : null}
                      {capabilities.gameLifecycleStage && goal.lifecycleStageKey ? (
                        <span className="ws-meta"> · {stageLabel(goal.lifecycleStageKey)}</span>
                      ) : null}
                      {expanded ? (
                        <ChevronUp size={12} aria-hidden="true" />
                      ) : (
                        <ChevronDown size={12} aria-hidden="true" />
                      )}
                    </button>
                    {progress ? (
                      <span className="pm-goal-progress" aria-label={`目标进度 ${Math.round(progress.percent)}%`}>
                        <span className="pm-goal-progress-track">
                          <span
                            className="pm-goal-progress-fill"
                            style={{ width: `${Math.max(2, progress.percent)}%` }}
                          />
                        </span>
                        <span className="ws-meta">{progress.label}</span>
                      </span>
                    ) : (
                      <span className="ws-meta pm-goal-progress-empty">未记录当前值</span>
                    )}
                    {goal.targetDate ? <span className="ws-meta">{goal.targetDate}</span> : null}
                    {!readOnly ? (
                      <>
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet pm-goal-edit"
                          aria-label={`编辑目标：${goal.title}`}
                          disabled={Boolean(editor)}
                          onClick={() => openEdit(goal)}
                        >
                          <Pencil size={12} aria-hidden="true" /> 编辑
                        </button>
                        <button
                          type="button"
                          className="ws-btn ws-btn-quiet pm-goal-delete"
                          aria-label={`删除目标：${goal.title}`}
                          onClick={() => setPendingDelete(goal)}
                        >
                          <Trash2 size={12} aria-hidden="true" /> 删除
                        </button>
                      </>
                    ) : null}

                    {expanded ? (
                      <div className="pm-goal-detail" role="group" aria-label={`目标详情：${goal.title}`}>
                        {goal.note ? <p className="pm-goal-detail-note">{goal.note}</p> : null}
                        <dl className="pm-goal-facts">
                          <div>
                            <dt>衡量指标</dt>
                            <dd>{goal.metric || "未设置"}</dd>
                          </div>
                          <div>
                            <dt>当前 / 目标</dt>
                            <dd>
                              {formatNumber(goal.currentValue)} / {formatNumber(goal.targetValue)}
                              {goal.unit ? ` ${goal.unit}` : ""}
                            </dd>
                          </div>
                          <div>
                            <dt>目标日期</dt>
                            <dd>{goal.targetDate || "未设置"}</dd>
                          </div>
                          {capabilities.gameLifecycleStage && <div>
                            <dt>研发阶段</dt>
                            <dd>{stageLabel(goal.lifecycleStageKey) || "未关联"}</dd>
                          </div>}
                          <div>
                            <dt>创建</dt>
                            <dd>{goal.createdAt ? goal.createdAt.slice(0, 10) : "未知"}</dd>
                          </div>
                          <div>
                            <dt>更新</dt>
                            <dd>{goal.updatedAt ? goal.updatedAt.slice(0, 10) : "未知"}</dd>
                          </div>
                        </dl>

                        {(capabilities.playerRequirements || capabilities.productionItems) && <div className="pm-goal-detail-links">
                          <span className="ws-meta">关联（{backlinks.length}）</span>
                          {backlinks.length === 0 ? (
                            <span className="ws-meta">尚未关联来源。</span>
                          ) : (
                            <ul className="pm-list">
                              {backlinks.map((link) => (
                                <li key={`${link.targetKind}-${link.targetId}`}>
                                  <span className="ws-badge ws-badge-soft">
                                    {linkKindLabel(link.targetKind)}
                                  </span>
                                  <span className={link.title ? "ws-flex" : "ws-flex ws-meta"}>
                                    {link.title || "来源已删除"}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>}

                        {!readOnly ? (
                          <div className="pm-goal-quick" role="group" aria-label={`目标快捷操作：${goal.title}`}>
                            <span className="ws-meta">优先级</span>
                            <Select
                              block={false}
                              ariaLabel={`调整优先级：${goal.title}`}
                              value={goal.priority || "P1"}
                              disabled={quickBusyId === goal.id}
                              options={PROJECT_GOAL_PRIORITIES.map((priority) => ({
                                value: priority,
                                label: priority,
                              }))}
                              onChange={(priority) =>
                                void quickUpdate(goal, { priority }, `已把「${goal.title}」优先级调整为 ${priority}`)
                              }
                            />
                            {goal.status !== "achieved" ? (
                              <button
                                type="button"
                                className="ws-btn"
                                disabled={quickBusyId === goal.id}
                                onClick={() => void quickUpdate(goal, { status: "achieved" }, `已达成目标「${goal.title}」`)}
                              >
                                标记达成
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="ws-btn"
                                disabled={quickBusyId === goal.id}
                                onClick={() => void quickUpdate(goal, { status: "active" }, `已重新激活目标「${goal.title}」`)}
                              >
                                重新激活
                              </button>
                            )}
                            {goal.status !== "dropped" ? (
                              <button
                                type="button"
                                className="ws-btn ws-btn-quiet"
                                disabled={quickBusyId === goal.id}
                                onClick={() => void quickUpdate(goal, { status: "dropped" }, `已放弃目标「${goal.title}」`)}
                              >
                                放弃
                              </button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}

      {editor ? (
        <div className="pm-form" role="group" aria-label={editor.mode === "create" ? "新增目标" : "编辑目标"}>
          <h4>{editor.mode === "create" ? "新增目标" : `编辑目标：${editor.goal.title}`}</h4>
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>目标标题</span>
              <input
                ref={createFocus.first}
                className="ws-input"
                value={draft.title}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, title: event.target.value })}
              />
            </label>
            <div className="pm-field">
              <span>目标类型</span>
              <Select
                block
                ariaLabel="目标类型"
                value={draft.kind}
                disabled={saving}
                options={PROJECT_GOAL_KINDS.map((kind) => ({ value: kind, label: goalKindLabel(kind) }))}
                onChange={(kind) => setDraft({ ...draft, kind })}
              />
            </div>
            <div className="pm-field">
              <span>状态</span>
              <Select
                block
                ariaLabel="目标状态"
                value={draft.status}
                disabled={saving}
                options={PROJECT_GOAL_STATUSES.map((status) => ({
                  value: status,
                  label: goalStatusLabel(status),
                }))}
                onChange={(status) => setDraft({ ...draft, status })}
              />
            </div>
            <div className="pm-field">
              <span>优先级</span>
              <Select
                block
                ariaLabel="目标优先级"
                value={draft.priority}
                disabled={saving}
                options={PROJECT_GOAL_PRIORITIES.map((priority) => ({ value: priority, label: priority }))}
                onChange={(priority) => setDraft({ ...draft, priority })}
              />
            </div>
            {capabilities.gameLifecycleStage && <div className="pm-field">
              <span>研发阶段</span>
              <Select
                block
                ariaLabel="关联研发阶段"
                value={draft.lifecycleStageKey}
                disabled={saving}
                options={[
                  { value: "", label: "不关联" },
                  ...GAME_LIFECYCLE_STAGES.map((stage) => ({
                    value: stage,
                    label: stageLabel(stage),
                  })),
                ]}
                onChange={(lifecycleStageKey) => setDraft({ ...draft, lifecycleStageKey })}
              />
              <span className="ws-meta">研发生命周期阶段状态的唯一来源是生命周期页。</span>
            </div>}
            <div className="pm-field">
              <span>目标日期</span>
              <DatePicker
                value={draft.targetDate}
                ariaLabel="目标日期"
                onChange={(targetDate) => setDraft({ ...draft, targetDate })}
              />
            </div>
            <div className="pm-field">
              <span>父目标</span>
              <Select
                block
                ariaLabel="父目标"
                value={draft.parentId}
                disabled={saving}
                options={[
                  { value: "", label: "无（顶层目标）" },
                  ...goals
                    .filter((goal) => editor.mode === "create" || goal.id !== editor.goal.id)
                    .map((goal) => ({ value: goal.id, label: goal.title })),
                ]}
                onChange={(parentId) => setDraft({ ...draft, parentId })}
              />
            </div>
            <label className="pm-field">
              <span>排序</span>
              <input
                className="ws-input"
                type="number"
                min={0}
                step={1}
                value={draft.sortOrder}
                disabled={saving}
                placeholder={editor.mode === "create" ? "留空自动排到末尾" : "留空保持当前排序"}
                onChange={(event) => setDraft({ ...draft, sortOrder: event.target.value })}
              />
              <span className="ws-meta">
                {editor.mode === "create"
                  ? "留空会追加到末尾，不是排到第 0 位。"
                  : "留空保持当前排序；填写整数才会改变排序。"}
              </span>
            </label>
            <label className="pm-field">
              <span>衡量指标</span>
              <input
                className="ws-input"
                value={draft.metric}
                disabled={saving}
                placeholder="例如：完成字数"
                onChange={(event) => setDraft({ ...draft, metric: event.target.value })}
              />
            </label>
            <label className="pm-field">
              <span>目标值</span>
              <input
                className="ws-input"
                type="number"
                min={0}
                step={0.01}
                value={draft.targetValue}
                disabled={saving}
                placeholder="留空表示清空目标值"
                onChange={(event) => setDraft({ ...draft, targetValue: event.target.value })}
              />
              <span className="ws-meta">只能填有限的非负数字；留空 = 清空该目标值。</span>
            </label>
            <label className="pm-field">
              <span>当前值</span>
              <input
                className="ws-input"
                type="number"
                min={0}
                step={0.01}
                value={draft.currentValue}
                disabled={saving}
                placeholder="留空表示尚未记录"
                onChange={(event) => setDraft({ ...draft, currentValue: event.target.value })}
              />
              <span className="ws-meta">与目标值一起决定进度；缺任一值时不显示百分比。</span>
            </label>
            <label className="pm-field">
              <span>单位</span>
              <input
                className="ws-input"
                value={draft.unit}
                disabled={saving}
                placeholder="例如：万字"
                onChange={(event) => setDraft({ ...draft, unit: event.target.value })}
              />
            </label>
            <label className="pm-field pm-field-wide">
              <span>说明</span>
              <textarea
                className="ws-input"
                rows={2}
                value={draft.note}
                disabled={saving}
                onChange={(event) => setDraft({ ...draft, note: event.target.value })}
              />
            </label>
            {capabilities.playerRequirements && renderLinkPicker("requirementIds", "requirement")}
            {capabilities.productionItems && renderLinkPicker("itemIds", "item")}
          </div>
          {formError ? (
            <p className="pm-form-error" role="alert">
              {formError}
            </p>
          ) : null}
          <div className="pm-form-actions">
            <button type="button" className="ws-btn ws-btn-primary" disabled={saving} onClick={() => void submit()}>
              {saving ? "保存中…" : editor.mode === "create" ? "创建目标" : "保存修改"}
            </button>
            <button type="button" className="ws-btn ws-btn-quiet" disabled={saving} onClick={closeEditor}>
              取消
            </button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        busy={saving}
        title="删除这个目标？"
        detail={
          <>
            {pendingDelete?.title}
            {" · "}
            删除会同时删除它的全部子目标；项目本身不受影响。
          </>
        }
        confirmLabel="确认删除"
        onCancel={() => {
          if (!saving) setPendingDelete(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </section>
  );
}
