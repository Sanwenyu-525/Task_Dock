import type { NovelContinuityFinding } from "./continuity";
import { continuitySourceLabel, continuityStatusLabel, evidenceTypeLabel, stampText } from "./continuity";
import type { ContinuityReviewSource } from "./continuityReviewIpc";
import "./reviewReferenceList.css";

/** 同一份发现证据用于转换前核对和转换后的不可变凭证。 */
export function ContinuityReviewEvidence({ finding, baseline, chapterTitle }: {
  finding: NovelContinuityFinding;
  baseline: ContinuityReviewSource["snapshot"]["chapterBaseline"];
  chapterTitle?: string;
}) {
  return <>
    <p><strong>{finding.title}</strong></p>
    <p className="novel-meta">{finding.ruleTitle} · {continuitySourceLabel(finding.source)} · {continuityStatusLabel(finding.status)}</p>
    {finding.explanation && <p className="novel-rv-detail-desc">{finding.explanation}</p>}
    <p>关联章节：{chapterTitle || finding.scopeChapterTitle || (baseline ? "已关联章节，名称暂不可用" : "未绑定章节")}</p>
    {finding.scopeSceneTitle && <p>关联场景：{finding.scopeSceneTitle}</p>}
    <h5>发现证据（{finding.evidence.length}）</h5>
    {finding.evidence.length ? <ul className="novel-review-reference-list">
      {finding.evidence.map(item => <li key={item.id}>
        <span>{evidenceTypeLabel(item.refType)} · {item.label || item.refId}</span>
        {item.excerpt && <p className="novel-rv-detail-desc">{item.excerpt}</p>}
      </li>)}
    </ul> : <p className="novel-meta">原发现没有附加证据条目，以上说明会随来源凭证保留。</p>}
    {finding.history.length > 0 && <details>
      <summary>转换时状态历史（{finding.history.length}）</summary>
      <ol className="novel-review-reference-list">{finding.history.map(item => <li key={item.id}>
        {item.fromStatus ? `${continuityStatusLabel(item.fromStatus)} → ` : "创建 → "}{continuityStatusLabel(item.toStatus)}
        <p className="novel-meta">{stampText(item.changedAt)} · {item.reason}</p>
      </li>)}</ol>
    </details>}
  </>;
}
