/**
 * 当前计划 ↔ 结构化目标关联（GPM-01 / v165）。
 *
 * 关系唯一事实来源是 `project_plan_goal_links`：这里只整体替换目标 ID 集合，
 * 不复制目标标题、状态或进度；展示时按快照中的目标行现查。
 */

import { useEffect, useRef, useState } from "react";
import { Link2, Pencil } from "lucide-react";

import { projectHubPlanGoalsSet, type ProjectHubGoal } from "../../lib/bridge";
import { errorMessage, normalizeError } from "../../lib/errors";

const STATUS_TEXT: Record<string, string> = {
  active: "进行中",
  achieved: "已达成",
  dropped: "已放弃",
};

const MAX_LINKS = 50;

interface Props {
  projectId: string;
  planId: string;
  goals: readonly ProjectHubGoal[];
  selectedIds: readonly string[] | undefined;
  readOnly: boolean;
  onNotice: (kind: "ok" | "error" | "info", text: string) => void;
  onChanged: () => Promise<void>;
}

export default function PlanGoalLinks({
  projectId,
  planId,
  goals,
  selectedIds,
  readOnly,
  onNotice,
  onChanged,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [baseline, setBaseline] = useState<string[] | null>(null);
  const [conflict, setConflict] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const busy = useRef(false);
  const mounted = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const linked = goals.filter((goal) => selectedIds?.includes(goal.id));
  const linkedOrDraft = editing && !conflict
    ? goals.filter((goal) => selected.includes(goal.id))
    : linked;

  function begin() {
    if (readOnly || !selectedIds || busy.current) return;
    setBaseline([...selectedIds]);
    setSelected([...selectedIds]);
    setConflict(false);
    setError(null);
    setEditing(true);
  }

  function toggle(id: string) {
    if (readOnly || busy.current) return;
    if (!conflict) setError(null);
    setSelected((current) =>
      current.includes(id)
        ? current.filter((value) => value !== id)
        : current.length >= MAX_LINKS
          ? current
          : [...current, id],
    );
  }

  function cancel() {
    if (busy.current) return;
    setEditing(false);
    setBaseline(null);
    setConflict(false);
    setError(null);
  }

  async function save() {
    if (busy.current || readOnly || !baseline || conflict) return;
    busy.current = true;
    setSaving(true);
    setError(null);
    try {
      const saved = await projectHubPlanGoalsSet(projectId, planId, baseline, selected);
      if (!mounted.current) return;
      setEditing(false);
      onNotice("ok", `已更新计划关联目标（${saved.length} 个）`);
      await onChanged();
    } catch (cause) {
      // 保存失败保留草稿，不关闭编辑器，也不假装成功。
      if (mounted.current) {
        const issue = normalizeError(cause);
        setConflict(issue.code === "CONFLICT");
        setError(issue.message);
      }
    } finally {
      busy.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  async function refreshConflict() {
    if (busy.current) return;
    busy.current = true;
    setRefreshing(true);
    try {
      await onChanged();
    } catch (cause) {
      if (mounted.current) setError(errorMessage(cause));
    } finally {
      busy.current = false;
      if (mounted.current) setRefreshing(false);
    }
  }

  return (
    <section className="pm-plan-goals" aria-label="计划关联目标">
      <div className="pm-plan-goals-head">
        <h4>
          <Link2 size={13} aria-hidden="true" /> 关联目标（{linked.length}）
        </h4>
        {!readOnly ? (
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            disabled={saving || refreshing || (!editing && !selectedIds)}
            onClick={editing ? cancel : begin}
          >
            <Pencil size={12} aria-hidden="true" /> {editing ? "取消关联编辑" : "编辑关联"}
          </button>
        ) : null}
      </div>

      {!editing && !selectedIds ? (
        <p className="ws-meta">关联目标尚未读取，刷新项目后再编辑。</p>
      ) : linkedOrDraft.length === 0 ? (
        <p className="ws-meta">
          {goals.length === 0
            ? "还没有结构化目标；先在上方新增目标，再把计划要推进的目标关联进来。"
            : "当前计划还没有关联目标，编辑关联后可在这里看到目标状态与优先级。"}
        </p>
      ) : (
        <ul className="pm-plan-goal-list" aria-label={editing && !conflict ? "关联草稿" : "当前关联目标"}>
          {linkedOrDraft.map((goal) => (
            <li key={goal.id} className="pm-plan-goal-chip">
              <span className="ws-badge ws-badge-soft">{goal.priority}</span>
              <span className="ws-flex" title={goal.note || undefined}>{goal.title}</span>
              <span className="ws-meta">{STATUS_TEXT[goal.status] ?? goal.status}</span>
            </li>
          ))}
        </ul>
      )}

      {editing ? (
        <div className="pm-plan-goal-picker" role="group" aria-label="编辑计划关联目标">
          {goals.length === 0 ? (
            <p className="ws-meta">还没有可关联的结构化目标。</p>
          ) : (
            <ul className="pm-plan-goal-options">
              {goals.map((goal) => {
                const checked = selected.includes(goal.id);
                const full = !checked && selected.length >= MAX_LINKS;
                return (
                  <li key={goal.id}>
                    <label className="pm-plan-goal-option">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={saving || refreshing || readOnly || full}
                        aria-label={`关联目标：${goal.title}`}
                        onChange={() => toggle(goal.id)}
                      />
                      <span className="ws-flex">{goal.title}</span>
                      <span className="ws-badge ws-badge-soft">{goal.priority}</span>
                      <span className="ws-meta">{STATUS_TEXT[goal.status] ?? goal.status}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          <p className="ws-meta">最多关联 {MAX_LINKS} 个目标；保存会整体替换当前计划的关联集合。</p>
          {error ? (
            <p className="pm-form-error" role="alert">
              保存失败：{error}
            </p>
          ) : null}
          {conflict ? (
            <p className="ws-meta">草稿仍在。刷新后请核对当前关联，取消本次编辑后重新选择，不会自动覆盖他人的修改。</p>
          ) : null}
          <div className="pm-form-actions">
            {conflict ? (
              <button type="button" className="ws-btn ws-btn-quiet" disabled={refreshing} onClick={() => void refreshConflict()}>
                {refreshing ? "刷新中…" : "刷新当前关联"}
              </button>
            ) : null}
            <button
              type="button"
              className="ws-btn ws-btn-primary"
              disabled={saving || refreshing || readOnly || conflict}
              onClick={() => void save()}
            >
              {saving ? "保存中…" : "保存关联"}
            </button>
            <button type="button" className="ws-btn ws-btn-quiet" disabled={saving || refreshing} onClick={cancel}>
              取消
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
