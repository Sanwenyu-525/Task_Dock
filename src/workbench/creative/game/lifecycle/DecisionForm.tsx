import { useEffect, useState } from "react";
import Select from "../../../../components/ui/Select";
import { errorMessage } from "../../../../lib/errors";
import type { WorkspaceItem } from "../../../../lib/bridge";
import { workspaceItemList } from "../ipc";
import { stageLabel, type Lifecycle, type LifecycleAction, type Stage } from "./api";

export type DecisionMode = "approve" | "revise" | "iterate";

export default function DecisionForm({ mode, data, busy, disabled, onSave }: {
  mode: DecisionMode; data: Lifecycle; busy: boolean; disabled: boolean; onSave: (action: LifecycleAction) => void;
}) {
  const iteration = mode === "iterate";
  const targets = data.stages.slice(0, data.stages.findIndex((s) => s.id === data.stage) + 1)
    .filter((stage) => stage.id !== "live_ops" && stage.id !== "retired");
  const [target, setTarget] = useState<Stage>(targets.find((s) => s.id === "production")?.id ?? targets[0]?.id ?? "concept");
  const [feedback, setFeedback] = useState("");
  const [itemId, setItemId] = useState("");
  const [items, setItems] = useState<WorkspaceItem[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!iteration) return;
    let live = true;
    workspaceItemList(data.projectId).then((response) => {
      if (live) setItems(response.items.filter((item) => item.status !== "archived"));
    }, (cause) => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [data.projectId, iteration]);
  const feedbackRequired = data.stage === "live_ops";
  const feedbackOptions = data.evidence.filter((row) => row.iteration === data.iteration && row.kind === "feedback" && (!feedbackRequired || row.stage === "live_ops"));
  const [feedbackById, setFeedbackById] = useState(false);
  const submitLabel = iteration ? "开始新迭代" : mode === "revise" ? "记录返工决定" : data.gate.reviewLabel;
  return <form className="gl-form" onSubmit={(event) => {
    event.preventDefault();
    if (disabled) return;
    const reason = String(new FormData(event.currentTarget).get("reason") ?? "").trim();
    if (!reason) return;
    onSave(iteration ? { type: "start_iteration", targetStage: target, reason, feedbackId: feedback || undefined,
      itemId: itemId || undefined } : { type: "review_stage", decision: mode === "revise" ? "revise" : "approve", reason });
  }}>
    <fieldset disabled={disabled} className="gl-fields">
      {iteration ? <>
        <div className="gl-field-pair">
          <div className="gl-field"><span>本轮从哪个阶段开始</span><Select ariaLabel="迭代起始阶段" block value={target}
            options={targets.map((s) => ({ value: s.id, label: s.label }))} onChange={setTarget} /></div>
          <div className="gl-field"><span>反馈来源{!feedbackRequired && "（可选）"}</span>
            {feedbackById ? <input className="ws-input" aria-label="反馈记录 ID" value={feedback} onChange={(event) => setFeedback(event.target.value.trim())} /> :
              <Select ariaLabel="反馈来源" block value={feedback} options={[{ value: "", label: "选择本轮反馈" },
                ...feedbackOptions.map((row) => ({ value: row.id, label: row.title }))]} onChange={setFeedback} />}
            <button className="ws-btn ws-btn-quiet" type="button" onClick={() => { setFeedback(""); setFeedbackById(!feedbackById); }}>{feedbackById ? "选择近期反馈" : "输入反馈记录 ID"}</button>
            {feedbackRequired && !feedbackOptions.length && <small>可登记本轮运营反馈，或输入已有反馈的记录 ID。</small>}</div>
        </div>
        <div className="gl-field"><span>关联制作事项（可选）</span><Select ariaLabel="关联制作事项" block value={itemId}
          options={[{ value: "", label: "不关联" }, ...items.map((row) => ({ value: row.id, label: row.title }))]} onChange={setItemId} />
          {error && <small role="alert">{error}</small>}</div>
      </> : <p className="gl-decision-context">{stageLabel(data, data.stage)}
        {mode === "approve" && data.gate.nextStage !== data.stage && data.gate.nextStage && ` → ${stageLabel(data, data.gate.nextStage)}`}
        {mode === "revise" && " · 保留当前阶段与已有证据"}</p>}
      <label>{iteration ? "迭代目标与原因" : "评审理由"}<textarea autoFocus className="ws-input" name="reason" rows={3} required /></label>
    </fieldset>
    <div className="gl-form-footer"><button className="ws-btn ws-btn-primary" type="submit"
      disabled={disabled || (iteration && feedbackRequired && !feedback)}>{busy ? "保存中…" : submitLabel}</button></div>
  </form>;
}
