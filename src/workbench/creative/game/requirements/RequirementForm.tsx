import { useState } from "react";
import type { GameRequirement, RequirementDraft } from "./api";

export default function RequirementForm({ initial, busy, error, onSave, onCancel }: {
  initial?: GameRequirement;
  busy: boolean;
  error: string;
  onSave: (draft: RequirementDraft) => void;
  onCancel: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [problem, setProblem] = useState(initial?.problem ?? "");
  const [goal, setGoal] = useState(initial?.goal ?? "");
  const [criteria, setCriteria] = useState(initial?.acceptanceCriteria.join("\n") ?? "");
  const [validation, setValidation] = useState("");
  return <form className="gr-form" onSubmit={(event) => {
    event.preventDefault();
    const acceptanceCriteria = criteria.split("\n").map((line) => line.trim()).filter(Boolean);
    if (!title.trim() || !problem.trim() || !goal.trim() || !acceptanceCriteria.length) {
      setValidation("请填写需求标题、玩家问题、目标体验，并至少写一条可检查的验收标准。");
      return;
    }
    onSave({ title: title.trim(), problem: problem.trim(), goal: goal.trim(), acceptanceCriteria });
  }}>
    <label>需求标题<input className="ws-input" name="requirement-title" autoComplete="off" value={title} required maxLength={200} disabled={busy}
      placeholder="例如：新玩家能独立完成第一场战斗" onChange={(event) => setTitle(event.target.value)} /></label>
    <label>玩家问题<textarea className="ws-textarea" name="requirement-problem" autoComplete="off" value={problem} required rows={3} disabled={busy}
      placeholder="谁在什么场景遇到了什么问题？" onChange={(event) => setProblem(event.target.value)} /></label>
    <label>目标体验<textarea className="ws-textarea" name="requirement-goal" autoComplete="off" value={goal} required rows={3} disabled={busy}
      placeholder="完成后，玩家能做到什么或感受到什么？" onChange={(event) => setGoal(event.target.value)} /></label>
    <label>验收标准<textarea className="ws-textarea" name="requirement-criteria" autoComplete="off" value={criteria} required rows={4} disabled={busy}
      placeholder="每行一条可观察、可测试的标准" onChange={(event) => setCriteria(event.target.value)} />
      <small>每行一条。后续关联实际测试结果时，以这些标准逐项核对。</small></label>
    {(error || validation) && <p className="gr-error" role="alert">{error || validation}</p>}
    <div className="gr-actions"><button type="submit" className="ws-btn ws-btn-primary" disabled={busy}>
      {busy ? "正在保存…" : initial ? "保存需求" : "创建需求"}</button>
      <button type="button" className="ws-btn" disabled={busy} onClick={onCancel}>取消</button></div>
  </form>;
}
