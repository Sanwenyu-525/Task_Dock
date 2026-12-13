/**
 * 计划阶段 / 里程碑的本页维护（目标与计划子视图）。
 *
 * 数据模型复用 `planning_milestones`（v78）：
 * - `kind='phase'` 是**项目计划阶段**（执行安排），不是游戏研发生命周期阶段；
 * - `kind='milestone'` 通过 `phase_id` 归属某个计划阶段。
 *
 * 名称/说明/日期/归属的编辑走 `planning_create/update/delete_milestone`；
 * 本组件不新建规划表，也不复制 PlanningWorkspace 的阶段编辑器；
 * 功能拆分仍在「编辑阶段与功能」里完成。
 */

import { useRef, useState } from "react";
import { CircleDashed, Pencil, Plus, Trash2 } from "lucide-react";

import { DatePicker, ConfirmDialog } from "../../components/ui";
import {
  planningCreateMilestone,
  planningDeleteMilestone,
  planningUpdateMilestone,
  type PlanningMilestoneInput,
  type PlanningMilestonePatch,
  type ProjectHubMilestone,
  type ProjectHubPhase,
} from "../../lib/bridge";
import { errorMessage, normalizeError } from "../../lib/errors";

type Notice = (kind: "ok" | "error" | "info", text: string) => void;

interface PhaseDraft {
  name: string;
  description: string;
  startDate: string;
  targetDate: string;
}

interface MilestoneDraft {
  name: string;
  description: string;
  targetDate: string;
}

function emptyPhaseDraft(): PhaseDraft {
  return { name: "", description: "", startDate: "", targetDate: "" };
}

function emptyMilestoneDraft(): MilestoneDraft {
  return { name: "", description: "", targetDate: "" };
}

function phaseDraftFrom(phase: ProjectHubPhase): PhaseDraft {
  return { name: phase.name, description: phase.description, startDate: phase.startDate ?? "", targetDate: phase.targetDate ?? "" };
}

function milestoneDraftFrom(milestone: ProjectHubMilestone): MilestoneDraft {
  return { name: milestone.name, description: milestone.description, targetDate: milestone.targetDate ?? "" };
}

/** Untouched fields follow the latest version; a deliberate empty string is still an edit. */
function rebaseDraft<T extends PhaseDraft | MilestoneDraft>(base: T, draft: T, latest: T): T {
  const rebased = { ...latest };
  for (const key of Object.keys(draft) as (keyof T)[]) {
    if (draft[key] !== base[key]) rebased[key] = draft[key];
  }
  return rebased;
}

/** 阶段列表底部的「新增阶段」入口 + 页内表单。 */
export function PhaseCreateAction({
  planId,
  readOnly,
  onChanged,
  onNotice,
}: {
  planId: string | null;
  readOnly: boolean;
  onChanged: () => Promise<void> | void;
  onNotice: Notice;
}) {
  const submitting = useRef(false);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PhaseDraft>(emptyPhaseDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (readOnly) return null;
  if (!planId) {
    return <p className="ws-meta">当前项目还没有激活计划，无法新增阶段。</p>;
  }

  const submit = async () => {
    if (submitting.current || readOnly) return;
    if (!draft.name.trim()) {
      setError("阶段名称不能为空");
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const input: PlanningMilestoneInput = {
        name: draft.name.trim(),
        description: draft.description,
        kind: "phase",
        start_date: draft.startDate || null,
        target_date: draft.targetDate || null,
      };
      await planningCreateMilestone(planId, input);
      onNotice("ok", `已新增计划阶段「${draft.name.trim()}」`);
      setDraft(emptyPhaseDraft());
      setOpen(false);
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  return (
    <div className="pm-phase-create">
      {open ? (
        <div className="pm-form" role="group" aria-label="新增计划阶段">
          <h4>新增计划阶段</h4>
          <p className="ws-meta">
            计划阶段是为实现项目目标而制定的执行安排，与「研发生命周期」的阶段是两套对象。
          </p>
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>阶段名称</span>
              <input
                className="ws-input"
                value={draft.name}
                disabled={busy}
                placeholder="例如：垂直切片"
                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
              />
            </label>
            <div className="pm-field">
              <span>开始日期</span>
              <DatePicker
                value={draft.startDate}
                ariaLabel="阶段开始日期"
                disabled={busy}
                onChange={(startDate) => setDraft({ ...draft, startDate })}
              />
            </div>
            <div className="pm-field">
              <span>目标日期</span>
              <DatePicker
                value={draft.targetDate}
                ariaLabel="阶段目标日期"
                disabled={busy}
                onChange={(targetDate) => setDraft({ ...draft, targetDate })}
              />
            </div>
            <label className="pm-field pm-field-wide">
              <span>阶段目标 / 说明</span>
              <textarea
                className="ws-input"
                rows={2}
                value={draft.description}
                disabled={busy}
                placeholder="这个阶段要交付什么"
                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
              />
            </label>
          </div>
          {error ? (
            <p className="pm-form-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="pm-form-actions">
            <button type="button" className="ws-btn ws-btn-primary" disabled={busy} onClick={() => void submit()}>
              {busy ? "创建中…" : "创建阶段"}
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={busy}
              onClick={() => {
                setOpen(false);
                setDraft(emptyPhaseDraft());
                setError(null);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : (
        <button type="button" className="ws-btn ws-btn-quiet" onClick={() => setOpen(true)}>
          <Plus size={12} aria-hidden="true" /> 新增阶段
        </button>
      )}
    </div>
  );
}

/** 当前阶段详情里的阶段编辑 / 删除，以及阶段下里程碑的新增、编辑、删除。 */
export function PhaseDetailActions({
  planId,
  phase,
  milestones,
  readOnly,
  onChanged,
  onNotice,
}: {
  planId: string | null;
  phase: ProjectHubPhase;
  milestones: readonly ProjectHubMilestone[];
  readOnly: boolean;
  onChanged: () => Promise<void> | void;
  onNotice: Notice;
}) {
  const submitting = useRef(false);
  const [editingPhase, setEditingPhase] = useState(false);
  const [phaseBase, setPhaseBase] = useState<ProjectHubPhase>();
  const [conflict, setConflict] = useState(false);
  const [refreshingConflict, setRefreshingConflict] = useState(false);
  const [phaseDraft, setPhaseDraft] = useState<PhaseDraft>(emptyPhaseDraft);
  const [milestoneEditor, setMilestoneEditor] = useState<
    | { mode: "create" }
    | { mode: "edit"; milestone: ProjectHubMilestone }
    | null
  >(null);
  const [milestoneDraft, setMilestoneDraft] = useState<MilestoneDraft>(emptyMilestoneDraft);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    { kind: "phase" | "milestone"; id: string; title: string; revision: number } | null
  >(null);

  const startPhaseEdit = () => {
    setPhaseBase(phase);
    setConflict(false);
    setPhaseDraft(phaseDraftFrom(phase));
    setError(null);
    setEditingPhase(true);
  };

  const savePhase = async () => {
    if (submitting.current || readOnly || !planId || conflict || phaseBase?.revision == null) return;
    if (!phaseDraft.name.trim()) {
      setError("阶段名称不能为空");
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      const patch: PlanningMilestonePatch = {
        name: phaseDraft.name.trim(),
        description: phaseDraft.description,
        start_date: phaseDraft.startDate || null,
        target_date: phaseDraft.targetDate || null,
      };
      await planningUpdateMilestone(phase.id, patch, phaseBase.revision);
      onNotice("ok", "已保存阶段修改");
      setEditingPhase(false);
      await onChanged();
    } catch (cause) {
      const failure = normalizeError(cause);
      setError(failure.message);
      setConflict(failure.code === "CONFLICT");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const submitMilestone = async () => {
    if (submitting.current || readOnly || !planId || conflict || !milestoneEditor) return;
    if (!milestoneDraft.name.trim()) {
      setError("里程碑名称不能为空");
      return;
    }
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      if (milestoneEditor?.mode === "edit") {
        await planningUpdateMilestone(milestoneEditor.milestone.id, {
          name: milestoneDraft.name.trim(),
          description: milestoneDraft.description,
          target_date: milestoneDraft.targetDate || null,
        }, milestoneEditor.milestone.revision);
        onNotice("ok", "已保存里程碑修改");
      } else {
        const input: PlanningMilestoneInput = {
          name: milestoneDraft.name.trim(),
          description: milestoneDraft.description,
          kind: "milestone",
          phase_id: phase.id,
          target_date: milestoneDraft.targetDate || null,
        };
        await planningCreateMilestone(planId, input);
        onNotice("ok", `已新增里程碑「${milestoneDraft.name.trim()}」`);
      }
      setMilestoneEditor(null);
      setMilestoneDraft(emptyMilestoneDraft());
      await onChanged();
    } catch (cause) {
      const failure = normalizeError(cause);
      setError(failure.message);
      setConflict(failure.code === "CONFLICT");
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (submitting.current || readOnly || !pendingDelete) return;
    submitting.current = true;
    setBusy(true);
    setError(null);
    try {
      await planningDeleteMilestone(pendingDelete.id, pendingDelete.revision);
      onNotice(
        "ok",
        pendingDelete.kind === "phase"
          ? `已删除计划阶段「${pendingDelete.title}」，其里程碑已解除阶段归属`
          : `已删除里程碑「${pendingDelete.title}」`,
      );
      setPendingDelete(null);
      await onChanged();
    } catch (cause) {
      const failure = normalizeError(cause);
      if (failure.code === "CONFLICT") {
        setPendingDelete(null);
        onNotice("error", `删除失败：${failure.message}。请重新读取列表后再选择删除。`);
      } else {
        onNotice("error", `删除失败：${failure.message}`);
      }
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  };

  const openMilestoneEditor = (milestone?: ProjectHubMilestone) => {
    setError(null);
    setConflict(false);
    if (milestone) {
      setMilestoneDraft(milestoneDraftFrom(milestone));
      setMilestoneEditor({ mode: "edit", milestone });
    } else {
      setMilestoneDraft(emptyMilestoneDraft());
      setMilestoneEditor({ mode: "create" });
    }
  };

  const milestoneBeingEdited = milestoneEditor?.mode === "edit" ? milestoneEditor.milestone : undefined;
  const latestMilestone = milestoneBeingEdited ? milestones.find(({ id }) => id === milestoneBeingEdited.id) : undefined;
  const latestObject = editingPhase ? phase : latestMilestone;
  const baseRevision = editingPhase ? phaseBase?.revision : milestoneBeingEdited?.revision;
  const latestAvailable = latestObject?.revision != null && latestObject.revision !== baseRevision;
  const readNewRevision = async () => {
    if (submitting.current) return;
    submitting.current = true;
    setRefreshingConflict(true);
    try {
      await onChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      submitting.current = false;
      setRefreshingConflict(false);
    }
  };
  const conflictActions = conflict ? (
    <div className="pm-form-actions">
      <span className="ws-meta">草稿已保留。重新读取后对照当前值，再决定是否继续保存。</span>
      <button type="button" className="ws-btn" disabled={busy || refreshingConflict} onClick={() => void readNewRevision()}>
        {refreshingConflict ? "重新读取中…" : "重新读取版本"}
      </button>
      {latestAvailable && latestObject && (
        <>
          <p className="ws-meta">
            当前计划内容：{latestObject.name} · {latestObject.description || "无说明"} · 目标 {latestObject.targetDate || "未设置"}
            {"startDate" in latestObject ? ` · 开始 ${latestObject.startDate || "未设置"}` : ""}
          </p>
          <button type="button" className="ws-btn" disabled={busy || refreshingConflict} onClick={() => {
            if (editingPhase && phaseBase) {
              setPhaseDraft(rebaseDraft(phaseDraftFrom(phaseBase), phaseDraft, phaseDraftFrom(phase)));
              setPhaseBase(phase);
            } else if (milestoneBeingEdited && latestMilestone) {
              setMilestoneDraft(rebaseDraft(milestoneDraftFrom(milestoneBeingEdited), milestoneDraft, milestoneDraftFrom(latestMilestone)));
              setMilestoneEditor({ mode: "edit", milestone: latestMilestone });
            } else return;
            setConflict(false);
            setError(null);
          }}>保留草稿并使用当前版本</button>
        </>
      )}
    </div>
  ) : null;
  const editorOpen = editingPhase || milestoneEditor !== null;

  return (
    <div className="pm-phase-actions">
      {!readOnly ? (
        <div className="pm-phase-actions-bar">
          <button type="button" className="ws-btn ws-btn-quiet" onClick={startPhaseEdit} disabled={busy || editorOpen}>
            <Pencil size={12} aria-hidden="true" /> 编辑阶段
          </button>
          <button
            type="button"
            className="ws-btn ws-btn-quiet"
            disabled={busy || editorOpen}
            onClick={() => setPendingDelete({ kind: "phase", id: phase.id, title: phase.name, revision: phase.revision })}
          >
            <Trash2 size={12} aria-hidden="true" /> 删除阶段
          </button>
          <button type="button" className="ws-btn" onClick={() => openMilestoneEditor()} disabled={busy || editorOpen}>
            <Plus size={12} aria-hidden="true" /> 新增里程碑
          </button>
        </div>
      ) : null}

      {!readOnly && editingPhase ? (
        <div className="pm-form" role="group" aria-label={`编辑计划阶段：${phase.name}`}>
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>阶段名称</span>
              <input
                className="ws-input"
                value={phaseDraft.name}
                disabled={busy}
                onChange={(event) => setPhaseDraft({ ...phaseDraft, name: event.target.value })}
              />
            </label>
            <div className="pm-field">
              <span>开始日期</span>
              <DatePicker
                value={phaseDraft.startDate}
                ariaLabel="阶段开始日期"
                disabled={busy}
                onChange={(startDate) => setPhaseDraft({ ...phaseDraft, startDate })}
              />
            </div>
            <div className="pm-field">
              <span>目标日期</span>
              <DatePicker
                value={phaseDraft.targetDate}
                ariaLabel="阶段目标日期"
                disabled={busy}
                onChange={(targetDate) => setPhaseDraft({ ...phaseDraft, targetDate })}
              />
            </div>
            <label className="pm-field pm-field-wide">
              <span>阶段目标 / 说明</span>
              <textarea
                className="ws-input"
                rows={2}
                value={phaseDraft.description}
                disabled={busy}
                onChange={(event) => setPhaseDraft({ ...phaseDraft, description: event.target.value })}
              />
            </label>
          </div>
          {error ? (
            <p className="pm-form-error" role="alert">
              {error}
            </p>
          ) : null}
          {conflictActions}
          <div className="pm-form-actions">
            <button type="button" className="ws-btn ws-btn-primary" disabled={busy || conflict} onClick={() => void savePhase()}>
              {busy ? "保存中…" : "保存阶段"}
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={busy}
              onClick={() => {
                setEditingPhase(false);
                setError(null);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      {milestones.length > 0 ? (
        <ul className="pm-list pm-milestone-list">
          {milestones.map((milestone) => (
            <li key={milestone.id}>
              <CircleDashed size={12} aria-hidden="true" />
              <span className="ws-flex">{milestone.name}</span>
              {milestone.targetDate ? <span className="ws-meta">{milestone.targetDate}</span> : null}
              {!readOnly ? (
                <>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label={`编辑里程碑：${milestone.name}`}
                    disabled={busy || editorOpen}
                    onClick={() => openMilestoneEditor(milestone)}
                  >
                    <Pencil size={12} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="ws-btn ws-btn-quiet"
                    aria-label={`删除里程碑：${milestone.name}`}
                    disabled={busy || editorOpen}
                    onClick={() => setPendingDelete({ kind: "milestone", id: milestone.id, title: milestone.name, revision: milestone.revision })}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="ws-meta">该阶段还没有关联里程碑。里程碑用于标记阶段内的关键交付节点。</p>
      )}

      {!readOnly && milestoneEditor ? (
        <div className="pm-form" role="group" aria-label={milestoneEditor.mode === "create" ? "新增里程碑" : "编辑里程碑"}>
          <h4>{milestoneEditor.mode === "create" ? "新增里程碑" : `编辑里程碑：${milestoneEditor.milestone.name}`}</h4>
          <div className="pm-form-grid">
            <label className="pm-field pm-field-wide">
              <span>里程碑名称</span>
              <input
                className="ws-input"
                value={milestoneDraft.name}
                disabled={busy}
                placeholder="例如：可玩关卡完成"
                onChange={(event) => setMilestoneDraft({ ...milestoneDraft, name: event.target.value })}
              />
            </label>
            <div className="pm-field">
              <span>目标日期</span>
              <DatePicker
                value={milestoneDraft.targetDate}
                ariaLabel="里程碑目标日期"
                disabled={busy}
                onChange={(targetDate) => setMilestoneDraft({ ...milestoneDraft, targetDate })}
              />
            </div>
            <label className="pm-field pm-field-wide">
              <span>说明</span>
              <textarea
                className="ws-input"
                rows={2}
                value={milestoneDraft.description}
                disabled={busy}
                onChange={(event) => setMilestoneDraft({ ...milestoneDraft, description: event.target.value })}
              />
            </label>
          </div>
          {error ? (
            <p className="pm-form-error" role="alert">
              {error}
            </p>
          ) : null}
          {conflictActions}
          <div className="pm-form-actions">
            <button type="button" className="ws-btn ws-btn-primary" disabled={busy || conflict} onClick={() => void submitMilestone()}>
              {busy ? "保存中…" : milestoneEditor.mode === "create" ? "创建里程碑" : "保存修改"}
            </button>
            <button
              type="button"
              className="ws-btn ws-btn-quiet"
              disabled={busy}
              onClick={() => {
                setMilestoneEditor(null);
                setError(null);
              }}
            >
              取消
            </button>
          </div>
        </div>
      ) : null}

      <ConfirmDialog
        open={!readOnly && pendingDelete !== null}
        busy={busy}
        title={pendingDelete?.kind === "phase" ? "删除这个计划阶段？" : "删除这个里程碑？"}
        detail={
          pendingDelete?.kind === "phase" ? (
            <>
              {pendingDelete.title}
              {" · "}
              阶段下的里程碑会解除阶段归属但不会删除；阶段内功能仍保留在计划里。此操作不可撤销。
            </>
          ) : (
            <>
              {pendingDelete?.title}
              {" · "}
              删除后，关联功能会解除该里程碑归属，功能本身不删除。
            </>
          )
        }
        confirmLabel="确认删除"
        onCancel={() => {
          if (!busy) setPendingDelete(null);
        }}
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
