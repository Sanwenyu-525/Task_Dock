import { useEffect, useState } from "react";
import { Dialog, WorkspaceState } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { ManuscriptChapterMergeHistory } from "./ManuscriptChapterMergeHistory";
import { novelManuscriptRevisionGet } from "./manuscriptIpc";
import type { NovelManuscriptRevisionDetail } from "./revisionsReview";
import "./revisionOverview.css";

type HistoryRevision = { chapterId: string; revisionId: string };

export function ManuscriptChapterMergeHistoryDialog({ projectId, chapterId, onClose }: {
  projectId: string;
  chapterId: string;
  onClose: () => void;
}) {
  const [selection, setSelection] = useState<HistoryRevision | null>(null);
  return <Dialog open title="合章记录" size="lg" onClose={onClose} footer={
    <button className="ws-btn ws-btn-quiet" type="button" onClick={onClose}>关闭</button>
  }>
    {selection ? <MergeRevisionReader
      key={selection.revisionId}
      projectId={projectId}
      selection={selection}
      onBack={() => setSelection(null)}
    /> : <ManuscriptChapterMergeHistory projectId={projectId} chapterId={chapterId}
      onOpenRevision={(sourceChapterId, revisionId) => setSelection({ chapterId: sourceChapterId, revisionId })} />}
  </Dialog>;
}

function MergeRevisionReader({ projectId, selection, onBack }: {
  projectId: string;
  selection: HistoryRevision;
  onBack: () => void;
}) {
  const [revision, setRevision] = useState<NovelManuscriptRevisionDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { chapterId, revisionId } = selection;
  useEffect(() => {
    let live = true;
    void novelManuscriptRevisionGet(projectId, revisionId).then((result) => {
      if (!live) return;
      if (result.projectId !== projectId || result.chapterId !== chapterId || result.id !== revisionId) {
        setError("此版本与原合章记录不符");
        return;
      }
      setRevision(result);
    }).catch((cause) => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [chapterId, projectId, revisionId]);
  return <>
    <button type="button" className="ws-btn ws-btn-quiet" onClick={onBack}>返回合章记录</button>
    {error ? <p role="alert">{error}</p> : revision ? <>
      <p>v{revision.revisionNo} · {revision.wordCount} 字</p>
      <pre className="novel-rev-preview-text" tabIndex={0} aria-label="合章历史版本正文">{revision.content}</pre>
    </> : <WorkspaceState kind="loading" title="正在读取合章版本…" />}
  </>;
}
