/** 手机回传草稿只是收件箱来源；正式修订与人工复核只由 ReviewIssueWorkflow 执行。 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import Spinner from "../../../components/ui/Spinner";
import { novelReviewIssueMobileDrafts, type NovelReviewMobileDraft } from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { REVIEW_ISSUE_STATUS_LABELS, type NovelReviewIssue } from "./revisionsReview";
import "./novelMobileCompanion.css";

export interface ReviewIssueMobileDraftsProps {
  projectId: string;
  issue: NovelReviewIssue;
  archived?: boolean;
}

const REVIEW_DRAFT_KINDS = ["novel.review_issue", "novel.manuscript_revision"] as const;

function formatTime(ms: number | null | undefined): string {
  if (!ms) return "—";
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function draftStatusLabel(status: NovelReviewMobileDraft["status"]): string {
  switch (status) {
    case "pending":
      return "待接收";
    case "applied":
      return "已套用";
    case "rejected":
      return "已退回";
    case "superseded":
      return "已被新快照替换";
    default:
      return "状态未核实";
  }
}

export function ReviewIssueMobileDrafts(props: ReviewIssueMobileDraftsProps) {
  return <ReviewIssueMobileDraftsContent key={JSON.stringify([props.projectId, props.issue.id])} {...props} />;
}

function ReviewIssueMobileDraftsContent({ projectId, issue, archived = false }: ReviewIssueMobileDraftsProps) {
  const [drafts, setDrafts] = useState<NovelReviewMobileDraft[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seqRef = useRef(0);
  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true); setError(null);
    try {
      if (issue.projectId !== projectId) throw new Error("审校问题与当前项目不一致");
      const result = await novelReviewIssueMobileDrafts(projectId, issue.id);
      if (seq !== seqRef.current) return;
      if (!Array.isArray(result) || result.some(row => !row?.id || !row.chapterId ||
        !Array.isArray(row.reviewIssueIds) || !row.reviewIssueIds.includes(issue.id))) {
        throw new Error("草稿来源与当前意见不一致");
      }
      setDrafts(result);
    } catch (cause) {
      if (seq !== seqRef.current) return;
      setError(errorMessage(cause));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [projectId, issue.id, issue.projectId]);
  useEffect(() => { void load(); return () => { seqRef.current += 1; }; }, [load]);
  useProjectOperationRefresh(projectId, REVIEW_DRAFT_KINDS, () => void load());

  return (
    <section className="nmc-drafts" data-testid="review-issue-mobile-drafts" aria-label="关联手机草稿">
      <div className="nmc-drafts-head">
        关联手机草稿
        <span className="nmc-meta">{loading ? "读取中…" : error ? "读取失败" : drafts ? `${drafts.length} 条` : ""}</span>
        <button type="button" className="novel-btn novel-btn-ghost" disabled={loading}
          onClick={() => void load()}>刷新草稿</button>
      </div>
      {loading && !drafts && <p className="nmc-draft-hint" role="status">
        <Spinner size={12} aria-hidden="true" /> 正在读取关联手机草稿…
      </p>}
      {error && <div className="nmc-draft-hint" role="alert">
        <span>关联草稿读取失败：{error}{drafts ? "，以下保留上次读取的记录。" : ""}</span>
        <button type="button" className="novel-btn novel-btn-ghost" onClick={() => void load()}>重试</button>
      </div>}
      {drafts && drafts.length > 0 ? drafts.map(draft => (
        <div key={draft.id} className="nmc-draft-row">
          <div className="nmc-draft-row-top">
            <strong>{draft.proposedTitle || "未命名草稿"}</strong>
            <span className={`nmc-tag nmc-tag-status${draft.status === "rejected" || draft.status === "superseded" ? " is-terminal" : ""}`}>{draftStatusLabel(draft.status)}</span>
            {draft.merged && <span className="nmc-tag nmc-tag-kind">草稿已合并</span>}
          </div>
          <div className="nmc-draft-meta">
            <span>{draft.wordCount} 字</span>
            <span className="nmc-meta"><Clock3 size={11} aria-hidden="true" /> 发送于 {formatTime(draft.sentAt)}</span>
            <span className="nmc-meta">已关联当前意见</span>
          </div>
        </div>
      )) : drafts && !loading && !error ? <p className="nmc-draft-hint">还没有手机回传草稿。</p> : null}
      <p className="nmc-draft-hint">问题状态：{REVIEW_ISSUE_STATUS_LABELS[issue.status]}。草稿接收、套用或状态标记均不能替代人工复核凭证。</p>
      <p className="nmc-draft-hint">{archived ? "项目已归档；历史人工复核结果见下方「修订与人工复核」。" :
        "在「待接收草稿」处理回传内容；需要复核关闭时，请使用下方「修订与人工复核」核对实际正文版本。"}</p>
    </section>
  );
}
