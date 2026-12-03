import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelTimelineDeleteImpact, novelTimelineEventSave, novelTimelineEventDelete, novelTimelineRelationSave, novelTimelineRelationDelete, novelTimelineEventLinksSet, novelEventPresentationSave, novelEventPresentationDelete } from "./timelineIpc";
import { emptyEventDraft } from "./timelineScene";
beforeEach(() => vi.clearAllMocks());
it("三类删除预览只读，所有写入透传版本与指纹，事件支持原子关联", () => {
  for (const group of ["timeline-event", "timeline-relation", "event-presentation"] as const) {
    novelTimelineDeleteImpact("p", group, "id"); expect(invoke).toHaveBeenLastCalledWith("novel_timeline_snapshot", { projectId: "p", deleteKind: group, deleteId: "id" });
  }
  const draft = emptyEventDraft();
  novelTimelineEventSave("p", draft, "id", 3, []); expect(invoke).toHaveBeenLastCalledWith("novel_timeline_event_save", { projectId: "p", id: "id", draft, expectedRevision: 3, links: [] });
  const relation = { fromEventId: "a", toEventId: "b", relationType: "before" as const, hardConstraint: true, note: "" };
  novelTimelineRelationSave("p", relation, "r", 3); expect(invoke).toHaveBeenLastCalledWith("novel_timeline_relation_save", { projectId: "p", id: "r", draft: relation, expectedRevision: 3 });
  const presentation = { eventId: "a", chapterId: "c", sceneId: null, presentationOrder: 0, presentationMode: "present" as const, disclosureLevel: "full" as const, note: "" };
  novelEventPresentationSave("p", presentation, "v", 3); expect(invoke).toHaveBeenLastCalledWith("novel_event_presentation_save", { projectId: "p", id: "v", draft: presentation, expectedRevision: 3 });
  for (const [write, command] of [[novelTimelineEventDelete, "novel_timeline_event_delete"], [novelTimelineRelationDelete, "novel_timeline_relation_delete"], [novelEventPresentationDelete, "novel_event_presentation_delete"]] as const) {
    write("p", "id", 3, "hash"); expect(invoke).toHaveBeenLastCalledWith(command, { projectId: "p", id: "id", expectedRevision: 3, previewHash: "hash" });
  }
  novelTimelineEventLinksSet("p", "a", [], 3); expect(invoke).toHaveBeenLastCalledWith("novel_timeline_event_links_set", { projectId: "p", eventId: "a", links: [], expectedRevision: 3 });
});
