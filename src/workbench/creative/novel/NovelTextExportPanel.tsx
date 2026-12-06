import { useEffect, useRef, useState } from "react";
import { WorkspacePanel } from "../../../components/ui";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { novelExportCreate, novelExportGet, novelExportList, novelExportOpen } from "./exportIpc";
import type { NovelExportDetail, NovelExportRecord } from "./exportIpc";
import { errorText } from "./shared";
import "./novelTextExport.css";

const PAGE_SIZE = 10;

/** 父组件按 projectId 挂载，迟到的历史查询不能替换新选择或新导出。 */
export function NovelTextExportPanel({ projectId, archived, hasChapters, readGeneration, onExported }: {
  projectId: string; archived: boolean; hasChapters: boolean; readGeneration: number; onExported: () => void;
}) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<{ items: NovelExportRecord[]; total: number } | null>(null);
  const [listError, setListError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<NovelExportDetail | null>(null);
  const [readingId, setReadingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const lock = useRef(false);
  const selection = useRef(0);
  const reload = () => setRefresh(n => n + 1);

  useEffect(() => {
    let active = true;
    setListError("");
    void novelExportList(projectId, PAGE_SIZE, offset).then(
      rows => { if (active) setHistory(rows); },
      cause => { if (active) setListError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [projectId, offset, refresh, readGeneration]);

  const create = async () => {
    if (lock.current) return;
    lock.current = true;
    ++selection.current;
    setBusy(true);
    setReadingId("");
    setError("");
    setMessage("");
    try {
      const result = await novelExportCreate(projectId);
      setDetail(result);
      setOffset(0);
      setExpanded(true);
      onExported();
      setMessage(`已导出 ${result.record.chapterCount} 章`);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  const read = async (id: string) => {
    const request = ++selection.current;
    setReadingId(id);
    setDetail(null);
    setError("");
    setMessage("");
    try {
      const result = await novelExportGet(projectId, id);
      if (request === selection.current) setDetail(result);
    } catch (cause) {
      if (request === selection.current) setError(errorText(cause));
    } finally {
      if (request === selection.current) setReadingId("");
    }
  };

  function page(nextOffset: number) {
    ++selection.current;
    setDetail(null);
    setReadingId("");
    setMessage("");
    setError("");
    setHistory(null);
    setOffset(nextOffset);
  }

  const record = detail?.record;
  return (
    <WorkspacePanel title="文本导出" subtitle="按卷章目录导出已保存的全书正文，并记录每章版本。"
      testId="novel-text-export" className="novel-text-export"
      actions={<button type="button" className="novel-btn" disabled={archived || !hasChapters || busy}
        onClick={() => void create()}>{busy ? "正在导出…" : "导出全书 TXT"}</button>}>
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="novel-pub-link" aria-expanded={expanded}
        onClick={() => { setExpanded(!expanded); if (!expanded) reload(); }}>
        导出记录{history ? `（${history.total}）` : ""}
      </button>
      {expanded && <div className="novel-text-export-history">
        {listError && <p role="alert">{listError} <button type="button" className="novel-pub-link" onClick={reload}>重试读取记录</button></p>}
        {!listError && !history && <p role="status">正在读取导出记录…</p>}
        {history?.total === 0 && <p>还没有导出记录</p>}
        {!!history?.items.length && <ul className="novel-text-export-list" aria-label="已导出的文件">
          {history.items.map((item, index) => <li key={item.id}>
            <button type="button" className="novel-text-export-item" aria-pressed={record?.id === item.id}
              disabled={busy || readingId === item.id} onClick={() => void read(item.id)}>
              <strong>{item.fileName}</strong>
              <span>第 {history.total - offset - index} 次 · {formatLocalizedDateTime(item.createdAt)} · {item.chapterCount} 章</span>
            </button>
          </li>)}
        </ul>}
        {(offset > 0 || (history && history.total > PAGE_SIZE)) && <div className="novel-text-export-tools">
          <button type="button" className="novel-btn-ghost" disabled={busy || !offset} onClick={() => page(offset - PAGE_SIZE)}>上一页</button>
          <button type="button" className="novel-btn-ghost" disabled={busy || !history || offset + PAGE_SIZE >= history.total}
            onClick={() => page(offset + PAGE_SIZE)}>下一页</button>
        </div>}
        {readingId && <p role="status">正在读取章节版本…</p>}
        {record && detail && <section aria-label="导出详情" className="novel-text-export-detail">
          <h4>{record.fileName}</h4>
          <p className="novel-text-export-path">{record.filePath}</p>
          {record.fileExists ? <div className="novel-text-export-tools">
            <button type="button" className="novel-btn-ghost"
              onClick={() => {
                setError("");
                void novelExportOpen(projectId, record.id).then(
                  () => setMessage(`已请求系统打开 ${record.fileName}`),
                  cause => setError(errorText(cause)),
                );
              }}>打开 TXT 文件</button>
          </div> : <p>原位置未找到文件，仍可查看导出时的章节版本。</p>}
          <h4>导出时的章节版本</h4>
          <ol className="novel-text-export-versions">
            {detail.chapters.map(chapter => <li key={chapter.chapterId}>
              <span>{chapter.position + 1}. {chapter.volumeTitle && `${chapter.volumeTitle} / `}{chapter.chapterTitle}</span>
              <strong>v{chapter.revisionNo}</strong>
            </li>)}
          </ol>
        </section>}
      </div>}
    </WorkspacePanel>
  );
}
