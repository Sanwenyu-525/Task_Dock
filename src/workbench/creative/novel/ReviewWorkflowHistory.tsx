import type { CreativeModuleProps } from "../types";
import { stampText } from "./continuity";
import { REVIEW_ISSUE_STATUS_LABELS } from "./revisionsReview";
import type { ReviewWorkflowEntry } from "./reviewWorkflowIpc";

const KIND_LABELS = { revision_started: "开始修订", manual_review_passed: "人工复核", manual_review_failed: "人工复核", reopened: "重新打开" };

export function ReviewWorkflowHistory({ issueId, entries, navigateTo, blocked, inManuscript }: {
  issueId: string;
  entries: ReviewWorkflowEntry[];
  navigateTo?: CreativeModuleProps["navigateTo"];
  blocked: boolean;
  inManuscript?: boolean;
}) {
  if (!entries.length) return null;
  const rows = inManuscript ? [...entries].reverse() : entries;
  return <section className="novel-review-history" aria-label="修订与人工复核记录">
    <h5>修订与人工复核记录（{entries.length}）{inManuscript && entries.length > 1 && " · 最新在前"}</h5>
    <ol>{rows.map(entry => {
      const { context } = entry;
      const before = context.before;
      const after = context.after;
      const comparable = before && after && before.chapterId === after.chapterId && entry.beforeAvailable && entry.afterAvailable;
      return <li key={entry.id}>
        <h5>第 {context.cycleNo} 轮 · {KIND_LABELS[entry.kind]}{context.outcome ? context.outcome === "passed" ? "：通过" : "：未通过" : ""}</h5>
        <p className="novel-rv-detail-desc">{entry.reason}</p>
        <p className="novel-meta">{stampText(entry.changedAt)} · {REVIEW_ISSUE_STATUS_LABELS[entry.fromStatus]} → {REVIEW_ISSUE_STATUS_LABELS[entry.toStatus]}</p>
        {context.assigneeLabel && <p className="novel-meta">作者记录的处理人：{context.assigneeLabel}</p>}
        <p className="novel-meta">实际操作记录：{context.actorLabel}（{context.actorKind}）</p>
        {before && <p>修订前：{before.chapterTitle} · 第 {before.revisionNo} 版{!entry.beforeAvailable && "（快照已不可用）"}</p>}
        {after && <p>复核时：{after.chapterTitle} · 第 {after.revisionNo} 版{!entry.afterAvailable ? "（快照已不可用）" : !entry.afterMatchesCurrent ? "（未匹配当前正文）" : "（与当前正文一致）"}</p>}
        {context.continuityObservation && <section aria-label="本次人工结论引用的规则复查">
          <h5>引用的连续性规则复查</h5>
          <p>第 {context.continuityObservation.sequence} 次 · {context.continuityObservation.outcome === "not_matched" ? "未再发现" : "发现问题"} · {stampText(context.continuityObservation.createdAt)}</p>
          <p className="novel-meta">{context.continuityObservation.ruleTitle} v{context.continuityObservation.ruleVersion} · 结构规则检查</p>
          <p className="novel-meta">运行：{context.continuityObservation.runId} · 记录：{context.continuityObservation.observationId}</p>
          <p className="novel-meta">这是当次规则结果，不代表当前正文，也不替代本条人工结论。后续检查不会改写此引用。</p>
        </section>}
        {comparable && navigateTo ? <button type="button" className="novel-btn" disabled={blocked}
          onClick={() => navigateTo({ moduleId: "revisions", chapterId: before.chapterId,
            comparison: { beforeId: before.revisionId, afterId: after.revisionId }, returnTo: { moduleId: "review", issueId } })}>
          查看修订前后差异
        </button> : before && after ? <p className="novel-meta">{!comparable ? "相关快照无法对比，人工结论与版本记录仍保留。"
          : inManuscript ? "可在审校问题详情中查看修订前后差异。" : "当前无法打开版本对比，历史结论仍保留。"}</p> : null}
      </li>;
    })}</ol>
  </section>;
}
