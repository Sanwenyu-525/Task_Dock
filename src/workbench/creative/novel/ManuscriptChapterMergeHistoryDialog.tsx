import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Dialog, WorkspaceState } from "../../../components/ui";
import { errorMessage } from "../../../lib/errors";
import { ManuscriptChapterMergeHistory } from "./ManuscriptChapterMergeHistory";
import { novelManuscriptRevisionGet } from "./manuscriptIpc";
import type { NovelManuscriptRevisionDetail } from "./revisionsReview";
import "./revisionOverview.css";

type HistoryRevision = { chapterId: string; revisionId: string };

type HistoryDialogProps = { projectId: string; chapterId: string; onClose: () => void };

export function ManuscriptChapterMergeHistoryDialog(props: HistoryDialogProps) {
  return <HistoryDialogSession key={JSON.stringify([props.projectId, props.chapterId])} {...props} />;
}

function HistoryDialogSession({ projectId, chapterId, onClose }: HistoryDialogProps) {
  const [selection, setSelection] = useState<HistoryRevision | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const returnTo = useRef<{ button: HTMLElement | null; scrollTop: number } | null>(null);
  function openRevision(sourceChapterId: string, revisionId: string) {
    const body = list.current?.closest(".ui-dialog-body");
    returnTo.current = { button: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      scrollTop: body?.scrollTop ?? 0 };
    setSelection({ chapterId: sourceChapterId, revisionId });
  }
  useLayoutEffect(() => {
    const body = list.current?.closest(".ui-dialog-body");
    if (!body) return;
    if (selection) body.scrollTop = 0;
    else if (returnTo.current) {
      const { button, scrollTop } = returnTo.current;
      returnTo.current = null;
      body.scrollTop = scrollTop;
      if (button?.isConnected && list.current?.contains(button)) button.focus({ preventScroll: true });
      else list.current?.querySelector<HTMLElement>("button")?.focus({ preventScroll: true });
    }
  }, [selection]);
  return <Dialog open title="合章记录" size="lg" onClose={onClose} footer={
    <button className="ws-btn ws-btn-quiet" type="button" onClick={onClose}>关闭</button>
  }>
    <div ref={list} hidden={!!selection}>
      <ManuscriptChapterMergeHistory projectId={projectId} chapterId={chapterId} onOpenRevision={openRevision} />
    </div>
    {selection && <MergeRevisionReader
      key={JSON.stringify([selection.chapterId, selection.revisionId])}
      projectId={projectId}
      selection={selection}
      onBack={() => setSelection(null)}
    />}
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
  const [retry, setRetry] = useState(0);
  const backButton = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => { backButton.current?.focus({ preventScroll: true }); }, []);
  useEffect(() => {
    let live = true;
    setRevision(null); setError(null);
    void novelManuscriptRevisionGet(projectId, revisionId).then((result) => {
      if (!live) return;
      if (result.projectId !== projectId || result.chapterId !== chapterId || result.id !== revisionId) {
        setError("此版本与原合章记录不符");
        return;
      }
      setRevision(result);
    }).catch((cause) => { if (live) setError(errorMessage(cause)); });
    return () => { live = false; };
  }, [chapterId, projectId, revisionId, retry]);
  return <>
    <button ref={backButton} type="button" className="ws-btn ws-btn-quiet" onClick={onBack}>返回合章记录</button>
    {error ? <>
      <p role="alert" className="novel-field-error">{error}</p>
      <button type="button" className="novel-btn-ghost" onClick={() => setRetry(value => value + 1)}>重试读取本版本</button>
    </> : revision ? <>
      <p>v{revision.revisionNo} · {revision.wordCount} 字</p>
      <pre className="novel-rev-preview-text" tabIndex={0} aria-label="合章历史版本正文">{revision.content}</pre>
    </> : <WorkspaceState kind="loading" title="正在读取合章版本…" />}
  </>;
}
