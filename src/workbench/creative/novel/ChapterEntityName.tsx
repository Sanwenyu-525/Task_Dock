import { Bookmark, CalendarClock, Flag, MapPin, Package, Sparkles, UserRound } from "lucide-react";
import type { EntityType, NovelEntityRef } from "./types";
import "./chapterEntityName.css";

export type OpenChapterEntity = (chapterId: string, entityType: EntityType, entityId: string) => void;

export function ChapterEntityName({ reference, projectId, chapterId, onOpen, disabled }: {
  reference: NovelEntityRef; projectId: string; chapterId: string | null; onOpen?: OpenChapterEntity; disabled: boolean;
}) {
  const isCharacter = reference.entityType === "character";
  const icons = { location: MapPin, faction: Flag, event: CalendarClock, item: Package, ability: Sparkles };
  const Icon = isCharacter ? UserRound : icons[reference.entityKind as keyof typeof icons] ?? Bookmark;
  const canOpen = onOpen && chapterId && reference.projectId === projectId && reference.chapterId === chapterId
    && reference.entityId && reference.entityName;
  return <>
    <span className="chapter-context-kind-icon"><Icon size={12} aria-hidden="true" /></span>
    {canOpen ? <button type="button" className="chapter-context-name chapter-context-entity-link" disabled={disabled}
      aria-label={`打开「${reference.entityName}」的${isCharacter ? "人物档案" : "设定条目"}`}
      onClick={() => onOpen(chapterId, reference.entityType, reference.entityId)}>{reference.entityName}</button>
      : <span className="chapter-context-name" data-tip={reference.entityName}>{reference.entityName || "（已删除）"}</span>}
  </>;
}
