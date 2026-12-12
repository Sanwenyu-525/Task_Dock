import { useEffect, useState } from "react";
import { Dialog } from "../../../components/ui";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import { ManuscriptReviewDiffView } from "./ManuscriptReviewDiffView";
import type { NovelRevisionDiff } from "./manuscriptTypes";
import type { ReviewComparison } from "./reviewWorkflowComparison";
import { errorText } from "./shared";

const sourceNames = { active: "本轮修订前", approved: "复核通过时", history: "修订前", binding: "问题绑定稿" };

/** 审校记录必须比较当时的两份凭证；只有明确选择当前稿才能使用本章已保存内容。 */
function matches(diff: NovelRevisionDiff, target: ReviewComparison, hash: string | null) {
  const { from, to } = diff;
  const { before, after } = target;
  if (from.revisionId !== before.revisionId || from.revisionNo !== before.revisionNo ||
      (target.kind !== "binding" && from.contentSha256 !== target.before.contentSha256)) return false;
  return after
    ? to.revisionId === after.revisionId && to.revisionNo === after.revisionNo && to.contentSha256 === after.contentSha256
    : to.revisionId === null && to.revisionNo === null && to.contentSha256 === hash;
}

export function ManuscriptReviewDiff({ projectId, chapterId, chapterTitle, issueTitle, comparison, currentHash, onClose }: {
  projectId: string;
  chapterId: string;
  chapterTitle: string;
  issueTitle: string;
  comparison: ReviewComparison;
  currentHash: string | null;
  onClose: () => void;
}) {
  const [result, setResult] = useState<NovelRevisionDiff | string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { before, after } = comparison;
  const hash = after ? null : currentHash;
  const changed = !after && !hash;
  useEffect(() => {
    if (changed) return;
    if (before.chapterId !== chapterId || !before.revisionId ||
        (after && (after.chapterId !== chapterId || !after.revisionId))) {
      setResult("这条记录缺少本章快照，无法对比。");
      return;
    }
    let active = true;
    void novelManuscriptRevisionDiff(projectId, chapterId, before.revisionId, after?.revisionId ?? null)
      .then(diff => {
        if (active) setResult(matches(diff, comparison, hash) ? diff : "稿件与所选版本不一致，请返回正文重新核对。");
      }).catch(cause => { if (active) setResult(errorText(cause)); });
    return () => { active = false; };
  }, [projectId, chapterId, comparison, before, after, hash, changed, attempt]);

  return <Dialog open title="修订差异" size="lg" panelClassName="novel-ms-review-diff" onClose={onClose} footer={<>
    {!changed && typeof result === "string" && <button type="button" className="btn"
      onClick={() => { setResult(null); setAttempt(n => n + 1); }}>重试对比</button>}
    <button type="button" className="btn primary" onClick={onClose}>返回复核</button>
  </>}>
    <span className="novel-meta">{chapterTitle} · {issueTitle}</span>
    {changed ? <p role="alert">正文已变化，请返回正文重新核对。</p>
      : typeof result === "string" ? <p role="alert" className="novel-field-error">正文对比失败：{result}</p>
      : result ? <ManuscriptReviewDiffView diff={result}
        beforeLabel={`${sourceNames[comparison.kind]} · 第 ${before.revisionNo} 版`}
        afterLabel={after ? `复核时 · 第 ${after.revisionNo} 版` : "当前已保存正文"} />
      : <p role="status">正在读取正文差异…</p>}
  </Dialog>;
}
