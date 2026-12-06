import { expect, it } from "vitest";
import { firstPublicationChapter } from "./firstPublicationChapter";
import type { NovelChapterSummary } from "./types";

function chapter(id: string, volumeId: string | null, sortOrder = 0, createdAt = "t"): NovelChapterSummary {
  return { id, projectId: "p1", volumeId, sortOrder, createdAt, updatedAt: "t", title: id, wordCount: 0 };
}

it("按卷序、卷内章序选择首章，跳过空卷并把未分卷放在分卷之后", () => {
  const chapters = [chapter("unfiled", null, -1), chapter("later", "v2"), chapter("second", "v1", 2), chapter("first", "v1", 1)];
  const volumes = [{ id: "v2", sortOrder: 2 }, { id: "empty", sortOrder: 0 }, { id: "v1", sortOrder: 1 }];
  expect(firstPublicationChapter(chapters, volumes)?.id).toBe("first");
  expect(chapters.map((item) => item.id)).toEqual(["unfiled", "later", "second", "first"]);
});

it("章序相同按创建时间与 ID 稳定选择，卷序相同沿用后端顺序", () => {
  const chapters = [chapter("z", "v1", 0, "b"), chapter("b", "v1", 0, "a"), chapter("a", "v1", 0, "a"), chapter("v2", "v2")];
  expect(firstPublicationChapter(chapters, [{ id: "v1", sortOrder: 0 }, { id: "v2", sortOrder: 0 }])?.id).toBe("a");
  expect(firstPublicationChapter(chapters, [{ id: "v2", sortOrder: 0 }, { id: "v1", sortOrder: 0 }])?.id).toBe("v2");
});

it("与正文树一致跳过找不到所属卷的章节，空目录返回 null", () => {
  const orphan = chapter("orphan", "missing", -1);
  expect(firstPublicationChapter([orphan, chapter("unfiled", null)], [])?.id).toBe("unfiled");
  expect(firstPublicationChapter([orphan], [])).toBeNull();
  expect(firstPublicationChapter([], [])).toBeNull();
});
