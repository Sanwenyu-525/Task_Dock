import { useEffect, useState } from "react";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { novelChapterMergeList, type ManuscriptChapterMergeRecord } from "./manuscriptChapterMergeIpc";
import { errorText } from "./shared";
import "./novel.css";

export type ManuscriptChapterMergeHistoryProps = {
  projectId: string;
  chapterId: string;
  refreshKey?: number;
  onOpenRevision?: (chapterId: string, revisionId: string) => void;
};

/** 只读列表不读取版本正文；版本打开及关闭由宿主负责。 */
export function ManuscriptChapterMergeHistory(props: ManuscriptChapterMergeHistoryProps) {
  return <ChapterMergeHistory key={JSON.stringify([props.projectId, props.chapterId])} {...props} />;
}

function ChapterMergeHistory({ projectId, chapterId, refreshKey, onOpenRevision }: ManuscriptChapterMergeHistoryProps) {
  const [records, setRecords] = useState<ManuscriptChapterMergeRecord[] | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setRecords(null); setError("");
    void novelChapterMergeList(projectId, chapterId).then(rows => {
      if (active) setRecords(rows);
    }).catch(cause => {
      if (active) setError(`无法读取合章记录：${errorText(cause)}`);
    });
    return () => { active = false; };
  }, [projectId, chapterId, refreshKey, retry]);

  return <section className="novel-form-section" aria-label="合章记录" style={{ overflowWrap: "anywhere" }}>
    <header className="novel-form-section-head"><h3>合章记录</h3>
      <p className="novel-meta">按合章当时的卷章名称回查；查看版本不会恢复或修改正文。</p>
    </header>
    {!records && !error && <p role="status">正在读取合章记录…</p>}
    {error && <><p role="alert" className="novel-field-error">{error}</p>
      <button type="button" className="novel-btn-ghost" onClick={() => setRetry(value => value + 1)}>重试读取合章记录</button></>}
    {records?.length === 0 && <p>本章还没有合章记录。</p>}
    {!!records?.length && <ol className="novel-field-stack" style={{ margin: 0, paddingInlineStart: "var(--space-5)" }}>
      {records.map(record => <li key={record.id} data-merge-id={record.id}>
        <article aria-label={`${record.sourceTitle} 合入 ${record.targetTitle}`}>
          <h4>{record.sourceTitle} → {record.targetTitle}</h4>
          <p className="novel-meta"><time dateTime={record.createdAt}>{formatLocalizedDateTime(record.createdAt)}</time></p>
          <p>来源原位置：{record.sourceVolumeTitle || "未分卷"} / {record.sourceTitle}（只读保留）</p>
          <p>目标原位置：{record.targetVolumeTitle || "未分卷"} / {record.targetTitle}</p>
          <div className="novel-field-stack">
            <MergeRevision label="来源原文" chapterId={record.sourceChapterId} revisionId={record.sourceBeforeRevisionId} onOpen={onOpenRevision} />
            <MergeRevision label="目标合章前" chapterId={record.targetChapterId} revisionId={record.targetBeforeRevisionId} onOpen={onOpenRevision} />
            <MergeRevision label="目标合章后" chapterId={record.targetChapterId} revisionId={record.targetAfterRevisionId} onOpen={onOpenRevision} />
          </div>
        </article>
      </li>)}
    </ol>}
  </section>;
}

function MergeRevision({ label, chapterId, revisionId, onOpen }: {
  label: string;
  chapterId: string;
  revisionId: string;
  onOpen?: (chapterId: string, revisionId: string) => void;
}) {
  return onOpen ? <button type="button" className="novel-btn-ghost" onClick={() => onOpen(chapterId, revisionId)}>查看{label}</button>
    : <p className="novel-meta">{label} · 章节 ID：<code>{chapterId}</code> · 版本 ID：<code>{revisionId}</code></p>;
}
