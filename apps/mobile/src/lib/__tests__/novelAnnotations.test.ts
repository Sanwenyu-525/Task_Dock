// 摘录与想法纯函数单测：规范化与截断、坏数据丢弃、增删查、定位匹配、列表顺序与 stale。
import { describe, expect, it } from "vitest";

import {
  ANNOTATION_EXCERPT_MAX,
  ANNOTATION_NOTE_MAX,
  annotationMatchesParagraph,
  countNovelAnnotationsForBook,
  deriveSentenceSelection,
  findAnnotationRanges,
  findSentenceRangeAtOffset,
  getNovelAnnotation,
  joinSentenceTexts,
  listNovelBookAnnotations,
  listParagraphSentenceRanges,
  normalizeAnnotationExcerpt,
  normalizeAnnotationNote,
  normalizeNovelAnnotations,
  normalizeParagraphWithMap,
  removeNovelAnnotation,
  splitParagraphSentences,
  upsertNovelAnnotation,
  type NovelAnnotationMap,
} from "../novelAnnotations";

const rawFixture = (): unknown => ({
  "p-1": {
    "c-1": {
      "0": { excerpt: "  潮水退到很远的地方，\n滩涂上留下一层薄薄的亮。 ", note: " 潮声像在提醒她\r\n有些告别早就开始了。 ", savedAt: 1797910000000 },
      "2": { excerpt: "只摘录不写想法", note: "", savedAt: 1797910001000 },
      // 空摘录：读取时丢弃
      "3": { excerpt: "   ", note: "有想法但摘录为空", savedAt: 1 },
      // 字段类型错误：丢弃
      "4": { excerpt: 123, note: "x", savedAt: 1 },
      "5": { excerpt: "缺 note", savedAt: 1 },
      // 坏结构：丢弃
      "6": "nope",
      // 非法段落序号：丢弃
      "-1": { excerpt: "负序号", note: "", savedAt: 1 },
      "01": { excerpt: "前导零", note: "", savedAt: 1 },
      abc: { excerpt: "非数字", note: "", savedAt: 1 },
      // savedAt 非法回落 0
      "7": { excerpt: "时间异常", note: "", savedAt: "not-a-number" },
    },
    "c-bad": "not-an-object",
  },
  "p-gone": {
    "c-9": { "0": { excerpt: "未知作品", note: "", savedAt: 1 } },
  },
  "p-arr": [],
});

describe("normalizeAnnotationExcerpt / normalizeAnnotationNote", () => {
  it("摘录：空白折叠为单空格、trim、超 120 字截断；空值返回空串", () => {
    expect(normalizeAnnotationExcerpt("  a\n\t b  ")).toBe("a b");
    expect(normalizeAnnotationExcerpt(null)).toBe("");
    expect(normalizeAnnotationExcerpt(undefined)).toBe("");
    const long = "字".repeat(ANNOTATION_EXCERPT_MAX + 30);
    expect(normalizeAnnotationExcerpt(long)).toHaveLength(ANNOTATION_EXCERPT_MAX);
  });

  it("never cuts a supplementary character in the excerpt used for UTF-8 anchoring", () => {
    const prefix = "甲".repeat(119);
    for (const scalar of ["𠮷", "🌊"]) {
      const split = prefix + scalar + "尾";
      const fits = prefix.slice(1) + scalar;
      expect(normalizeAnnotationExcerpt(split)).toBe(prefix);
      expect(joinSentenceTexts([split], undefined, 120)).toBe(prefix);
      expect(normalizeAnnotationExcerpt(fits + "尾")).toBe(fits);
      expect(joinSentenceTexts([fits + "尾"], undefined, 120)).toBe(fits);
      expect(normalizeAnnotationExcerpt("a".repeat(120) + scalar)).toBe("a".repeat(120));
    }
  });

  it("clips oversized legacy note previews without mutating the archived text or splitting a character", () => {
    const note = "甲".repeat(499) + "𠮷";
    const raw = {p: {c: {"0": {excerpt: "正文", note, savedAt: 1}}}};
    expect(normalizeNovelAnnotations(raw).p.c["0"].note).toBe("甲".repeat(499));
    expect(raw.p.c["0"].note).toBe(note);
    expect(normalizeAnnotationNote(note)).toBe(note); // writes must still reject oversize
  });

  it("想法：换行统一 \\n 并 trim；不截断（写入校验负责拦截超限）", () => {
    expect(normalizeAnnotationNote("  第一行\r\n第二行\r第三行  ")).toBe("第一行\n第二行\n第三行");
    expect(normalizeAnnotationNote(null)).toBe("");
    const long = "想".repeat(ANNOTATION_NOTE_MAX + 1);
    expect(normalizeAnnotationNote(long)).toHaveLength(ANNOTATION_NOTE_MAX + 1);
  });
});

describe("normalizeNovelAnnotations", () => {
  it("规范化摘录 / 想法 / 时间；坏数据、非法段落序号逐条丢弃", () => {
    const scope = { projectIds: new Set(["p-1"]), chapters: { "p-1": new Set(["c-1", "c-bad"]) } };
    const out = normalizeNovelAnnotations(rawFixture(), scope);

    expect(Object.keys(out)).toEqual(["p-1"]);
    const chapter = out["p-1"]["c-1"];
    expect(chapter["0"]).toEqual({
      excerpt: "潮水退到很远的地方， 滩涂上留下一层薄薄的亮。",
      note: "潮声像在提醒她\n有些告别早就开始了。",
      savedAt: 1797910000000,
    });
    expect(chapter["2"]).toEqual({ excerpt: "只摘录不写想法", note: "", savedAt: 1797910001000 });
    expect(chapter["7"].savedAt).toBe(0);

    expect(chapter["3"]).toBeUndefined();
    expect(chapter["4"]).toBeUndefined();
    expect(chapter["5"]).toBeUndefined();
    expect(chapter["6"]).toBeUndefined();
    expect(chapter["-1"]).toBeUndefined();
    expect(chapter["01"]).toBeUndefined();
    expect(chapter["abc"]).toBeUndefined();
    expect(out["p-1"]["c-bad"]).toBeUndefined();
  });

  it("不传 scope 时只做结构校验；传 scope 时未知作品 / 失效章节被丢弃", () => {
    const unscoped = normalizeNovelAnnotations(rawFixture());
    expect(unscoped["p-gone"]?.["c-9"]?.["0"].excerpt).toBe("未知作品");
    expect(unscoped["p-arr"]).toBeUndefined();

    const scoped = normalizeNovelAnnotations(rawFixture(), {
      projectIds: new Set(["p-1", "p-gone"]),
      chapters: { "p-gone": new Set(["c-other"]) },
    });
    expect(scoped["p-gone"]).toBeUndefined();
    expect(Object.keys(scoped)).toEqual(["p-1"]);
  });

  it("读取时摘录超 120 字、想法超 500 字按上限截断", () => {
    const out = normalizeNovelAnnotations({
      "p-1": {
        "c-1": {
          "0": {
            excerpt: "摘".repeat(ANNOTATION_EXCERPT_MAX + 50),
            note: "想".repeat(ANNOTATION_NOTE_MAX + 50),
            savedAt: 1,
          },
        },
      },
    });
    expect(out["p-1"]["c-1"]["0"].excerpt).toHaveLength(ANNOTATION_EXCERPT_MAX);
    expect(out["p-1"]["c-1"]["0"].note).toHaveLength(ANNOTATION_NOTE_MAX);
  });

  it("损坏 JSON / 非对象 / 数组 / null / 字符串全部收敛为空 map", () => {
    expect(normalizeNovelAnnotations("{broken")).toEqual({});
    expect(normalizeNovelAnnotations(null)).toEqual({});
    expect(normalizeNovelAnnotations([1, 2])).toEqual({});
    expect(normalizeNovelAnnotations(42)).toEqual({});
    expect(normalizeNovelAnnotations("text")).toEqual({});
    expect(normalizeNovelAnnotations({})).toEqual({});
  });
});

describe("getNovelAnnotation / annotationMatchesParagraph", () => {
  it("按作品 + 章节 + 段落序号取单条；越界或非法参数返回 undefined", () => {
    const map: NovelAnnotationMap = {
      "p-1": { "c-1": { "0": { excerpt: "甲", note: "", savedAt: 1 } } },
    };
    expect(getNovelAnnotation(map, "p-1", "c-1", 0)?.excerpt).toBe("甲");
    expect(getNovelAnnotation(map, "p-1", "c-1", 1)).toBeUndefined();
    expect(getNovelAnnotation(map, "p-1", "c-2", 0)).toBeUndefined();
    expect(getNovelAnnotation(map, "p-2", "c-1", 0)).toBeUndefined();
    expect(getNovelAnnotation(map, "p-1", "c-1", -1)).toBeUndefined();
    expect(getNovelAnnotation(map, "p-1", "c-1", 1.5)).toBeUndefined();
    expect(getNovelAnnotation(map, "", "c-1", 0)).toBeUndefined();
  });

  it("匹配按规范化摘录快照：空白差异视为一致；空白段落 / 空摘录不匹配", () => {
    const ann = { excerpt: "潮水退到很远的地方， 滩涂上亮。", note: "", savedAt: 1 };
    expect(annotationMatchesParagraph(ann, "  潮水退到很远的地方，\n\n滩涂上亮。 ")).toBe(true);
    expect(annotationMatchesParagraph(ann, "潮水退到很远的地方，滩涂上亮。")).toBe(false);
    expect(annotationMatchesParagraph(ann, "   ")).toBe(false);
    expect(annotationMatchesParagraph(undefined, "任意")).toBe(false);
  });

  it("超 120 字的段落：截断后的摘录仍能匹配该段落，但不匹配别的段落", () => {
    const para = "长".repeat(ANNOTATION_EXCERPT_MAX + 20);
    const map = upsertNovelAnnotation({}, "p-1", "c-1", 0, { excerpt: para, note: "", savedAt: 5 })!;
    const ann = getNovelAnnotation(map, "p-1", "c-1", 0)!;
    expect(ann.excerpt).toHaveLength(ANNOTATION_EXCERPT_MAX);
    expect(annotationMatchesParagraph(ann, para)).toBe(true);
    expect(annotationMatchesParagraph(ann, `${para}多一个字`)).toBe(true); // 前 120 字相同即同一快照
    expect(annotationMatchesParagraph(ann, "短段落")).toBe(false);
  });
});

describe("upsertNovelAnnotation / removeNovelAnnotation / count", () => {
  it("写入合法摘录（想法可为空）；返回新 map 且不改动原 map", () => {
    const before: NovelAnnotationMap = {};
    const after = upsertNovelAnnotation(before, "p-1", "c-1", 0, {
      excerpt: "  原文  ",
      note: "",
      savedAt: 100,
    })!;
    expect(before).toEqual({});
    expect(after["p-1"]["c-1"]["0"]).toEqual({ excerpt: "原文", note: "", savedAt: 100 });
    expect(getNovelAnnotation(after, "p-1", "c-1", 0)?.note).toBe("");

    const withNote = upsertNovelAnnotation(after, "p-1", "c-1", 0, {
      excerpt: "原文",
      note: "  想法  ",
      savedAt: 200,
    })!;
    expect(withNote["p-1"]["c-1"]["0"]).toEqual({ excerpt: "原文", note: "想法", savedAt: 200 });
    expect(after["p-1"]["c-1"]["0"].note).toBe("");
  });

  it("空摘录 / 非法段落序号 / 想法超 500 字被拒（返回 null）", () => {
    const map: NovelAnnotationMap = {};
    expect(upsertNovelAnnotation(map, "p-1", "c-1", 0, { excerpt: "   ", note: "x" })).toBeNull();
    expect(upsertNovelAnnotation(map, "p-1", "c-1", -1, { excerpt: "x", note: "" })).toBeNull();
    expect(upsertNovelAnnotation(map, "p-1", "c-1", 1.5, { excerpt: "x", note: "" })).toBeNull();
    expect(upsertNovelAnnotation(map, "", "c-1", 0, { excerpt: "x", note: "" })).toBeNull();
    expect(
      upsertNovelAnnotation(map, "p-1", "c-1", 0, {
        excerpt: "有效摘录",
        note: "想".repeat(ANNOTATION_NOTE_MAX + 1),
      }),
    ).toBeNull();

    // 恰好 500 字允许
    const ok = upsertNovelAnnotation(map, "p-1", "c-1", 0, {
      excerpt: "有效摘录",
      note: "想".repeat(ANNOTATION_NOTE_MAX),
      savedAt: 1,
    });
    expect(ok?.["p-1"]["c-1"]["0"].note).toHaveLength(ANNOTATION_NOTE_MAX);
  });

  it("remove 移除单条；章 / 书清空后连带清理；不存在时原样返回；计数同步", () => {
    let map: NovelAnnotationMap = {};
    map = upsertNovelAnnotation(map, "p-1", "c-1", 0, { excerpt: "甲", note: "想法", savedAt: 1 })!;
    map = upsertNovelAnnotation(map, "p-1", "c-1", 3, { excerpt: "乙", note: "", savedAt: 2 })!;
    map = upsertNovelAnnotation(map, "p-1", "c-2", 0, { excerpt: "丙", note: "", savedAt: 3 })!;
    map = upsertNovelAnnotation(map, "p-2", "c-9", 1, { excerpt: "丁", note: "", savedAt: 4 })!;
    expect(countNovelAnnotationsForBook(map, "p-1")).toBe(3);
    expect(countNovelAnnotationsForBook(map, "p-2")).toBe(1);
    expect(countNovelAnnotationsForBook(map, "p-none")).toBe(0);

    expect(removeNovelAnnotation(map, "p-1", "c-1", 99)).toBe(map);

    map = removeNovelAnnotation(map, "p-1", "c-1", 0);
    expect(countNovelAnnotationsForBook(map, "p-1")).toBe(2);
    map = removeNovelAnnotation(map, "p-1", "c-1", 3);
    expect(map["p-1"]["c-1"]).toBeUndefined();
    expect(map["p-1"]["c-2"]).toBeDefined();
    map = removeNovelAnnotation(map, "p-1", "c-2", 0);
    expect(map["p-1"]).toBeUndefined();
    expect(map["p-2"]["c-9"]["1"].excerpt).toBe("丁");
    map = removeNovelAnnotation(map, "p-2", "c-9", 1);
    expect(map).toEqual({});
  });
});

describe("scoped edit version and legacy record isolation",()=>{
  it("keeps verified scoped versions through reader normalization/list, never grants legacy a scoped version",()=>{
    const id="00000000-0000-4000-8000-000000000001", version="a".repeat(64);
    const synced={id,sourceBinding:"source",scopedRecordVersion:version,savedAt:10,note:"批注",excerpt:"原文"};
    const raw={p:{c:{"0":synced,[`0|${id}`]:synced}}};
    const map=normalizeNovelAnnotations(raw,undefined,true,true);
    expect(map.p.c["0"].scopedRecordVersion).toBeUndefined();
    expect(map.p.c["0"].localRecordVersion).toMatch(/^[0-9a-f]{64}$/);
    expect(map.p.c[`0|${id}`].scopedRecordVersion).toBe(version);
    expect(listNovelBookAnnotations(map,"p",[{id:"c",title:"章"}],{})[1].scopedRecordVersion).toBe(version);
    expect(normalizeNovelAnnotations(raw).p.c[`0|${id}`]).toBeUndefined();
  });
});

describe("listNovelBookAnnotations", () => {
  const chapters = [
    { id: "c-1", title: "第一章 原题" },
    { id: "c-2", title: "第二章 原题" },
    { id: "c-3", title: "第三章 原题" },
  ];
  const map: NovelAnnotationMap = {
    "p-1": {
      "c-2": {
        "5": { excerpt: "第二章第五段", note: "后章想法", savedAt: 30 },
      },
      "c-1": {
        "4": { excerpt: "第一章第五段", note: "", savedAt: 20 },
        "0": { excerpt: "第一章第一段", note: "第一段想法", savedAt: 10 },
        "9": { excerpt: "越界段落", note: "", savedAt: 40 },
      },
      "c-gone": { "0": { excerpt: "失效章节", note: "", savedAt: 50 } },
    },
  };

  it("按目录章节顺序、章内按段落序号升序列出；失效章节不出现", () => {
    const effective = {
      "c-1": { title: "第一章 草稿题", paragraphs: ["第一章第一段", "第二段", "第三段", "第四段", "第一章第五段"] },
      "c-2": { title: "第二章 原题", paragraphs: ["", "", "", "", "", "第二章第五段"] },
    };
    const list = listNovelBookAnnotations(map, "p-1", chapters, effective);
    expect(list.map((item) => `${item.chapterId}:${item.paraIndex}`)).toEqual([
      "c-1:0",
      "c-1:4",
      "c-1:9",
      "c-2:5",
    ]);
    expect(list[0]).toMatchObject({
      chapterNo: 1,
      chapterTitle: "第一章 草稿题",
      excerpt: "第一章第一段",
      note: "第一段想法",
      savedAt: 10,
      stale: false,
    });
    expect(list[1]).toMatchObject({ chapterNo: 1, stale: false, note: "" });
    expect(list[2]).toMatchObject({ paraIndex: 9, stale: true }); // 段落越界：保留但标 stale
    expect(list[3]).toMatchObject({ chapterNo: 2, chapterTitle: "第二章 原题", stale: false });
  });

  it("草稿改动导致原段落不匹配时 stale=true；正文不可用（章节读不到）也视为 stale", () => {
    const effective = {
      "c-1": { title: "第一章", paragraphs: ["第一章首段已改写", "第二段"] },
      // c-2 没有有效正文（章节读取失败）
    };
    const list = listNovelBookAnnotations(map, "p-1", chapters, effective);
    expect(list.find((e) => e.chapterId === "c-1" && e.paraIndex === 0)?.stale).toBe(true);
    expect(list.find((e) => e.chapterId === "c-1" && e.paraIndex === 4)?.stale).toBe(true);
    const c2 = list.find((e) => e.chapterId === "c-2")!;
    expect(c2.stale).toBe(true);
    expect(c2.chapterTitle).toBe("第二章 原题");
    expect(c2.excerpt).toBe("第二章第五段");
  });

  it("未知作品 / 无摘录返回空列表；不改变原 map", () => {
    expect(listNovelBookAnnotations(map, "p-none", chapters, {})).toEqual([]);
    expect(listNovelBookAnnotations({}, "p-1", chapters, {})).toEqual([]);
    // count 原始 map 条数（含失效章节），调用方先用 normalizeNovelAnnotations(scope) 收敛
    expect(countNovelAnnotationsForBook(map, "p-1")).toBe(5);
  });
});

describe("拆分句子与按句裁剪（v1.8）", () => {
  const para = "“你总会回来的。”她想起外婆。潮水退了!你还要等吗？没有句号";

  it("按句末标点拆分，连续标点与右引号归入前一句，无标点尾句保留", () => {
    expect(splitParagraphSentences(para)).toEqual([
      "“你总会回来的。”",
      "她想起外婆。",
      "潮水退了!",
      "你还要等吗？",
      "没有句号",
    ]);
    expect(splitParagraphSentences("  a\n b  ")).toEqual(["a b"]);
    expect(splitParagraphSentences(null)).toEqual([]);
  });

  it("不连续选句按原顺序拼接，支持截断与英文句间空格", () => {
    const sentences = ["Hello world.", "Next sentence.", "最后一句"];
    expect(joinSentenceTexts(sentences, [true, false, true], 0)).toBe("Hello world.最后一句");
    const en = ["First.", "Second."];
    expect(joinSentenceTexts(en, [true, true], 0)).toBe("First. Second.");
    expect(joinSentenceTexts(sentences, [true, true, true], 12)).toBe("Hello world.");
    expect(joinSentenceTexts(sentences, [false, false, false], 0)).toBe("");
  });

  it("deriveSentenceSelection 还原全选、不连续选与末句截断", () => {
    const sentences = splitParagraphSentences(para);
    expect(deriveSentenceSelection(sentences, para)).toEqual([true, true, true, true, true]);
    expect(deriveSentenceSelection(sentences, "“你总会回来的。”潮水退了!")).toEqual([
      true,
      false,
      true,
      false,
      false,
    ]);
    const long = "甲".repeat(80) + "。" + "乙".repeat(80) + "。";
    const longSentences = splitParagraphSentences(long);
    const truncated = joinSentenceTexts(longSentences, [true, true], ANNOTATION_EXCERPT_MAX);
    expect(deriveSentenceSelection(longSentences, truncated)).toEqual([true, true]);
    expect(deriveSentenceSelection(sentences, "完全不是句子")).toBeNull();
  });

  it("匹配规则：连续子串、按句不连续子序列、末句 120 字截断；改动未选句仍匹配", () => {
    const sentences = splitParagraphSentences(para);
    const ann = { excerpt: joinSentenceTexts(sentences, [true, false, true, false, false]), note: "", savedAt: 1 };
    expect(annotationMatchesParagraph(ann, para)).toBe(true);
    expect(annotationMatchesParagraph(ann, para.replace("她想起外婆。", "她忽然想起外婆。"))).toBe(true);
    expect(annotationMatchesParagraph(ann, para.replace("你总会回来的。", "你不会回来了。"))).toBe(false);
    const truncated = { excerpt: joinSentenceTexts(sentences, sentences.map(() => true), ANNOTATION_EXCERPT_MAX), note: "", savedAt: 1 };
    expect(annotationMatchesParagraph(truncated, `${para} 后续`)).toBe(true);
  });

  it("段落句子范围映射与偏移定位（长按选中所在句）", () => {
    const ranges = listParagraphSentenceRanges(para);
    expect(ranges.map((r) => para.slice(r.start, r.end))).toEqual(splitParagraphSentences(para));
    expect(findSentenceRangeAtOffset(para, 0)).toEqual(ranges[0]);
    const insideSecond = ranges[1].start + 1;
    expect(findSentenceRangeAtOffset(para, insideSecond)).toEqual(ranges[1]);
    expect(findSentenceRangeAtOffset(para, para.length + 99)).toEqual(ranges[ranges.length - 1]);
    expect(findSentenceRangeAtOffset("   ", 0)).toBeNull();
  });
});

describe("自由划词范围与高亮（v1.9）", () => {
  it("normalizeParagraphWithMap 记录原始字符下标", () => {
    const raw = "  潮水\n退去 ";
    const nm = normalizeParagraphWithMap(raw);
    expect(nm.text).toBe("潮水 退去");
    expect(nm.map.map((i) => raw[i])).toEqual(["潮", "水", "\n", "退", "去"]);
  });

  it("findAnnotationRanges：连续子串只高亮所选文字；旧按句摘录拆成多段；不匹配为空", () => {
    const para = "“你总会回来的。”她想起外婆。潮水退到很远。";
    const sub = findAnnotationRanges({ excerpt: "她想起外婆", note: "", savedAt: 1 }, para);
    expect(sub).toHaveLength(1);
    expect(para.slice(sub[0].start, sub[0].end)).toBe("她想起外婆");

    const sentences = splitParagraphSentences(para);
    const nonContiguous = findAnnotationRanges(
      { excerpt: joinSentenceTexts(sentences, [true, false, true]), note: "", savedAt: 1 },
      para,
    );
    expect(nonContiguous.map((r) => para.slice(r.start, r.end))).toEqual([sentences[0], sentences[2]]);

    expect(findAnnotationRanges({ excerpt: "不存在", note: "", savedAt: 1 }, para)).toEqual([]);
    expect(findAnnotationRanges({ excerpt: "潮水", note: "", savedAt: 1 }, "   ")).toEqual([]);
  });
});