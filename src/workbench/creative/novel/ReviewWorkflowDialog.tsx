import { useId } from "react";
import { Dialog, Select } from "../../../components/ui";
import { Field } from "./shared";
import type { ReviewWorkflowOutcome } from "./reviewWorkflowIpc";
import type { ReviewWorkflowForm } from "./useReviewWorkflow";
import { ReviewWorkflowObservationPicker } from "./ReviewWorkflowObservationPicker";

export function ReviewWorkflowDialog({ projectId, issueId, hasContinuitySourceMarker, form, busy, checking, blocked, outdated, lockedFields = false, error, onChange, onClose, onRefresh, onSubmit }: {
  projectId: string;
  issueId: string;
  hasContinuitySourceMarker: boolean;
  form: ReviewWorkflowForm;
  busy: boolean;
  checking: boolean;
  blocked: boolean;
  outdated: boolean;
  lockedFields?: boolean;
  error: string;
  onChange: (values: Partial<Pick<ReviewWorkflowForm, "reason" | "conclusion" | "outcome" | "assigneeLabel" | "observationId">>) => void;
  onClose: () => void;
  onRefresh: () => void;
  onSubmit: () => void;
}) {
  const id = useId();
  const review = form.kind === "manual_review";
  const title = review ? "记录人工复核" : form.kind === "start" ? "开始这条问题的修订" : "重新打开这条问题";
  const evidence = form.snapshot.currentEvidence;
  const nextCycle = form.snapshot.currentCycleNo + (form.snapshot.entries.at(-1)?.kind === "reopened" ? 0 : 1);
  const valid = review ? Boolean(form.outcome && form.conclusion.trim()) : Boolean(form.reason.trim());
  const confirm = review ? form.outcome === "passed" ? "确认通过并关闭" : form.outcome === "failed" ? "保存未通过结论" : "保存人工复核"
    : form.kind === "start" ? "确认开始修订" : "确认重新打开";
  return <Dialog open title={title} size="md" dismissOnScrim={!busy} onClose={() => { if (!busy) onClose(); }} footer={<>
    <button type="submit" form={id} className="btn primary" disabled={busy || checking || blocked || outdated || !valid}>{busy ? "正在保存…" : checking ? "正在核对…" : confirm}</button>
    <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
  </>}>
    <form id={id} className="novel-form" onSubmit={event => { event.preventDefault(); if (!busy && !checking && !blocked && !outdated && valid) onSubmit(); }}>
      {form.kind !== "reopen" && <p>第 {review ? form.snapshot.activeCycleNo : nextCycle} 轮 · {title}</p>}
      {evidence && form.kind !== "reopen" && <p className="novel-meta">当前章节：{evidence.chapterTitle}。{evidence.willCreateSnapshot
        ? "确认时会保留当前正文为新的证据快照。" : `将使用与当前正文一致的第 ${evidence.revisionNo} 版快照。`}正文不会被自动修改。</p>}
      {form.kind === "start" && <p className="novel-meta">本次先保留修订前版本，再进入修改中；正文入口仍指向当前正式章节。</p>}
      {form.kind === "reopen" && <p className="novel-meta">保留之前的结论和版本记录，重新打开后需要开始新的修订周期。</p>}
      {review ? <>
        <ReviewWorkflowObservationPicker projectId={projectId} issueId={issueId} hasSourceMarker={hasContinuitySourceMarker}
          value={form.observationId} disabled={busy || checking || blocked || lockedFields} onChange={observationId => onChange({ observationId })} />
        <Field label="复核结果" htmlFor={`${id}-outcome`}>
          <Select<ReviewWorkflowOutcome> id={`${id}-outcome`} ariaLabel="复核结果" value={form.outcome} block disabled={busy || checking || blocked || lockedFields}
            options={[{ value: "passed", label: "通过并关闭问题" }, { value: "failed", label: "未通过，继续修订" }]}
            placeholder="请选择复核结果" onChange={outcome => onChange({ outcome })} />
        </Field>
        <Field label="人工复核结论" htmlFor={`${id}-conclusion`}>
          <textarea id={`${id}-conclusion`} aria-describedby={`${id}-conclusion-hint`} className="novel-textarea" rows={4} required disabled={busy || checking} readOnly={blocked || lockedFields}
            value={form.conclusion} onChange={event => onChange({ conclusion: event.target.value })} />
        </Field>
        <p id={`${id}-conclusion-hint`} className="novel-meta">写明人工核对了什么，以及通过或未通过的依据。</p>
        <p className="novel-meta">通过后保留修后版本并关闭问题；未通过也保存结论与本次版本，问题继续处于修改中。</p>
      </> : <>
        <Field label="作者记录的处理人称呼（选填）" htmlFor={`${id}-assignee`}>
          <input id={`${id}-assignee`} aria-describedby={`${id}-assignee-hint`} className="novel-input" value={form.assigneeLabel} disabled={busy || checking} readOnly={blocked || lockedFields}
            onChange={event => onChange({ assigneeLabel: event.target.value })} />
        </Field>
        <p id={`${id}-assignee-hint`} className="novel-meta">仅作项目内记录；实际操作人由系统记录，两者分开保留。</p>
        <Field label={form.kind === "start" ? "修订说明" : "重新打开原因"} htmlFor={`${id}-reason`}>
          <textarea id={`${id}-reason`} className="novel-textarea" rows={3} required disabled={busy || checking} readOnly={blocked || lockedFields} value={form.reason}
            onChange={event => onChange({ reason: event.target.value })} />
        </Field>
      </>}
      {lockedFields && <p role="status" className="novel-meta">提交结果待确认，原填写内容已保留；可原样重试或重新核对。</p>}
      {outdated && <p className="novel-field-error" aria-live="polite">正文或问题可能已更新，填写内容已保留。重新核对当前版本后才能提交。</p>}
      {error && <p className="novel-field-error" aria-live="polite">{error}</p>}
      <button type="button" className="novel-btn-ghost" disabled={busy || checking} onClick={onRefresh}>重新核对当前版本</button>
    </form>
  </Dialog>;
}
