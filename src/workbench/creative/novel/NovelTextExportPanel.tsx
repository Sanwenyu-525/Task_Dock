import { useCallback, useEffect, useRef, useState } from "react";
import { WorkspacePanel } from "../../../components/ui";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { CreativeModuleProps } from "../types";
import { novelExportCreate, novelExportGet, novelExportList, novelExportOpen } from "./exportIpc";
import type { NovelExportDetail } from "./exportIpc";
import { NovelBetaReadPanel } from "./NovelBetaReadPanel";
import { NovelExportSelectionDialog } from "./NovelExportSelectionDialog";
import { errorText } from "./shared";
import "./novelTextExport.css";

const PAGE_SIZE = 10;

/** 父组件按 projectId 挂载，迟到的历史查询不能替换新选择或新导出。 */
export function NovelTextExportPanel({ projectId, archived, hasChapters, readGeneration, onExported,
  navigationRequest, onNavigationConsumed, navigateTo, confirmModuleLeave }: {
  projectId: string; archived: boolean; hasChapters: boolean; readGeneration: number; onExported: () => void;
  confirmModuleLeave?: () => Promise<boolean>;
} & Partial<Pick<CreativeModuleProps, "navigationRequest" | "onNavigationConsumed" | "navigateTo">>) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof novelExportList>> | null>(null);
  const [listError, setListError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<NovelExportDetail | null>(null);
  const [readingId, setReadingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [selecting, setSelecting] = useState(false);
  const [betaReadEntry, setBetaReadEntry] = useState<{ exportId: string; feedbackId?: string; readingChapterId?: string } | null>(null);
  const lock = useRef(false);
  const selection = useRef(0);
  const consumedNavigation = useRef<string | null>(null);
  const alive = useRef(true);
  const chapterSelectionAvailable = history?.supportsChapterSelection === true;
  const reload = () => setRefresh(n => n + 1);
  const canChangeExport = useCallback(async () => {
    return betaReadEntry && confirmModuleLeave ? confirmModuleLeave() : true;
  }, [betaReadEntry, confirmModuleLeave]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; ++selection.current; };
  }, []);

  useEffect(() => {
    let active = true;
    setListError("");
    void novelExportList(projectId, PAGE_SIZE, offset).then(
      rows => { if (active) setHistory(rows); },
      cause => { if (active) setListError(errorText(cause)); },
    );
    return () => { active = false; };
  }, [projectId, offset, refresh, readGeneration]);

  const create = async (chapterIds?: string[]) => {
    if (archived || (chapterIds && (!chapterSelectionAvailable || !chapterIds.length)) || !(await canChangeExport())) return false;
    if (lock.current) return false;
    lock.current = true;
    ++selection.current;
    setBusy(true);
    setReadingId("");
    setBetaReadEntry(null);
    setError("");
    setMessage("");
    try {
      const result = await novelExportCreate(projectId, chapterIds);
      if (!alive.current) return false;
      setDetail(result);
      setOffset(0);
      setExpanded(true);
      setSelecting(false);
      reload();
      onExported();
      setMessage(`已导出 ${result.record.chapterCount} 章`);
      return true;
    } catch (cause) {
      if (alive.current) setError(errorText(cause));
      return false;
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const read = useCallback(async (id: string, feedbackId?: string, readingChapterId?: string) => {
    if (!(await canChangeExport()) || lock.current) return;
    const request = ++selection.current;
    setReadingId(id);
    setDetail(null);
    setBetaReadEntry(null);
    setExpanded(true);
    setError("");
    setMessage("");
    try {
      const result = await novelExportGet(projectId, id);
      if (request === selection.current) {
        setDetail(result);
        if (feedbackId) setBetaReadEntry({ exportId: id, feedbackId, readingChapterId });
      }
    } catch (cause) {
      if (request === selection.current) setError(errorText(cause));
    } finally {
      if (request === selection.current) setReadingId("");
    }
  }, [canChangeExport, projectId]);

  useEffect(() => {
    if (navigationRequest?.target.moduleId !== "publish" || consumedNavigation.current === navigationRequest.id) return;
    consumedNavigation.current = navigationRequest.id;
    const target = navigationRequest.target;
    if (Date.now() - navigationRequest.createdAt < 20_000) void read(target.exportId, target.betaReadFeedbackId, target.readingChapterId);
    else setError("试读反馈定位已过期，请从审校问题再次打开。");
    onNavigationConsumed?.(navigationRequest.id);
  }, [navigationRequest, onNavigationConsumed, read]);

  async function page(nextOffset: number) {
    if (!(await canChangeExport())) return;
    ++selection.current;
    setDetail(null);
    setBetaReadEntry(null);
    setReadingId("");
    setMessage("");
    setError("");
    setHistory(null);
    setOffset(nextOffset);
  }

  const record = detail?.record;
  const betaReadOpen = Boolean(record && betaReadEntry?.exportId === record.id);
  return (
    <WorkspacePanel title="文本导出" subtitle="按卷章目录导出全书或所选章节的已保存正文，并记录每章版本。"
      testId="novel-text-export" className="novel-text-export"
      actions={<div className="novel-text-export-tools">
        <button type="button" className="novel-btn" disabled={archived || !hasChapters || busy}
          onClick={() => void create()}>{busy ? "正在导出…" : "导出全书 TXT"}</button>
        <button type="button" className="novel-btn-ghost" disabled={archived || !hasChapters || busy || !chapterSelectionAvailable}
          onClick={() => { setError(""); setSelecting(true); }}>选择章节导出</button>
      </div>}>
      <NovelExportSelectionDialog projectId={projectId} open={selecting} busy={busy} error={error}
        onClose={() => { setSelecting(false); setError(""); }} onExport={create} />
      {history && !chapterSelectionAvailable && <p className="novel-meta">当前桌面后端还不支持选章导出。</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="novel-pub-link" aria-expanded={expanded}
        onClick={async () => {
          if (expanded && !(await canChangeExport())) return;
          setExpanded(!expanded);
          if (expanded) setBetaReadEntry(null);
          else reload();
        }}>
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
              <span>第 {history.total - offset - index} 次 · {formatLocalizedDateTime(item.createdAt)} · {item.scopeKind === "selection" ? "选章" : "全书"} · {item.chapterCount} 章</span>
            </button>
          </li>)}
        </ul>}
        {(offset > 0 || (history && history.total > PAGE_SIZE)) && <div className="novel-text-export-tools">
          <button type="button" className="novel-btn-ghost" disabled={busy || !offset} onClick={() => void page(offset - PAGE_SIZE)}>上一页</button>
          <button type="button" className="novel-btn-ghost" disabled={busy || !history || offset + PAGE_SIZE >= history.total}
            onClick={() => void page(offset + PAGE_SIZE)}>下一页</button>
        </div>}
        {readingId && <p role="status">正在读取章节版本…</p>}
        {record && detail && <section aria-label="导出详情" className="novel-text-export-detail">
          <h4>{record.fileName}</h4>
          <p data-testid="novel-export-scope">交付范围：{record.scopeKind === "selection" ? "选章" : "全书"} · {record.chapterCount} 章</p>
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
          <p className="novel-meta">可登记这份交付稿的试读读者，反馈章节只取自下方实际清单。</p>
          <button type="button" className="novel-btn" aria-expanded={betaReadOpen}
            onClick={async () => {
              if (betaReadOpen && !(await canChangeExport())) return;
              setBetaReadEntry(betaReadOpen ? null : { exportId: record.id });
            }}>{betaReadOpen ? "收起试读反馈" : "试读反馈"}</button>
          {betaReadOpen && <NovelBetaReadPanel key={record.id} projectId={projectId} archived={archived}
            exportDetail={detail} initialFeedbackId={betaReadEntry?.feedbackId}
            initialReadingChapterId={betaReadEntry?.readingChapterId}
            onOpenManuscript={navigateTo ? (chapterId, betaReadFeedbackId) => navigateTo({
              moduleId: "manuscript", chapterId, returnTo: { moduleId: "publish", exportId: record.id, betaReadFeedbackId, readingChapterId: chapterId },
            }) : undefined}
            onOpenIssue={navigateTo ? (issueId) => navigateTo({ moduleId: "review", issueId }) : undefined} />}
          <h4>本次交付的实际章节与版本</h4>
          <p className="novel-meta">稿内序号表示这份交付稿的排列位置；卷名、原章名与版本均保存自导出时。</p>
          <ol className="novel-text-export-versions" aria-label="本次交付的实际章节与版本">
            {detail.chapters.map(chapter => <li key={chapter.chapterId} data-export-manifest-chapter-id={chapter.chapterId}>
              <span>稿内第 {chapter.position + 1} 项 · {chapter.volumeTitle || "未分卷"} / {chapter.chapterTitle}{!chapter.wordCount && " · 空章（0 字）"}</span>
              <strong>v{chapter.revisionNo}</strong>
            </li>)}
          </ol>
        </section>}
      </div>}
    </WorkspacePanel>
  );
}
