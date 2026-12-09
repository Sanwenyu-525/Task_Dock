import { useEffect, useMemo, useRef, type ReactNode } from "react";
import { BookOpenText, ChevronRight, Trash2 } from "lucide-react";
import { buildTimelineChapterOptions, type VolumeLabelSource } from "./chapterLabels";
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
    {requestId && kind === "relation" && <span className="novel-status is-warn">连续性定位</span>}
    {children}
  </li>;
}

type RecordActions = { disabled: boolean; onDelete: (id: string) => void; onEdit: (id: string) => void; locatedId?: string; requestId?: string };

function presentationSceneName(row: NovelEventPresentation, scenes: NovelScenePlan[]) {
  return scenes.find(scene => scene.id === row.sceneId && scene.chapterId === row.chapterId)?.title;
}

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

export function TimelinePresentationList({ presentations, chapterLabels, scenes, disabled, onDelete, onEdit, locatedId, requestId,
  locatedLabel, openChapter, openDisabled, openingId }: RecordActions & {
  presentations: NovelEventPresentation[];
  chapterLabels: ReadonlyMap<string, string>;
  scenes: NovelScenePlan[];
  locatedLabel: string;
  openChapter?: (row: NovelEventPresentation) => void;
  openDisabled: boolean;
  openingId: string | null;
}) {
  if (presentations.length === 0) return <p className="novel-muted">尚未记录叙事呈现；事件仍可单独存在。</p>;
  return <ul className="novel-timeline-presentation-list">
    {presentations.map((row) => {
      const chapter = chapterLabels.get(row.chapterId);
      const located = locatedId === row.id ? requestId : undefined;
      return <LocatedRecord key={row.id} id={row.id} kind="presentation" requestId={located}>
        <div className="novel-timeline-presentation-copy">
          <strong>{chapter ?? `章节 ${row.chapterId.slice(0, 8)}（暂不可用）`}</strong>
          <div className="novel-timeline-presentation-facts">
            <span>{PRESENTATION_MODE_LABELS[row.presentationMode]} · {DISCLOSURE_LEVEL_LABELS[row.disclosureLevel]}</span>
            <span>读者获知顺序 {row.presentationOrder}</span>
            <span>{row.sceneId ? `场景 · ${presentationSceneName(row, scenes) ?? row.sceneId.slice(0, 8)}` : "章节级呈现"}</span>
          </div>
          {row.note && <span className="novel-meta">{row.note}</span>}
          {located && <span className="novel-timeline-presentation-location">{locatedLabel}</span>}
        </div>
        <div className="novel-timeline-presentation-actions">
          {openChapter && <button type="button" className="novel-btn-ghost novel-timeline-open-chapter"
            aria-label={`打开正文：${chapter ?? "章节暂不可用"}`} disabled={openDisabled || !chapter || openingId !== null}
            onClick={() => openChapter(row)}><BookOpenText size={14} aria-hidden />{openingId === row.id ? "正在打开…" : "打开正文"}</button>}
          <button type="button" className="novel-btn-ghost" aria-label="编辑事件呈现" disabled={disabled} onClick={() => onEdit(row.id)}>编辑</button>
          <button type="button" className="novel-icon-btn" aria-label="删除叙事呈现" data-tip="删除叙事呈现" disabled={disabled} onClick={() => onDelete(row.id)}><Trash2 size={12} /></button>
        </div>
      </LocatedRecord>;
    })}
  </ul>;
}

export function TimelinePresentationSummary({ presentations, chapters, volumes, scenes, onShowAll }: {
  presentations: NovelEventPresentation[]; chapters: NovelChapterSummary[]; volumes: VolumeLabelSource[];
  scenes: NovelScenePlan[]; onShowAll: () => void;
}) {
  const chapterNames = useMemo(() => new Map(
    buildTimelineChapterOptions(chapters, volumes).map(item => [item.id, item.label]),
  ), [chapters, volumes]);
  return <section className="novel-tlx-rail-card" aria-label="出场记录摘要">
    <header className="novel-tlx-rail-head">
      <span className="novel-tlx-rail-title"><BookOpenText size={14} aria-hidden /> 出场记录（叙事呈现）</span>
      <button type="button" className="novel-tlx-rail-link" onClick={onShowAll}>
        查看全部 <ChevronRight size={12} aria-hidden />
      </button>
    </header>
    {presentations.length === 0 ? (
      <p className="novel-tlx-rail-empty">尚未记录读者在哪个章节获知该事件。</p>
    ) : presentations.map(row => (
      <div key={row.id} className="novel-tlx-rail-row">
        <BookOpenText size={15} className="novel-tlx-rail-row-icon" aria-hidden />
        <span className="novel-tlx-rail-row-main">
          <strong>{chapterNames.get(row.chapterId) ?? `章节 ${row.chapterId.slice(0, 8)}（名称未加载）`}</strong>
          <span>{row.sceneId ? presentationSceneName(row, scenes) ?? `场景 ${row.sceneId.slice(0, 8)}` : "章节级（无场景）"} ·{" "}
            {PRESENTATION_MODE_LABELS[row.presentationMode]} · {DISCLOSURE_LEVEL_LABELS[row.disclosureLevel]}</span>
        </span>
      </div>
    ))}
  </section>;
}
