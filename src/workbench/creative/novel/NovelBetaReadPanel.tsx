import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Combobox, SearchField, Select, WorkspacePanel, type SelectOption } from "../../../components/ui";
import { formatLocalizedDateTime } from "../../../i18n/format";
import { useModuleGuard } from "../../../lib/moduleGuard";
import { revealWithinScroller } from "../../../lib/revealInScroller";
import { BetaReadReviewRoundDialog } from "./BetaReadReviewRoundDialog";
import { BetaReadOriginalReader } from "./BetaReadOriginalReader";
import { BetaReadFeedbackLookup } from "./BetaReadFeedbackLookup";
import { BetaReadIssueDecision } from "./BetaReadIssueDecision";
import { BetaReadFeedbackFilter, feedbackLinkState, type FeedbackFilter } from "./BetaReadFeedbackFilter";
import {
  novelBetaReadFeedbackConvert, novelBetaReadFeedbackCreate, novelBetaReadRoundCreate, novelBetaReadSnapshot,
  type BetaReadFeedback, type BetaReadSnapshot,
} from "./betaReadIpc";
import { matchesChapterSearch, normalizeChapterSearch } from "./chapterTitleSearch";
import type { NovelExportDetail } from "./exportIpc";
import { novelChapterList } from "./ipc";
import { readNovelChapterPages } from "./readNovelDirectory";
import { novelReviewRoundSave, novelReviewSnapshot } from "./reviewIpc";
import { REVIEW_ISSUE_STATUS_LABELS, REVIEW_ROUND_STATUS_LABELS, type NovelReviewRound, type NovelReviewRoundDraft,
  type NovelReviewSnapshot } from "./revisionsReview";
import { errorText, Field } from "./shared";
import type { NovelChapterSummary } from "./types";
import "./novelBetaRead.css";

type ExportChapter = NovelExportDetail["chapters"][number];
const CHAPTER_PAGE_SIZE = 50;
const chapterLabel = (chapter: ExportChapter) =>
  `稿内第 ${chapter.position + 1} 项 · ${chapter.volumeTitle || "未分卷"} / ${chapter.chapterTitle} · v${chapter.revisionNo}`;

function matchesFeedbackChapter({ chapter, label }: SelectOption & { chapter?: ExportChapter }, search: string) {
  const query = normalizeChapterSearch(search);
  if (!chapter) return label.includes(query);
  const position = /^稿内\s*第\s*(\d+)\s*项$/.exec(query);
  if (position) return chapter.position + 1 === Number(position[1]);
  return (/^\d+$/.test(query) && chapter.position + 1 === Number(query))
    || matchesChapterSearch(chapter.chapterTitle, query)
    || matchesChapterSearch(chapter.volumeTitle || "未分卷", query);
}

function filterFeedback(rows: BetaReadFeedback[], query: string, filter: FeedbackFilter) {
  const term = query.trim().toLowerCase();
  return rows.filter(row => (filter === "all" || feedbackLinkState(row) === filter) &&
    (!term || row.title.toLowerCase().includes(term) || row.body.toLowerCase().includes(term)));
}

function eligibleRound(round: NovelReviewRound, feedback: BetaReadFeedback, chapters: NovelChapterSummary[], projectId: string) {
  if (round.projectId !== projectId || !round.scopeValid || !["planned", "active"].includes(round.status)) return false;
  if (round.scopeKind === "book") return true;
  if (!feedback.chapterId) return false;
  if (round.scopeKind === "chapter") return round.scopeChapterId === feedback.chapterId;
  const chapter = chapters.find(row => row.id === feedback.chapterId && row.projectId === projectId);
  return round.scopeKind === "volume" && Boolean(chapter?.volumeId && chapter.volumeId === round.scopeVolumeId);
}

/** 父层确认离开草稿后，按 projectId/exportId 挂载对应的不可变导出版本。 */
export function NovelBetaReadPanel({ projectId, exportDetail, archived, initialFeedbackId, initialReadingChapterId,
  onOpenIssue, onOpenManuscript }: {
  projectId: string;
  exportDetail: NovelExportDetail;
  archived: boolean;
  initialFeedbackId?: string;
  initialReadingChapterId?: string;
  onOpenIssue?: (issueId: string) => void;
  onOpenManuscript?: (chapterId: string, feedbackId: string) => void;
}) {
  const [snapshot, setSnapshot] = useState<BetaReadSnapshot | null>(null);
  const [review, setReview] = useState<NovelReviewSnapshot | null>(null);
  const [chapters, setChapters] = useState<NovelChapterSummary[]>([]);
  const [loadError, setLoadError] = useState("");
  const [reviewError, setReviewError] = useState("");
  const [chapterError, setChapterError] = useState("");
  const [loading, setLoading] = useState(true);
  const [reader, setReader] = useState("");
  const [roundId, setRoundId] = useState("");
  const [feedbackId, setFeedbackId] = useState("");
  const [feedbackQuery, setFeedbackQuery] = useState("");
  const [feedbackFilter, setFeedbackFilter] = useState<FeedbackFilter>("all");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [chapterId, setChapterId] = useState("");
  const chapterOptions = useMemo(() => [
    { value: "", label: "整份交付稿反馈，不绑定章节" },
    ...exportDetail.chapters.map(chapter => ({ value: chapter.chapterId, label: chapterLabel(chapter), chapter })),
  ], [exportDetail.chapters]);
  const [reviewRoundId, setReviewRoundId] = useState("");
  const [roundDialog, setRoundDialog] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [message, setMessage] = useState("");
  const [focusId, setFocusId] = useState("");
  const lock = useRef(false);
  const alive = useRef(true);
  const request = useRef(0);
  const detailRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const consumedTarget = useRef("");
  const exportId = exportDetail.record.id;
  const draftDirty = Boolean(title || body || chapterId);
  const dirty = Boolean(reader || draftDirty || roundDialog);
  const rounds = snapshot?.rounds.filter(row => row.projectId === projectId && row.exportId === exportId) ?? [];
  const selectedRoundId = rounds.some(row => row.id === roundId) ? roundId : rounds[0]?.id ?? "";
  const roundIds = new Set(rounds.map(row => row.id));
  const editionFeedback = snapshot?.feedback.filter(row => row.projectId === projectId && roundIds.has(row.roundId)) ?? [];
  const feedback = editionFeedback.filter(row => row.roundId === selectedRoundId);
  const matches = filterFeedback(feedback, feedbackQuery, feedbackFilter);
  const selected = matches.find(row => row.id === feedbackId) ?? matches[0];
  const eligible = selected ? review?.rounds.filter(row => eligibleRound(row, selected, chapters, projectId)) ?? [] : [];
  const selectedReviewRoundId = eligible.some(row => row.id === reviewRoundId) ? reviewRoundId : eligible[0]?.id ?? "";
  const linkedIssue = selected?.issueId ? review?.issues.find(row => row.id === selected.issueId && row.projectId === projectId) : undefined;
  const manifestChapter = selected?.chapterId ? exportDetail.chapters.find(row => row.chapterId === selected.chapterId) : undefined;
  const returningChapterId = selected && !selected.chapterId && selected.id === initialFeedbackId &&
    exportDetail.record.projectId === projectId && initialReadingChapterId &&
    exportDetail.chapters.some(row => row.chapterId === initialReadingChapterId) ? initialReadingChapterId : undefined;

  const reload = useCallback(async () => {
    const current = ++request.current;
    setLoading(true);
    setLoadError(""); setReviewError(""); setChapterError("");
    const results = await Promise.allSettled([novelBetaReadSnapshot(projectId), novelReviewSnapshot(projectId),
      readNovelChapterPages(projectId, novelChapterList, () => alive.current && current === request.current)]);
    if (!alive.current || current !== request.current) return;
    const [beta, reviews, currentChapters] = results;
    if (beta.status === "fulfilled") setSnapshot(beta.value);
    else setLoadError(errorText(beta.reason));
    if (reviews.status === "fulfilled") setReview(reviews.value);
    else { setReview(null); setReviewError(errorText(reviews.reason)); }
    if (currentChapters.status === "fulfilled") setChapters(currentChapters.value.chapters);
    else { setChapters([]); setChapterError(errorText(currentChapters.reason)); }
    setLoading(false);
  }, [projectId]);

  useEffect(() => {
    alive.current = true;
    void reload();
    return () => { alive.current = false; ++request.current; };
  }, [reload]);

  useEffect(() => {
    if (!initialFeedbackId || consumedTarget.current === initialFeedbackId || !snapshot || loading || loadError) return;
    const target = snapshot.feedback.find(row => row.id === initialFeedbackId && row.projectId === projectId);
    const targetRound = target && rounds.find(row => row.id === target.roundId);
    consumedTarget.current = initialFeedbackId;
    if (!target || !targetRound) {
      setActionError("目标试读反馈不在此导出版本中，或已不可用，请返回原导出记录重试。");
    } else if (dirty || busy) {
      setActionError("未保存内容已保留，请先保存或清空，再重新打开目标反馈。");
    } else {
      setRoundId(targetRound.id); showFeedback(target.id);
    }
  }, [initialFeedbackId, snapshot, loading, loadError, projectId, rounds, dirty, busy]);

  useEffect(() => {
    if (!focusId || selected?.id !== focusId) return;
    detailRef.current?.focus();
    detailRef.current?.scrollIntoView({ block: "nearest" });
    setFocusId("");
  }, [focusId, selected?.id]);

  useLayoutEffect(() => {
    const list = listRef.current;
    revealWithinScroller(list, list?.querySelector<HTMLElement>('[aria-pressed="true"]'));
  }, [feedbackQuery, feedbackFilter, selected?.id, matches.length]);

  function showFeedback(id: string) {
    setFeedbackFilter("all");
    setFeedbackQuery(""); setFeedbackId(id); setReviewRoundId(""); setFocusId(id);
  }

  function searchFeedback(query: string, filter = feedbackFilter) {
    setFeedbackFilter(filter);
    setFeedbackQuery(query);
    const results = filterFeedback(feedback, query, filter);
    const next = results.find(row => row.id === feedbackId) ?? results[0];
    if (next) setFeedbackId(next.id);
    if (next?.id !== selected?.id) setReviewRoundId("");
  }

  const clearFeedbackDraft = () => { setTitle(""); setBody(""); setChapterId(""); };
  useModuleGuard({ id: `novel-beta-read:${projectId}:${exportId}`, label: "试读登记与反馈草稿", dirty: dirty || busy,
    discard: () => { if (!lock.current) { setReader(""); clearFeedbackDraft(); setRoundDialog(false); } },
  });

  async function write(action: () => Promise<void>) {
    if (lock.current || archived || loading || loadError) return;
    lock.current = true; setBusy(true); setActionError(""); setMessage("");
    try { await action(); } catch (cause) { if (alive.current) setActionError(errorText(cause)); }
    finally { lock.current = false; if (alive.current) setBusy(false); }
  }

  const saveRound = () => write(async () => {
    const result = await novelBetaReadRoundCreate(projectId, exportId, reader.trim());
    if (!alive.current) return;
    setSnapshot(old => old && { ...old, rounds: [...old.rounds, result] });
    setReader(""); setRoundId(result.id); showFeedback(""); setMessage(`已登记 ${result.reader} 的试读副本`);
  });
  const saveFeedback = () => write(async () => {
    const result = await novelBetaReadFeedbackCreate(projectId, selectedRoundId, chapterId || null, title.trim(), body);
    if (!alive.current) return;
    setSnapshot(old => old && { ...old, feedback: [...old.feedback, result] });
    clearFeedbackDraft(); showFeedback(result.id); setMessage("原始试读反馈已保存");
  });

  const createReviewRound = (draft: NovelReviewRoundDraft) => {
    if (!selected?.sourceAvailable || selected.issueId || !review) return;
    void write(async () => {
      const round = await novelReviewRoundSave(projectId, draft);
      if (!alive.current) return;
      setReview(old => old && { ...old, rounds: [...old.rounds, round] });
      setReviewRoundId(round.id);
      setFocusId(selected.id);
      setRoundDialog(false);
      setMessage(`已创建并选中「${round.name}」`);
    });
  };
  const convert = () => {
    if (!selected || selected.issueId || !selectedReviewRoundId || !selected.sourceAvailable) return;
    void write(async () => {
      const result = await novelBetaReadFeedbackConvert(projectId, selected.id, selectedReviewRoundId);
      if (!alive.current) return;
      setSnapshot(old => old && { ...old, feedback: old.feedback.map(row => row.id === selected.id
        ? { ...row, issueId: result.issueId, issueAvailable: true } : row) });
      if (feedbackFilter === "unlinked") {
        setFeedbackFilter("linked");
        setFeedbackId(selected.id);
        setFocusId(selected.id);
      }
      setMessage(result.created ? "已转为审校问题，原始反馈仍然保留" : "已找到此反馈关联的审校问题");
      void reload();
    });
  };
  const disabled = archived || busy || loading || Boolean(loadError);

  function manuscriptAction(source?: ExportChapter) {
    if (!selected || !source || !onOpenManuscript || exportDetail.record.projectId !== projectId) return null;
    const currentChapter = chapters.find(row => row.projectId === projectId && row.id === source.chapterId);
    if (!currentChapter) {
      if (loading || loadError) return null;
      return chapterError ? <div className="novel-beta-read-actions">
        {selected.issueId && <span role="alert">当前章节读取失败：{chapterError}</span>}
        <button type="button" className="novel-pub-link" disabled={busy} onClick={() => void reload()}>重试读取当前章节</button>
      </div> : <p className="novel-meta">原章已不在当前目录中，无法打开当前正文。</p>;
    }
    return <div className="novel-beta-read-actions">
      {!selected.chapterId && <span className="novel-meta">选读原稿：{chapterLabel(source)}</span>}
      {currentChapter.title !== source.chapterTitle && <span className="novel-meta">现章名：{currentChapter.title}</span>}
      <button type="button" className="novel-btn-ghost" disabled={dirty || busy || loading || Boolean(loadError)}
        onClick={() => onOpenManuscript(currentChapter.id, selected.id)}>
        {selected.chapterId ? "打开当前正文" : "打开选读章节正文"}
      </button>
      {dirty && !busy && <span className="novel-meta">请先保存或清空试读草稿。</span>}
    </div>;
  }

  return <WorkspacePanel title="发布前试读" subtitle="登记已人工交付的导出副本，保存原始意见，再转为审校问题。"
    testId="novel-beta-read" className="novel-beta-read" bodyClassName="novel-beta-read-content">
    <p className="novel-meta">试读版本：{exportDetail.record.fileName} · 导出于 {formatLocalizedDateTime(exportDetail.record.createdAt)}</p>
    <p className="novel-meta">交付范围：{exportDetail.record.scopeKind === "selection" ? "选章" : "全书"} · {exportDetail.record.chapterCount} 章。稿内序号只表示这份交付稿的顺序，原章名保持不变。</p>
    <p className="novel-meta">登记只保存在本项目中，请自行把这一版文件交给读者。</p>
    {archived && <p role="status">项目已归档，试读记录只读。</p>}
    {busy && !roundDialog && <p role="status">正在保存试读记录…</p>}
    {message && <p role="status">{message}</p>}
    {actionError && !roundDialog && <p role="alert">{actionError} 请保留输入后重试原操作。</p>}
    {loadError && <p role="alert">试读记录读取失败：{loadError} <button type="button" className="novel-pub-link" onClick={() => void reload()}>重试读取试读记录</button></p>}
    {loading && <p role="status">正在读取试读记录…</p>}
    <form className="novel-beta-read-form" aria-label="登记试读副本" onSubmit={event => { event.preventDefault(); void saveRound(); }}>
      <Field label="试读读者（必填）"><input className="novel-input" value={reader} disabled={disabled || draftDirty}
        onChange={event => setReader(event.target.value)} placeholder="读者姓名或称呼" /></Field>
      <button type="submit" className="novel-btn" disabled={disabled || draftDirty || !reader.trim()}>登记试读副本</button>
      {draftDirty && <p className="novel-meta">先保存或清空当前反馈，再登记另一位读者。</p>}
    </form>
    {snapshot && !rounds.length && <p>这一版还没有试读登记。登记读者后，可以逐条记录反馈。</p>}
    {!!rounds.length && <>
      {rounds.length > 1 && <BetaReadFeedbackLookup rounds={rounds} feedback={editionFeedback}
        disabled={busy || dirty || loading || Boolean(loadError)}
        onOpen={(id, target) => { setRoundId(id); showFeedback(target); }} />}
      <Field label="试读读者"><Select ariaLabel="试读读者" value={selectedRoundId} disabled={busy || draftDirty}
        options={rounds.map(row => ({ value: row.id, label: `${row.reader} · 登记时间 ${formatLocalizedDateTime(row.createdAt)}` }))}
        onChange={id => { setRoundId(id); showFeedback(""); }} block /></Field>
      <form className="novel-beta-read-form" aria-label="记录原始试读反馈" onSubmit={event => { event.preventDefault(); void saveFeedback(); }}>
        <h4>记录原始反馈</h4>
        <Field label="反馈标题（必填）"><input className="novel-input" value={title} disabled={disabled}
          onChange={event => setTitle(event.target.value)} /></Field>
        <Field label="反馈原文（必填）"><textarea className="novel-textarea" value={body} disabled={disabled} rows={4}
          onChange={event => setBody(event.target.value)} /></Field>
        <Field label="反馈章节（选填）">
          {chapterOptions.length > CHAPTER_PAGE_SIZE
            ? <Combobox ariaLabel="反馈章节" value={chapterId} disabled={disabled} options={chapterOptions}
              onChange={setChapterId} pageSize={CHAPTER_PAGE_SIZE} filter={matchesFeedbackChapter}
              searchPlaceholder="输入卷名、章号、章名或稿内序号" emptyText="没有匹配的交付章节" />
            : <Select ariaLabel="反馈章节" value={chapterId} disabled={disabled} block
              options={chapterOptions} onChange={setChapterId} />}
        </Field>
        <p className="novel-meta">章节和版本来自这次导出，保存后保留原始内容；后续处理记录在审校问题中。</p>
        <div className="novel-beta-read-actions">
          <button type="submit" className="novel-btn" disabled={disabled || !title.trim() || !body.trim()}>保存原始反馈</button>
          <button type="button" className="novel-btn-ghost" disabled={busy || !draftDirty} onClick={clearFeedbackDraft}>清空未保存反馈</button>
        </div>
      </form>
      <div className="novel-beta-read-saved">
        <h4 aria-live="polite">已保存反馈（{(feedbackQuery.trim() || feedbackFilter !== "all") && `${matches.length} / `}{feedback.length}）</h4>
        {!!feedback.length && <BetaReadFeedbackFilter value={feedbackFilter} disabled={busy || roundDialog}
          onChange={filter => searchFeedback(feedbackQuery, filter)} />}
        {!!feedback.length && <SearchField value={feedbackQuery} onChange={searchFeedback} disabled={busy || roundDialog}
          ariaLabel="搜索反馈标题或原文" placeholder="搜索反馈标题或原文" clearLabel="清空反馈搜索" />}
        {!feedback.length && <p>还没有记录这位读者的反馈。</p>}
        {!!feedback.length && !matches.length && <p>没有匹配的反馈，请调整审校关联状态或搜索词。</p>}
        {!!matches.length && <ul ref={listRef} className="novel-beta-read-list" aria-label="已保存的试读反馈">{matches.map(row => <li key={row.id}>
          <button type="button" className="novel-beta-read-item" aria-pressed={selected?.id === row.id} disabled={busy}
            onClick={() => { setFeedbackId(row.id); setReviewRoundId(""); setFocusId(row.id); }}>
            <strong>{row.title}</strong><span>{row.issueId ? row.issueAvailable ? "已关联审校问题" : "关联问题已不可用" : "待转为审校问题"}</span>
          </button>
        </li>)}</ul>}
        {selected && <section className="novel-beta-read-detail" aria-label={`试读反馈：${selected.title}`} tabIndex={-1} ref={detailRef}>
          <h4>{selected.title}</h4><p className="novel-meta">记录时间 {formatLocalizedDateTime(selected.createdAt)}</p>
          <p>{!selected.chapterId ? "整份交付稿反馈" : manifestChapter ? chapterLabel(manifestChapter) : "此章节不在当前导出清单中"}</p>
          <p className="novel-beta-read-body">{selected.body}</p>
          {manuscriptAction(manifestChapter)}
          <BetaReadOriginalReader key={selected.id} projectId={projectId} roundId={selected.roundId}
            chapterId={selected.chapterId} chapters={exportDetail.chapters} initialReadingChapterId={returningChapterId}
            defaultOpen={!selected.sourceAvailable || Boolean(returningChapterId)}
            renderChapterAction={selected.chapterId ? undefined : id => manuscriptAction(exportDetail.chapters.find(row => row.chapterId === id))} />
          {selected.issueId ? <div className="novel-beta-read-convert">
            <p>{selected.issueAvailable ? `已关联审校问题${linkedIssue ? `：${linkedIssue.title}（${REVIEW_ISSUE_STATUS_LABELS[linkedIssue.status]}）` : ""}` : "关联审校问题已不可用，原始反馈仍保留。"}</p>
            {selected.issueAvailable && <>
              {reviewError && <p role="alert">审校处理记录读取失败：{reviewError}</p>}
              {linkedIssue && review && <BetaReadIssueDecision issue={linkedIssue} history={review.history} />}
              <div className="novel-beta-read-actions">
                {onOpenIssue && <button type="button" className="novel-btn-ghost" disabled={busy}
                  onClick={() => onOpenIssue(selected.issueId!)}>打开关联审校问题</button>}
                <button type="button" className="novel-pub-link" disabled={busy || loading} onClick={() => void reload()}>刷新处理记录</button>
              </div>
            </>}
          </div> : <div className="novel-beta-read-convert">
            <h4>转为审校问题</h4>
            {!selected.sourceAvailable && <p>此反馈的原章或原版本已不能用于新审校问题。原始反馈仍保留，可在上方核对交付原稿及原章状态。</p>}
            {reviewError && <p role="alert">审校轮次读取失败：{reviewError}</p>}
            {chapterError && <p role="alert">当前章节读取失败：{chapterError}。暂不提供按卷轮次。</p>}
            <Field label="目标审校轮次"><Select ariaLabel="目标审校轮次" value={selectedReviewRoundId} block
              disabled={disabled || !selected.sourceAvailable || !eligible.length}
              options={eligible.map(row => ({ value: row.id, label: `第 ${row.roundNo} 轮 ${row.name}（${REVIEW_ROUND_STATUS_LABELS[row.status]}）` }))}
              placeholder="没有可用的审校轮次" onChange={setReviewRoundId} /></Field>
            {selected.sourceAvailable && !reviewError && !eligible.length && <p className="novel-meta">没有范围匹配且未结束的审校轮次。创建一个轮次后，可以继续处理这条反馈。</p>}
            <div className="novel-beta-read-actions">
              <button type="button" className="novel-btn" disabled={disabled || !selected.sourceAvailable || !selectedReviewRoundId} onClick={convert}>转为审校问题</button>
              <button type="button" className="novel-btn-ghost" disabled={disabled || !selected.sourceAvailable || !review}
                onClick={() => { setActionError(""); setRoundDialog(true); }}>新建审校轮次</button>
              <button type="button" className="novel-pub-link" disabled={busy || loading} onClick={() => void reload()}>刷新审校轮次</button>
            </div>
          </div>}
        </section>}
      </div>
    </>}
    {roundDialog && selected && <BetaReadReviewRoundDialog
      chapter={selected.chapterId ? { id: selected.chapterId,
        title: chapters.find(chapter => chapter.id === selected.chapterId && chapter.projectId === projectId)?.title
          ?? manifestChapter?.chapterTitle ?? "当前反馈章节" } : null}
      source={manifestChapter ? chapterLabel(manifestChapter) : undefined}
      busy={busy} error={actionError} onClose={() => { setRoundDialog(false); setActionError(""); }}
      onSave={createReviewRound} />}
  </WorkspacePanel>;
}
