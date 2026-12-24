/**
 * 审校问题详情中的「手机修改草稿 · 待复核」区域（功能 G）。
 *
 * 数据来自 novel_review_issue_mobile_drafts：收件箱里关联当前 issue 的手机草稿。
 * 复核通过后调用 novel_mobile_review_resolve 把问题置为 fixed 并触发手机快照推送，
 * 父级随后刷新审校快照；fixed / 误报 / 不修改等终态只展示只读结果。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Clock3, Lock } from "lucide-react";
import { ConfirmDialog } from "../../../components/ui";
import Spinner from "../../../components/ui/Spinner";
import {
  novelMobileReviewResolve,
  novelReviewIssueMobileDrafts,
  type NovelReviewMobileDraft,
} from "../../../lib/bridge";
import { errorMessage } from "../../../lib/errors";
import type { NovelReviewIssue } from "./revisionsReview";
import "./novelMobileCompanion.css";

type NoticeTone = "ok" | "error" | "info";

export interface ReviewIssueMobileDraftsProps {
  projectId: string;
  issue: NovelReviewIssue;
  archived?: boolean;
  onNotice?: (tone: NoticeTone, message: string) => void;
  /** 关闭成功后通知父级刷新审校数据 / 问题列表。 */
  onResolved?: () => void | Promise<void>;
}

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
    default:
      return "已被新快照替换";
  }
}

function isTerminal(status: string): boolean {
  return status === "fixed" || status === "wont_fix" || status === "false_positive";
}

export function ReviewIssueMobileDrafts({
  projectId,
  issue,
  archived = false,
  onNotice,
  onResolved,
}: ReviewIssueMobileDraftsProps) {
  const [drafts, setDrafts] = useState<NovelReviewMobileDraft[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [note, setNote] = useState("");
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const seqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await novelReviewIssueMobileDrafts(projectId, issue.id);
      if (seq !== seqRef.current) return;
      setDrafts(result);
    } catch (cause) {
      if (seq !== seqRef.current) return;
      setDrafts(null);
      setError(errorMessage(cause));
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [projectId, issue.id]);

  useEffect(() => {
    setDrafts(null);
    setError(null);
    setConfirmOpen(false);
    setResolveError(null);
    setNote("");
    void load();
  }, [load]);

  const terminal = isTerminal(issue.status);
  const fixed = issue.status === "fixed";

  async function confirmResolve() {
    if (resolving) return;
    setResolving(true);
    setResolveError(null);
    try {
      const trimmed = note.trim();
      await novelMobileReviewResolve(projectId, issue.id, trimmed || undefined);
      setConfirmOpen(false);
      onNotice?.(
        "ok",
        "已关闭，手机端下次同步时该意见显示为已解决（只读）。",
      );
      await onResolved?.();
    } catch (cause) {
      const message = errorMessage(cause);
      setResolveError(message);
      onNotice?.("error", `复核关闭失败：${message}`);
    } finally {
      setResolving(false);
    }
  }

  return (
    <div className="nmc-drafts" data-testid="review-issue-mobile-drafts">
      <div className="nmc-drafts-head">
        手机修改草稿 · 待复核
        <span className="nmc-meta">
          {loading ? "读取中…" : drafts ? `${drafts.length} 条` : ""}
        </span>
      </div>

      {loading && drafts === null ? (
        <p className="nmc-draft-hint" role="status">
          <Spinner size={12} aria-hidden="true" /> 正在读取关联手机草稿…
        </p>
      ) : error ? (
        <div className="nmc-draft-hint" role="alert">
          <span>关联草稿读取失败：{error}</span>
          <button type="button" className="ws-btn" style={{ marginLeft: 8 }} onClick={() => void load()}>
            重试
          </button>
        </div>
      ) : drafts && drafts.length > 0 ? (
        drafts.map((draft) => (
          <div key={draft.id} className="nmc-draft-row">
            <div className="nmc-draft-row-top">
              <strong>{draft.proposedTitle}</strong>
              <span
                className={`nmc-tag ${
                  draft.status === "pending" ? "is-status" : "is-terminal"
                }`}
              >
                {draftStatusLabel(draft.status)}
              </span>
              {draft.merged && <span className="nmc-tag nmc-tag-kind">已合并</span>}
            </div>
            <div className="nmc-draft-meta">
              <span>{draft.wordCount} 字</span>
              <span className="nmc-meta">
                <Clock3 size={11} aria-hidden="true" style={{ verticalAlign: "-1px", marginRight: 3 }} />
                发送于 {formatTime(draft.sentAt)}
              </span>
              {draft.reviewIssueIds.includes(issue.id) && (
                <span className="nmc-meta">已关联当前意见</span>
              )}
            </div>
            <p className="nmc-draft-hint">
              可在「待接收草稿」收件箱查看完整正文、并排对照与套用。
            </p>
          </div>
        ))
      ) : (
        <p className="nmc-draft-hint">
          还没有手机回传草稿。手机端在草稿中修改并发送后，会关联到这条意见；也可以先在收件箱处理草稿，再回来复核关闭。
        </p>
      )}

      {fixed ? (
        <div className="nmc-resolve-row">
          <span className="nmc-resolved-note">
            <CheckCircle2 size={14} aria-hidden="true" />
            该问题已复核关闭；手机端下次同步显示为已解决（只读）。
          </span>
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            disabled
            aria-disabled="true"
          >
            复核通过并关闭
          </button>
        </div>
      ) : terminal ? (
        <p className="nmc-draft-hint">
          <Lock size={12} aria-hidden="true" style={{ verticalAlign: "-1px", marginRight: 4 }} />
          该问题已处于关闭状态，不能再通过手机草稿复核关闭。
        </p>
      ) : (
        <div className="nmc-resolve-row">
          <span className="nmc-resolve-hint">
            确认手机草稿已复核无误后关闭；关闭后手机端只保留只读的已解决状态。
          </span>
          <button
            type="button"
            className="ws-btn ws-btn-primary"
            disabled={archived || resolving}
            title={archived ? "项目已归档，不能关闭问题" : undefined}
            onClick={() => {
              setResolveError(null);
              setNote("");
              setConfirmOpen(true);
            }}
          >
            复核通过并关闭…
          </button>
        </div>
      )}

      {resolveError && <p className="nmc-action-error" role="alert">{resolveError}</p>}

      <ConfirmDialog
        open={confirmOpen}
        title="复核通过并关闭这条意见？"
        confirmLabel="确认关闭"
        busy={resolving}
        detail={
          <div className="nmc-confirm-detail">
            <p>
              关闭后该问题标记为已修复，并随下次快照同步到手机；手机端只显示「已解决（只读）」，不能再修改或重新打开。
            </p>
            <label className="nmc-note-field">
              <span>复核备注（可选）</span>
              <textarea
                className="ws-input"
                rows={2}
                maxLength={80}
                value={note}
                disabled={resolving}
                placeholder="例如：已套用手机草稿并核对正文"
                onChange={(event) => setNote(event.target.value)}
              />
            </label>
          </div>
        }
        onCancel={() => {
          if (!resolving) setConfirmOpen(false);
        }}
        onConfirm={() => void confirmResolve()}
      />
    </div>
  );
}
