/**
 * 「项目目标概览」：项目基本目标在项目管理页面内直接编辑。
 *
 * 唯一事实来源是项目根聚合（`workspace_projects`）：本组件只调用
 * `planning_update_project_root`，携带读取时的 `project.revision` 做乐观并发；
 * 名称/描述/目标日期的镜像列由后端在同一事务内同步到计划容器（ADR-0011）。
 *
 * 不覆盖其他页面未保存的修改：版本冲突时保留本页草稿并明确提示重新读取，
 * 不静默覆盖；归档项目只读。
 */

import { useState } from "react";
import { AlertTriangle, Pencil, Target } from "lucide-react";

import { DatePicker, Select, WorkspaceState } from "../../components/ui";
import {
  planningUpdateProjectRoot,
  type ProjectHubProjectSummary,
} from "../../lib/bridge";
import { errorMessage } from "../../lib/errors";
import { formatLocalizedDateTime } from "../../i18n/format";
import { KIND_OPTIONS } from "../projectPanelText";

export type ProjectBasicsNotice = (kind: "ok" | "error" | "info", text: string) => void;

interface Props {
  project: ProjectHubProjectSummary;
  goalCount: number;
  achievedGoalCount: number;
  risks: readonly string[];
  readOnly: boolean;
  onNotice: ProjectBasicsNotice;
  onChanged: () => Promise<void> | void;
  onOpenSettings?: () => void;
}

const STATUS_OPTIONS = [
  { value: "active", label: "进行中" },
  { value: "archived", label: "已归档" },
] as const;

function kindLabel(kind: string): string {
  return KIND_OPTIONS.find((option) => option.value === kind)?.label ?? kind;
}

export default function ProjectBasicsEditor({
  project,
  goalCount,
  achievedGoalCount,
  risks,
  readOnly,
  onNotice,
  onChanged,
  onOpenSettings,
}: Props) {
  const [editing, setEditing] = useState(false);
  const [goal, setGoal] = useState(project.goal);
  const [description, setDescription] = useState(project.description);
  const [targetDate, setTargetDate] = useState(project.targetDate ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startEdit = () => {
    setGoal(project.goal);
    setDescription(project.description);
    setTargetDate(project.targetDate ?? "");
    setError(null);
    setEditing(true);
  };

  const cancelEdit = () => {
    if (saving) return;
    setEditing(false);
    setError(null);
  };

  const save = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const outcome = await planningUpdateProjectRoot(project.id, {
        goal,
        description,
        target_date: targetDate || null,
        expected_project_revision: project.revision,
      });
      if (outcome.project.id !== project.id) {
        throw new Error("保存结果与当前项目不一致，请重新读取");
      }
      setEditing(false);
      onNotice("ok", "已保存项目目标资料");
      await onChanged();
    } catch (cause) {
      // 保留草稿：失败不丢用户输入，也不假装保存成功。
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="pm-section pm-project-basics" aria-label="项目目标概览" data-testid="pm-project-basics">
      <div className="pm-section-head">
        <h3>
          <Target size={14} aria-hidden="true" /> 项目目标概览
        </h3>
        {!readOnly ? (
          <button
            type="button"
            className="ws-btn"
            onClick={editing ? cancelEdit : startEdit}
            disabled={saving}
          >
            <Pencil size={12} aria-hidden="true" /> {editing ? "取消编辑" : "编辑目标资料"}
          </button>
        ) : (
          <span className="ws-badge ws-badge-unavailable">只读</span>
        )}
      </div>

      {editing ? (
        <div className="pm-form pm-basics-form" role="group" aria-label="编辑项目目标资料">
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>项目目标</span>
              <input
                className="ws-input"
                value={goal}
                disabled={saving}
                placeholder="这个项目最终要实现什么"
                onChange={(event) => setGoal(event.target.value)}
              />
            </label>
            <div className="pm-field pm-field-wide">
              <span>项目愿景与描述</span>
              <textarea
                className="ws-input"
                rows={3}
                value={description}
                disabled={saving}
                placeholder="项目愿景、核心玩法与差异点"
                onChange={(event) => setDescription(event.target.value)}
              />
            </div>
            <div className="pm-field">
              <span>目标日期</span>
              <DatePicker
                value={targetDate}
                ariaLabel="项目目标日期"
                disabled={saving}
                onChange={setTargetDate}
              />
            </div>
            <div className="pm-field">
              <span>项目状态</span>
              <Select
                block
                ariaLabel="项目生命周期状态"
                value={project.status}
                disabled
                options={STATUS_OPTIONS.map((option) => ({ ...option }))}
                onChange={() => undefined}
              />
              <span className="ws-meta">归档/恢复在项目设置中操作。</span>
            </div>
          </div>
          {error ? (
            <p className="pm-form-error" role="alert">
              保存失败：{error}
              <button
                type="button"
                className="ws-btn ws-btn-quiet"
                disabled={saving}
                onClick={() => void onChanged()}
              >
                重新读取快照
              </button>
            </p>
          ) : null}
          <div className="pm-form-actions">
            <button
              type="button"
              className="ws-btn ws-btn-primary"
              disabled={saving}
              onClick={() => void save()}
            >
              {saving ? "保存中…" : "保存目标资料"}
            </button>
            <button type="button" className="ws-btn ws-btn-quiet" disabled={saving} onClick={cancelEdit}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pm-basics-hero">
            <div>
              <span className="ws-meta">项目目标</span>
              <p className="pm-basics-goal">{project.goal || "还没有写项目目标"}</p>
            </div>
            <div className="pm-basics-stats" aria-label="目标统计">
              <div>
                <strong>{goalCount}</strong>
                <span className="ws-meta">结构化目标</span>
              </div>
              <div>
                <strong>{achievedGoalCount}</strong>
                <span className="ws-meta">已达成</span>
              </div>
              <div>
                <strong>{project.targetDate || "未设置"}</strong>
                <span className="ws-meta">目标日期</span>
              </div>
            </div>
          </div>

          <div className="ws-fact-list">
            <div className="ws-fact">
              <span>项目愿景</span>
              <span className="ws-path" data-tip={project.description || undefined}>
                {project.description || "未填写"}
              </span>
            </div>
            <div className="ws-fact">
              <span>项目名称</span>
              <strong>{project.name}</strong>
            </div>
            <div className="ws-fact">
              <span>项目类型</span>
              <strong>{kindLabel(project.kind)}</strong>
            </div>
            <div className="ws-fact">
              <span>项目状态</span>
              <strong>{project.status === "archived" ? "已归档（只读）" : "进行中"}</strong>
            </div>
            <div className="ws-fact">
              <span>最后更新</span>
              <strong>{formatLocalizedDateTime(project.updatedAt) || "未知"}</strong>
            </div>
          </div>

          <div className="pm-risk-block" aria-label="当前主要风险">
            <span className="ws-meta">
              <AlertTriangle size={12} aria-hidden="true" /> 当前主要风险
            </span>
            {risks.length === 0 ? (
              <span className="ws-meta">暂无阻塞项（快照未派生风险）。</span>
            ) : (
              <ul className="pm-list warn">
                {risks.slice(0, 5).map((risk) => (
                  <li key={risk}>{risk}</li>
                ))}
              </ul>
            )}
          </div>

          {onOpenSettings ? (
            <p className="ws-meta pm-basics-settings-link">
              项目路径、成员与数据安全在
              <button type="button" className="ws-btn ws-btn-quiet" onClick={onOpenSettings}>
                项目设置
              </button>
              管理。
            </p>
          ) : null}
        </>
      )}

      {!editing && readOnly ? (
        <WorkspaceState
          kind="prerequisite"
          title="项目已归档，目标资料只读"
          hint="恢复项目后才能继续编辑目标资料。"
          density="inline"
        />
      ) : null}
    </section>
  );
}
