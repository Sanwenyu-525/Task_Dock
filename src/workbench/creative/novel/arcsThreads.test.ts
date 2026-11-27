import { describe, expect, it } from "vitest";
import type {
  NovelStoryThread,
  NovelStoryThreadStatusEntry,
  NovelStoryThreadWarning,
} from "./arcsThreads";
import {
  emptyArcDraft,
  emptyArcNodeDraft,
  emptyStageDraft,
  emptyThreadDraft,
  filterStoryThreads,
  resolveThreadTargetLabel,
  statusHistoryForThread,
  threadDraftFrom,
  threadTargetTypesForRole,
  validateArcDraft,
  validateArcNodeDraft,
  validateStageDraft,
  validateThreadDraft,
  warningsForThread,
} from "./arcsThreads";

function thread(overrides: Partial<NovelStoryThread>): NovelStoryThread {
  return {
    id: "t1",
    projectId: "p1",
    threadKind: "foreshadow",
    title: "铜钥匙",
    description: "第一章埋下的铜钥匙",
    status: "planted",
    importance: 3,
    expectedPayoff: "第三章开锁",
    actualPayoff: "",
    createdAt: "2026-11-27T01:00:00Z",
    updatedAt: "2026-11-27T01:00:00Z",
    ...overrides,
  };
}

describe("arcsThreads 角色目标组合", () => {
  it("设置位置 / 预期回收 / 实际回收只指向章节或场景", () => {
    expect(threadTargetTypesForRole("setup")).toEqual(["chapter", "scene"]);
    expect(threadTargetTypesForRole("expected_payoff")).toEqual(["chapter", "scene"]);
    expect(threadTargetTypesForRole("actual_payoff")).toEqual(["chapter", "scene"]);
  });

  it("相关对象与证据不允许冒充回收位置", () => {
    expect(threadTargetTypesForRole("related")).toEqual([
      "character",
      "plotline",
      "timeline_event",
    ]);
    expect(threadTargetTypesForRole("related")).not.toContain("chapter");
    expect(threadTargetTypesForRole("evidence")).toEqual([
      "chapter",
      "scene",
      "timeline_event",
    ]);
    expect(threadTargetTypesForRole("evidence")).not.toContain("character");
  });
});

describe("arcsThreads 筛选与归组", () => {
  const rows = [
    thread({ id: "a", threadKind: "foreshadow", status: "planted", title: "铜钥匙" }),
    thread({
      id: "b",
      threadKind: "mystery",
      status: "active",
      title: "谁在敲墙",
      description: "夜里的敲击声",
    }),
    thread({
      id: "c",
      threadKind: "clue",
      status: "resolved",
      title: "药瓶标签",
      expectedPayoff: "指向药铺",
    }),
  ];

  it("类型 / 状态 / 关键词可以组合筛选，关键词覆盖标题、说明与预期回收", () => {
    expect(filterStoryThreads(rows, "mystery", "all", "")).toHaveLength(1);
    expect(filterStoryThreads(rows, "all", "resolved", "")).toHaveLength(1);
    expect(filterStoryThreads(rows, "all", "all", "药铺")).toEqual([rows[2]]);
    expect(filterStoryThreads(rows, "foreshadow", "resolved", "")).toEqual([]);
    expect(filterStoryThreads(rows, "all", "all", "  ")).toHaveLength(3);
  });

  it("状态历史按时间倒序，提醒按 threadId 归组", () => {
    const history: NovelStoryThreadStatusEntry[] = [
      {
        id: "h1",
        projectId: "p1",
        threadId: "a",
        fromStatus: "planned",
        toStatus: "planted",
        reason: "正文已埋设",
        chapterId: "c1",
        sceneId: null,
        timelineEventId: null,
        chapterTitle: "第一章",
        sceneTitle: "",
        timelineEventTitle: "",
        changedAt: "2026-11-27T02:00:00Z",
      },
      {
        id: "h2",
        projectId: "p1",
        threadId: "a",
        fromStatus: "planted",
        toStatus: "active",
        reason: "主角开始追查",
        chapterId: null,
        sceneId: null,
        timelineEventId: null,
        chapterTitle: "",
        sceneTitle: "",
        timelineEventTitle: "",
        changedAt: "2026-11-27T03:00:00Z",
      },
      {
        id: "h3",
        projectId: "p1",
        threadId: "b",
        fromStatus: "",
        toStatus: "planned",
        reason: "新建",
        chapterId: null,
        sceneId: null,
        timelineEventId: null,
        chapterTitle: "",
        sceneTitle: "",
        timelineEventTitle: "",
        changedAt: "2026-11-27T01:00:00Z",
      },
    ];
    const warnings: NovelStoryThreadWarning[] = [
      { threadId: "a", kind: "resolved_without_actual", message: "缺实际回收", linkId: null },
      { threadId: "b", kind: "invalid_link", message: "目标缺失", linkId: "l1" },
      { threadId: "a", kind: "invalid_link", message: "章节缺失", linkId: "l2" },
    ];

    expect(statusHistoryForThread(history, "a").map((entry) => entry.id)).toEqual(["h2", "h1"]);
    expect(statusHistoryForThread(history, "b")).toHaveLength(1);
    expect(warningsForThread(warnings, "a")).toHaveLength(2);
    expect(warningsForThread(warnings, "missing")).toEqual([]);
  });
});

describe("arcsThreads 前端即时校验", () => {
  it("Thread 标题与重要度必填，状态说明限 500 字", () => {
    expect(validateThreadDraft(emptyThreadDraft()).threadTitle).toBe("条目标题不能为空");
    expect(validateThreadDraft({ ...emptyThreadDraft(), title: "线索" }).threadTitle).toBeUndefined();
    expect(
      validateThreadDraft({ ...emptyThreadDraft(), title: "线索", importance: 6 }).threadTitle,
    ).toBe("重要度必须是 1 到 5");
    expect(
      validateThreadDraft({
        ...emptyThreadDraft(),
        title: "线索",
        statusReason: "长".repeat(501),
      }).statusReason,
    ).toBe("状态说明不能超过 500 个字符");
  });

  it("弧光、节点与关系阶段都要求名称且顺序非负", () => {
    expect(validateArcDraft(emptyArcDraft("")).characterId).toBe("请选择弧光所属人物");
    expect(validateArcDraft(emptyArcDraft("char-1")).title).toBe("弧光名称不能为空");
    expect(validateArcDraft(emptyArcDraft("char-1", -1)).title).toBe("弧光顺序必须是非负整数");
    expect(validateArcNodeDraft(emptyArcNodeDraft()).nodeTitle).toBe("节点标题不能为空");
    expect(validateStageDraft(emptyStageDraft()).label).toBe("阶段名称不能为空");
    expect(
      validateStageDraft({ ...emptyStageDraft(), label: "疏远", effectiveFrom: "第一章", effectiveTo: "第一章" })
        .effectiveRange,
    ).toBe("有效起点与终点不能完全相同");
  });

  it("回填草稿保留状态，但清空上次的状态说明", () => {
    const draft = threadDraftFrom(thread({ status: "partially_resolved" }));
    expect(draft.status).toBe("partially_resolved");
    expect(draft.statusReason).toBe("");
    expect(draft.title).toBe("铜钥匙");
  });
});

describe("arcsThreads 目标标签解析", () => {
  const context = {
    chapters: [{ id: "c1", title: "第一章" }],
    scenes: [{ id: "s1", title: "北门夜战" }],
    characters: [{ id: "ch1", name: "沈砚" }],
    plotlines: [{ id: "pl1", name: "寻名主线" }],
    events: [{ id: "e1", title: "城门开战" }],
  } as unknown as Parameters<typeof resolveThreadTargetLabel>[1];

  it("优先使用后端 targetName，其次回落到本地已加载对象", () => {
    expect(
      resolveThreadTargetLabel(
        { role: "setup", targetType: "chapter", targetId: "c1", note: "", targetName: "后端章节名" },
        context,
      ),
    ).toBe("后端章节名");
    expect(
      resolveThreadTargetLabel(
        { role: "setup", targetType: "chapter", targetId: "c1", note: "" },
        context,
      ),
    ).toBe("第一章");
    expect(
      resolveThreadTargetLabel(
        { role: "related", targetType: "plotline", targetId: "pl1", note: "" },
        context,
      ),
    ).toBe("寻名主线");
  });

  it("目标已被删除时给短 ID 兜底，不伪造名称", () => {
    expect(
      resolveThreadTargetLabel(
        { role: "actual_payoff", targetType: "scene", targetId: "missing-scene", note: "" },
        context,
      ),
    ).toBe("场景 missing-");
  });
});
