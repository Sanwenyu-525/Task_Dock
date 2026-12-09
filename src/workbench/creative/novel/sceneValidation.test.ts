import { expect, it } from "vitest";
import { emptySceneDraft, validateSceneDraft } from "./timelineScene";
it("场景校验与Rust使用相同码点上限和数值边界", () => {
  const draft = { ...emptySceneDraft("ch"), title: "🙂".repeat(160), summary: "🙂".repeat(4000), sceneGoal: "🙂".repeat(2000), sortOrder: 1_000_000, targetWordCount: 100_000 };
  expect(validateSceneDraft(draft)).toEqual({});
  expect(validateSceneDraft({ ...draft, title: "🙂".repeat(161) }).title).toBeTruthy();
  expect(validateSceneDraft({ ...draft, summary: "🙂".repeat(4001) }).summary).toBeTruthy();
  expect(validateSceneDraft({ ...draft, sceneGoal: "🙂".repeat(2001) }).note).toBeTruthy();
  expect(validateSceneDraft({ ...draft, sortOrder: 1_000_001 }).presentationOrder).toBeTruthy();
  expect(validateSceneDraft({ ...draft, targetWordCount: -1 }).presentationOrder).toBeTruthy();
});

it("前置条件按 Unicode 码点计数并在本字段报告超限", () => {
  const draft = { ...emptySceneDraft("ch"), title: "换防", preconditions: "🌊".repeat(2000) };
  expect(validateSceneDraft(draft)).toEqual({});
  expect(validateSceneDraft({ ...draft, preconditions: draft.preconditions + "门" })).toEqual({
    preconditions: "前置条件最多 2000 字符",
  });
});
