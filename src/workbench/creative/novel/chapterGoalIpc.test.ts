import { expect, it, vi } from "vitest";
import { novelChapterGoalSave } from "./chapterGoalIpc";

const invoke = vi.hoisted(() => vi.fn().mockResolvedValue({ chapter: {} }));
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));

it("目标保存与清除都传必填独立版本和项目章节作用域", async () => {
  await novelChapterGoalSave("project", "chapter", 500, 4);
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_goal_save", {
    projectId: "project", chapterId: "chapter", targetWords: 500, expectedRevision: 4,
  });
  await novelChapterGoalSave("project", "chapter", 0, 5);
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_goal_save", {
    projectId: "project", chapterId: "chapter", targetWords: 0, expectedRevision: 5,
  });
});
