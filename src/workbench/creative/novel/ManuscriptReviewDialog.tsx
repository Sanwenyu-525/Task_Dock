import { useId, useState } from "react";
import { Dialog, Select } from "../../../components/ui";
import { BetaReadReviewRoundDialog } from "./BetaReadReviewRoundDialog";
import {
  emptyIssueDraft, hasErrors, validateIssueDraft,
  REVIEW_ISSUE_TYPES, REVIEW_ISSUE_TYPE_LABELS, REVIEW_ISSUE_SEVERITIES, REVIEW_ISSUE_SEVERITY_LABELS,
  REVIEW_ROUND_SCOPE_LABELS,
  type NovelReviewIssue, type NovelReviewIssueDraft, type NovelReviewRound, type NovelReviewRoundDraft,
  type ReviewIssueSeverity, type ReviewIssueType,
} from "./revisionsReview";
import { Field } from "./shared";
import "./reviewReferenceList.css";

export function ManuscriptReviewDialog({
  chapter, evidence, rounds, loading, busy, readOnly, error, saved, onRetry, onCreateRound, onSave, onClose, onOpenIssue,
}: {
  chapter: { id: string; title: string };
  evidence: string;
  rounds: NovelReviewRound[];
  loading: boolean;
  busy: boolean;
  readOnly: boolean;
  error: string;
  saved: NovelReviewIssue | null;
  onRetry: () => void;
  onCreateRound: (draft: NovelReviewRoundDraft) => Promise<string | null>;
  onSave: (draft: NovelReviewIssueDraft) => void;
  onClose: () => void;
  onOpenIssue?: () => void;
}) {
  const formId = useId();
  const [title, setTitle] = useState("");
  const [issueType, setIssueType] = useState<ReviewIssueType>("proofread");
  const [severity, setSeverity] = useState<ReviewIssueSeverity>("medium");
  const [roundId, setRoundId] = useState("");
  const [roundDialog, setRoundDialog] = useState<"closed" | "new" | "submitted">("closed");
  const round = roundId ? rounds.find(row => row.id === roundId) : rounds.length === 1 ? rounds[0] : undefined;
  const draft = {
    ...emptyIssueDraft(round?.id ?? ""),
    title: title.trim(), issueType, severity, chapterId: chapter.id, evidence,
  };
  const errors = validateIssueDraft(draft, { statusChanged: false });
  const disabled = busy || loading || readOnly || roundDialog !== "closed";
  const canSave = !disabled && !saved && Boolean(evidence.trim()) && !hasErrors(errors);

  async function createRound(value: NovelReviewRoundDraft) {
    setRoundDialog("submitted");
    const id = await onCreateRound(value);
    if (id) {
      setRoundId(id);
      setRoundDialog("closed");
    }
  }

  return <>
    <Dialog open title={saved ? "已登记审校问题" : "记为审校问题"} dismissOnScrim={false}
      onClose={() => { if (!busy && (readOnly || roundDialog === "closed")) onClose(); }}
      footer={saved ? <>
        <button type="button" className="btn primary" disabled={busy} onClick={onClose}>回正文续写</button>
        {onOpenIssue && <button type="button" className="btn" disabled={busy} onClick={onOpenIssue}>查看审校问题</button>}
      </> : <>
        <button type="submit" form={formId} className="btn primary" disabled={!canSave}>
          {busy && roundDialog === "closed" ? "正在登记…" : "登记问题"}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={onClose}>取消</button>
      </>}>
      <div className="novel-review-reference-content">
        {saved && <>
          <strong role="status">{saved.title}</strong>
          <span>审校轮次：{saved.roundName}</span>
        </>}
        <span>章节：{chapter.title}</span>
        <Field label="原文摘录">
          <textarea className="novel-textarea" readOnly rows={4} value={saved ? saved.evidence : evidence} />
        </Field>
        <span className="novel-meta">改稿后仍保留这段原文。问题关联本章，不自动创建版本。</span>
        {!saved && <form id={formId} className="novel-form" onSubmit={event => {
          event.preventDefault();
          if (canSave) onSave(draft);
        }}>
          <Field label="问题标题">
            <input className="novel-input" type="text" data-autofocus required maxLength={200} value={title}
              disabled={busy} placeholder="例如：人物称呼与上章不一致" onChange={event => setTitle(event.target.value)} />
          </Field>
          {title && errors.title && <span className="novel-field-error" role="alert">{errors.title}</span>}
          <div className="novel-field-grid">
            <Field label="问题类型">
              <Select<ReviewIssueType> block ariaLabel="问题类型" disabled={disabled} value={issueType} onChange={setIssueType}
                options={REVIEW_ISSUE_TYPES.map(value => ({ value, label: REVIEW_ISSUE_TYPE_LABELS[value] }))} />
            </Field>
            <Field label="严重程度">
              <Select<ReviewIssueSeverity> block ariaLabel="严重程度" disabled={disabled} value={severity} onChange={setSeverity}
                options={REVIEW_ISSUE_SEVERITIES.map(value => ({ value, label: REVIEW_ISSUE_SEVERITY_LABELS[value] }))} />
            </Field>
          </div>
          {loading ? <span role="status">正在读取审校轮次…</span> : rounds.length ? <Field label="审校轮次">
            <Select block ariaLabel="审校轮次" disabled={disabled} value={round?.id ?? ""} onChange={setRoundId}
              placeholder="请选择审校轮次" options={rounds.map(row => ({
                value: row.id, label: `第${row.roundNo}轮 · ${REVIEW_ROUND_SCOPE_LABELS[row.scopeKind]} · ${row.name}`,
              }))} />
          </Field> : !error && <span className="novel-meta">暂无可用轮次，请先为本章新建审校轮次。</span>}
          <div className="novel-form-actions">
            <button type="button" className="btn" disabled={disabled} onClick={() => setRoundDialog("new")}>新建审校轮次</button>
            {error && !readOnly && <button type="button" className="btn" disabled={disabled} onClick={onRetry}>重新读取轮次</button>}
          </div>
        </form>}
        {error && (readOnly || roundDialog === "closed") && <span className="novel-field-error" role="alert">{error}</span>}
      </div>
    </Dialog>
    {!readOnly && roundDialog !== "closed" && <BetaReadReviewRoundDialog chapter={chapter} busy={busy}
      error={roundDialog === "submitted" ? error : ""} onClose={() => setRoundDialog("closed")} onSave={createRound} />}
  </>;
}
