import type { CreativeModuleProps } from "../types";
import type { NovelContinuityObservation } from "./continuity";
import { novelManuscriptRevisionCreate, novelManuscriptRevisionList } from "./manuscriptIpc";
import { requireNovelRevision, useNovelWriteSession } from "./useNovelWriteSession";

export type SaveContinuityCheckpoint = (
  item: NovelContinuityObservation,
  chapter: NovelContinuityObservation["baseline"]["chapters"][number],
  current: () => boolean,
) => Promise<string>;

export function useContinuityCheckpoint(
  projectId: string, findingId: string, archived: boolean, onNotice: CreativeModuleProps["onNotice"],
  openChapter?: (chapterId: string, observationId: string) => void,
): SaveContinuityCheckpoint | undefined {
  const session = useNovelWriteSession(JSON.stringify([projectId, findingId]), archived);
  if (archived || !openChapter) return;

  return async (item, baseline, current) => {
    const { chapterId, contentSha256 } = baseline;
    if (item.projectId !== projectId || item.findingId !== findingId || !baseline.available || !contentSha256) {
      throw new Error("无法核实检查时的正文，请重新打开复查记录。");
    }
    const ticket = session.begin();
    if (!ticket) throw new Error("正在留版，请稍后再试。");
    try {
      const { chapter, revisions } = await novelManuscriptRevisionList(projectId, chapterId);
      if (!ticket.current() || !current()) return "";
      if (chapter.id !== chapterId || chapter.contentSha256 !== contentSha256) {
        throw new Error("正文已变化，未留版。可先与当前正文对比，或重新运行检查。");
      }
      const match = revisions.find(row => row.projectId === projectId && row.chapterId === chapterId
        && row.contentSha256 === contentSha256);
      // 写入只接受刚核实的正文版本，读写间发生改稿时由后端拒绝，不能自动重试。
      const saved = match ?? await novelManuscriptRevisionCreate(projectId, chapterId, {
        source: "manual", note: `连续性检查 · 第 ${item.sequence} 次记录 · 修稿前留版`,
      }, requireNovelRevision(chapter.revision));
      if (!ticket.current() || !current()) return "";
      if (saved.projectId !== projectId || saved.chapterId !== chapterId || saved.contentSha256 !== contentSha256) {
        throw new Error("快照与检查记录不符，请在版本管理中核对。");
      }
      const message = `《${chapter.title}》已${match ? "复用" : "保存"}快照 v${saved.revisionNo}`;
      onNotice("ok", message);
      openChapter(chapterId, item.id);
      return message;
    } finally {
      ticket.finish();
    }
  };
}
