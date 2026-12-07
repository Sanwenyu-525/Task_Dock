import { creativeInvoke } from "../ipc";
import type { EventLinkDraft, EventPresentationDraft, NovelEventLink, NovelEventPresentation, NovelTimelineEvent, NovelTimelineRelation, TimelineEventDraft, TimelineRelationDraft } from "./timelineScene";
export type TimelineResourceGroup = "timeline-event" | "timeline-relation" | "event-presentation";
export interface SavedTimelineEvent extends NovelTimelineEvent { revision: number; links: NovelEventLink[] }
export interface SavedTimelineRelation extends NovelTimelineRelation { revision: number }
export interface SavedEventPresentation extends NovelEventPresentation { revision: number }
export interface TimelineDeleteImpact {
  kind: string;
  projectId: string;
  target: { id: string; revision: number; title?: string };
  previewHash: string;
  blockedByAnchors: Array<{ id: string; title: string }>;
  impact: { eventsDeleted: number; relationsDeleted: number; presentationsDeleted: number; eventLinksRemoved: number; arcNodesDetached: number; relationStagesDetached: number; threadHistoryDetached: number; arcParentsTouched: number; relationParentsTouched: number; threadsTouched: number; weakSceneLinksPreserved: number; weakThreadLinksPreserved: number; chaptersDeleted: number; objectResearchPreserved?: number };
}
export function novelTimelineDeleteImpact(projectId: string, kind: TimelineResourceGroup, id: string) {
  return creativeInvoke<TimelineDeleteImpact>("novel_timeline_snapshot", { projectId, deleteKind: kind, deleteId: id });
}
export function novelTimelineEventSave(projectId: string, draft: TimelineEventDraft, id?: string | null, expectedRevision?: number, links?: EventLinkDraft[]) {
  return creativeInvoke<SavedTimelineEvent>("novel_timeline_event_save", { projectId, id: id ?? null, draft, expectedRevision, links });
}
export function novelTimelineEventDelete(projectId: string, id: string, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_timeline_event_delete", { projectId, id, expectedRevision, previewHash });
}
export function novelTimelineRelationSave(projectId: string, draft: TimelineRelationDraft, id?: string | null, expectedRevision?: number) {
  return creativeInvoke<SavedTimelineRelation>("novel_timeline_relation_save", { projectId, id: id ?? null, draft, expectedRevision });
}
export function novelTimelineRelationDelete(projectId: string, id: string, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_timeline_relation_delete", { projectId, id, expectedRevision, previewHash });
}
export function novelTimelineEventLinksSet(projectId: string, eventId: string, links: EventLinkDraft[], expectedRevision?: number) {
  return creativeInvoke<NovelEventLink[]>("novel_timeline_event_links_set", { projectId, eventId, links, expectedRevision });
}
export function novelEventPresentationSave(projectId: string, draft: EventPresentationDraft, id?: string | null, expectedRevision?: number) {
  return creativeInvoke<SavedEventPresentation>("novel_event_presentation_save", { projectId, id: id ?? null, draft, expectedRevision });
}
export function novelEventPresentationDelete(projectId: string, id: string, expectedRevision?: number, previewHash?: string) {
  return creativeInvoke<{ ok: true }>("novel_event_presentation_delete", { projectId, id, expectedRevision, previewHash });
}
