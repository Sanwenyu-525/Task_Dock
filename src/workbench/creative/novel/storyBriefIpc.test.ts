import { expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelStoryBriefSave } from "./storyBriefIpc";
import type { StoryBriefDraft } from "./storyPlanning";
it("保存企划传递版本且不改变草稿字段", () => {
  const draft = { title: "企划", status: "draft" } as StoryBriefDraft;
  novelStoryBriefSave("p1", draft, 3);
  expect(invoke).toHaveBeenCalledWith("novel_story_brief_save", { projectId: "p1", draft, expectedRevision: 3 });
});
