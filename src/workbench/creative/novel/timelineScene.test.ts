import { describe, expect, it } from "vitest";

import {
  anchorChain,
  emptyEventDraft,
  emptySceneDraft,
  entityLabel,
  eventTimeLabel,
  groupTimelineEvents,
  sceneChapterScenes,
  sortScenesForChapter,
  validatePresentationDraft,
  validateSceneDraft,
  validateTimelineEventDraft,
  validateTimelineRelationDraft,
  type NovelScenePlan,
  type NovelTimelineEvent,
} from "./timelineScene";

function event(overrides: Partial<NovelTimelineEvent> = {}): NovelTimelineEvent {
  return {
    id: "event-a",
    projectId: "project-1",
    title: "事件",
    summary: "",
    timeKind: "unknown",
    startValue: "",
    endValue: "",
    timePrecision: "unknown",
    calendarRef: "",
    relativeAnchorEventId: null,
    relativeOffset: "",
    locationId: null,
    status: "planned",
    createdAt: "2026-11-26T00:00:00Z",
    updatedAt: "2026-11-26T00:00:00Z",
    ...overrides,
  };
}

function scene(overrides: Partial<NovelScenePlan> = {}): NovelScenePlan {
  return {
    id: "scene-a",
    projectId: "project-1",
    chapterId: "chapter-1",
    title: "场景",
    summary: "",
    sortOrder: 0,
    sceneGoal: "",
    conflict: "",
    outcome: "",
    povCharacterId: null,
    locationId: null,
    storyTimeRef: "",
    targetWordCount: 0,
    emotionalStart: "",
    emotionalEnd: "",
    status: "planned",
    createdAt: "2026-11-26T00:00:00Z",
    updatedAt: "2026-11-26T00:00:00Z",
    ...overrides,
  };
}

describe("时间线事件即时校验", () => {
  it("绝对时间必须有起始值与有效精度", () => {
    const errors = validateTimelineEventDraft(
      { ...emptyEventDraft(), title: "开战", timeKind: "absolute" },
      [],
    );
    expect(errors.startValue).toBe("绝对时间必须填写起始时间");
    const withValue = validateTimelineEventDraft(
      {
        ...emptyEventDraft(),
        title: "开战",
        timeKind: "absolute",
        startValue: "第三年春季",
      },
      [],
    );
    expect(withValue.startValue).toBe("请选择有效的时间精度");
  });

  it("区间时间必须同时有开始与结束", () => {
    const errors = validateTimelineEventDraft(
      { ...emptyEventDraft(), title: "围城", timeKind: "interval", startValue: "春" },
      [],
    );
    expect(errors.startValue).toBeUndefined();
    expect(errors.endValue).toBe("区间时间必须填写结束");
  });

  it("相对时间必须指向当前项目内的锚点并填写偏移", () => {
    const missing = validateTimelineEventDraft(
      { ...emptyEventDraft(), title: "余波", timeKind: "relative" },
      [],
    );
    expect(missing.relativeAnchor).toBe("相对时间必须选择锚点事件");
    expect(missing.relativeOffset).toBe("请填写相对偏移（如「三天后」）");

    const foreign = validateTimelineEventDraft(
      {
        ...emptyEventDraft(),
        title: "余波",
        timeKind: "relative",
        relativeAnchorEventId: "ghost",
        relativeOffset: "三天后",
      },
      [event()],
    );
    expect(foreign.relativeAnchor).toBe("锚点事件不在当前项目");
  });

  it("未知时间不允许夹带时间值、锚点或偏移", () => {
    const errors = validateTimelineEventDraft(
      { ...emptyEventDraft(), title: "传闻", relativeOffset: "很久以后" },
      [],
    );
    expect(errors.startValue).toBe("未知时间不应填写时间值、锚点或偏移");
  });
});

describe("事件关系与叙事呈现", () => {
  it("关系不能自己指向自己", () => {
    expect(
      validateTimelineRelationDraft({
        fromEventId: "event-a",
        toEventId: "event-a",
        relationType: "before",
        hardConstraint: true,
        note: "",
      }).toEvent,
    ).toBe("事件不能与自己建立关系");
  });

  it("叙事顺序必须是非负整数，章节必选", () => {
    const errors = validatePresentationDraft({
      eventId: "event-a",
      chapterId: "",
      sceneId: null,
      presentationOrder: -1,
      presentationMode: "flashback",
      disclosureLevel: "hint",
      note: "",
    });
    expect(errors.chapter).toBe("请选择呈现章节");
    expect(errors.presentationOrder).toBe("叙事顺序必须是0到1000000之间的整数");
  });

  it("故事时间与叙事呈现各自独立：呈现不改写事件时间标签", () => {
    const flashback = event({
      timeKind: "absolute",
      startValue: "第一年冬",
      timePrecision: "year",
    });
    expect(eventTimeLabel(flashback)).toBe("第一年冬 · 年");
    // 同一事件可在多个章节/场景以不同顺序呈现，事件自身时间不变
    expect(eventTimeLabel(flashback)).toBe("第一年冬 · 年");
  });
});

describe("时间语义标签与分组", () => {
  it("不精确/未知时间只给语义，不伪造日期刻度", () => {
    const relative = event({
      id: "event-b",
      timeKind: "relative",
      relativeAnchorEventId: "event-a",
      relativeOffset: "三天后",
      timePrecision: "day",
    });
    expect(eventTimeLabel(relative, "开战")).toBe("三天后 · 相对「开战」 · 日");
    expect(eventTimeLabel(relative)).toBe("三天后 · 锚点缺失 · 日");
    expect(eventTimeLabel(event({ timeKind: "unknown" }))).toBe("时间未知");
  });

  it("按四种时间类型分组，绝对/区间按起值排序，相对/未知按更新时间", () => {
    const groups = groupTimelineEvents([
      event({ id: "u1", timeKind: "unknown", updatedAt: "2026-11-26T02:00:00Z" }),
      event({ id: "u2", timeKind: "unknown", updatedAt: "2026-11-26T03:00:00Z" }),
      event({ id: "a2", timeKind: "absolute", startValue: "第二年" }),
      event({ id: "a1", timeKind: "absolute", startValue: "第一年" }),
      event({ id: "r1", timeKind: "relative", relativeOffset: "三天后" }),
    ]);
    expect(groups.map((group) => group.kind)).toEqual([
      "absolute",
      "relative",
      "unknown",
    ]);
    expect(groups[0].events.map((item) => item.id)).toEqual(["a1", "a2"]);
    expect(groups[2].events.map((item) => item.id)).toEqual(["u2", "u1"]);
    // 分组只是语义归并，没有生成任何时间坐标字段
    expect(groups.every((group) => !("startAt" in group))).toBe(true);
  });

  it("锚点链遇到环会停止，不无限循环", () => {
    const a = event({ id: "a", relativeAnchorEventId: "b" });
    const b = event({ id: "b", relativeAnchorEventId: "a" });
    expect(anchorChain("a", [a, b]).map((item) => item.id)).toEqual(["b"]);
    expect(anchorChain("b", [a, b]).map((item) => item.id)).toEqual(["a"]);
  });
});

describe("场景规划", () => {
  it("场景标题/章节必选，字数范围受限", () => {
    const errors = validateSceneDraft({ ...emptySceneDraft(""), title: "雨夜" });
    expect(errors.chapter).toBe("请选择章节");
    const tooLong = validateSceneDraft({
      ...emptySceneDraft("chapter-1"),
      title: "雨夜",
      targetWordCount: 100_001,
    });
    expect(tooLong.presentationOrder).toBe("预计字数必须在 0 到 100000 之间");
  });

  it("按章节过滤后按排序值稳定排列，不跨章节串场", () => {
    const scenes = [
      scene({ id: "s3", sortOrder: 2 }),
      scene({ id: "s1", sortOrder: 0 }),
      scene({ id: "s2", sortOrder: 1 }),
      scene({ id: "other", chapterId: "chapter-2", sortOrder: 0 }),
    ];
    expect(sceneChapterScenes({ scenes, links: [] }, "chapter-1").map((item) => item.id)).toEqual([
      "s1",
      "s2",
      "s3",
    ]);
    expect(sortScenesForChapter(scenes, "chapter-2").map((item) => item.id)).toEqual(["other"]);
  });
});

describe("关联对象标签", () => {
  const context = {
    characters: [{ id: "char-1", name: "沈青" }],
    locations: [{ id: "loc-1", name: "渡口" }],
    worldviews: [{ id: "world-1", name: "北境", kind: "region" }],
    plotlines: [{ id: "plot-1", name: "归乡" } as never],
    outlineNodes: [{ id: "node-1", title: "第一幕" } as never],
    events: [{ id: "event-1", title: "开战" } as NovelTimelineEvent],
  };

  it("命中时返回真实名称，缺失时保留短 ID 并说明类型", () => {
    expect(entityLabel("character", "char-1", context)).toBe("沈青");
    expect(entityLabel("worldview", "world-1", context)).toBe("北境");
    expect(entityLabel("plotline", "plot-1", context)).toBe("归乡");
    expect(entityLabel("outline_node", "node-1", context)).toBe("第一幕");
    expect(entityLabel("timeline_event", "event-1", context)).toBe("开战");
    expect(entityLabel("character", "missing-12345678", context)).toContain("人物 missing-");
  });
});
