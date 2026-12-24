// 草稿回传 outbox 纯函数单测：规范化、坏数据、重复发送时间递增、撤回与草稿匹配。
import { describe, expect, it } from "vitest";

import {
  countNovelDraftOutboxForBook,
  draftOutboxRecordMatchesDraft,
  getNovelDraftOutboxRecord,
  normalizeNovelDraftOutbox,
  removeNovelDraftOutboxRecord,
  upsertNovelDraftOutboxRecord,
  type NovelDraftOutboxMap,
} from "../novelDraftOutbox";

describe("normalizeNovelDraftOutbox", () => {
  it("保留合法 pending 快照；丢弃坏结构、未知作品章节、非 pending、超限正文", () => {
    const raw = {
      "p-1": {
        "c-1": {
          projectId: "p-1",
          chapterId: "c-1",
          title: "  第一回\n 归来 ",
          content: "甲\r\n乙",
          draftSavedAt: 10,
          baseUpdatedAt: 5,
          sentAt: 20,
          status: "pending",
        },
        "c-2": { projectId: "p-1", chapterId: "c-2", title: "", content: "x", status: "pending" },
        "c-3": { projectId: "p-1", chapterId: "c-3", title: "x", content: "y", status: "sent" },
        "c-4": { projectId: "other", chapterId: "c-4", title: "x", content: "y", status: "pending" },
        "c-5": "nope",
      },
      "p-gone": { "c-9": { title: "x", content: "y", status: "pending" } },
    };
    const out = normalizeNovelDraftOutbox(raw, {
      projectIds: new Set(["p-1"]),
      chapters: { "p-1": new Set(["c-1", "c-2", "c-3", "c-4", "c-5"]) },
    });
    expect(Object.keys(out)).toEqual(["p-1"]);
    expect(out["p-1"]["c-1"]).toEqual({
      projectId: "p-1",
      chapterId: "c-1",
      title: "第一回 归来",
      content: "甲\n乙",
      draftSavedAt: 10,
      baseUpdatedAt: 5,
      sentAt: 20,
      status: "pending",
      baseContent: "",
      reviewIssueIds: [],
    });
    expect(out["p-1"]["c-2"]).toBeUndefined();
    expect(out["p-1"]["c-3"]).toBeUndefined();
    expect(out["p-1"]["c-4"]).toBeUndefined();
    expect(out["p-1"]["c-5"]).toBeUndefined();
    expect(out["p-gone"]).toBeUndefined();
  });

  it("损坏 JSON / 非对象收敛为空 map；baseUpdatedAt 缺省为 null", () => {
    expect(normalizeNovelDraftOutbox("{broken")).toEqual({});
    expect(normalizeNovelDraftOutbox([])).toEqual({});
    const out = normalizeNovelDraftOutbox({
      p: { c: { title: "题", content: "文", status: "pending", sentAt: 2 } },
    });
    expect(out.p.c.baseUpdatedAt).toBeNull();
  });
});

describe("upsert / remove / match", () => {
  it("同章重复发送覆盖同一条并保证 sentAt 递增；不改原 map", () => {
    const empty: NovelDraftOutboxMap = {};
    const first = upsertNovelDraftOutboxRecord(empty, {
      projectId: "p-1",
      chapterId: "c-1",
      title: "第一版",
      content: "甲",
      draftSavedAt: 10,
      sentAt: 100,
    })!;
    expect(empty).toEqual({});
    expect(getNovelDraftOutboxRecord(first, "p-1", "c-1")?.title).toBe("第一版");
    expect(countNovelDraftOutboxForBook(first, "p-1")).toBe(1);

    const sameTime = upsertNovelDraftOutboxRecord(first, {
      projectId: "p-1",
      chapterId: "c-1",
      title: "第二版",
      content: "乙",
      draftSavedAt: 11,
      sentAt: 100,
    })!;
    expect(sameTime["p-1"]["c-1"].title).toBe("第二版");
    expect(sameTime["p-1"]["c-1"].sentAt).toBe(101);
    expect(first["p-1"]["c-1"].title).toBe("第一版");

    expect(
      upsertNovelDraftOutboxRecord(first, {
        projectId: "p-1",
        chapterId: "c-2",
        title: "",
        content: "x",
      }),
    ).toBeNull();
    expect(
      upsertNovelDraftOutboxRecord(first, {
        projectId: "p-1",
        chapterId: "c-2",
        title: "题",
        content: "字".repeat(200001),
      }),
    ).toBeNull();
  });

  it("撤回清理空书 / 空作品；不存在返回原引用", () => {
    let map: NovelDraftOutboxMap = {};
    map = upsertNovelDraftOutboxRecord(map, {
      projectId: "p-1",
      chapterId: "c-1",
      title: "题",
      content: "文",
      sentAt: 1,
    })!;
    expect(removeNovelDraftOutboxRecord(map, "p-1", "c-x")).toBe(map);
    expect(removeNovelDraftOutboxRecord(map, "p-1", "c-1")).toEqual({});
  });

  it("draftOutboxRecordMatchesDraft 只在标题 / 正文 / 保存时间全一致时为真", () => {
    const rec = {
      projectId: "p-1",
      chapterId: "c-1",
      title: "题",
      content: "文",
      draftSavedAt: 10,
      baseUpdatedAt: null,
      sentAt: 20,
      status: "pending" as const,
      baseContent: "",
      reviewIssueIds: [],
    };
    expect(draftOutboxRecordMatchesDraft(rec, { title: "题", content: "文", savedAt: 10 })).toBe(true);
    expect(draftOutboxRecordMatchesDraft(rec, { title: "题", content: "改", savedAt: 10 })).toBe(false);
    expect(draftOutboxRecordMatchesDraft(rec, { title: "题", content: "文", savedAt: 11 })).toBe(false);
    expect(draftOutboxRecordMatchesDraft(null, { title: "题", content: "文", savedAt: 10 })).toBe(false);
  });
});