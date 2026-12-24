// 编辑草稿纯函数单测：规范化、计数、段数、增删查、坏数据与边界。
import { describe, expect, it } from "vitest";

import {
  countNovelDraftsForBook,
  countNovelDraftWords,
  DRAFT_CONTENT_MAX,
  DRAFT_TITLE_MAX,
  getNovelDraft,
  normalizeNovelEditDrafts,
  normalizeNovelDraftContent,
  removeNovelDraft,
  splitNovelDraftParagraphs,
  upsertNovelDraft,
  type NovelEditDraftMap,
} from "../novelEditDrafts";

const rawFixture = (): unknown => ({
  "p-1": {
    "c-1": {
      title: "  潮声之前 · 手机改稿  ",
      content: "第一段\r\n\r\n第二段\r\n",
      savedAt: 1797910000000,
      baseUpdatedAt: 1797890000000,
    },
    // 空标题：读取时忽略
    "c-empty-title": { title: "   ", content: "x", savedAt: 1 },
    // 正文超限：读取时忽略
    "c-long": { title: "超长正文", content: "x".repeat(DRAFT_CONTENT_MAX + 1), savedAt: 1 },
    // 字段类型错误：忽略
    "c-bad-type": { title: 123, content: true },
    // 结构不是对象：忽略
    "c-bad-item": "nope",
    // savedAt 非法回落 0
    "c-bad-time": { title: "时间异常", content: "y", savedAt: "not-a-number" },
  },
  "p-gone": {
    "c-9": { title: "未知作品", content: "z", savedAt: 1 },
  },
});

describe("normalizeNovelEditDrafts", () => {
  it("规范化标题 / 正文 / 时间戳；坏数据逐条忽略", () => {
    const scope = { projectIds: new Set(["p-1"]), chapters: { "p-1": new Set(["c-1", "c-bad-time"]) } };
    const out = normalizeNovelEditDrafts(rawFixture(), scope);

    expect(Object.keys(out)).toEqual(["p-1"]);
    const draft = out["p-1"]["c-1"];
    expect(draft.title).toBe("潮声之前 · 手机改稿");
    expect(draft.content).toBe("第一段\n\n第二段\n");
    expect(draft.savedAt).toBe(1797910000000);
    expect(draft.baseUpdatedAt).toBe(1797890000000);
    expect(out["p-1"]["c-bad-time"].savedAt).toBe(0);

    // 空标题 / 超限 / 类型错误 / 坏结构都不落库
    expect(out["p-1"]["c-empty-title"]).toBeUndefined();
    expect(out["p-1"]["c-long"]).toBeUndefined();
    expect(out["p-1"]["c-bad-type"]).toBeUndefined();
    expect(out["p-1"]["c-bad-item"]).toBeUndefined();
  });

  it("不传人 scope 时只做结构校验，未知作品也保留", () => {
    const out = normalizeNovelEditDrafts(rawFixture());
    expect(out["p-gone"]?.["c-9"].title).toBe("未知作品");
  });

  it("损坏 JSON / 非对象 / 数组 / null 全部收敛为空 map", () => {
    expect(normalizeNovelEditDrafts("{broken")).toEqual({});
    expect(normalizeNovelEditDrafts(null)).toEqual({});
    expect(normalizeNovelEditDrafts([1, 2])).toEqual({});
    expect(normalizeNovelEditDrafts(42)).toEqual({});
    expect(normalizeNovelEditDrafts({})).toEqual({});
  });

  it("标题空白折叠、超 80 字截断；换行统一 \\n", () => {
    const out = normalizeNovelEditDrafts({
      "p-1": {
        "c-1": { title: "  多   空格\t标题 ", content: "a\r\nb\rc", savedAt: -5 },
      },
    });
    expect(out["p-1"]["c-1"].title).toBe("多 空格 标题");
    expect(out["p-1"]["c-1"].content).toBe("a\nb\nc");
    expect(out["p-1"]["c-1"].savedAt).toBe(0);

    const long = "字".repeat(DRAFT_TITLE_MAX + 10);
    const out2 = normalizeNovelEditDrafts({ "p-1": { "c-1": { title: long, content: "" } } });
    expect(out2["p-1"]["c-1"].title).toHaveLength(DRAFT_TITLE_MAX);
  });
});

describe("计数与分段", () => {
  it("字数不含空白；段数去掉空段与首尾空白", () => {
    expect(countNovelDraftWords("  雾 港\n 纪事 ")).toBe(4);
    expect(countNovelDraftWords("")).toBe(0);
    expect(splitNovelDraftParagraphs("  第一段\n\n\n第二段  \n")).toEqual(["第一段", "第二段"]);
    expect(splitNovelDraftParagraphs("\r\n")).toEqual([]);
    expect(normalizeNovelDraftContent(null)).toBe("");
  });
});

describe("upsert / remove / get / count", () => {
  it("写入合法草稿并可读；空标题 / 超长标题 / 超限正文被拒", () => {
    let map: NovelEditDraftMap = {};
    map = upsertNovelDraft(map, "p-1", "c-1", {
      title: "  新标题 ",
      content: "正文",
      savedAt: 1797910000000,
      baseUpdatedAt: 1,
    })!;
    expect(getNovelDraft(map, "p-1", "c-1")?.title).toBe("新标题");
    expect(countNovelDraftsForBook(map, "p-1")).toBe(1);

    expect(
      upsertNovelDraft(map, "p-1", "c-2", { title: "   ", content: "x" }),
    ).toBeNull();
    expect(
      upsertNovelDraft(map, "p-1", "c-3", { title: "字".repeat(DRAFT_TITLE_MAX + 1), content: "x" }),
    ).toBeNull();
    expect(
      upsertNovelDraft(map, "p-1", "c-4", { title: "超长", content: "x".repeat(DRAFT_CONTENT_MAX + 1) }),
    ).toBeNull();
    expect(upsertNovelDraft(map, "", "c-5", { title: "x", content: "" })).toBeNull();
  });

  it("remove 移除单章；书清空后连带删书；不存在时原样返回", () => {
    let map: NovelEditDraftMap = {
      "p-1": { "c-1": { title: "A", content: "a", savedAt: 1, baseUpdatedAt: 0 } },
    };
    const unchanged = removeNovelDraft(map, "p-1", "missing");
    expect(unchanged).toBe(map);

    map = removeNovelDraft(map, "p-1", "c-1");
    expect(map).toEqual({});
    expect(countNovelDraftsForBook(map, "p-1")).toBe(0);
  });

  it("写入不改动原 map（不可变更新）", () => {
    const before: NovelEditDraftMap = {};
    const after = upsertNovelDraft(before, "p-1", "c-1", { title: "A", content: "a" })!;
    expect(before).toEqual({});
    expect(after).not.toBe(before);
  });
});
