/**
 * @vitest-environment jsdom
 */
//! 修订总览面板冒烟回归：章节树、本章问题计数与审校栏口径只来自真实快照。

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelManuscriptRevisionCreate: vi.fn(),
  novelManuscriptRevisionDiff: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
  novelManuscriptRevisionRestore: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import { RevisionPanel } from "./RevisionPanel";
import type { NovelReviewIssue, NovelReviewRound } from "./revisionsReview";

const round: NovelReviewRound = {
  id: "round-1",
  projectId: "p1",
  roundNo: 1,
  name: "第一轮",
  goal: "检查连续性",
  scopeKind: "chapter",
  scopeVolumeId: null,
  scopeChapterId: "ch1",
  scopeSceneId: null,
  scopeVolumeTitle: "",
  scopeChapterTitle: "B 第一章",
  scopeSceneTitle: "",
  scopeValid: true,
  dimensions: ["连续性"],
  status: "active",
  startedAt: "2026-11-27T10:00:00+08:00",
  endedAt: "",
  issueCount: 1,
  unresolvedCount: 1,
  fixedCount: 0,
  highCount: 0,
  createdAt: "2026-11-27T10:00:00+08:00",
  updatedAt: "2026-11-27T10:00:00+08:00",
};

function issue(overrides: Partial<NovelReviewIssue> = {}): NovelReviewIssue {
  return {
    id: "issue-1",
    projectId: "p1",
    roundId: "round-1",
    roundName: "第一轮",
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

function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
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

beforeEach(() => {
  vi.clearAllMocks();
  api.novelChapterList.mockResolvedValue({
    chapters: [
      {
        id: "ch1",
        projectId: "p1",
        volumeId: null,
        title: "B 第一章",
        wordCount: 92,
        sortOrder: 0,
        createdAt: "2026-11-27T09:00:00+00:00",
        updatedAt: "2026-11-27T09:00:00+00:00",
      },
    ],
  });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewSnapshot.mockResolvedValue({
    rounds: [round],
    issues: [issue()],
    history: [],
    summary: {
      rounds: 1,
      activeRounds: 1,
      issues: 1,
      unresolved: 1,
      fixed: 0,
      high: 0,
      stale: 0,
    },
  });
  api.novelManuscriptRevisionList.mockResolvedValue({
    chapter: {
      id: "ch1",
      title: "B 第一章",
      wordCount: 92,
      charCount: 92,
      contentSha256: "abc",
      updatedAt: "2026-11-27T09:00:00+00:00",
      revisionCount: 0,
    },
    revisions: [],
  });
  api.novelManuscriptRevisionDiff.mockResolvedValue({
    from: { revisionId: null, revisionNo: null, label: "当前正文", wordCount: 92, charCount: 92, contentSha256: "abc" },
    to: { revisionId: null, revisionNo: null, label: "当前正文", wordCount: 92, charCount: 92, contentSha256: "abc" },
    stats: { equal: 0, added: 0, removed: 0, changed: 0 },
    lines: [],
  });
});

afterEach(cleanup);

describe("RevisionPanel 修订总览", () => {
  it("渲染章节树、本章问题计数与审校栏", async () => {
    render(<RevisionPanel {...props()} />);

    const chapterButton = await screen.findByRole("button", { name: "B 第一章" });
    expect(chapterButton).toBeTruthy();
    expect(within(chapterButton).getByText("1 个问题")).toBeTruthy();

    expect(await screen.findByText("审校问题（1）")).toBeTruthy();
    expect(screen.getByText("灯的颜色不一致")).toBeTruthy();
    expect(screen.getByText("1 轮审校")).toBeTruthy();
    expect(screen.getByText("1 未关闭")).toBeTruthy();
  });

  it("未绑定本章的问题不计入本章问题栏", async () => {
    api.novelReviewSnapshot.mockResolvedValue({
      rounds: [round],
      issues: [issue({ id: "issue-2", chapterId: "ch-other", chapterTitle: "其他章" })],
      history: [],
      summary: { rounds: 1, activeRounds: 1, issues: 1, unresolved: 1, fixed: 0, high: 0, stale: 0 },
    });
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByText("审校问题（0）")).toBeTruthy();
    expect(screen.queryByText("灯的颜色不一致")).toBeNull();
  });
});
