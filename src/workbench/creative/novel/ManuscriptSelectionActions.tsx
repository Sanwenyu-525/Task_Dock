import { MessageSquarePlus } from "lucide-react";
import { useEffect, useState, type RefObject } from "react";
import { novelChapterGet, type NovelChapter } from "../../../lib/bridge";
import { useModuleGuard } from "../../../lib/moduleGuard";
import type { ChapterResearchAnchor } from "./chapterResearchManuscript";
import { ManuscriptChapterFind } from "./ManuscriptChapterFind";
import { ManuscriptReviewDialog } from "./ManuscriptReviewDialog";
import { novelReviewIssueSave, novelReviewRoundSave, novelReviewSnapshot } from "./reviewIpc";
import {
  canCreateIssue, type NovelReviewIssue, type NovelReviewIssueDraft,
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
  flush: RefObject<() => Promise<boolean>>;
  onNotice: (kind: "error" | "info", message: string) => void;
  onResume: (anchor?: ChapterResearchAnchor) => void;
  onOpenIssue?: (issueId: string) => void;
}

type Selection = { anchor: ChapterResearchAnchor; manuscript: string; chapter: Chapter };

export function ManuscriptSelectionActions(props: Props) {
  const { chapter, editor, draft, disabled, readOnly, onNotice, onResume } = props;
  const [selection, setSelection] = useState<Selection | null>(null);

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
    <ManuscriptChapterFind editor={editor} draft={draft} disabled={disabled} readOnly={readOnly} />
    {!readOnly && <button type="button" className="ws-btn" aria-label="记为审校问题" disabled={disabled}
      data-tip="把选中的正文记为审校问题" onMouseDown={event => event.preventDefault()} onClick={capture}>
      <MessageSquarePlus size={13} aria-hidden="true" />记问题
    </button>}
    {selection && <ReviewSelection {...props} selection={selection} onClose={() => {
      setSelection(null);
      onResume(editor.current?.value === selection.manuscript ? selection.anchor : undefined);
    }} />}
  </>;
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
      const { chapter: current } = await novelChapterGet(chapter.id);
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
