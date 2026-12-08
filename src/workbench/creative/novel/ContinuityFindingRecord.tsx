import { useEffect, useId, useRef, useState } from "react";
import { AlertTriangle, Trash2 } from "lucide-react";
import { CONTINUITY_STATUS_TONES, continuityActions, continuityStatusLabel, stampText,
  type ContinuityStatus, type NovelContinuityFinding } from "./continuity";
import { Field } from "./shared";

interface Props {
  finding: NovelContinuityFinding;
  archived: boolean;
  busy: boolean;
  writeBlocked: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  onDiscardReason: () => void;
  onAction: (status: ContinuityStatus, reason: string) => Promise<void>;
  onDelete: (finding: NovelContinuityFinding) => void;
}

/** 人工裁决与原因草稿独立于历次检查结果；重新打开也走原状态写入入口。 */
export function ContinuityFindingRecord({ finding, archived, busy, writeBlocked, reason, onReasonChange, onDiscardReason, onAction, onDelete }: Props) {
  const [error, setError] = useState<string | null>(null);
  const reasonId = useId(), errorId = useId();
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { setError(null); }, [finding.id]);

  async function act(status: ContinuityStatus) {
    if (!reason.trim()) {
      setError("请填写处理原因，便于以后复核。");
      reasonRef.current?.focus();
      return;
    }
    setError(null);
    await onAction(status, reason.trim());
  }

  return <section className="novel-cnt-section novel-cnt-record" aria-label="处理与记录">
    <header className="novel-cnt-section-head"><h3>处理与记录</h3></header>
    <div className="novel-cnt-info-list">
      <div className="novel-cnt-info-row">
        <span className="novel-cnt-info-label">问题状态</span>
        <span className={`novel-badge ${CONTINUITY_STATUS_TONES[finding.status] ?? ""}`}>{continuityStatusLabel(finding.status)}</span>
      </div>
      <div className="novel-cnt-info-row">
        <span className="novel-cnt-info-label">处理备注</span>
        <span className="novel-cnt-info-value">{finding.statusReason || "暂未提供"}</span>
      </div>
    </div>
    {finding.history.length > 0 && <section className="novel-review-history" aria-label="状态历史">
      <h4>状态历史</h4>
      <ol>{finding.history.map(item => <li key={item.id}>
        <span>{item.fromStatus ? `${continuityStatusLabel(item.fromStatus)} → ` : ""}{continuityStatusLabel(item.toStatus)}</span>
        <span className="novel-meta">{stampText(item.changedAt)} · {item.reason}</span>
      </li>)}</ol>
    </section>}
    {finding.status === "fixed" && <p className="novel-meta">
      已修复状态会保留；再次检出不会自动重开。确认仍需处理时，填写原因后重新打开。
    </p>}
    {archived && !reason ? <div className="novel-banner novel-banner-archived" role="status">
      项目已归档，连续性问题只读；恢复为进行中后才能处理。
    </div> : <div className="novel-continuity-actions">
      <Field label="处理原因" htmlFor={reasonId} hint={finding.status === "fixed" ? "必填；重新打开会保留原处理历史和关联审校问题" : "必填，写入状态历史"}>
        <textarea ref={reasonRef} id={reasonId} className="novel-input novel-continuity-reason" rows={2}
          value={reason} maxLength={500} required aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined}
          placeholder={finding.status === "fixed" ? "例如：本轮仍发现人物位置冲突，需要继续核对。" : "例如：确认是场景有意跨地点；或已补充实际回收位置。"}
          disabled={busy} readOnly={archived} onChange={event => { setError(null); onReasonChange(event.target.value); }} />
      </Field>
      {error && <p id={errorId} className="novel-review-error" role="alert"><AlertTriangle size={14} /> {error}</p>}
      <div className="novel-continuity-action-buttons">
        {continuityActions(finding.status).map(action => <button key={action.to} type="button"
          className={`novel-btn ${action.to === "dismissed" ? "novel-btn-ghost" : "novel-btn-primary"}`}
          disabled={busy || archived || writeBlocked} onClick={() => void act(action.to)}>{action.label}</button>)}
        {reason && <button type="button" className="novel-btn novel-btn-ghost" disabled={busy}
          onClick={() => { setError(null); onDiscardReason(); }}>放弃原因草稿</button>}
      </div>
    </div>}
    {["dismissed", "fixed", "stale"].includes(finding.status) && !archived && <div className="novel-cnt-delete-row">
      <button type="button" className="novel-btn novel-btn-danger" disabled={busy || writeBlocked} onClick={() => onDelete(finding)}>
        <Trash2 size={12} /> 删除这条已处理问题
      </button>
      <span className="novel-meta">仅已驳回 / 已修复 / 需复核的 Finding 可删除；证据与状态历史会一起移除。</span>
    </div>}
    <p className="novel-meta">首次检出 {stampText(finding.firstSeenAt)} · 最近一次 {stampText(finding.lastSeenAt)}</p>
  </section>;
}
