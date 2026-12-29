import { useEffect, useState, type RefObject } from "react";
import { Dialog } from "../../../components/ui";
import { novelChapterGet } from "../../../lib/bridge";
import { ManuscriptReviewDiff, type LocateReviewChange } from "./ManuscriptReviewDiff";
import { ReviewIssueWorkflow } from "./ReviewIssueWorkflow";
import type { ReviewComparison } from "./reviewWorkflowComparison";
import type { ReviewWorkflowActionResult } from "./reviewWorkflowIpc";
import type { NovelReviewIssue } from "./revisionsReview";
import { errorText } from "./shared";
import "./reviewPanel.css";
import "./reviewReferenceList.css";

type Props = {
  issue: NovelReviewIssue;
  chapterTitle: string;
  draft: string;
  flush: RefObject<() => Promise<boolean>>;
  archived: boolean;
  next?: NovelReviewIssue;
  onLocate?: LocateReviewChange;
  onClose: (destination: "editor" | "list" | "next") => void;
};

const outcomes = {
  revision_started: "已保留修订前版本。回到正文改稿后，再打开这里记录复核。",
  manual_review_failed: "已保存未通过结论，问题仍在修改中。",
  manual_review_passed: "已保存通过结论并关闭问题。",
  reopened: "问题已重新打开，原修订记录已保留。",
};

/** 保留当前编辑器和选区。只有保存成功、落库正文与眼前稿件一致时才允许建立修订凭证。 */
export function ManuscriptIssueReview({ issue, chapterTitle, draft, flush, archived, next, onClose, onLocate }: Props) {
  const [body] = useState(() => draft.replace(/\r\n?/g, "\n"));
  const [hash, setHash] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<ReviewWorkflowActionResult | null>(null);
  const [comparison, setComparison] = useState<ReviewComparison | null>(null);
  const changed = body !== draft.replace(/\r\n?/g, "\n");
  const { projectId, chapterId } = issue;
  useEffect(() => {
    let current = true;
    async function prepare() {
      if (!chapterId) throw new Error("问题未关联本章。");
      if (!archived && !await flush.current()) {
        throw new Error("正文尚未保存，请返回正文处理保存失败或冲突。");
      }
      if (!current) return;
      const { chapter } = await novelChapterGet(chapterId, projectId);
      if (!current) return;
      if (chapter.projectId !== projectId || chapter.id !== chapterId || !chapter.contentSha256 ||
          chapter.content.replace(/\r\n?/g, "\n") !== body) {
        throw new Error("当前编辑器与已保存的正文不一致，请返回正文核对。");
      }
      setHash(chapter.contentSha256);
    }
    void prepare().catch(cause => { if (current) setError(errorText(cause)); });
    return () => { current = false; };
  }, [archived, body, chapterId, projectId, flush]);

  return <Dialog open title="本章修订与复核" size="lg" panelClassName="novel-ms-review"
    dismissOnScrim={!busy && !comparison} onClose={() => { if (!busy && !comparison) onClose("editor"); }}
    footer={<>
      <button type="button" className="btn" disabled={busy} onClick={() => onClose("list")}>返回问题列表</button>
      <button type="button" className="btn" disabled={busy} onClick={() => onClose("editor")}>返回正文</button>
      {saved?.kind === "manual_review_passed" && next &&
        <button type="button" className="btn primary" disabled={busy || changed}
          data-tip={`下一条 · ${next.title} · ${next.roundName}`} onClick={() => onClose("next")}>继续下一条</button>}
    </>}>
    <div className="novel-review-reference-content">
      <span className="novel-meta">{chapterTitle} · {issue.roundName}</span>
      <strong>{issue.title}</strong>
      {issue.evidence && <p className="novel-review-evidence-quote">“{issue.evidence}”</p>}
      {issue.description && <p>{issue.description}</p>}
      {issue.suggestedAction && <p>修改建议 · {issue.suggestedAction}</p>}
      {error || changed
        ? <p role="alert" className="novel-field-error">{error || "正文已变化，请返回正文核对后再打开。"}</p>
        : !hash && <p role="status">正在核对已保存的正文…</p>}
      {saved && <p role="status">{outcomes[saved.kind]}</p>}
      {hash && <ReviewIssueWorkflow projectId={projectId}
        issue={saved ? { ...issue, revision: saved.issueRevision, status: saved.toStatus } : issue}
        archived={archived} blocked={changed || Boolean(error)} manuscriptHash={hash}
        onActivityChange={setBusy} onChanged={setSaved} onCompare={setComparison} />}
    </div>
    {comparison && chapterId && <ManuscriptReviewDiff projectId={projectId} chapterId={chapterId}
      issueId={issue.id} issueRevision={saved?.issueRevision ?? issue.revision}
      chapterTitle={chapterTitle} issueTitle={issue.title} comparison={comparison}
      currentHash={changed ? null : hash} onClose={() => setComparison(null)} onLocate={onLocate} />}
  </Dialog>;
}
