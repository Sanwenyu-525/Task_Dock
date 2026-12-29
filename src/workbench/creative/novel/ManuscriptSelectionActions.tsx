import { FilePlus2, ListChecks, MessageSquareText, Quote } from "lucide-react";
import { inspectAnnotationSelection, type AnnotationCapture } from "./ManuscriptAnnotations";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useProjectOperationRefresh } from "../../../hooks/useProjectOperationRefresh";
import { novelChapterGet, type NovelChapter } from "../../../lib/bridge";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { ChapterResearchAnchor } from "./chapterResearchManuscript";
import { chapterIssueResults, ManuscriptIssuesDialog, type IssueFilter } from "./ManuscriptIssuesDialog";
import { IssueStepButtons, ManuscriptIssueStepper } from "./ManuscriptIssueStepper";
import { ManuscriptIssueReview } from "./ManuscriptIssueReview";
import { ManuscriptReviewDialog } from "./ManuscriptReviewDialog";
import { ReviewEvidenceMatches } from "./ReviewEvidenceLookup";
import { findReviewEvidence, type ReviewEvidenceMatch } from "./reviewEvidenceLocation";
import { novelReviewIssueSave, novelReviewRoundSave, novelReviewSnapshot } from "./reviewIpc";
import {
  canCreateIssue, compareReviewIssues, REVIEW_OPERATION_KINDS, type NovelReviewIssue, type NovelReviewIssueDraft,
  type NovelReviewRound, type NovelReviewRoundDraft,
} from "./revisionsReview";
import { errorText } from "./shared";
import { useNovelWriteSession } from "./useNovelWriteSession";

type Chapter = Pick<NovelChapter, "id" | "projectId" | "volumeId" | "title">;
interface Props {
  chapter: Chapter;
  editor: RefObject<HTMLTextAreaElement | null>;
  draft: string;
  disabled: boolean;
  readOnly: boolean;
  emptyGuide?: boolean;
  flush: RefObject<() => Promise<boolean>>;
  onNotice: (kind: "error" | "info", message: string) => void;
  onResume: (anchor?: ChapterResearchAnchor) => void;
  onOpenAnnotations?: (capture: AnnotationCapture | null) => void;
  annotationsOpen?: boolean;
  onOpenIssue?: (issueId: string) => void;
  onLocateIssue?: (chapterId: string, issueId: string) => void;
}

type Selection = { anchor: ChapterResearchAnchor; manuscript: string; chapter: Chapter };
type IssuePosition = { id: string; filter: IssueFilter };

export function ManuscriptSelectionActions(props: Props) {
  const { chapter, editor, draft, disabled, readOnly, emptyGuide, onNotice, onResume, onOpenIssue } = props;
  const [selection, setSelection] = useState<Selection | null>(null);
  const [showIssues, setShowIssues] = useState(false);


  function capture() {
    const input = editor.current;
    if (!input || disabled || readOnly) return;
    const { selectionStart: start, selectionEnd: end, value } = input;
    const text = value.slice(start, end);
    const evidence = text.trim();
    if (!evidence || evidence.length > 8000 || Array.from(evidence).length > 4000) {
      onNotice("info", evidence ? "审校证据最多 4000 字，请缩短选段。" : "请先在正文中选中需要审校的文字。");
      onResume();
      return;
    }
    setSelection({ anchor: { start, end, text }, manuscript: value, chapter });
  }

  return <>
    {!emptyGuide && !readOnly && <button type="button" className="ws-btn novel-msx-tool" aria-label="记为审校问题" disabled={disabled}
      data-tip="记问题：先在正文里选中一段文字" onMouseDown={event => event.preventDefault()} onClick={capture}>
      <FilePlus2 size={14} aria-hidden="true" /><span className="novel-msx-tool-label">记问题</span>
    </button>}
    {props.onOpenAnnotations && <button type="button" className="ws-btn novel-msx-tool" disabled={disabled}
      aria-label="本章批注" aria-pressed={!!props.annotationsOpen} aria-controls="manuscript-chapter-context"
      data-tip="在正文右侧查看双端同步批注；选中正文可新增批注" onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const input = editor.current;
        const result = inspectAnnotationSelection(input);
        if (!readOnly && input && input.selectionEnd > input.selectionStart && result.reason) onNotice("info", result.reason);
        props.onOpenAnnotations?.(result.capture);
      }}>
      <MessageSquareText size={14} aria-hidden="true" /><span className="novel-msx-tool-label">本章批注</span>
    </button>}
    {props.onOpenAnnotations && !emptyGuide && !readOnly && <button type="button" className="ws-btn novel-msx-tool" disabled={disabled}
      aria-label="摘录选中文字" aria-controls="manuscript-chapter-context"
      data-tip="摘录：先选中本段最多 120 字的原文，想法可选" onMouseDown={event => event.preventDefault()}
      onClick={() => {
        const result = inspectAnnotationSelection(editor.current);
        if (!result.capture) { onNotice("info", result.reason); onResume(); return; }
        props.onOpenAnnotations?.({ ...result.capture, intent: "excerpt" });
      }}>
      <Quote size={14} aria-hidden="true" /><span className="novel-msx-tool-label">摘录</span>
    </button>}
    {onOpenIssue && !showIssues && <button type="button" className="ws-btn novel-msx-tool" disabled={disabled}
      data-tip="查看各轮次关联到本章的审校问题" onClick={() => setShowIssues(true)}>
      <ListChecks size={14} aria-hidden="true" /><span className="novel-msx-tool-label">本章问题</span>
    </button>}
    {showIssues && onOpenIssue && <ChapterIssues chapter={chapter} readOnly={readOnly} disabled={disabled}
      editor={editor} draft={draft} emptyGuide={emptyGuide} onLocateIssue={props.onLocateIssue}
      flush={props.flush} onOpenIssue={onOpenIssue} onResume={onResume} onEnd={() => setShowIssues(false)} />}
    {selection && <ReviewSelection {...props} selection={selection} onClose={() => {
      setSelection(null);
      onResume(editor.current?.value === selection.manuscript ? selection.anchor : undefined);
    }} />}
  </>;
}

/** 首次打开时读取，定位后在本章内继续核对。结束、切书或换章即卸载。 */
function ChapterIssues({ chapter, readOnly, disabled, flush, editor, draft, emptyGuide, onLocateIssue, onOpenIssue, onResume, onEnd }:
  Pick<Props, "chapter" | "readOnly" | "disabled" | "flush" | "editor" | "draft" | "emptyGuide" | "onLocateIssue" | "onResume"> & {
  onOpenIssue: (id: string) => void; onEnd: () => void;
}) {
  const { projectId, id } = chapter;
  const [issues, setIssues] = useState<NovelReviewIssue[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [opening, setOpening] = useState(false);
  const [showing, setShowing] = useState(true);
  const [cursor, setCursor] = useState<IssuePosition | null>(null);
  const [review, setReview] = useState<{
    issue: NovelReviewIssue; filter: IssueFilter; next?: NovelReviewIssue;
  } | null>(null);
  const [listPosition, setListPosition] = useState<IssuePosition | null>(null);
  const pendingNext = useRef<IssuePosition | null>(null);
  const [lookup, setLookup] = useState<{
    issue: NovelReviewIssue; text: string; filter: IssueFilter; found: ReturnType<typeof findReviewEvidence>;
  } | null>(null);
  const current = lookup?.issue.id ?? cursor?.id;
  const filter = lookup?.filter ?? cursor?.filter;
  const sequence = useMemo(() => filter ? chapterIssueResults(issues, filter).results : [], [issues, filter]);
  const index = useMemo(() => sequence.findIndex(row => row.id === current), [sequence, current]);
  const active = useRef(false);
  const refresh = () => setAttempt(n => n + 1);
  useProjectOperationRefresh(projectId, REVIEW_OPERATION_KINDS, refresh, loading || opening || !!review);

  // 外部关闭、移章或删除问题后，不能用原序号指向另一条，也不应再后台读取。
  useEffect(() => {
    if (!review && !showing && !loading && (index < 0 || !onLocateIssue)) onEnd();
  }, [review, showing, loading, index, onLocateIssue, onEnd]);

  useEffect(() => {
    let current = true;
    active.current = true;
    setLoading(true);
    setLookup(null);
    setError("");
    void novelReviewSnapshot(projectId).then(snapshot => {
      if (!current) return;
      const rounds = new Set(snapshot.rounds.filter(row => row.projectId === projectId).map(row => row.id));
      setIssues(snapshot.issues.filter(row => row.projectId === projectId && row.chapterId === id &&
        rounds.has(row.roundId)).sort(compareReviewIssues));
    }).catch(cause => {
      if (current) { setIssues([]); setError(errorText(cause)); }
    }).finally(() => { if (current) setLoading(false); });
    return () => { current = false; active.current = false; };
  }, [projectId, id, attempt]);

  async function open(issueId: string) {
    if (opening || loading || !issues.some(row => row.id === issueId)) return;
    setError("");
    setOpening(true);
    try {
      const saved = await flush.current();
      if (!active.current) return;
      if (saved) onOpenIssue(issueId);
      else setError("正文尚未保存，请返回正文处理保存失败或冲突。");
    } catch (cause) {
      if (active.current) setError(errorText(cause));
    } finally {
      if (active.current) setOpening(false);
    }
  }

  // 使用眼前的草稿，不能为定位而读回或覆盖尚未保存的编辑。
  function locate(issue: NovelReviewIssue, text: string, match: Pick<ReviewEvidenceMatch, "start" | "end">, filter: IssueFilter) {
    if (opening || loading || disabled) return false;
    // 空白章的引导页尚未挂载编辑器，删除处仍可从章首开始写。
    const editorText = editor.current?.value ?? (emptyGuide ? "" : null);
    if (!onLocateIssue || editorText !== text || draft.replace(/\r\n?/g, "\n") !== text) {
      if (review) return false;
      setLookup(null);
      setShowing(true);
      setError("正文已变化，请重新定位原文。");
      return false;
    }
    onLocateIssue(id, issue.id);
    if (review) {
      setReview(null);
      setLoading(true);
      refresh();
    }
    setLookup(null);
    setListPosition(null);
    setCursor({ id: issue.id, filter });
    setShowing(false);
    onResume({ start: match.start, end: match.end, text: text.slice(match.start, match.end) });
    return true;
  }

  function find(issue: NovelReviewIssue, filter: IssueFilter) {
    setError("");
    const text = draft.replace(/\r\n?/g, "\n");
    const found = findReviewEvidence(text, issue.evidence);
    if (found.matches.length === 1) locate(issue, text, found.matches[0], filter);
    else {
      setLookup({ issue, text, filter, found });
      setShowing(true);
    }
  }

  function step(issueId: string) {
    const target = sequence.find(row => row.id === issueId);
    if (target && filter && !opening && !loading && !disabled) find(target, filter);
  }

  function close(end = false) {
    pendingNext.current = null;
    setListPosition(null);
    if (end || !cursor) onEnd();
    else { setShowing(false); setLookup(null); setError(""); }
    if (editor.current) onResume();
  }

  function openReview(issue: NovelReviewIssue, filter: IssueFilter) {
    if (loading || opening || disabled) return;
    const rows = chapterIssueResults(issues, filter).results;
    const at = rows.findIndex(row => row.id === issue.id);
    if (at < 0) return;
    setReview({ issue, filter, next: !emptyGuide && onLocateIssue ? rows[at + 1] : undefined });
  }

  // 关闭问题后列表会重排。先按原筛选重读，只定位作者点“继续”时指定的下一条。
  useEffect(() => {
    const target = pendingNext.current;
    if (!target || loading) return;
    pendingNext.current = null;
    if (error) return;
    const next = chapterIssueResults(issues, target.filter).results.find(row => row.id === target.id);
    if (next && onLocateIssue && !disabled) find(next, target.filter);
    else setError("下一条已不在当前结果中，请重新选择。");
  });

  if (review) return <ManuscriptIssueReview issue={review.issue} chapterTitle={chapter.title} draft={draft}
    onLocate={onLocateIssue ? (text, range) => locate(review.issue, text, range, review.filter) : undefined}
    flush={flush} archived={readOnly} next={review.next} onClose={destination => {
      setReview(null);
      setLoading(true);
      refresh();
      if (destination === "editor") { close(); return; }
      const next = destination === "next" && review.next;
      const position = { id: next ? next.id : review.issue.id, filter: review.filter };
      pendingNext.current = next ? position : null;
      setListPosition(position);
      setShowing(true);
    }} />;

  if (!showing) {
    const show = () => { setLoading(true); setShowing(true); refresh(); };
    if (index < 0 || !onLocateIssue || !cursor) return null;
    return <ManuscriptIssueStepper current={sequence[index]} index={index} total={sequence.length}
      previous={sequence[index - 1] ?? null} next={sequence[index + 1] ?? null}
      disabled={disabled || loading || opening} onSelect={step} onShow={show} onEnd={() => close(true)}
      onWorkflow={() => openReview(sequence[index], cursor.filter)} />;
  }

  return <ManuscriptIssuesDialog chapterTitle={chapter.title} issues={issues} readOnly={readOnly}
    loading={loading} error={error} onRetry={refresh} onClose={() => close()} onOpen={open} opening={opening}
    resume={lookup ? { id: lookup.issue.id, filter: lookup.filter } : listPosition ?? cursor}
    onWorkflow={openReview}
    onLocate={!emptyGuide && onLocateIssue ? find : undefined}
    lookup={lookup && <div className="novel-review-reference-content">
      <strong className="novel-manuscript-issues-text">{lookup.issue.title} · {lookup.issue.roundName}</strong>
      <div className="novel-form-actions">
        <button type="button" className="btn sm" autoFocus disabled={opening}
          onClick={() => { setLookup(null); setError(""); }}>返回问题列表</button>
        <button type="button" className="btn sm" disabled={opening}
          onClick={() => open(lookup.issue.id)}>查看问题详情</button>
        {index >= 0 && sequence.length > 1 && <IssueStepButtons showLabels disabled={opening || disabled}
          previous={sequence[index - 1] ?? null} next={sequence[index + 1] ?? null} onSelect={step} />}
      </div>
      {lookup.found.matches.length ? <ReviewEvidenceMatches found={lookup.found} evidence={lookup.issue.evidence}
        onPage={found => setLookup({ ...lookup, found })}
        onLocate={match => locate(lookup.issue, lookup.text, match, lookup.filter)} />
        : !lookup.issue.evidence.trim() ? <span role="status">这条问题没有原文证据，可查看问题详情。</span>
        : <>
          <span role="status">当前正文中未找到这段原文。原文可能已修改，请核对问题证据。</span>
          <p className="novel-review-evidence-quote">{lookup.issue.evidence}</p>
        </>}
    </div>} />;
}

function eligible(round: NovelReviewRound, chapter: Chapter) {
  if (round.projectId !== chapter.projectId || !canCreateIssue(round)) return false;
  return round.scopeKind === "book" ||
    (round.scopeKind === "chapter" && round.scopeChapterId === chapter.id) ||
    (round.scopeKind === "volume" && !!chapter.volumeId && round.scopeVolumeId === chapter.volumeId);
}

function ReviewSelection({ editor, selection, flush, disabled, readOnly, onClose, onOpenIssue }: Props & {
  selection: Selection; onClose: () => void;
}) {
  const { chapter, manuscript, anchor } = selection;
  const { projectId } = chapter;
  const [rounds, setRounds] = useState<NovelReviewRound[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<NovelReviewIssue | null>(null);
  const [error, setError] = useState("");
  const session = useNovelWriteSession(projectId, readOnly || disabled);
  useModuleGuard({ id: `manuscript-review:${projectId}:${chapter.id}`, label: "选段审校问题", dirty: !saved, discard: onClose });

  useEffect(() => {
    let active = true;
    setLoading(true);
    setRounds([]);
    setError("");
    void novelReviewSnapshot(projectId).then(result => {
      if (active) setRounds(result.rounds.filter(round => eligible(round, chapter)));
    }).catch(cause => { if (active) setError(errorText(cause)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, chapter, attempt]);

  async function write(value: NovelReviewRoundDraft | NovelReviewIssueDraft) {
    if (loading || saved) return null;
    const ticket = session.begin();
    if (!ticket) return null;
    setBusy(true);
    setError("");
    try {
      if (!await flush.current()) throw new Error("正文尚未保存，请先处理保存失败或冲突。");
      if (!ticket.current()) return null;
      const { chapter: current } = await novelChapterGet(chapter.id, projectId);
      if (!ticket.current()) return null;
      if (current.projectId !== projectId || current.id !== chapter.id || current.volumeId !== chapter.volumeId ||
        current.content.replace(/\r\n?/g, "\n") !== manuscript || editor.current?.value !== manuscript || editor.current.readOnly) {
        throw new Error("章节或原文已经变化，请回到正文重新选段。");
      }
      if ("scopeKind" in value) {
        const round = await novelReviewRoundSave(projectId, value);
        if (!ticket.current()) return null;
        if (!eligible(round, chapter)) throw new Error("新轮次不适用于本章，请重新读取轮次。");
        setRounds(rows => [round, ...rows]);
        return round.id;
      }
      if (!rounds.some(round => round.id === value.roundId)) throw new Error("请重新选择适用于本章的轮次。");
      const issue = await novelReviewIssueSave(projectId, value);
      if (ticket.current()) setSaved(issue);
    } catch (cause) {
      if (ticket.current()) setError(errorText(cause));
    } finally {
      if (ticket.finish()) setBusy(false);
    }
    return null;
  }

  return <ManuscriptReviewDialog chapter={chapter} evidence={anchor.text.trim()} rounds={rounds} loading={loading}
    busy={busy} readOnly={readOnly} error={readOnly && !saved ? "本书已归档，无法登记问题。" : error}
    saved={saved} onRetry={() => setAttempt(n => n + 1)}
    onCreateRound={write} onSave={write} onClose={onClose}
    onOpenIssue={saved && onOpenIssue ? () => onOpenIssue(saved.id) : undefined} />;
}
