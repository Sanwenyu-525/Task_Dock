import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { ManuscriptChapterMoveDialog } from "./ManuscriptChapterMoveDialog";
import { ManuscriptChapterMergeDialog } from "./ManuscriptChapterMergeDialog";
import { ManuscriptChapterMergeHistoryDialog } from "./ManuscriptChapterMergeHistoryDialog";
import { ManuscriptVolumeReorderDialog } from "./ManuscriptVolumeReorderDialog";
import type { ManuscriptChapterMergeResult } from "./manuscriptChapterMergeIpc";
import type { ManuscriptChapterMoveInput, ManuscriptChapterMoveResult } from "./manuscriptChapterMoveIpc";
import type { ManuscriptVolumeReorderInput, ManuscriptVolumeReorderResult } from "./manuscriptVolumeReorderIpc";

export type ManuscriptDirectoryAction = { projectId: string } & (
  { kind: "chapter"; chapter: NovelChapterSummary; input?: ManuscriptChapterMoveInput } |
  { kind: "merge"; chapter: NovelChapterSummary } |
  { kind: "mergeHistory"; chapter: NovelChapterSummary } |
  { kind: "volume"; volume: NovelVolume; input?: ManuscriptVolumeReorderInput }
);

export function ManuscriptDirectoryActionDialog({ action, chapters, volumes, onClose, onChapterMoved, onChapterMerged, onVolumeReordered }: {
  action: ManuscriptDirectoryAction;
  chapters: readonly NovelChapterSummary[];
  volumes: readonly NovelVolume[];
  onClose: () => void;
  onChapterMoved: (result: ManuscriptChapterMoveResult) => void;
  onChapterMerged: (result: ManuscriptChapterMergeResult) => void;
  onVolumeReordered: (result: ManuscriptVolumeReorderResult) => void;
}) {
  if (action.kind === "mergeHistory") {
    return <ManuscriptChapterMergeHistoryDialog projectId={action.projectId} chapterId={action.chapter.id} onClose={onClose} />;
  }
  if (action.kind === "merge") {
    return <ManuscriptChapterMergeDialog projectId={action.projectId} chapter={action.chapter}
      chapters={chapters} volumes={volumes} onClose={onClose} onMerged={onChapterMerged} />;
  }
  if (action.kind === "chapter") {
    return <ManuscriptChapterMoveDialog
      projectId={action.projectId}
      chapter={action.chapter}
      volumes={volumes}
      initialInput={action.input}
      onClose={onClose}
      onMoved={onChapterMoved}
    />;
  }
  return <ManuscriptVolumeReorderDialog
    projectId={action.projectId}
    volume={action.volume}
    volumes={volumes}
    initialInput={action.input}
    onClose={onClose}
    onReordered={onVolumeReordered}
  />;
}
