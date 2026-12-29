import { useCallback, useEffect, useRef, useState } from "react";
import { WorkspacePanel } from "../../../components/ui";
import { formatLocalizedDateTime } from "../../../i18n/format";
import type { CreativeModuleProps } from "../types";
import { novelExportCreate, novelExportGet, novelExportList, novelExportOpen } from "./exportIpc";
import type { NovelExportDetail } from "./exportIpc";
import { ExportComparison } from "./ExportComparison";
import { ExportChapterManifest } from "./ExportChapterManifest";
import { NovelBetaReadPanel } from "./NovelBetaReadPanel";
import { NovelExportSelectionDialog } from "./NovelExportSelectionDialog";
import { errorText } from "./shared";
import "./novelTextExport.css";

const PAGE_SIZE = 10;

type ExportPanelProps = {
  projectId: string; archived: boolean; hasChapters: boolean; readGeneration: number; onExported: () => void;
  confirmModuleLeave?: () => Promise<boolean>;
} & Partial<Pick<CreativeModuleProps, "navigationRequest" | "onNavigationConsumed" | "navigateTo">>;

function confirmedDetail(value: NovelExportDetail, projectId: string, exportId?: string, selectedIds?: readonly string[]) {
  const record = value?.record;
  if (!record?.id || record.projectId !== projectId || (exportId && record.id !== exportId) ||
      (record.scopeKind !== undefined && record.scopeKind !== "book" && record.scopeKind !== "selection") ||
      record.format !== "txt" || record.encoding !== "utf-8" || !Array.isArray(value.chapters) ||
      record.chapterCount !== value.chapters.length || !value.chapters.length) return false;
  const actual = new Set(value.chapters.map(row=>row.chapterId));
  if (actual.size !== value.chapters.length || value.chapters.some((row,index)=>
    typeof row.chapterId!=="string" || !row.chapterId.trim() || row.position!==index)) return false;
  if (selectedIds) return record.scopeKind === "selection" && actual.size === selectedIds.length &&
    selectedIds.every(id=>actual.has(id));
  return true;
}

/** 历史、目录与在途动作必须按作品代次隔离，即使上级复用面板实例。 */
export function NovelTextExportPanel(props: ExportPanelProps) {
  return <NovelTextExportPanelContent key={props.projectId} {...props} />;
}

function NovelTextExportPanelContent({ projectId, archived, hasChapters, readGeneration, onExported,
  navigationRequest, onNavigationConsumed, navigateTo, confirmModuleLeave }: ExportPanelProps) {
  const [offset, setOffset] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [history, setHistory] = useState<Awaited<ReturnType<typeof novelExportList>> | null>(null);
  const [listError, setListError] = useState("");
  const [listLoading, setListLoading] = useState(true);
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState<NovelExportDetail | null>(null);
  const [readingId, setReadingId] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [selectionDraft, setSelectionDraft] = useState<{ repeatFrom?: NovelExportDetail } | null>(null);
  const [betaReadEntry, setBetaReadEntry] = useState<{ exportId: string; feedbackId?: string; readingChapterId?: string } | null>(null);
  const lock = useRef(false);
  const selection = useRef(0);
  const navigationIntent = useRef(0);
  const openFileSequence = useRef(0);
  const consumedNavigation = useRef<string | null>(null);
  const alive = useRef(true);
  const chapterSelectionAvailable = history?.supportsChapterSelection === true && !listError;
  const permission = useRef({archived,hasChapters,chapterSelectionAvailable});
  permission.current={archived,hasChapters,chapterSelectionAvailable};
  const reload = () => setRefresh(n => n + 1);
  const canChangeExport = useCallback(async () => {
    return betaReadEntry && confirmModuleLeave ? confirmModuleLeave() : true;
  }, [betaReadEntry, confirmModuleLeave]);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; ++selection.current; ++navigationIntent.current; };
  }, []);

  useEffect(() => {
    let active = true;
    setListError(""); setListLoading(true);
    void novelExportList(projectId, PAGE_SIZE, offset).then(
      rows => {
        if (!active) return;
        if (!Number.isSafeInteger(rows.total) || rows.total < rows.items.length ||
            rows.items.some(item=>item.projectId!==projectId)) {
          setListError("返回的导出记录与当前作品不一致，请重新读取。"); return;
        }
        // A shorter history (restore/cleanup) must not leave the author on a
        // page that no longer exists.
        const lastOffset = Math.max(0, Math.floor((rows.total-1)/PAGE_SIZE)*PAGE_SIZE);
        if (offset > lastOffset) { setHistory(null); setOffset(lastOffset); return; }
        setHistory(rows);
      },
      cause => { if (active) setListError(errorText(cause)); },
    ).finally(()=>{if(active)setListLoading(false);});
    return () => { active = false; };
  }, [projectId, offset, refresh, readGeneration]);

  const create = async (chapterIds?: string[]) => {
    const permitted=()=>!permission.current.archived && permission.current.hasChapters &&
      (!chapterIds || (permission.current.chapterSelectionAvailable && chapterIds.length>0));
    if (!alive.current || !permitted() || lock.current) return false;
    // Claim the explicit click before awaiting a possible dirty-note prompt.
    // After this batch settles a new explicit click is a new delivery batch.
    lock.current=true;
    ++navigationIntent.current;
    setBusy(true);
    setError("");
    setMessage("");
    let receiptConfirmed=false;
    try {
      if (!(await canChangeExport()) || !alive.current || !permitted()) return false;
      ++selection.current;
      setReadingId("");
      setBetaReadEntry(null);
      const result = await novelExportCreate(projectId, chapterIds);
      if (!alive.current) return false;
      if (!confirmedDetail(result,projectId,undefined,chapterIds) ||
          (!chapterIds && result.record.scopeKind === "selection")) {
        // The command may have committed; never announce a wrong-scope or
        // mismatched manifest as this author's successful delivery.
        setExpanded(true); reload();
        setError("未确认本次导出的实际章节或作品，请先核对导出记录；重新点击将生成新批次。");
        return false;
      }
      receiptConfirmed=true;
      setDetail(result);
      setOffset(0);
      setExpanded(true);
      setSelectionDraft(null);
      reload();
      setMessage(result.record.fileExists ? `已导出 ${result.record.chapterCount} 章`
        : `已记录 ${result.record.chapterCount} 章交付版本；原位置未找到导出文件`);
      onExported();
      return true;
    } catch (cause) {
      if (alive.current) {
        setError(receiptConfirmed ? `交付已经确认，刷新失败：${errorText(cause)}` : `${errorText(cause)}。请先核对导出记录，重新导出会生成新的批次。`);
        reload();
      }
      return false;
    } finally {
      lock.current = false;
      if (alive.current) setBusy(false);
    }
  };

  const read = useCallback(async (id: string, feedbackId?: string, readingChapterId?: string) => {
    const intent=++navigationIntent.current;
    if (!(await canChangeExport()) || !alive.current || lock.current || intent!==navigationIntent.current) return;
    const request = ++selection.current;
    setReadingId(id);
    setDetail(null);
    setBetaReadEntry(null);
    setExpanded(true);
    setError("");
    setMessage("");
    try {
      const result = await novelExportGet(projectId, id);
      if (alive.current && request === selection.current) {
        if (!confirmedDetail(result,projectId,id)) throw new Error("导出详情与所选作品、批次或章节清单不一致，请重新读取。");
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
    const intent=++navigationIntent.current;
    if (!(await canChangeExport()) || !alive.current || lock.current || intent!==navigationIntent.current) return;
    ++selection.current;
    setDetail(null);
    setBetaReadEntry(null);
    setReadingId("");
    setMessage("");
    setError("");
    setHistory(null);
    setOffset(nextOffset);
  }

  // 系统打开已发出后不能撤回；回执只属于发起时仍可见的记录及最新一次点击。
  async function openTxt(record: NovelExportDetail["record"]) {
    const request = ++openFileSequence.current;
    const selected = selection.current;
    const isCurrent = () => alive.current && request === openFileSequence.current && selected === selection.current;
    setError("");
    setMessage("");
    try {
      await novelExportOpen(projectId, record.id);
      if (isCurrent()) setMessage(`已请求系统打开 ${record.fileName}`);
    } catch (cause) {
      if (isCurrent()) setError(errorText(cause));
    }
  }

  const record = detail?.record;
  const recordIndex = history?.items.findIndex(item => item.id === record?.id) ?? -1;
  const ordinal = history && !listLoading && !listError && recordIndex >= 0 ? history.total - offset - recordIndex : undefined;
  const betaReadOpen = Boolean(record && betaReadEntry?.exportId === record.id);
  return (
    <WorkspacePanel title="文本导出" subtitle="按卷章目录导出全书或所选章节的已保存正文，并记录每章版本。"
      testId="novel-text-export" className="novel-text-export"
      actions={<div className="novel-text-export-tools">
        <button type="button" className="novel-btn" disabled={archived || !hasChapters || busy}
          onClick={() => void create()}>{busy ? "正在导出…" : "导出全书 TXT"}</button>
        <button type="button" className="novel-btn-ghost" disabled={archived || !hasChapters || busy || !chapterSelectionAvailable}
          onClick={() => { setError(""); setSelectionDraft({}); }}>选择章节导出</button>
      </div>}>
      <NovelExportSelectionDialog projectId={projectId} open={!!selectionDraft} busy={busy} error={error}
        repeatFrom={selectionDraft?.repeatFrom} readGeneration={readGeneration}
        blockedReason={archived ? "项目已归档，当前不能导出。" : !hasChapters ? "当前还没有可导出的章节。"
          : listError ? "导出能力暂未核实，请返回重新读取导出记录。" : !chapterSelectionAvailable ? "当前后端未提供选章导出能力。" : undefined}
        onClose={() => { setSelectionDraft(null); }} onExport={create} />
      {history && !listError && !listLoading && history.supportsChapterSelection !== true &&
        <p className="novel-meta">当前桌面后端还不支持选章导出。</p>}
      {message && <p role="status">{message}</p>}
      {error && <p role="alert">{error}</p>}
      <button type="button" className="novel-pub-link" aria-expanded={expanded}
        onClick={async () => {
          const intent=++navigationIntent.current;
          if ((expanded && !(await canChangeExport())) || !alive.current || lock.current || intent!==navigationIntent.current) return;
          setExpanded(!expanded);
          if (expanded) {
            ++selection.current; ++openFileSequence.current;
            setReadingId(""); setBetaReadEntry(null);
          } else reload();
        }}>
        导出记录{history ? `（${listError ? "上次 " : ""}${history.total}）` : ""}
      </button>
      {expanded && <div className="novel-text-export-history">
        {listError && <p role="alert">{listError} <button type="button" className="novel-pub-link" onClick={reload}>重试读取记录</button></p>}
        {listLoading && <p role="status">{history ? "正在刷新导出记录…" : "正在读取导出记录…"}</p>}
        {listError && history && <p className="novel-meta">以下为上次读取结果，当前总数未确认。</p>}
        {!listLoading && !listError && history?.total === 0 && <p>还没有导出记录</p>}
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
          <button type="button" className="novel-btn-ghost" disabled={busy || listLoading || !offset} onClick={() => void page(offset - PAGE_SIZE)}>上一页</button>
          <button type="button" className="novel-btn-ghost" disabled={busy || listLoading || !!listError || !history || offset + PAGE_SIZE >= history.total}
            onClick={() => void page(offset + PAGE_SIZE)}>下一页</button>
        </div>}
        <ExportComparison key={projectId} detail={detail} ordinal={ordinal} />
        {readingId && <p role="status">正在读取章节版本…</p>}
        {record && detail && <section aria-label="导出详情" className="novel-text-export-detail">
          <h4>{record.fileName}</h4>
          <p data-testid="novel-export-scope">交付范围：{record.scopeKind === "selection" ? "选章" : "全书"} · {record.chapterCount} 章</p>
          {record.scopeKind === "selection" && chapterSelectionAvailable && !archived &&
            <div className="novel-text-export-tools">
              <button type="button" className="novel-btn-ghost" disabled={busy || !hasChapters}
                onClick={() => { setError(""); setSelectionDraft({ repeatFrom: detail }); }}>沿用选章导出新稿</button>
              <span className="novel-meta">先核对本次范围，再按当前正文导出。</span>
            </div>}
          <p className="novel-text-export-path">{record.filePath}</p>
          {record.fileExists ? <div className="novel-text-export-tools">
            <button type="button" className="novel-btn-ghost"
              onClick={() => void openTxt(record)}>打开 TXT 文件</button>
          </div> : <p>原位置未找到文件，仍可查看导出时的章节版本。</p>}
          <p className="novel-meta">可登记这份交付稿的试读读者，反馈章节只取自下方实际清单。</p>
          <button type="button" className="novel-btn" aria-expanded={betaReadOpen}
            onClick={async () => {
              const intent=++navigationIntent.current;
              if ((betaReadOpen && !(await canChangeExport())) || !alive.current || lock.current || intent!==navigationIntent.current) return;
              setBetaReadEntry(betaReadOpen ? null : { exportId: record.id });
            }}>{betaReadOpen ? "收起试读反馈" : "试读反馈"}</button>
          {betaReadOpen && <NovelBetaReadPanel key={record.id} projectId={projectId} archived={archived}
            exportDetail={detail} initialFeedbackId={betaReadEntry?.feedbackId}
            initialReadingChapterId={betaReadEntry?.readingChapterId}
            onOpenManuscript={navigateTo ? (chapterId, betaReadFeedbackId) => navigateTo({
              moduleId: "manuscript", chapterId, returnTo: { moduleId: "publish", exportId: record.id, betaReadFeedbackId, readingChapterId: chapterId },
            }) : undefined}
            onOpenIssue={navigateTo ? (issueId) => navigateTo({ moduleId: "review", issueId }) : undefined} />}
          <ExportChapterManifest key={record.id} chapters={detail.chapters} />
        </section>}
      </div>}
    </WorkspacePanel>
  );
}
