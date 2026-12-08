import type { NovelChapterSummary, NovelVolume } from "../../../lib/bridge";
import { ManuscriptChapterMoveDialog } from "./ManuscriptChapterMoveDialog";
import { ManuscriptVolumeReorderDialog } from "./ManuscriptVolumeReorderDialog";
import type { ManuscriptChapterMoveInput, ManuscriptChapterMoveResult } from "./manuscriptChapterMoveIpc";
import type { ManuscriptVolumeReorderInput, ManuscriptVolumeReorderResult } from "./manuscriptVolumeReorderIpc";

export type ManuscriptDirectoryAction = { projectId: string } & (
  { kind: "chapter"; chapter: NovelChapterSummary; input?: ManuscriptChapterMoveInput } |
  { kind: "volume"; volume: NovelVolume; input?: ManuscriptVolumeReorderInput }
);

export function ManuscriptDirectoryActionDialog({ action, volumes, onClose, onChapterMoved, onVolumeReordered }: {
  action: ManuscriptDirectoryAction;
  volumes: readonly NovelVolume[];
  onClose: () => void;
  onChapterMoved: (result: ManuscriptChapterMoveResult) => void;
  onVolumeReordered: (result: ManuscriptVolumeReorderResult) => void;
}) {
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
