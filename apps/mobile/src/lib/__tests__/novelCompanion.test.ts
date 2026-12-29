import { describe, expect, it } from "vitest";

import {
  buildReviewSeen,
  collectSubmittedReviewIssueIds,
  REVIEW_STATUS_LABEL,
  currentChapterEntryIds,
  diffReviewSeen,
  deriveReviewPhoneStatus,
  filterChapterReviewIssues,
  formatCompanionTime,
  formatChapterRef,
  groupCompanionEntries,
  isSettingSnapshotUpdated,
  locateReviewParagraph,
  mapReviewIssueType,
  mapReviewSeverity,
  normalizeCompanionData,
  parseNovelCompanionSnapshot,
  searchCompanionEntries,
  settingChangeCount,
  sortReviewIssues,
} from "../novelCompanion";

function buildPayload(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    version: 1,
    projectId: "p1",
    generatedAt: 1_766_000_000_000,
    changes: ["新增人物：老周"],
    chapters: [{ id: "c1", title: "雾里的灯塔", sortOrder: 1 }],
    settings: {
      characters: [
        {
          id: "char-zhou",
          name: "老周",
          aliases: ["守塔人", "周伯"],
          faction: "灯塔守夜人",
          intro: "守了三十年灯塔的老人。",
          personality: "沉默寡言\n外冷内热",
          chapterIds: ["c1", "c2"],
          relations: [
            { targetId: "char-lin", targetName: "林夏", type: "旧识", description: "父亲的旧友之女" },
          ],
        },
        {
          id: "char-lin",
          name: "林夏",
          aliases: ["小林"],
          intro: "返乡青年。",
          chapterIds: ["c2"],
        },
      ],
      locations: [{ id: "loc-dock", name: "旧码头", description: "退潮后露出的木栈桥。", chapterIds: ["c2"] }],
      worldview: [{ id: "wv-fog", name: "雾港", description: "常年被海雾笼罩的港口。", chapterIds: ["c1"] }],
      timeline: [{ id: "tl-1", title: "灯塔建成", summary: "一九二三年。", timeLabel: "1923 年", chapterIds: ["c1"] }],
    },
    chapterCast: {
      c2: { characterIds: ["char-lin"], locationIds: ["loc-dock"], worldviewIds: [] },
    },
    reviewIssues: [
      {
        id: "i1",
        chapterId: "c2",
        chapterTitle: "退潮后的航线",
        issueType: "continuity",
        type: "continuity",
        severity: "high",
        title: "老周的年龄前后不一致",
        description: "第一章说他六十岁，本章又说七十。",
        evidence: "老周今年七十岁，守塔已经三十年。",
        suggestedAction: "统一为六十岁。",
        status: "open",
        paragraphIndex: 3,
        updatedAt: 1_766_000_001_000,
      },
      {
        id: "i2",
        chapterId: "c2",
        severity: "low",
        title: "错别字",
        description: "“船泊”应为“停泊”。",
        evidence: "船泊在港湾里。",
        status: "open",
        paragraphIndex: null,
        updatedAt: 1_766_000_002_000,
      },
      {
        id: "i3",
        chapterId: "c1",
        severity: "critical",
        title: "已解决的问题",
        status: "fixed",
        paragraphIndex: 0,
        updatedAt: 1_766_000_003_000,
      },
    ],
    ...overrides,
  });
}

describe("parseNovelCompanionSnapshot", () => {
  it("坏 JSON / 空串 / 非对象返回 null", () => {
    expect(parseNovelCompanionSnapshot("")).toBeNull();
    expect(parseNovelCompanionSnapshot(null)).toBeNull();
    expect(parseNovelCompanionSnapshot(undefined)).toBeNull();
    expect(parseNovelCompanionSnapshot("{not json")).toBeNull();
    expect(parseNovelCompanionSnapshot("[1,2]")).toBeNull();
  });

  it("缺字段补空结构，不抛错", () => {
    const data = parseNovelCompanionSnapshot(JSON.stringify({ projectId: "p1" }));
    expect(data).not.toBeNull();
    expect(data?.projectId).toBe("p1");
    expect(data?.entries).toEqual([]);
    expect(data?.chapters).toEqual([]);
    expect(data?.reviewIssues).toEqual([]);
    expect(data?.chapterCast).toEqual({});
    expect(data?.changes).toEqual([]);
    expect(data?.version).toBe(1);
  });

  it("完整 payload 归一化四类条目与关系、性格、章节", () => {
    const data = parseNovelCompanionSnapshot(buildPayload());
    expect(data).not.toBeNull();
    expect(data?.entries).toHaveLength(5);
    const zhou = data?.entries.find((e) => e.id === "char-zhou");
    expect(zhou).toMatchObject({
      kind: "character",
      name: "老周",
      faction: "灯塔守夜人",
      summary: "守了三十年灯塔的老人。",
      detail: "守了三十年灯塔的老人。",
      timeLabel: "",
    });
    expect(zhou?.aliases).toEqual(["守塔人", "周伯"]);
    expect(zhou?.personality).toEqual(["沉默寡言", "外冷内热"]);
    expect(zhou?.chapterIds).toEqual(["c1", "c2"]);
    expect(zhou?.chapterTitles.c1).toBe("雾里的灯塔");
    expect(zhou?.relations).toEqual([
      { targetId: "char-lin", targetName: "林夏", type: "旧识", description: "父亲的旧友之女" },
    ]);
    expect(data?.entries.find((e) => e.kind === "timeline")?.timeLabel).toBe("1923 年");
    expect(data?.chapterCast.c2).toEqual({
      characterIds: ["char-lin"],
      locationIds: ["loc-dock"],
      worldviewIds: [],
    });
  });

  it("兼容 snake_case 字段与 ISO 时间", () => {
    const data = normalizeCompanionData({
      project_id: "p9",
      generated_at: "2026-12-23T10:00:00.000Z",
      settings: {
        characters: [
          {
            id: "x",
            name: "阿海",
            chapter_ids: ["c9"],
            relations: [{ target_id: "y", target_name: "阿山", relation: "兄弟" }],
          },
        ],
      },
      chapter_cast: { c9: { character_ids: ["x"] } },
      review_issues: [
        { id: "r1", chapter_id: "c9", severity: "high", status: "wont_fix", updated_at: "2026-12-23T10:00:00Z" },
      ],
    });
    expect(data?.projectId).toBe("p9");
    expect(data?.generatedAt).toBeGreaterThan(0);
    expect(data?.entries[0].chapterIds).toEqual(["c9"]);
    expect(data?.entries[0].relations[0]).toMatchObject({ targetId: "y", type: "兄弟" });
    expect(data?.chapterCast.c9.characterIds).toEqual(["x"]);
    expect(data?.reviewIssues[0]).toMatchObject({ chapterId: "c9", severity: "high", status: "wont_fix" });
  });

  it("非法条目（无 id/name）被丢弃，paragraphIndex 非法为 null", () => {
    const data = normalizeCompanionData({
      settings: { characters: [{ name: "无名" }, { id: "ok", name: "有名" }] },
      reviewIssues: [{ id: "i" }, { id: "j", paragraphIndex: -2 }, { id: "k", paragraphIndex: "3" }],
    });
    expect(data?.entries.map((e) => e.id)).toEqual(["ok"]);
    expect(data?.reviewIssues.map((i) => i.paragraphIndex)).toEqual([null, null, 3]);
  });
});

describe("搜索与分组", () => {
  const data = parseNovelCompanionSnapshot(buildPayload())!;

  it("按名称/别名/简介/类型/阵营搜索", () => {
    expect(searchCompanionEntries(data.entries, "守塔")).toHaveLength(1);
    expect(searchCompanionEntries(data.entries, "周伯")[0].id).toBe("char-zhou");
    expect(searchCompanionEntries(data.entries, "灯塔")[0].id).toBe("char-zhou");
    expect(searchCompanionEntries(data.entries, "港口")[0].id).toBe("wv-fog");
    expect(searchCompanionEntries(data.entries, "人物", "character")).toHaveLength(2);
    expect(searchCompanionEntries(data.entries, "不存在的词")).toHaveLength(0);
  });

  it("本章出场以 chapterCast 为准；时间线回退 chapterIds；无 cast 时整体回退", () => {
    const castIds = currentChapterEntryIds(data, "c2");
    expect(castIds?.has("char-lin")).toBe(true);
    expect(castIds?.has("loc-dock")).toBe(true);
    expect(castIds?.has("char-zhou")).toBe(false);

    const grouped = groupCompanionEntries(data.entries, "c2", data);
    expect(grouped.current.map((e) => e.id).sort()).toEqual(["char-lin", "loc-dock"]);
    expect(grouped.others.map((e) => e.id).sort()).toEqual(["char-zhou", "tl-1", "wv-fog"]);

    const groupedC1 = groupCompanionEntries(data.entries, "c1", data);
    // c1 没有 chapterCast：回退 chapterIds，时间线/世界观/老周都算关联
    expect(groupedC1.current.map((e) => e.id).sort()).toEqual(["char-zhou", "tl-1", "wv-fog"]);
  });
});

describe("审校映射与状态", () => {
  it("严重程度映射", () => {
    expect(mapReviewSeverity("critical")).toBe("严重");
    expect(mapReviewSeverity("HIGH")).toBe("严重");
    expect(mapReviewSeverity("medium")).toBe("中等");
    expect(mapReviewSeverity("low")).toBe("提示");
    expect(mapReviewSeverity(undefined)).toBe("提示");
  });

  it("类型映射", () => {
    expect(mapReviewIssueType({ type: "continuity", issueType: "" })).toBe("连续性发现");
    expect(mapReviewIssueType({ type: "issue", issueType: "continuity" })).toBe("连续性发现");
    expect(mapReviewIssueType({ type: "issue", issueType: "logic" })).toBe("审校问题");
  });

  it("手机状态：已解决只读优先，其次已回传，其余待修改", () => {
    const resolved = { id: "i3", status: "fixed" };
    expect(deriveReviewPhoneStatus(resolved, new Set(["i1"]))).toBe("resolved");
    expect(deriveReviewPhoneStatus({ id: "i4", status: "wont_fix" })).toBe("resolved");
    expect(deriveReviewPhoneStatus({ id: "i5", status: "false_positive" })).toBe("resolved");
    expect(deriveReviewPhoneStatus({ id: "i1", status: "open" }, ["i1"])).toBe("returned");
    expect(deriveReviewPhoneStatus({ id: "i2", status: "open" }, new Set())).toBe("pending");
    expect(deriveReviewPhoneStatus({ id: "i3", status: "open" }, ["i2"])).toBe("pending");
  });

  it("仅在有效当前发送授权与镜像归属相同的记录中派生本机已提交，不冒充电脑回执", () => {
    const routeA = JSON.stringify(["instance-a", "device-a", "a".repeat(64)]);
    const routeB = JSON.stringify(["instance-b", "device-b", "b".repeat(64)]);
    const record = { projectId: "p1", chapterId: "c1", title: "章", content: "正文", draftSavedAt: 10,
      baseUpdatedAt: 1, sentAt: 12, status: "pending" as const, baseContent: "旧文", destination: routeA,
      reviewIssueIds: ["same", "fixed", "same"] };
    const outbox = { p1: {
      same: record,
      held: { ...record, chapterId: "c2", held: true as const, reviewIssueIds: ["held"] },
      legacy: { ...record, chapterId: "c3", destination: undefined, reviewIssueIds: ["legacy"] },
      other: { ...record, chapterId: "c4", destination: routeB, reviewIssueIds: ["other"] },
      foreign: { ...record, projectId: "p2", reviewIssueIds: ["foreign"] },
    }, p2: { record: { ...record, projectId: "p2", reviewIssueIds: ["another-book"] } } };
    const ids = collectSubmittedReviewIssueIds(outbox, "p1", routeA, routeA);
    expect([...ids]).toEqual(["same", "fixed"]);
    expect([...collectSubmittedReviewIssueIds(outbox, "p1", routeA, routeB)]).toEqual([]);
    expect([...collectSubmittedReviewIssueIds(outbox, "p1", null, null)]).toEqual([]);
    expect([...collectSubmittedReviewIssueIds(outbox, "p1", "invalid", "invalid")]).toEqual([]);
    expect(deriveReviewPhoneStatus({ id: "held", status: "open" }, ids)).toBe("pending");
    expect(deriveReviewPhoneStatus({ id: "fixed", status: "fixed" }, ids)).toBe("resolved");
    expect(deriveReviewPhoneStatus({ id: "same", status: "open" }, ids)).toBe("returned");
    expect(REVIEW_STATUS_LABEL.returned).toBe("已提交待接收/复核");
  });

  it("按章过滤与排序", () => {
    const data = parseNovelCompanionSnapshot(buildPayload())!;
    const c2 = filterChapterReviewIssues(data.reviewIssues, "c2");
    expect(c2.map((i) => i.id)).toEqual(["i1", "i2"]);
    const sorted = sortReviewIssues(c2);
    expect(sorted[0].id).toBe("i1"); // high 严重在前
    expect(filterChapterReviewIssues(data.reviewIssues, null)).toHaveLength(3);
  });

  it("段落定位：有证据按完整证据唯一匹配，无证据只允许显式使用记录段号", () => {
    const paragraphs = [
      "潮水退得很远。",
      "老周今年七十岁，守塔已经三十年。",
      "船泊在港湾里。",
    ];
    expect(locateReviewParagraph({ paragraphIndex: 1, evidence: "" }, paragraphs)).toBe(1);
    expect(locateReviewParagraph({paragraphIndex:0,evidence:"老周今年七十岁"},paragraphs)).toBe(1);
    // A valid ordinal referring to a different draft does not prove a quote.
    expect(locateReviewParagraph({paragraphIndex:1,evidence:"独一份已移除的证据"},paragraphs)).toBe(-1);
    expect(locateReviewParagraph({paragraphIndex:0,evidence:"这个共同前缀绝不能证明正确目标原句"},
      ["这个共同前缀绝不能证明正确目标已被改写。"])).toBe(-1);
    expect(locateReviewParagraph({paragraphIndex:0,evidence:"相同证据"},["相同证据。","相同证据。"])).toBe(-1);
    expect(
      locateReviewParagraph({ paragraphIndex: 99, evidence: "老周今年七十岁" }, paragraphs),
    ).toBe(1);
    // 证据带引号与换行
    expect(
      locateReviewParagraph(
        { paragraphIndex: null, evidence: "“船泊在港湾里。”\n第二行" },
        paragraphs,
      ),
    ).toBe(2);
    expect(locateReviewParagraph({ paragraphIndex: null, evidence: "不存在的句子" }, paragraphs)).toBe(-1);
    expect(locateReviewParagraph({ paragraphIndex: 0, evidence: "" }, [])).toBe(-1);
  });
});

describe("seen / ack 比较", () => {
  const data = parseNovelCompanionSnapshot(buildPayload())!;

  it("首次无 seen 不产生更新（由调用方静默建基线）", () => {
    expect(diffReviewSeen(data.reviewIssues, null)).toEqual({
      updates: [],
      newCount: 0,
      changedCount: 0,
    });
  });

  it("新 issue 与状态/时间变化计入更新", () => {
    const seen = buildReviewSeen(data.reviewIssues);
    expect(diffReviewSeen(data.reviewIssues, seen).updates).toHaveLength(0);

    const changed = {
      ...seen,
      i1: { ...seen.i1, status: "fixed", updatedAt: 999 },
    };
    const diff = diffReviewSeen(data.reviewIssues, changed);
    expect(diff.changedCount).toBe(1);
    expect(diff.updates.map((i) => i.id)).toEqual(["i1"]);

    const issues = [...data.reviewIssues, { ...data.reviewIssues[0], id: "i4" }];
    expect(diffReviewSeen(issues, seen).newCount).toBe(1);
  });

  it("设定 ack：generatedAt 不一致才提示，changes 条数", () => {
    expect(isSettingSnapshotUpdated(data, 0)).toBe(true);
    expect(isSettingSnapshotUpdated(data, data.generatedAt)).toBe(false);
    expect(isSettingSnapshotUpdated(null, 1)).toBe(false);
    expect(settingChangeCount(data)).toBe(1);
    expect(settingChangeCount(null)).toBe(0);
  });
});

describe("展示工具", () => {
  it("formatCompanionTime 今天显示时分，跨天带日期", () => {
    const now = new Date();
    const ts = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 14, 5).getTime();
    expect(formatCompanionTime(ts)).toBe("14:05");
    expect(formatCompanionTime(0)).toBe("");
    const old = new Date(2026, 0, 2, 9, 30).getTime();
    expect(formatCompanionTime(old)).toMatch(/01-02 09:30/);
  });

  it("章节引用优先标题", () => {
    const data = parseNovelCompanionSnapshot(buildPayload())!;
    expect(formatChapterRef("c1", data.chapters)).toBe("雾里的灯塔");
    expect(formatChapterRef("missing", data.chapters)).toBe("missing");
  });
});
