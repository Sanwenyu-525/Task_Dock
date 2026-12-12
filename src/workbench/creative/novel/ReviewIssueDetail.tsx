/** 审校问题只读呈现；轮次、筛选、编辑与写入由 ReviewPanel 持有。 */
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AlertTriangle, CheckCircle2, CircleAlert, Info, ShieldAlert } from "lucide-react";
import type { CreativeModuleProps } from "../types";
import { ChapterBriefReferences } from "./ChapterBriefReferences";
import { ReviewEvidenceLookup } from "./ReviewEvidenceLookup";
import { ReviewIssueBetaReadSource } from "./ReviewIssueBetaReadSource";
import { ReviewIssueContinuitySource } from "./ReviewIssueContinuitySource";
import type {
  NovelReviewHistoryEntry,
  NovelReviewIssue,
  ReviewIssueSeverity,
  ReviewIssueStatus,
} from "./revisionsReview";
import {
  REVIEW_ISSUE_SEVERITY_LABELS,
  REVIEW_ISSUE_SOURCE_LABELS,
  REVIEW_ISSUE_STATUS_LABELS,
  REVIEW_ISSUE_TYPE_LABELS,
  issueLocationLabel,
} from "./revisionsReview";

/** 列表与详情共用：open 需要处理、fixed 成功、误报/不修改降级为 muted。 */
export const STATUS_TONE: Record<ReviewIssueStatus, string> = {
  open: "is-warn",
  accepted: "is-accent",
  in_progress: "is-accent",
  fixed: "is-ok",
  wont_fix: "is-muted",
  false_positive: "is-muted",
};

export function stamp(iso: string): string {
  if (!iso) return "—";
  return iso.replace("T", " ").slice(0, 16);
}

/** 严重度图标：与文字、边框色共同表达，不只靠颜色区分。 */
export function SeverityIcon({ severity, size = 12 }: { severity: ReviewIssueSeverity; size?: number }) {
  const props = { size, "aria-hidden": true } as const;
  switch (severity) {
    case "critical":
      return <ShieldAlert {...props} />;
    case "high":
      return <AlertTriangle {...props} />;
    case "medium":
      return <CircleAlert {...props} />;
    default:
      return <Info {...props} />;
  }
}

type Props = {
  projectId: string;
  navigateTo?: CreativeModuleProps["navigateTo"];
  issue: NovelReviewIssue;
  chapterLabel?: string;
  history: NovelReviewHistoryEntry[];
  hasManuscriptChapter: boolean;
  reveal: boolean | "select" | "repeat";
  onRevealed: () => void;
  workflow?: ReactNode;
};

/** 深链始终定位；手动选择只在审校内部滚动区裁切标题时定位。 */
export function ReviewIssueDetail({ projectId, navigateTo, issue, chapterLabel, history, hasManuscriptChapter, reveal, onRevealed, workflow }: Props) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  const canLocate = hasManuscriptChapter && projectId === issue.projectId && Boolean(navigateTo);
  useLayoutEffect(() => {
    if (!reveal) return;
    const title = titleRef.current;
    const shell = title?.closest(".novel-review-shell");
    if (!title || !shell) return;
    const body = title.closest<HTMLElement>(".novel-rv-detail-body");
    const header = title.closest(".novel-rv-detail")?.querySelector<HTMLElement>(".workspace-panel__head");
    if (!header) return;
    const scrollers: HTMLElement[] = [];
    for (let parent = header.parentElement; parent && parent !== shell; parent = parent.parentElement) {
      if (/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) scrollers.push(parent);
    }
    if (reveal !== true) {
      if (reveal === "select" && body) body.scrollTop = 0;
      // 按正文开头的标题位置判断，避免把作者在详情内的阅读进度误判为主列裁切。
      const rect = title.getBoundingClientRect();
      const offset = body?.scrollTop ?? 0;
      const clipped = scrollers.some(scroller => {
        const top = scroller.getBoundingClientRect().top + scroller.clientTop;
        return rect.top + offset < top || rect.bottom + offset > top + scroller.clientHeight;
      });
      if (!clipped) return onRevealed();
    }
    const round = reveal === true && shell.querySelector<HTMLElement>(".novel-review-round-row[aria-current=true]");
    if (round) {
      for (let parent = round.parentElement; parent && parent !== shell; parent = parent.parentElement) {
        if (!/^(auto|scroll|overlay)$/.test(getComputedStyle(parent).overflowY) || parent.scrollHeight <= parent.clientHeight) continue;
        const row = round.getBoundingClientRect();
        const box = parent.getBoundingClientRect();
        if (row.top < box.top) parent.scrollTop += row.top - box.top;
        else if (row.bottom > box.bottom) parent.scrollTop += row.bottom - box.bottom;
        break;
      }
    }
    if (body) body.scrollTop = 0;
    // 只对齐审校内部的实际滚动区；栏头在顶端时，操作与其下方的同一问题标题一起可见。
    for (const scroller of scrollers) {
      scroller.scrollTop += header.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
    }
    title.focus({ preventScroll: true });
    onRevealed();
  }, [reveal, onRevealed]);

  return (
    <div className="novel-rv-detail-text">
      <h4 ref={titleRef} tabIndex={-1} className="novel-rv-detail-title">{issue.title}</h4>
      {!hasManuscriptChapter ? (
        <p className="novel-meta">未找到可用的关联章节，无法打开对应正文。</p>
      ) : issue.locationState === "stale" ? (
        <p className="novel-meta">证据来自历史正文，请在当前章节重新核对位置，确认后再更新问题状态。</p>
      ) : null}
      <div className="novel-review-issue-meta">
        <span className={`novel-rv-sev is-${issue.severity}`}>
          <SeverityIcon severity={issue.severity} />
          {REVIEW_ISSUE_SEVERITY_LABELS[issue.severity]}
        </span>
        <span className={`novel-rv-status ${STATUS_TONE[issue.status]}`}>
          {REVIEW_ISSUE_STATUS_LABELS[issue.status]}
        </span>
        <span>{issueLocationLabel(issue)}</span>
        {(chapterLabel || issue.chapterTitle) && <span>{chapterLabel || issue.chapterTitle}</span>}
        {issue.sceneTitle && <span>{issue.sceneTitle}</span>}
        <span>
          {REVIEW_ISSUE_TYPE_LABELS[issue.issueType]} ·{" "}
          {REVIEW_ISSUE_SOURCE_LABELS[issue.source]}
          {issue.sourceDetail ? ` · ${issue.sourceDetail}` : ""}
        </span>
      </div>
      {hasManuscriptChapter && issue.chapterId &&
        <ChapterBriefReferences projectId={projectId} chapterId={issue.chapterId} mode="review" />}
      <ReviewIssueBetaReadSource
        key={JSON.stringify([projectId, issue.id, issue.revision, issue.sourceDetail])}
        projectId={projectId}
        issueId={issue.id}
        hasSourceMarker={issue.sourceDetail.startsWith("试读反馈：")}
        navigateTo={navigateTo}
      />
      <ReviewIssueContinuitySource
        key={JSON.stringify(["continuity", projectId, issue.id, issue.revision, issue.sourceDetail])}
        projectId={projectId}
        issueId={issue.id}
        hasSourceMarker={issue.sourceDetail.startsWith("连续性发现：")}
        navigateTo={navigateTo}
      />
      {issue.description ? (
        <p className="novel-rv-detail-desc">{issue.description}</p>
      ) : (
        <p className="novel-meta">这条问题还没有补充描述。</p>
      )}
      {issue.evidence && (
        <ReviewEvidenceLookup
          key={JSON.stringify([projectId, issue.id, issue.revision, issue.chapterId, issue.evidence, canLocate])}
          projectId={projectId} issue={issue}
          navigateTo={canLocate ? navigateTo : undefined}
        />
      )}
      {issue.suggestedAction && (
        <div className="novel-rv-action">
          <span className="novel-rv-action-label">建议处理</span>
          <p>{issue.suggestedAction}</p>
        </div>
      )}
      {issue.status === "fixed" && (
        <p className="novel-meta">
          <CheckCircle2 size={12} aria-hidden="true" /> 状态已标记为已修复；正文不会被自动改写。人工复核依据见修订与复核凭证。
        </p>
      )}
      {workflow}
      {history.length > 0 && (
        <div className="novel-review-history">
          <h4>状态历史</h4>
          <ol>
            {history.map((entry) => (
              <li key={entry.id}>
                <span>
                  {entry.fromStatus
                    ? `${REVIEW_ISSUE_STATUS_LABELS[
                        entry.fromStatus as ReviewIssueStatus
                      ] ?? entry.fromStatus} → `
                    : "创建 → "}
                  {REVIEW_ISSUE_STATUS_LABELS[
                    entry.toStatus as ReviewIssueStatus
                  ] ?? entry.toStatus}
                </span>
                <span className="novel-meta">
                  {stamp(entry.changedAt)}
                  {entry.reason ? ` · ${entry.reason}` : ""}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}
