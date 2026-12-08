import { describe, expect, it } from "vitest";
import {
  CONTINUITY_FILTERS,
  canTransition,
  continuityActions,
  continuitySeverityLabel,
  continuitySourceLabel,
  continuityStatusLabel,
  evidenceTypeLabel,
  filterFindings,
  visibleContinuityFilters,
  locationLabel,
  stampText,
  type NovelContinuityFinding,
} from "./continuity";

it("规则检查和人工复核按本地日期时间展示同一时刻", () => {
  const local = new Date(2026, 11, 9, 3, 12);
  expect(stampText(local.toISOString())).toBe("2026-12-09 03:12");
  expect(stampText("2026-12-08T19:12:00Z")).toBe(stampText("2026-12-09T03:12:00+08:00"));
  expect(stampText("")).toBe("—");
});

function finding(overrides: Partial<NovelContinuityFinding> = {}): NovelContinuityFinding {
  return {
    id: "f1",
    projectId: "p1",
    ruleId: "thread.resolved_without_actual",
    ruleVersion: 1,
    ruleTitle: "已回收线索缺少实际位置",
    source: "deterministic",
    severity: "high",
    confidence: 0.95,
    title: "线索「铜钥匙」已标记回收但没有实际位置",
    explanation: "状态为 resolved，但没有实际回收位置。",
    targetType: "thread",
    targetId: "t1",
    targetLabel: "铜钥匙",
    scopeChapterId: null,
    scopeSceneId: null,
    scopeChapterTitle: "",
    scopeSceneTitle: "",
    status: "new",
    fingerprint: "fp",
    firstSeenAt: "2026-11-27T12:00:00+08:00",
    lastSeenAt: "2026-11-27T12:00:00+08:00",
    statusReason: "规则检出",
    createdAt: "2026-11-27T12:00:00+08:00",
    updatedAt: "2026-11-27T12:00:00+08:00",
    evidence: [],
    history: [],
    ...overrides,
  };
}

describe("continuity model", () => {
  it("状态入口与后端流转一致，已修复只允许显式重开", () => {
    expect(continuityActions("new").map((action) => action.to)).toEqual([
      "accepted",
      "dismissed",
    ]);
    expect(continuityActions("accepted").map((action) => action.to)).toEqual([
      "fixed",
      "dismissed",
    ]);
    expect(continuityActions("stale").map((action) => action.to)).toEqual([
      "new",
      "accepted",
      "dismissed",
    ]);
    expect(continuityActions("dismissed").map((action) => action.to)).toEqual(["new"]);
    expect(continuityActions("fixed").map(action => action.to)).toEqual(["new"]);
    expect(canTransition("fixed", "new")).toBe(true);
    expect(canTransition("fixed", "accepted")).toBe(false);
    expect(canTransition("new", "fixed")).toBe(false);
    expect(canTransition("accepted", "fixed")).toBe(true);
    expect(canTransition("dismissed", "accepted")).toBe(false);
  });

  it("筛选不把已修复混入待处理，并保留全部入口", () => {
    const findings = [
      finding({ id: "f-new", status: "new" }),
      finding({ id: "f-accepted", status: "accepted" }),
      finding({ id: "f-stale", status: "stale" }),
      finding({ id: "f-fixed", status: "fixed" }),
      finding({ id: "f-dismissed", status: "dismissed" }),
    ];
    expect(filterFindings(findings, "open").map((item) => item.id)).toEqual([
      "f-new",
      "f-accepted",
      "f-stale",
    ]);
    expect(filterFindings(findings, "fixed").map((item) => item.id)).toEqual(["f-fixed"]);
    expect(filterFindings(findings, "all")).toHaveLength(5);
    expect(CONTINUITY_FILTERS.map((item) => item.id)).toEqual([
      "open",
      "accepted",
      "stale",
      "dismissed",
      "fixed",
      "repeated",
      "all",
    ]);
  });

  it("再次检出独立于人工状态，仅有重复记录或选中该筛选时提供入口", () => {
    const repeated = finding({ status: "fixed", latestObservation: { id: "o1", runId: "r1", sequence: 1,
      outcome: "matched", coverage: "structured_rules", repeatedAfterResolution: true, createdAt: "2026-12-08" } });
    const rows = [finding(), repeated];
    expect(filterFindings(rows, "repeated")).toEqual([repeated]);
    expect(filterFindings(rows, "fixed")).toEqual([repeated]);
    expect(visibleContinuityFilters(rows, "open").some(item => item.id === "repeated")).toBe(true);
    expect(visibleContinuityFilters([], "open").some(item => item.id === "repeated")).toBe(false);
    expect(visibleContinuityFilters([], "repeated").some(item => item.id === "repeated")).toBe(true);
  });

  it("来源、严重度、状态与证据类型都有中文标签", () => {
    expect(continuitySourceLabel("deterministic")).toBe("确定性");
    expect(continuitySourceLabel("heuristic")).toBe("启发式");
    expect(continuitySourceLabel("ai_suggestion")).toBe("AI 建议");
    expect(continuitySeverityLabel("medium")).toBe("中");
    expect(continuityStatusLabel("stale")).toBe("需复核");
    expect(evidenceTypeLabel("timeline_relation")).toBe("时间关系");
    expect(continuityStatusLabel("unknown")).toBe("unknown");
  });

  it("定位文案优先场景，其次章节，否则全书", () => {
    expect(locationLabel(finding({ scopeSceneTitle: "北门夜战", scopeChapterTitle: "第一章" }))).toBe(
      "场景 · 北门夜战",
    );
    expect(locationLabel(finding({ scopeChapterTitle: "第一章" }))).toBe("章节 · 第一章");
    expect(locationLabel(finding())).toBe("全书");
    expect(locationLabel(finding({ scopeSceneTitle: "北门夜战", scopeValid: false }))).toBe("历史范围已失效，请重新检查");
  });
});
