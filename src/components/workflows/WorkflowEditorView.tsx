//! 工作流编辑器（页面内编辑态）：名称 / 描述 + 步骤编排（增删改、上下移、单步启停、失败策略）。
//!
//! 由工作流列表页切换进入，不再使用 Dialog：不新开窗口、不铺全局遮罩，
//! 列表与编辑器共用内容区的单一滚动容器。保存成功后由调用方回到列表。
//!
//! 保存：编辑 = workflow_save（元信息 + 步骤单事务），新建 = workflow_create（同样原子）。
//! 任一失败整体回滚并保留全部输入，不会出现步骤已落库、界面只报失败的部分成功。
//! 目标与快照选项由后端列表提供（导航目标 / 工作现场快照），前端不拼路径。
//! 「添加步骤」复用统一 `Select`（内部 Popover：锚定、翻转、边界收敛与层级由基础组件负责）。

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AppWindow,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  FolderOpen,
  Globe,
  Layers,
  ListPlus,
  Loader2,
  MonitorUp,
  Trash2,
} from "lucide-react";
import {
  WORKFLOW_STEP_TYPE_LABELS,
  scenarioList,
  workflowCreate,
  workflowSave,
  type WorkflowDetail,
  type WorkflowOnError,
  type WorkflowStepInput,
  type WorkflowStepParams,
  type WorkflowStepType,
} from "../../lib/bridge";
import { navListTargets, type NavTarget } from "../../lib/navigation";
import { workspaceList, type ScenarioSummary, type SnapshotSummary } from "../../lib/bridge";
import { Combobox, DateTimePicker, Select } from "../ui";
import ContextHelpButton from "../help/ContextHelpButton";
import { errText } from "../../store/useWorkflowsStore";
import { useTabGuard } from "../../lib/tabGuard";
import type { WorkflowTemplate } from "./templates";

/** 编辑器内的步骤草稿。 */
interface EditorStep {
  id: string;
  step_type: WorkflowStepType;
  params: WorkflowStepParams;
  enabled: boolean;
  on_error: WorkflowOnError;
}

interface EditorForm {
  name: string;
  description: string;
  steps: EditorStep[];
}

const STEP_TYPE_OPTIONS: { value: WorkflowStepType; label: string }[] = (
  Object.keys(WORKFLOW_STEP_TYPE_LABELS) as WorkflowStepType[]
).map((t) => ({
  value: t,
  label: WORKFLOW_STEP_TYPE_LABELS[t],
}));

/** 六种动作的图标（步骤行使用，选择器仍用统一 Select 文本项）。 */
const STEP_ICONS: Record<WorkflowStepType, typeof AppWindow> = {
  open_app: AppWindow,
  open_url: Globe,
  open_path: FolderOpen,
  create_task: ListPlus,
  restore_workspace: MonitorUp,
  enter_scene: Layers,
};

const ON_ERROR_OPTIONS = [
  { value: "stop" as WorkflowOnError, label: "失败后停止" },
  { value: "continue" as WorkflowOnError, label: "失败后继续" },
];

const PRIORITY_OPTIONS = [
  { value: "0", label: "P0 紧急" },
  { value: "1", label: "P1 高" },
  { value: "2", label: "P2 普通" },
  { value: "3", label: "P3 低" },
];

function newStep(step_type: WorkflowStepType): EditorStep {
  return { id: crypto.randomUUID(), step_type, params: {}, enabled: true, on_error: "stop" };
}

function buildForm(workflow: WorkflowDetail | null, template: WorkflowTemplate | null | undefined): EditorForm {
  if (workflow) {
    return {
      name: workflow.name,
      description: workflow.description,
      steps: workflow.steps.map((s) => ({
        id: s.id,
        step_type: s.step_type,
        params: { ...s.params },
        enabled: s.enabled,
        on_error: s.on_error,
      })),
    };
  }
  if (template) {
    return {
      name: template.name,
      description: template.description,
      steps: template.steps.map((s) => ({ ...s, params: { ...s.params } })),
    };
  }
  return { name: "", description: "", steps: [] };
}

/** 步骤是否满足本地必填项（保存前校验；后端仍会复核引用存在性）。 */
export function stepDraftError(s: EditorStep): string | null {
  switch (s.step_type) {
    case "open_app":
    case "open_url":
    case "open_path":
      if (!s.params.target_id) return "请选择导航目标";
      return null;
    case "create_task":
      if (!s.params.title?.trim()) return "请填写任务标题";
      return null;
    case "restore_workspace":
      if (!s.params.snapshot_id) return "请选择工作现场快照";
      return null;
    case "enter_scene":
      if (!s.params.scene_id) return "请选择要进入的场景";
      return null;
  }
}

function editorStepToInput(s: EditorStep): WorkflowStepInput {
  const params: WorkflowStepParams = { ...s.params };
  if (s.step_type === "create_task") {
    // 空提醒 → 显式清空（后端把空串当清除）
    if (!params.remind_at) delete params.remind_at;
  }
  return {
    id: s.id,
    step_type: s.step_type,
    params,
    enabled: s.enabled,
    on_error: s.on_error,
  };
}

/** datetime-local 形态的本地值 ↔ RFC3339。 */
function isoToLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  try {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  } catch {
    return "";
  }
}

function localInputToIso(v: string): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export interface WorkflowEditorViewProps {
  /** 编辑的既有工作流；null = 新建。 */
  workflow: WorkflowDetail | null;
  /** 新建时套用的模板（可空）。 */
  template?: WorkflowTemplate | null;
  /** 返回列表（无未保存修改，或用户确认放弃）。 */
  onCancel: () => void;
  /** 保存成功回调（返回保存后的详情）。 */
  onSaved: (detail: WorkflowDetail) => void;
}

export default function WorkflowEditorView({
  workflow,
  template,
  onCancel,
  onSaved,
}: WorkflowEditorViewProps) {
  const [form, setForm] = useState<EditorForm>(() => buildForm(workflow, template));
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** 正在编辑参数的步骤 id（null = 列表态）；模板新建时自动展开首个待配置步骤。 */
  const [editingId, setEditingId] = useState<string | null>(() => {
    if (workflow !== null || !template) return null;
    return buildForm(workflow, template).steps.find((s) => stepDraftError(s))?.id ?? null;
  });
  /** 有未保存修改时，返回入口先给出页内确认条，而不是再叠一层大弹窗。 */
  const [leaveGuard, setLeaveGuard] = useState(false);

  const [targets, setTargets] = useState<NavTarget[] | null>(null);
  const [snapshots, setSnapshots] = useState<SnapshotSummary[] | null>(null);
  const [scenarios, setScenarios] = useState<ScenarioSummary[] | null>(null);
  const [refError, setRefError] = useState<string | null>(null);

  const isCreate = workflow === null;
  const { name, description, steps } = form;

  // 跨主 Tab 切换统一走 store 门禁；保存中拒绝切换，脏时先确认。
  useTabGuard({
    id: "workflow-editor",
    label: isCreate ? "新建工作流" : `编辑工作流「${workflow?.name ?? ""}」`,
    dirty,
    busy,
    discard: onCancel,
  });

  // 同步防重入：状态更新到下一次渲染之间，连点保存不能触发第二次请求。
  const busyRef = useRef(false);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  // 目标 / 快照 / 场景选项：挂载时拉取一次；卸载后到达的响应直接丢弃。
  useEffect(() => {
    let alive = true;
    const failRef = (msg: string) => {
      if (!alive) return;
      setRefError((prev) => (prev ? `${prev}；${msg}` : msg));
    };
    navListTargets()
      .then((next) => {
        if (alive) setTargets(next);
      })
      .catch((e) => failRef(`导航目标加载失败: ${errText(e)}`));
    workspaceList()
      .then((next) => {
        if (alive) setSnapshots(next);
      })
      .catch((e) => failRef(`工作现场快照加载失败: ${errText(e)}`));
    scenarioList()
      .then((next) => {
        if (alive) setScenarios(next);
      })
      .catch((e) => failRef(`场景列表加载失败: ${errText(e)}`));
    return () => {
      alive = false;
    };
  }, []);

  const patchForm = (patch: Partial<EditorForm>) => {
    setDirty(true);
    setForm((prev) => ({ ...prev, ...patch }));
  };

  const updateSteps = (updater: (prev: EditorStep[]) => EditorStep[]) => {
    setDirty(true);
    setForm((prev) => ({ ...prev, steps: updater(prev.steps) }));
  };

  const updateStep = (id: string, patch: Partial<EditorStep>) =>
    updateSteps((prev) => prev.map((s) => (s.id === id ? { ...s, ...patch } : s)));

  const move = (idx: number, dir: -1 | 1) =>
    updateSteps((prev) => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });

  const addStep = (step_type: WorkflowStepType) => {
    const step = newStep(step_type);
    updateSteps((prev) => [...prev, step]);
    // 选完类型直接展开该步的参数配置，并把新卡片滚进可视区
    setEditingId(step.id);
    setLeaveGuard(false);
    const nextFrame =
      typeof requestAnimationFrame === "function"
        ? requestAnimationFrame
        : (cb: FrameRequestCallback) => setTimeout(() => cb(0), 0);
    nextFrame(() => {
      // jsdom 没有 scrollIntoView：可选调用，仅用于真实 WebView 中把新卡片带入视区
      document.getElementById(`wf-step-${step.id}`)?.scrollIntoView?.({ block: "nearest" });
    });
  };

  const removeStep = (id: string) => {
    updateSteps((prev) => prev.filter((x) => x.id !== id));
    setEditingId((prev) => (prev === id ? null : prev));
  };

  const targetOptions = useMemo(() => {
    return (types: NavTarget["target_type"][]) =>
      (targets ?? [])
        .filter((t) => types.includes(t.target_type))
        .map((t) => ({ value: t.id, label: t.display_name || t.id }));
  }, [targets]);

  const snapshotOptions = useMemo(
    () =>
      (snapshots ?? []).map((s) => ({
        value: s.id,
        label: s.name || s.id,
      })),
    [snapshots],
  );
  const scenarioOptions = useMemo(
    () => (scenarios ?? []).map((scene) => ({ value: scene.id, label: scene.name })),
    [scenarios],
  );

  /** 返回列表：有未保存修改时先在页内确认，不弹大窗。 */
  const requestLeave = () => {
    if (busyRef.current) return;
    if (dirty) {
      setLeaveGuard(true);
      return;
    }
    onCancel();
  };

  const discardAndLeave = () => {
    if (busyRef.current) return;
    setLeaveGuard(false);
    onCancel();
  };

  const save = async () => {
    if (busyRef.current) return;
    const trimmed = name.trim();
    if (!trimmed) {
      setError("工作流名称不能为空");
      return;
    }
    for (let i = 0; i < steps.length; i++) {
      const err = stepDraftError(steps[i]);
      if (err) {
        setError(`第 ${i + 1} 步：${err}`);
        setEditingId(steps[i].id);
        return;
      }
    }
    busyRef.current = true;
    setBusy(true);
    setError(null);
    const stepInputs = steps.map(editorStepToInput);
    try {
      let detail: WorkflowDetail;
      if (isCreate) {
        detail = await workflowCreate({ name: trimmed, description: description.trim(), steps: stepInputs });
      } else {
        // 元信息 + 步骤在一次事务内写入；失败整体回滚，界面保留全部输入。
        detail = await workflowSave(workflow.id, trimmed, description.trim(), stepInputs);
      }
      // 卸载（如切换页面）后到达的响应不再回调，避免无效更新
      if (aliveRef.current) onSaved(detail);
    } catch (e) {
      if (aliveRef.current) setError(errText(e));
    } finally {
      busyRef.current = false;
      if (aliveRef.current) setBusy(false);
    }
  };

  return (
    <div className="wf-editor">
      <header className="wf-editor-head">
        <button
          type="button"
          className="icon-btn sm"
          aria-label="返回工作流列表"
          data-tip="返回列表"
          onClick={requestLeave}
          disabled={busy}
        >
          <ArrowLeft size={14} aria-hidden="true" />
        </button>
        <div className="wf-editor-head-main">
          <h2 className="wf-title">{isCreate ? "新建工作流" : "编辑工作流"}</h2>
          <p className="wf-subtitle">
            {isCreate ? "填写名称并添加步骤，保存后回到列表。" : "修改名称、描述与步骤，保存后回到列表。"}
          </p>
        </div>
        {dirty ? (
          <span className="wf-unsaved-badge" role="status">
            未保存
          </span>
        ) : null}
        <ContextHelpButton articleId="help.workflows.one-click" />
      </header>

      {leaveGuard ? (
        <div className="wf-leave-guard" role="alert">
          <span>有未保存的修改，返回列表会丢失这些修改。</span>
          <div className="wf-leave-guard-actions">
            <button type="button" className="btn sm" onClick={() => setLeaveGuard(false)}>
              继续编辑
            </button>
            <button type="button" className="btn sm danger" onClick={discardAndLeave}>
              放弃修改
            </button>
          </div>
        </div>
      ) : null}

      <div className="form-grid">
        <div className="form-field">
          <label className="form-label" htmlFor="wf-name">
            名称
          </label>
          <input
            id="wf-name"
            className="input"
            value={name}
            maxLength={60}
            autoFocus={isCreate}
            onChange={(e) => patchForm({ name: e.target.value })}
            placeholder="例如：进入开发状态"
          />
        </div>
        <div className="form-field">
          <label className="form-label" htmlFor="wf-desc">
            描述
          </label>
          <input
            id="wf-desc"
            className="input"
            value={description}
            maxLength={300}
            onChange={(e) => patchForm({ description: e.target.value })}
            placeholder="一句话说明这个工作流做什么（可选）"
          />
        </div>
      </div>

      <div className="wf-steps-head">
        <span className="form-label">步骤（按顺序执行）</span>
        <div className="wf-steps-actions">
          <Select
            options={STEP_TYPE_OPTIONS}
            value=""
            placeholder="＋ 添加步骤"
            ariaLabel="添加步骤"
            size="sm"
            onChange={addStep}
          />
        </div>
      </div>
      {refError ? <p className="wf-error-text">{refError}</p> : null}

      {steps.length === 0 ? (
        <p className="wf-empty-steps">还没有步骤。可从上方选择动作类型添加，或从列表页的示例模板开始。</p>
      ) : (
        <ol className="wf-steps" aria-label="步骤列表">
          {steps.map((s, idx) => {
            const label = WORKFLOW_STEP_TYPE_LABELS[s.step_type];
            return (
              <li key={s.id} id={`wf-step-${s.id}`} className={`wf-step ${s.enabled ? "" : "is-disabled"}`}>
                <div className="wf-step-row">
                  <span className="wf-step-index">{idx + 1}</span>
                  {(() => {
                    const StepIcon = STEP_ICONS[s.step_type];
                    return (
                      <span className="wf-step-icon" aria-hidden="true">
                        <StepIcon size={14} />
                      </span>
                    );
                  })()}
                  <button
                    type="button"
                    className="wf-step-main"
                    onClick={() => setEditingId(editingId === s.id ? null : s.id)}
                    aria-expanded={editingId === s.id}
                    data-tip="编辑步骤参数"
                  >
                    <span className="wf-step-type">{label}</span>
                    <span className="wf-step-summary">{stepSummary(s, targets, snapshots, scenarios)}</span>
                  </button>
                  {stepDraftError(s) ? (
                    <span className="wf-step-badge is-warn" role="status">待配置</span>
                  ) : null}
                  <div className="wf-step-tools">
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`上移第 ${idx + 1} 步`}
                      disabled={idx === 0}
                      onClick={() => move(idx, -1)}
                    >
                      <ArrowUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`下移第 ${idx + 1} 步`}
                      disabled={idx === steps.length - 1}
                      onClick={() => move(idx, 1)}
                    >
                      <ArrowDown size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="icon-btn sm"
                      aria-label={`删除第 ${idx + 1} 步`}
                      onClick={() => removeStep(s.id)}
                    >
                      <Trash2 size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
                <div className="wf-step-meta">
                  <label className="wf-step-toggle" aria-label={`启用第 ${idx + 1} 步`}>
                    <input
                      type="checkbox"
                      checked={s.enabled}
                      onChange={(e) => updateStep(s.id, { enabled: e.target.checked })}
                    />
                    <span aria-hidden="true">启用</span>
                  </label>
                  <Select
                    options={ON_ERROR_OPTIONS}
                    value={s.on_error}
                    onChange={(v) => updateStep(s.id, { on_error: v })}
                    ariaLabel={`第 ${idx + 1} 步失败策略`}
                    size="sm"
                  />
                </div>
                {editingId === s.id ? (
                  <StepParamsForm
                    step={s}
                    targetOptions={targetOptions}
                    snapshotOptions={snapshotOptions}
                    scenarioOptions={scenarioOptions}
                    targetsLoading={targets === null}
                    snapshotsLoading={snapshots === null}
                    scenariosLoading={scenarios === null}
                    onChange={(params) => updateStep(s.id, { params })}
                  />
                ) : null}
              </li>
            );
          })}
        </ol>
      )}

      {error ? (
        <p className="wf-error-text" role="alert">
          {error}
        </p>
      ) : null}

      <div className="wf-editor-actions">
        <button type="button" className="btn" onClick={requestLeave} disabled={busy}>
          取消
        </button>
        <button type="button" className="btn primary" onClick={() => void save()} disabled={busy}>
          {busy ? <Loader2 size={13} className="spin" aria-hidden="true" /> : null}
          保存
        </button>
      </div>
    </div>
  );
}

/** 步骤参数摘要（列表态一行展示）。 */
function stepSummary(
  s: EditorStep,
  targets: NavTarget[] | null,
  snapshots: SnapshotSummary[] | null,
  scenarios: ScenarioSummary[] | null,
): string {
  switch (s.step_type) {
    case "open_app":
    case "open_url":
    case "open_path": {
      if (!s.params.target_id) return "（待选择目标）";
      const t = targets?.find((x) => x.id === s.params.target_id);
      return t ? t.display_name : s.params.target_id;
    }
    case "create_task": {
      const bits = [s.params.title || "（未命名任务）"];
      if (s.params.remind_at) bits.push("提醒已设置");
      return bits.join(" · ");
    }
    case "restore_workspace": {
      if (!s.params.snapshot_id) return "（待选择快照）";
      const snap = snapshots?.find((x) => x.id === s.params.snapshot_id);
      return snap ? snap.name : s.params.snapshot_id;
    }
    case "enter_scene":
      if (!s.params.scene_id) return "（待选择场景）";
      return scenarios?.find((scene) => scene.id === s.params.scene_id)?.name ?? s.params.scene_id;
  }
}

/** 步骤参数表单（展开态）。 */
function StepParamsForm({
  step,
  targetOptions,
  snapshotOptions,
  scenarioOptions,
  targetsLoading,
  snapshotsLoading,
  scenariosLoading,
  onChange,
}: {
  step: EditorStep;
  targetOptions: (types: NavTarget["target_type"][]) => { value: string; label: string }[];
  snapshotOptions: { value: string; label: string }[];
  scenarioOptions: { value: string; label: string }[];
  targetsLoading: boolean;
  snapshotsLoading: boolean;
  scenariosLoading: boolean;
  onChange: (params: WorkflowStepParams) => void;
}) {
  const p = step.params;
  switch (step.step_type) {
    case "open_app":
    case "open_url":
    case "open_path": {
      const types: NavTarget["target_type"][] =
        step.step_type === "open_app"
          ? ["application"]
          : step.step_type === "open_url"
            ? ["url"]
            : ["file", "directory"];
      const hint =
        step.step_type === "open_app"
          ? "选择应用目标（运行时优先唤醒已有窗口，未运行则按设置启动）"
          : step.step_type === "open_url"
            ? "选择网页目标"
            : "选择文件或目录目标";
      return (
        <div className="wf-step-form">
          <label className="form-label" htmlFor={`tgt-${step.id}`}>
            {hint}
          </label>
          {targetsLoading ? (
            <p className="wf-empty-steps">目标加载中…</p>
          ) : (
            <Combobox
              id={`tgt-${step.id}`}
              value={p.target_id ?? ""}
              options={targetOptions(types)}
              onChange={(v) => onChange({ ...p, target_id: v })}
              placeholder="搜索并选择目标"
              ariaLabel="选择导航目标"
              emptyText="没有匹配的目标；可在「行动」面板先添加导航目标"
            />
          )}
        </div>
      );
    }
    case "create_task": {
      const remindLocal = isoToLocalInput(p.remind_at ?? null);
      return (
        <div className="wf-step-form">
          <div className="form-field">
            <label className="form-label" htmlFor={`ttl-${step.id}`}>
              任务标题
            </label>
            <input
              id={`ttl-${step.id}`}
              className="input"
              value={p.title ?? ""}
              maxLength={200}
              onChange={(e) => onChange({ ...p, title: e.target.value })}
            />
          </div>
          <div className="form-field">
            <label className="form-label" htmlFor={`desc-${step.id}`}>
              描述（可选）
            </label>
            <input
              id={`desc-${step.id}`}
              className="input"
              value={p.description ?? ""}
              maxLength={2000}
              onChange={(e) => onChange({ ...p, description: e.target.value })}
            />
          </div>
          <div className="wf-step-form-row">
            <div className="form-field">
              <span className="form-label">优先级</span>
              <Select
                options={PRIORITY_OPTIONS}
                value={String(p.priority ?? 2)}
                onChange={(v) => onChange({ ...p, priority: Number(v) })}
                ariaLabel="任务优先级"
                size="sm"
              />
            </div>
            <div className="form-field">
              <span className="form-label">提醒时间（可选）</span>
              <DateTimePicker
                value={remindLocal}
                onChange={(v) => onChange({ ...p, remind_at: localInputToIso(v) })}
                onClear={() => onChange({ ...p, remind_at: null })}
                clearable
                ariaLabel="任务提醒时间"
                size="sm"
              />
            </div>
          </div>
          <p className="wf-hint-text">每次运行都会创建一个新任务；重复运行不会复用上次的任务。</p>
        </div>
      );
    }
    case "restore_workspace":
      return (
        <div className="wf-step-form">
          <label className="form-label" htmlFor={`snap-${step.id}`}>
            选择要恢复的工作现场快照（恢复走统一门禁，不会与其他窗口操作抢焦点）
          </label>
          {snapshotsLoading ? (
            <p className="wf-empty-steps">快照加载中…</p>
          ) : snapshotOptions.length === 0 ? (
            <p className="wf-empty-steps">还没有工作现场快照；可在「历史」面板捕获现场后使用本步骤。</p>
          ) : (
            <Combobox
              id={`snap-${step.id}`}
              value={p.snapshot_id ?? ""}
              options={snapshotOptions}
              onChange={(v) => onChange({ ...p, snapshot_id: v })}
              placeholder="搜索并选择快照"
              ariaLabel="选择工作现场快照"
              emptyText="没有匹配的快照"
            />
          )}
        </div>
      );
    case "enter_scene":
      return (
        <div className="wf-step-form">
          <label className="form-label" htmlFor={`scene-${step.id}`}>
            选择要进入的场景（运行时会再次校验场景仍然存在）
          </label>
          {scenariosLoading ? (
            <p className="wf-empty-steps">场景加载中…</p>
          ) : scenarioOptions.length === 0 ? (
            <p className="wf-empty-steps">还没有场景；可在工作流页的「场景工作区」中创建。</p>
          ) : (
            <Combobox
              id={`scene-${step.id}`}
              value={p.scene_id ?? ""}
              options={scenarioOptions}
              onChange={(v) => onChange({ ...p, scene_id: v })}
              placeholder="搜索并选择场景"
              ariaLabel="选择场景"
              emptyText="没有匹配的场景"
            />
          )}
          <p className="wf-hint-text">关联的工作流不会递归启动；现场恢复完成前此步骤会保持运行，取消会传递给恢复操作。</p>
        </div>
      );
  }
}
