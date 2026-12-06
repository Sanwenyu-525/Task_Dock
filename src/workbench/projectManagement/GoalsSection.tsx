/**
 * 结构化项目目标维护（目标与计划子视图的「结构化目标」区块）。
 *
 * 复用既有 `project_goals` 数据，不新建目标表；项目根目标不在这里编辑
 * （唯一入口是项目设置）。
 *
 * 状态区分：加载中由父组件负责；本组件只处理「有数据 / 空集合 / 读取失败 / 只读」。
 */

import { useMemo, useState } from "react";
import { Pencil, Plus, Target, Trash2 } from "lucide-react";

import {
  projectHubGoalCreate,
  projectHubGoalDelete,
  projectHubGoalUpdate,
  type ProjectGoalInput,
  type ProjectGoalPatch,
  type ProjectHubGoal,
} from "../../lib/bridge";
import {
  PROJECT_GOAL_KINDS,
  PROJECT_GOAL_STATUSES,
} from "../../lib/contracts/models";
import { errorMessage } from "../../lib/errors";
import { ConfirmDialog, Select, WorkspaceState } from "../../components/ui";
import { goalKindLabel, goalStatusLabel, matchesQuery } from "./labels";
import { parseOptionalNumber, parseSortOrder } from "./numericInput";

export type GoalNoticeKind = "ok" | "error" | "info";

interface GoalDraft {
  title: string;
  note: string;
  kind: string;
  metric: string;
  targetValue: string;
  unit: string;
  status: string;
  parentId: string;
  sortOrder: string;
}

function emptyDraft(): GoalDraft {
  return {
    title: "",
    note: "",
    kind: "goal",
    metric: "",
    targetValue: "",
    unit: "",
    status: "active",
    parentId: "",
    sortOrder: "",
  };
}

function draftFromGoal(goal: ProjectHubGoal): GoalDraft {
  return {
    title: goal.title,
    note: goal.note,
    kind: goal.kind,
    metric: goal.metric,
    targetValue: goal.targetValue == null ? "" : String(goal.targetValue),
    unit: goal.unit,
    status: goal.status,
    parentId: goal.parentId ?? "",
    sortOrder: String(goal.sortOrder),
  };
}

/** 把草稿转成创建输入；空的可选字段一律省略或传 null，不写哨兵值。 */
type DraftResult<T> = { ok: true; value: T } | { ok: false; message: string };

function toCreateInput(draft: GoalDraft): DraftResult<ProjectGoalInput> {
  const target = parseOptionalNumber(draft.targetValue, "目标值");
  if (!target.ok) return target;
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
      unit: draft.unit,
      status: draft.status as ProjectGoalInput["status"],
      parentId: draft.parentId === "" ? null : draft.parentId,
      // 新增时留空 = 由后端追加到末尾（null），不是 0。
      sortOrder: sort.value,
    },
  };
}

function toPatch(draft: GoalDraft, expectedRevision: number): DraftResult<ProjectGoalPatch> {
  const target = parseOptionalNumber(draft.targetValue, "目标值");
  if (!target.ok) return target;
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
      unit: draft.unit,
      status: draft.status as ProjectGoalPatch["status"],
      parentId: draft.parentId === "" ? null : draft.parentId,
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

export interface GoalsSectionProps {
  projectId: string;
  goals: readonly ProjectHubGoal[];
  readOnly: boolean;
  onNotice: (kind: GoalNoticeKind, text: string) => void;
  onChanged: () => Promise<void> | void;
}

export default function GoalsSection({
  projectId,
  goals,
  readOnly,
  onNotice,
  onChanged,
}: GoalsSectionProps) {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [editor, setEditor] = useState<{ mode: "create" } | { mode: "edit"; goal: ProjectHubGoal } | null>(null);
  const [draft, setDraft] = useState<GoalDraft>(emptyDraft);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<ProjectHubGoal | null>(null);

  const depths = useMemo(() => goalDepths(goals), [goals]);
  const visible = useMemo(
    () =>
      goals.filter((goal) => {
        if (statusFilter !== "all" && goal.status !== statusFilter) return false;
        return matchesQuery([goal.title, goal.note, goal.metric, goal.unit], query);
      }),
    [goals, query, statusFilter],
  );

  const openCreate = () => {
    setFormError(null);
    setDraft(emptyDraft());
    setEditor({ mode: "create" });
  };

  const openEdit = (goal: ProjectHubGoal) => {
    setFormError(null);
    setDraft(draftFromGoal(goal));
    setEditor({ mode: "edit", goal });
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
        ? toCreateInput(draft)
        : toPatch(draft, editor.goal.revision);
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
      setEditor(null);
      await onChanged();
    } catch (cause) {
      // 失败保留草稿，不静默丢弃用户输入。
      setFormError(errorMessage(cause));
    } finally {
      setSaving(false);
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

  return (
    <section className="pm-section" aria-label="结构化目标">
      <div className="pm-section-head">
        <h3>
          <Target size={14} aria-hidden="true" /> 结构化目标
        </h3>
        {!readOnly ? (
          <button type="button" className="ws-btn" onClick={openCreate}>
            <Plus size={12} aria-hidden="true" /> 新增目标
          </button>
        ) : null}
      </div>

      {goals.length === 0 ? (
        <WorkspaceState
          kind="no-data"
          title="还没有结构化目标"
          hint="把项目目标拆成可衡量、可跟踪的条目；每个目标可以设置父目标、衡量指标与状态。"
          density="inline"
          action={
            readOnly ? undefined : (
              <button type="button" className="ws-btn" onClick={openCreate}>
                新增第一个目标
              </button>
            )
          }
          testId="pm-goals-empty"
        />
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
                  }}
                >
                  清空筛选
                </button>
              }
              testId="pm-goals-filtered-empty"
            />
          ) : (
            <ul className="pm-list pm-goal-list">
              {visible.map((goal) => (
                <li
                  key={goal.id}
                  className="pm-goal-item"
                  style={{ paddingInlineStart: `calc(var(--space-2) * ${depths.get(goal.id) ?? 0})` }}
                >
                  <span className={`ws-badge ${goal.status === "achieved" ? "ws-badge-available" : ""}`}>
                    {goalStatusLabel(goal.status)}
                  </span>
                  <span className="ws-flex pm-goal-title">
                    {goal.title}
                    {goal.kind === "subgoal" ? (
                      <span className="ws-meta"> · {goalKindLabel(goal.kind)}</span>
                    ) : null}
                  </span>
                  {goal.metric ? (
                    <span className="ws-meta pm-goal-metric">
                      指标：{goal.metric}
                      {goal.targetValue == null ? "" : ` ${goal.targetValue}`}
                      {goal.unit ? ` ${goal.unit}` : ""}
                    </span>
                  ) : null}
                  {goal.note ? <span className="ws-meta pm-ellipsis pm-goal-note">{goal.note}</span> : null}
                  {!readOnly ? (
                    <>
                      <button
                        type="button"
                        className="ws-btn ws-btn-quiet pm-goal-edit"
                        aria-label={`编辑目标：${goal.title}`}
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
                </li>
              ))}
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
