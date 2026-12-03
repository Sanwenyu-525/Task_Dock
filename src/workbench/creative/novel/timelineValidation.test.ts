import { expect, it } from "vitest";
import { emptyEventDraft, validateTimelineEventDraft, validateTimelineRelationDraft, validatePresentationDraft } from "./timelineScene";
it("事件标题/简介按Unicode码点对齐160/4000上限", () => {
  const draft = { ...emptyEventDraft(), title: "🙂".repeat(160), summary: "🙂".repeat(4000) };
  expect(validateTimelineEventDraft(draft, [])).toEqual({}); expect(validateTimelineEventDraft({ ...draft, title: draft.title + "🙂" }, []).title).toBeTruthy(); expect(validateTimelineEventDraft({ ...draft, summary: draft.summary + "🙂" }, []).summary).toBeTruthy();
});
it("关系与呈现备注按1000码点校验，叙事顺序不超过1000000", () => {
  const relation = { fromEventId: "a", toEventId: "b", relationType: "before" as const, hardConstraint: false, note: "🙂".repeat(1000) };
  expect(validateTimelineRelationDraft(relation)).toEqual({}); expect(validateTimelineRelationDraft({ ...relation, note: relation.note + "🙂" }).note).toBeTruthy();
  const presentation = { eventId: "a", chapterId: "c", sceneId: null, presentationOrder: 1_000_000, presentationMode: "present" as const, disclosureLevel: "full" as const, note: relation.note };
  expect(validatePresentationDraft(presentation)).toEqual({}); expect(validatePresentationDraft({ ...presentation, presentationOrder: 1_000_001 }).presentationOrder).toBeTruthy(); expect(validatePresentationDraft({ ...presentation, note: presentation.note + "🙂" }).note).toBeTruthy();
});
