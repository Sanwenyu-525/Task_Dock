// 书签纯函数单测：规范化、坏数据丢弃、增删查、列表顺序与位置百分比。
import { describe, expect, it } from "vitest";

import {
  countNovelBookmarksForBook,
  getNovelBookmark,
  listNovelBookBookmarks,
  normalizeNovelBookmarks,
  removeNovelBookmark,
  upsertNovelBookmark,
  type NovelBookmarkMap,
} from "../novelBookmarks";

describe("normalizeNovelBookmarks", () => {
  it("规范化 percent / savedAt；坏数据、字段不匹配、未知作品章节丢弃", () => {
    const raw = {
      "p-1": {
        "c-1": { bookId: "p-1", chapterId: "c-1", savedAt: 100, percent: 0.3456 },
        "c-2": { bookId: "other", chapterId: "c-2", savedAt: 1, percent: 0.2 },
        "c-3": { bookId: "p-1", chapterId: "c-3", savedAt: 1, percent: "bad" },
        "c-4": "nope",
        "c-5": { bookId: "p-1", chapterId: "c-5", savedAt: -5, percent: 2 },
      },
      "p-gone": { "c-9": { bookId: "p-gone", chapterId: "c-9", savedAt: 1, percent: 0.5 } },
    };
    const scoped = normalizeNovelBookmarks(raw, {
      projectIds: new Set(["p-1"]),
      chapters: { "p-1": new Set(["c-1", "c-2", "c-3", "c-4", "c-5"]) },
    });
    expect(Object.keys(scoped)).toEqual(["p-1"]);
    expect(scoped["p-1"]["c-1"]).toEqual({ bookId: "p-1", chapterId: "c-1", savedAt: 100, percent: 0.346 });
    expect(scoped["p-1"]["c-2"]).toBeUndefined();
    expect(scoped["p-1"]["c-3"]).toBeUndefined();
    expect(scoped["p-1"]["c-4"]).toBeUndefined();
    expect(scoped["p-1"]["c-5"]).toEqual({ bookId: "p-1", chapterId: "c-5", savedAt: 0, percent: 1 });
  });

  it("损坏结构全部收敛为空 map", () => {
    expect(normalizeNovelBookmarks(null)).toEqual({});
    expect(normalizeNovelBookmarks([])).toEqual({});
    expect(normalizeNovelBookmarks("x")).toEqual({});
  });
});

describe("upsert / remove / count / list", () => {
  it("写入覆盖同章、不改原 map；非法 percent 返回 null", () => {
    const before: NovelBookmarkMap = {};
    const after = upsertNovelBookmark(before, "p-1", "c-1", { percent: 0.3, savedAt: 10 })!;
    expect(before).toEqual({});
    expect(getNovelBookmark(after, "p-1", "c-1")).toEqual({
      bookId: "p-1",
      chapterId: "c-1",
      savedAt: 10,
      percent: 0.3,
    });
    expect(upsertNovelBookmark(after, "p-1", "c-1", { percent: "bad" })).toBeNull();
    expect(upsertNovelBookmark(after, "", "c-1", { percent: 0.2 })).toBeNull();
    expect(upsertNovelBookmark(after, "p-1", "", { percent: 0.2 })).toBeNull();

    const updated = upsertNovelBookmark(after, "p-1", "c-1", { percent: 0.8, savedAt: 20 })!;
    expect(updated["p-1"]["c-1"].percent).toBe(0.8);
    expect(after["p-1"]["c-1"].percent).toBe(0.3);
  });

  it("remove 清理空书；不存在返回原引用；计数与目录列表同步", () => {
    let map: NovelBookmarkMap = {};
    map = upsertNovelBookmark(map, "p-1", "c-2", { percent: 0.5, savedAt: 2 })!;
    map = upsertNovelBookmark(map, "p-1", "c-1", { percent: 0.25, savedAt: 1 })!;
    expect(countNovelBookmarksForBook(map, "p-1")).toBe(2);
    expect(countNovelBookmarksForBook(map, "p-x")).toBe(0);
    expect(removeNovelBookmark(map, "p-1", "c-x")).toBe(map);

    const list = listNovelBookBookmarks(
      map,
      "p-1",
      [
        { id: "c-1", title: "第一章" },
        { id: "c-2", title: "第二章" },
        { id: "c-3", title: "第三章" },
      ],
      { "c-1": { title: "第一章 草稿" } },
    );
    expect(list.map((e) => [e.chapterId, e.chapterNo, e.chapterTitle, e.percentText])).toEqual([
      ["c-1", 1, "第一章 草稿", "25%"],
      ["c-2", 2, "第二章", "50%"],
    ]);

    map = removeNovelBookmark(map, "p-1", "c-1");
    expect(map["p-1"]["c-1"]).toBeUndefined();
    map = removeNovelBookmark(map, "p-1", "c-2");
    expect(map).toEqual({});
  });
});