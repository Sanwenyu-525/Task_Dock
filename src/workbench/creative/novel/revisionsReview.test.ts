//! Phase 4 前端领域纯函数测试：标签、草稿、范围校验与状态流转。
//!
//! 这里不 mock IPC；真实 SQLite/命令行为由 Rust 定向测试与真机验收覆盖。

import { describe, expect, it } from "vitest";
import type {
  NovelManuscriptRevision,
  NovelReviewIssue,
  NovelReviewRound,
  NovelRevisionDiffStats,
} from "./revisionsReview";
import {
  canCreateIssue,
  diffStatsText,
  emptyIssueDraft,
  emptyRoundDraft,
  hasErrors,
  issueDraftFrom,
  issueIsOpen,
  issueLocationLabel,
  issueStatusTransitions,
  parseDimensions,
  reviewRiskNotes,
  revisionLabel,
  revisionSourceLabel,
  roundDraftFrom,
  roundScopeText,
  roundStatusTransitions,
  validateIssueDraft,
  validateRoundDraft,
} from "./revisionsReview";

function revision(overrides: Partial<NovelManuscriptRevision> = {}): NovelManuscriptRevision {
  return {
    id: "rev-1",
    projectId: "p-1",
    chapterId: "ch-1",
    revisionNo: 1,
    wordCount: 10,
    charCount: 12,
    contentSha256: "abc",
    source: "manual",
    note: "初稿",
    createdBy: "author",
    createdAt: "2026-11-27T10:00:00+08:00",
    matchesCurrent: false,
    ...overrides,
  };
}

function round(overrides: Partial<NovelReviewRound> = {}): NovelReviewRound {
  return {
    id: "round-1",
    projectId: "p-1",
    roundNo: 1,
    name: "第一轮",
    goal: "找连续性问题",
    scopeKind: "book",
    scopeVolumeId: null,
    scopeChapterId: null,
    scopeSceneId: null,
    scopeVolumeTitle: "",
    scopeChapterTitle: "",
    scopeSceneTitle: "",
    scopeValid: true,
    dimensions: ["结构", "连续性"],
    status: "active",
    startedAt: "2026-11-27T10:00:00+08:00",
    endedAt: "",
    issueCount: 0,
    unresolvedCount: 0,
    fixedCount: 0,
    highCount: 0,
    createdAt: "2026-11-27T09:00:00+08:00",
    updatedAt: "2026-11-27T10:00:00+08:00",
    ...overrides,
  };
}

function issue(overrides: Partial<NovelReviewIssue> = {}): NovelReviewIssue {
  return {
    id: "issue-1",
    projectId: "p-1",
    roundId: "round-1",
    roundName: "第一轮",
    issueType: "continuity",
    severity: "high",
    title: "灯的颜色不一致",
    description: "前文暖黄，后文冷白",
    status: "open",
    chapterId: "ch-1",
    chapterTitle: "第一章",
    sceneId: null,
    sceneTitle: "",
    revisionId: "rev-1",
    revisionNo: 1,
    locationState: "current",
    evidence: "第二段",
    suggestedAction: "统一为暖黄",
    source: "human",
    sourceDetail: "",
    createdAt: "2026-11-27T10:00:00+08:00",
    updatedAt: "2026-11-27T10:00:00+08:00",
    ...overrides,
  };
}

describe("版本标签与 diff 摘要", () => {
  it("来源标签覆盖自动快照，未知来源不伪造翻译", () => {
    expect(revisionSourceLabel("manual")).toBe("手动快照");
    expect(revisionSourceLabel("milestone")).toBe("里程碑快照");
    expect(revisionSourceLabel("pre_restore")).toBe("恢复前自动快照");
    expect(revisionSourceLabel("custom")).toBe("custom");
    expect(revisionLabel(revision({ revisionNo: 3, source: "milestone" }))).toBe(
      "第 3 版 · 里程碑快照",
    );
  });

  it("diff 统计：零变化明确写内容一致", () => {
    const same: NovelRevisionDiffStats = { equal: 3, added: 0, removed: 0, changed: 0 };
    expect(diffStatsText(same)).toBe("内容一致");
    expect(
      diffStatsText({ equal: 1, added: 2, removed: 0, changed: 1 }),
    ).toBe("新增 2 · 删除 0 · 修改 1");
  });
});

describe("轮次草稿与范围校验", () => {
  it("空草稿默认全书与两个维度，roundDraftFrom 完整还原", () => {
    expect(emptyRoundDraft()).toMatchObject({
      scopeKind: "book",
      status: "planned",
      dimensions: ["结构", "语言"],
      scopeVolumeId: null,
    });
    const source = round({
      scopeKind: "scene",
      scopeVolumeId: null,
      scopeChapterId: "ch-1",
      scopeSceneId: "scene-1",
      dimensions: ["语言"],
      status: "completed",
      endedAt: "2026-11-27T12:00:00+08:00",
    });
    const draft = roundDraftFrom(source);
    expect(draft.scopeSceneId).toBe("scene-1");
    expect(draft.dimensions).toEqual(["语言"]);
    expect(draft.status).toBe("completed");
    // 草稿是副本，修改维度不会回写 DTO。
    draft.dimensions.push("结构");
    expect(source.dimensions).toEqual(["语言"]);
  });

  it("名称必填、维度非空且最多 8 个、范围对象必选", () => {
    expect(validateRoundDraft(emptyRoundDraft()).name).toBe("轮次名称不能为空");
    expect(
      validateRoundDraft({
        ...emptyRoundDraft(),
        name: "  ",
        dimensions: [],
      }),
    ).toMatchObject({ name: "轮次名称不能为空", dimensions: "至少保留一个检查维度" });
    expect(
      validateRoundDraft({
        ...emptyRoundDraft(),
        name: "轮次",
        dimensions: Array.from({ length: 9 }, (_, index) => `维度${index}`),
      }).dimensions,
    ).toBe("检查维度最多 8 个");
    expect(
      validateRoundDraft({ ...emptyRoundDraft(), name: "按章", scopeKind: "chapter" }).scope,
    ).toBe("请选择审校章节");
    expect(
      validateRoundDraft({ ...emptyRoundDraft(), name: "按场景", scopeKind: "scene" }).scope,
    ).toBe("场景范围必须选择章节和场景");
    expect(validateRoundDraft({ ...emptyRoundDraft(), name: "全书", scopeKind: "book" })).toEqual({});
  });

  it("范围文案在对象删除后明确失效", () => {
    expect(roundScopeText(round({ scopeKind: "book" }))).toBe("全书");
    expect(
      roundScopeText(round({ scopeKind: "chapter", scopeChapterTitle: "第一章" })),
    ).toBe("章：第一章");
    expect(
      roundScopeText(
        round({
          scopeKind: "scene",
          scopeChapterTitle: "第一章",
          scopeSceneTitle: "北门夜战",
        }),
      ),
    ).toBe("第一章 / 北门夜战");
    expect(roundScopeText(round({ scopeKind: "volume", scopeValid: false }))).toBe(
      "历史范围已失效，请重新绑定",
    );
  });

  it("维度输入支持中英文分隔、去重并截断 8 个", () => {
    expect(parseDimensions("结构，语言; 连续性\n结构, 校对")).toEqual([
      "结构",
      "语言",
      "连续性",
      "校对",
    ]);
    expect(parseDimensions(Array.from({ length: 10 }, (_, i) => `d${i}`).join(","))).toHaveLength(8);
  });
});

describe("问题草稿、状态流转与定位文案", () => {
  it("新问题默认 open，issueDraftFrom 不携带旧的状态原因", () => {
    expect(emptyIssueDraft("round-1")).toMatchObject({
      roundId: "round-1",
      status: "open",
      issueType: "continuity",
      severity: "medium",
      source: "human",
      statusReason: "",
    });
    const source = issue({ status: "fixed" });
    const draft = issueDraftFrom(source);
    expect(draft.status).toBe("fixed");
    expect(draft.statusReason).toBe("");
    expect(draft.evidence).toBe("第二段");
  });

  it("问题校验：标题、场景/版本必须先有章节、状态原因与来源说明", () => {
    expect(validateIssueDraft(emptyIssueDraft(""), { statusChanged: false }).title).toBe(
      "问题标题不能为空",
    );
    expect(validateIssueDraft(emptyIssueDraft(""), { statusChanged: false }).round).toBe(
      "必须先选择审校轮次",
    );
    expect(
      validateIssueDraft(
        { ...emptyIssueDraft("round-1"), title: "问题", sceneId: "scene-1" },
        { statusChanged: false },
      ).location,
    ).toBe("选择场景前必须先选择章节");
    expect(
      validateIssueDraft(
        {
          ...emptyIssueDraft("round-1"),
          title: "问题",
          chapterId: "ch-1",
          revisionId: "rev-1",
          status: "fixed",
        },
        { statusChanged: true },
      ).statusReason,
    ).toBe("状态变化必须填写原因");
    expect(
      validateIssueDraft(
        { ...emptyIssueDraft("round-1"), title: "问题", source: "ai_suggestion" },
        { statusChanged: false },
      ).sourceDetail,
    ).toBe("非人工问题必须填写来源说明");
    expect(hasErrors(validateIssueDraft(emptyIssueDraft(""), { statusChanged: false }))).toBe(
      true,
    );
    expect(
      hasErrors(validateIssueDraft({ ...emptyIssueDraft("round-1"), title: "问题" }, { statusChanged: false })),
    ).toBe(false);
  });

  it("状态流转只允许相邻路径，终态可重开", () => {
    expect(issueStatusTransitions("open")).toEqual(["accepted", "wont_fix", "false_positive"]);
    expect(issueStatusTransitions("accepted")).toEqual([
      "in_progress",
      "fixed",
      "wont_fix",
      "false_positive",
    ]);
    expect(issueStatusTransitions("in_progress")).toEqual([
      "fixed",
      "open",
      "wont_fix",
      "false_positive",
    ]);
    expect(issueStatusTransitions("fixed")).toEqual(["open"]);
    expect(issueStatusTransitions("wont_fix")).toEqual(["open"]);
    expect(issueStatusTransitions("false_positive")).toEqual(["open"]);
  });

  it("轮次流转：待开始可开始或取消，进行中可完成或取消，终态不再流转", () => {
    expect(roundStatusTransitions("planned")).toEqual(["active", "cancelled"]);
    expect(roundStatusTransitions("active")).toEqual(["completed", "cancelled"]);
    expect(roundStatusTransitions("completed")).toEqual([]);
    expect(roundStatusTransitions("cancelled")).toEqual([]);
  });

  it("问题是否未关闭与定位文案", () => {
    expect(issueIsOpen(issue({ status: "open" }))).toBe(true);
    expect(issueIsOpen(issue({ status: "in_progress" }))).toBe(true);
    expect(issueIsOpen(issue({ status: "fixed" }))).toBe(false);
    expect(issueIsOpen(issue({ status: "wont_fix" }))).toBe(false);
    expect(issueLocationLabel(issue({ locationState: "stale" }))).toBe(
      "正文已变化，定位失效",
    );
    expect(issueLocationLabel(issue({ locationState: "current" }))).toBe("与绑定快照一致");
    expect(issueLocationLabel(issue({ locationState: "none" }))).toBe("未绑定章节");
  });

  it("完成的轮次不能新建问题", () => {
    expect(canCreateIssue(round({ status: "active" }))).toBe(true);
    expect(canCreateIssue(round({ status: "active", scopeValid: false }))).toBe(false);
    expect(canCreateIssue(round({ status: "planned" }))).toBe(true);
    expect(canCreateIssue(round({ status: "completed" }))).toBe(false);
    expect(canCreateIssue(round({ status: "cancelled" }))).toBe(false);
    expect(canCreateIssue(null)).toBe(false);
  });
});

describe("审校风险摘要", () => {
  it("只生成非零风险，不补占位文案", () => {
    expect(
      reviewRiskNotes({
        rounds: 1,
        activeRounds: 1,
        issues: 2,
        unresolved: 1,
        fixed: 1,
        high: 0,
        stale: 0,
      }),
    ).toEqual(["未关闭 1 条"]);
    expect(
      reviewRiskNotes({
        rounds: 1,
        activeRounds: 1,
        issues: 3,
        unresolved: 2,
        fixed: 1,
        high: 1,
        stale: 1,
      }),
    ).toEqual(["高/严重问题 1 条", "定位失效 1 条", "未关闭 2 条"]);
    expect(
      reviewRiskNotes({
        rounds: 0,
        activeRounds: 0,
        issues: 0,
        unresolved: 0,
        fixed: 0,
        high: 0,
        stale: 0,
      }),
    ).toEqual([]);
  });
});
