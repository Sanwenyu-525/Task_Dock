import { beforeEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../ipc", () => ({ creativeInvoke: invoke }));
import { novelChapterMergeApply, novelChapterMergeList, novelChapterMergePreview } from "./manuscriptChapterMergeIpc";
beforeEach(() => vi.resetAllMocks());

it("合章预览、提交和历史分别透传稳定章节 ID 和预览指纹", async () => {
  const input = { targetChapterId: "target", sourceChapterId: "source" };
  const preview = { previewHash: "hash" }; const result = { mergeId: "merge" }; const records = [{ id: "merge" }];
  invoke.mockResolvedValueOnce(preview).mockResolvedValueOnce(result).mockResolvedValueOnce(records);
  expect(await novelChapterMergePreview("p1", input)).toBe(preview);
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_merge_preview", { projectId: "p1", input });
  expect(await novelChapterMergeApply("p1", input, "hash")).toBe(result);
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_merge_apply", { projectId: "p1", input, previewHash: "hash" });
  expect(await novelChapterMergeList("p1", "target")).toBe(records);
  expect(invoke).toHaveBeenLastCalledWith("novel_chapter_merge_list", { projectId: "p1", chapterId: "target" });
});
