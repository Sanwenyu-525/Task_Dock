import { useEffect, useRef, type ReactNode } from "react";
import { Trash2 } from "lucide-react";
import type { NovelChapterSummary } from "./types";
import { DISCLOSURE_LEVEL_LABELS, PRESENTATION_MODE_LABELS, RELATION_TYPE_LABELS, type NovelEventPresentation, type NovelScenePlan, type NovelTimelineEvent, type NovelTimelineRelation } from "./timelineScene";

function LocatedRecord({ id, kind, requestId, children }: { id: string; kind: "relation" | "presentation"; requestId?: string; children: ReactNode }) {
  const row = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!requestId) return;
    row.current?.focus();
    row.current?.scrollIntoView?.({ block: "nearest" });
  }, [requestId]);
  return <li ref={row} tabIndex={requestId ? -1 : undefined} aria-current={requestId ? "true" : undefined}
    data-timeline-relation-id={kind === "relation" ? id : undefined}
    data-timeline-presentation-id={kind === "presentation" ? id : undefined}>
    {requestId && <span className="novel-status is-warn">连续性定位</span>}
    {children}
  </li>;
}

type RecordActions = { disabled: boolean; onDelete: (id: string) => void; onEdit: (id: string) => void; locatedId?: string; requestId?: string };

export function TimelineRelationList({ relations, events, selectedId, disabled, onDelete, onEdit, locatedId, requestId }: RecordActions & { relations: NovelTimelineRelation[]; events: NovelTimelineEvent[]; selectedId: string }) {
  if (relations.length === 0) return <p className="novel-muted">尚无关系。</p>;
  return <ul className="novel-timeline-relation-list">
    {relations.map((relation) => <LocatedRecord key={relation.id} id={relation.id} kind="relation" requestId={locatedId === relation.id ? requestId : undefined}>
      <span className="novel-timeline-relation-main">
        <strong>{events.find((event) => event.id === relation.fromEventId)?.title ?? "未知事件"}</strong>
        <span>{RELATION_TYPE_LABELS[relation.relationType]}</span>
        <strong>{events.find((event) => event.id === relation.toEventId)?.title ?? "未知事件"}</strong>
        {relation.hardConstraint && <span className="novel-status is-warn">硬约束</span>}
        {relation.fromEventId !== selectedId && <span className="novel-count">反向关系</span>}
      </span>
      {relation.note && <span className="novel-meta">{relation.note}</span>}
      <button type="button" className="novel-btn-ghost" aria-label="编辑时间关系" disabled={disabled} onClick={() => onEdit(relation.id)}>编辑</button>
      <button type="button" className="novel-icon-btn" aria-label="删除事件关系" data-tip="删除事件关系" disabled={disabled} onClick={() => onDelete(relation.id)}><Trash2 size={12} /></button>
    </LocatedRecord>)}
  </ul>;
}

export function TimelinePresentationList({ presentations, chapters, scenes, disabled, onDelete, onEdit, locatedId, requestId }: RecordActions & { presentations: NovelEventPresentation[]; chapters: NovelChapterSummary[]; scenes: NovelScenePlan[] }) {
  if (presentations.length === 0) return <p className="novel-muted">尚未记录叙事呈现；事件仍可单独存在。</p>;
  return <ul className="novel-timeline-presentation-list">
    {presentations.map((presentation) => <LocatedRecord key={presentation.id} id={presentation.id} kind="presentation" requestId={locatedId === presentation.id ? requestId : undefined}>
      <span className="novel-timeline-presentation-main">
        <strong>{chapters.find((chapter) => chapter.id === presentation.chapterId)?.title ?? `章节 ${presentation.chapterId.slice(0, 8)}`}</strong>
        <span>{presentation.sceneId ? scenes.find((scene) => scene.id === presentation.sceneId)?.title ?? `场景 ${presentation.sceneId.slice(0, 8)}` : "章节级（无场景）"}</span>
        <span>顺序 {presentation.presentationOrder}</span>
        <span>{PRESENTATION_MODE_LABELS[presentation.presentationMode]}</span>
        <span>{DISCLOSURE_LEVEL_LABELS[presentation.disclosureLevel]}</span>
      </span>
      {presentation.note && <span className="novel-meta">{presentation.note}</span>}
      <button type="button" className="novel-btn-ghost" aria-label="编辑事件呈现" disabled={disabled} onClick={() => onEdit(presentation.id)}>编辑</button>
      <button type="button" className="novel-icon-btn" aria-label="删除叙事呈现" data-tip="删除叙事呈现" disabled={disabled} onClick={() => onDelete(presentation.id)}><Trash2 size={12} /></button>
    </LocatedRecord>)}
  </ul>;
}
