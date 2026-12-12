import { vi } from "vitest";
import type { CreativeModuleProps } from "../types";
import { issueIsOpen, type NovelReviewIssue, type NovelReviewRound } from "./revisionsReview";

export const round: NovelReviewRound = {
  revision: 1,
  id: "round-1",
  projectId: "p1",
  roundNo: 1,
  name: "第一章连续性（验收）",
  goal: "检查灯光与时间推进",
  scopeKind: "chapter",
  scopeVolumeId: null,
  scopeChapterId: "ch1",
  scopeSceneId: null,
  scopeVolumeTitle: "",
  scopeChapterTitle: "B 第一章",
  scopeSceneTitle: "",
  scopeValid: true,
  dimensions: ["结构", "连续性"],
  status: "active",
  startedAt: "2026-11-27T12:11:24+00:00",
  endedAt: "",
  issueCount: 0,
  unresolvedCount: 0,
  fixedCount: 0,
  highCount: 0,
  createdAt: "2026-11-27T12:11:24+00:00",
  updatedAt: "2026-11-27T12:11:24+00:00",
};

export function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel" as const,
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
    ...overrides,
  };
}

export function issue(overrides: Partial<NovelReviewIssue> = {}): NovelReviewIssue {
  return {
    revision: 1,
    id: "issue-1",
    projectId: "p1",
    roundId: "round-1",
    roundName: "第一章连续性（验收）",
    issueType: "continuity",
    severity: "high",
    title: "灯的颜色不一致",
    description: "前文暖黄，后文冷白",
    status: "open",
    chapterId: "ch1",
    chapterTitle: "B 第一章",
    sceneId: null,
    sceneTitle: "",
    revisionId: null,
    revisionNo: null,
    locationState: "chapter",
    evidence: "第二段",
    suggestedAction: "统一为暖黄",
    source: "human",
    sourceDetail: "",
    createdAt: "2026-11-27T10:00:00+08:00",
    updatedAt: "2026-11-27T10:00:00+08:00",
    ...overrides,
  };
}

export function snapshotOf(rounds: NovelReviewRound[], issues: NovelReviewIssue[]) {
  return {
    rounds,
    issues,
    history: [],
    summary: {
      rounds: rounds.length,
      activeRounds: rounds.filter((item) => item.status === "active").length,
      issues: issues.length,
      unresolved: issues.filter(issueIsOpen).length,
      fixed: issues.filter((item) => item.status === "fixed").length,
      high: issues.filter(item => item.severity === "high" || item.severity === "critical").length,
      stale: issues.filter(item => item.locationState === "stale").length,
    },
  };
}
