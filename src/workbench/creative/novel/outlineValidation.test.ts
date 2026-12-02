import { expect, it } from "vitest";
import { validateOutlineNodeDraft } from "./storyPlanning";
const draft = { title: "🙂".repeat(200), summary: "🙂".repeat(20_000), parentId: null, targetChapterId: null, sortOrder: 0, nodeKind: "note" as const, status: "planned" as const };
it("Unicode 字符长度与 Rust 边界一致", () => {
  expect(validateOutlineNodeDraft(draft).ok).toBe(true);
  expect(validateOutlineNodeDraft({ ...draft, title: draft.title + "🙂" }).ok).toBe(false);
  expect(validateOutlineNodeDraft({ ...draft, summary: draft.summary + "🙂" }).ok).toBe(false);
});
