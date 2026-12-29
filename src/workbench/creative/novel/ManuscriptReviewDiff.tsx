import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog } from "../../../components/ui";
import { novelChapterGet } from "../../../lib/bridge";
import { novelManuscriptRevisionDiff } from "./manuscriptIpc";
import { ManuscriptReviewDiffView } from "./ManuscriptReviewDiffView";
import type { NovelRevisionDiff, NovelRevisionDiffLine } from "./manuscriptTypes";
import { reviewDiffRange } from "./reviewEvidenceLocation";
import type { ReviewComparison } from "./reviewWorkflowComparison";
import { novelReviewWorkflowSnapshot } from "./reviewWorkflowIpc";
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

export type LocateReviewChange = (text: string, range: { start: number; end: number }) => boolean;

export function ManuscriptReviewDiff({ projectId, chapterId, chapterTitle, issueId, issueRevision, issueTitle,
  comparison, currentHash, onClose, onLocate }: {
  projectId: string;
  chapterId: string;
  issueId: string;
  issueRevision?: number;
  chapterTitle: string;
  issueTitle: string;
  comparison: ReviewComparison;
  currentHash: string | null;
  onClose: () => void;
  onLocate?: LocateReviewChange;
}) {
  const [result, setResult] = useState<NovelRevisionDiff | string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const { before, after } = comparison;
  const hash = after ? null : currentHash;
  const changed = !after && !hash;
  const [locating, setLocating] = useState(false);
  const locateRef = useRef(onLocate);
  useLayoutEffect(() => {
    locateRef.current = hash ? onLocate : undefined;
    return () => { locateRef.current = undefined; };
  }, [onLocate, hash]);

  async function locate(line: NovelRevisionDiffLine) {
    if (!hash || locating || !result || typeof result === "string") return;
    setLocating(true);
    try {
      // 复核窗口暂停列表刷新；问题可能单独改绑，不能仅凭原章正文未变就跳转。
      const [{ chapter }, workflow] = await Promise.all([
        novelChapterGet(chapterId, projectId), novelReviewWorkflowSnapshot(projectId, issueId),
      ]);
      if (!locateRef.current) return;
      if (workflow.projectId !== projectId || workflow.issueId !== issueId || workflow.issueRevision !== issueRevision ||
          workflow.currentEvidence?.chapterId !== chapterId) {
        setResult("审校问题或关联章节已变化，未跳转。请返回问题列表重新核对。");
        return;
      }
      const range = chapter.projectId === projectId && chapter.id === chapterId && chapter.contentSha256 === hash
        && workflow.currentEvidence.contentSha256 === hash
        ? reviewDiffRange(chapter.content, result.lines, line) : null;
      if (!range || !locateRef.current(chapter.content.replace(/\r\n?/g, "\n"), range)) {
        setResult("正文或位置已变化，未跳转。请返回正文核对后重新打开。");
      }
    } catch (cause) {
      if (locateRef.current) setResult(errorText(cause));
    } finally {
      setLocating(false);
    }
  }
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
      : result ? <ManuscriptReviewDiffView diff={result} onLocate={onLocate && !after ? locate : undefined} locating={locating}
        beforeLabel={`${sourceNames[comparison.kind]} · 第 ${before.revisionNo} 版`}
        afterLabel={after ? `复核时 · 第 ${after.revisionNo} 版` : "当前已保存正文"} />
      : <p role="status">正在读取正文差异…</p>}
  </Dialog>;
}
