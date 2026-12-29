import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { CreativeModuleProps } from "../types";
import { NovelNoteExcerpt, type NoteExcerptSelection, type NoteExcerptField } from "./NovelNoteExcerpt";
import { ResearchPendingLine } from "./ResearchPendingLine";
import { NovelNoteAdoptionHistory } from "./NovelNoteAdoptionHistory";
import { novelChapterResearchList, novelChapterResearchNote, type ChapterResearchRecord } from "./chapterResearchIpc";
import type { ChapterResearchTarget, ChapterResearchWriter } from "./chapterResearchManuscript";
import { buildTimelineChapterOptions, type VolumeLabelSource } from "./chapterLabels";
import { errorText } from "./shared";
import type { NovelChapterSummary } from "./types";

const FIELDS: readonly NoteExcerptField<"reference">[] = [{ value: "reference", label: "调研说明", limit: 4000 }];
const EMPTY_VALUE = { reference: "" };

type ChapterResearchPanelProps = {
  projectId: string;
  chapterId: string;
  writer: ChapterResearchWriter;
  canRecord: boolean;
  onResumeWriting?: () => void;
  onNotice: CreativeModuleProps["onNotice"];
};

export function ChapterResearchPanel(props: ChapterResearchPanelProps) {
  return <ScopedChapterResearchPanel key={JSON.stringify([props.projectId, props.chapterId])} {...props} />;
}

function ScopedChapterResearchPanel({ projectId, chapterId, writer, canRecord, onResumeWriting, onNotice }: ChapterResearchPanelProps) {
  const current = useRef(false), recordAllowed = useRef(canRecord);
  recordAllowed.current = canRecord;
  useEffect(() => { current.current = true; return () => { current.current = false; }; }, []);
  const [target, setTarget] = useState<ChapterResearchTarget | null>(null);
  const [wholeChapter, setWholeChapter] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);
  const selected = target?.anchor;
  const longSelection = Boolean(selected && (selected.text.length > 40_000 || Array.from(selected.text).length > 20_000));

  async function save(selection: NoteExcerptSelection<"reference">) {
    if (!target || !canRecord) throw new Error("当前章节无法记录调研资料。");
    if (!wholeChapter && longSelection) throw new Error("当前选段超过 20,000 字，请重新选段或关联整章。");
    const { noteId, linkId, noteRevision, sourceExcerpts, appliedText } = selection;
    await writer.save(target, { noteId, linkId, noteRevision, sourceExcerpts, appliedText }, wholeChapter ? null : target.anchor,
      () => current.current && recordAllowed.current);
    if (current.current) setFeedback(`已保存「${selection.noteTitle || "未命名笔记"}」的调研记录。`);
  }

  return <section className="chapter-context-group chapter-outline-reference" aria-label="本章调研资料">
    <header className="chapter-context-group-head"><h4>本章调研</h4></header>
    <div className="chapter-outline-actions">
      <NovelNoteExcerpt<"reference"> projectId={projectId} targetLabel="本章调研" values={EMPTY_VALUE}
        fields={FIELDS} disabled={!canRecord} onNotice={onNotice} record={{ field: "reference", onSave: save,
          onOpen: () => { setTarget(writer.capture()); setWholeChapter(false); setFeedback(null); }, context: (saving) => <>
            <p className="novel-meta">保存笔记来源和你的说明，关联到当前章节。</p>
            {selected && <label><input type="checkbox" disabled={saving} checked={wholeChapter} onChange={(event) => setWholeChapter(event.target.checked)} /> 关联整章</label>}
            {selected && !wholeChapter && (longSelection ? <p className="novel-field-error" role="alert">当前选段超过 20,000 字，可重新选段或关联整章。</p>
              : <label>关联正文选段<textarea className="novel-textarea" readOnly rows={3} value={selected.text} /></label>)}
            {(!selected || wholeChapter) && <p className="novel-meta">关联范围为整章。</p>}
          </> }} />
      <ChapterResearchHistory projectId={projectId} chapterId={chapterId} writer={writer}
        onResumeWriting={onResumeWriting} onNotice={onNotice} />
    </div>
    <ResearchPendingLine scope={{projectId,targetKind:"chapter",targetId:chapterId,parentId:""}} disabled={!canRecord} />
    {feedback && <p className="chapter-context-hint" role="status">{feedback}</p>}
  </section>;
}

type OpenResearchChapter = (record: ChapterResearchRecord, signal?: AbortSignal) => Promise<boolean>;

export function ChapterResearchHistory({ projectId, chapterId, chapters, volumes, writer, onOpenChapter, onResumeWriting, onNotice }: {
  projectId: string;
  chapterId: string | null;
  chapters?: readonly NovelChapterSummary[];
  volumes?: readonly VolumeLabelSource[];
  writer?: ChapterResearchWriter;
  onOpenChapter?: OpenResearchChapter;
  onResumeWriting?: () => void;
  onNotice: CreativeModuleProps["onNotice"];
}) {
  const actions = useRef({ writer, onOpenChapter, onNotice });
  actions.current = { writer, onOpenChapter, onNotice };
  const pending = useRef<AbortController | null>(null);
  const locations = useMemo(() => !chapterId && chapters && volumes
    ? new Map(buildTimelineChapterOptions(chapters, volumes).map(chapter => [chapter.id, chapter.label]))
    : undefined, [chapterId, chapters, volumes]);
  const readPage = useCallback(async (limit: number, offset: number) => {
    const page = await novelChapterResearchList(projectId, chapterId, limit, offset);
    return { ...page, items: page.items.map(record => ({ ...record,
      fieldLabel: record.anchor ? "正文选段" : "整章",
      versionLabel: record.chapterAvailable === true ? locations?.get(record.chapterId) ?? record.chapterTitle : record.chapterTitle,
      appliedLabel: "作者的调研说明",
      renderContext: (close: () => void) => <>
        {record.anchor && <label>登记时的正文选段
          <textarea className="novel-textarea" readOnly rows={3} value={record.anchor.text} />
        </label>}
        {record.chapterAvailable !== true ? <p className="novel-meta">{record.chapterAvailable === false
          ? "原章节当前不可用，历史已保留。" : "原章节状态未核实，历史已保留。"}</p>
          : record.locationCurrent !== true ? <p className="novel-meta">{record.locationCurrent === false
            ? "正文版本已变化，保留登记时的位置记录。" : "正文位置未核实，保留登记时的位置记录。"}</p>
            : record.anchor && chapterId && <button type="button" className="novel-btn-ghost" onClick={() => {
              if (actions.current.writer?.locate(record)) close();
              else actions.current.onNotice("info", "正文与登记时的版本不同，无法定位该选段。");
            }}>定位正文选段</button>}
        {!chapterId && record.chapterAvailable === true && actions.current.onOpenChapter &&
          <BookChapterAction key={String(record.locationCurrent)} record={record} pending={pending}
            onOpenChapter={actions.current.onOpenChapter} close={close} />}
      </>,
    })) };
  }, [projectId, chapterId, locations]);
  const readNote = useCallback((id: string) => novelChapterResearchNote(projectId, id), [projectId]);
  return <NovelNoteAdoptionHistory scopeKey={JSON.stringify([projectId, chapterId])}
    label={chapterId ? "本章调研记录" : "本书正文调研记录"} emptyText={chapterId ? "本章还没有调研记录。" : "本书还没有正文调研记录。"}
    readPage={readPage} readNote={readNote} onResumeWriting={onResumeWriting} />;
}

function BookChapterAction({ record, pending, onOpenChapter, close }: {
  record: ChapterResearchRecord;
  pending: RefObject<AbortController | null>;
  onOpenChapter: OpenResearchChapter;
  close: () => void;
}) {
  const request = useRef<AbortController | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => {
    const controller = request.current;
    request.current = null;
    controller?.abort();
  }, []);

  async function open() {
    if (request.current) return;
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = request.current = controller;
    function finish() {
      if (pending.current === controller) pending.current = null;
      if (request.current === controller) {
        request.current = null;
        setOpening(false);
      }
    }
    controller.signal.addEventListener("abort", finish, { once: true });
    setOpening(true);
    setError("");
    try {
      const opened = await onOpenChapter(record, controller.signal);
      if (controller.signal.aborted) return;
      if (opened) close();
      else setError("未能打开章节正文，请重试。");
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorText(cause));
    } finally {
      controller.signal.removeEventListener("abort", finish);
      finish();
    }
  }

  const label = record.locationCurrent !== true ? "打开当前正文" : record.anchor ? "定位正文选段" : "打开章节正文";
  return <>
    <div className="novel-form-actions">
      <button type="button" className="novel-btn-ghost" disabled={opening} onClick={() => void open()}>
        {opening ? "正在打开正文…" : label}
      </button>
    </div>
    {error && <p className="novel-field-error" role="alert">{error}</p>}
  </>;
}
