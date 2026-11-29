/**
 * @vitest-environment jsdom
 */
//! 修订总览面板冒烟回归：章节树、本章问题计数与审校栏口径只来自真实快照。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

  it("首屏并行加载失败后，错误页重试重新执行完整首屏加载", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    render(<RevisionPanel {...props()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/章节表读取失败/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));

    // 重试必须重新拉取 chapters / volumes / review；旧实现只调 loadVersions("") 直接返回。
    expect(await screen.findByRole("button", { name: "B 第一章" })).toBeTruthy();
    expect(api.novelChapterList).toHaveBeenCalledTimes(2);
    expect(api.novelVolumeList).toHaveBeenCalledTimes(2);
    expect(api.novelReviewSnapshot).toHaveBeenCalledTimes(2);
    expect(api.novelManuscriptRevisionList).toHaveBeenCalledWith("p1", "ch1");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("章节已加载但版本列表失败时显示错误与重试，不伪装成没有快照", async () => {
    api.novelManuscriptRevisionList.mockRejectedValueOnce(new Error("版本表读取失败"));
    render(<RevisionPanel {...props()} />);

    await screen.findByRole("button", { name: "B 第一章" });
    expect(await screen.findByText(/版本表读取失败/)).toBeTruthy();
    expect(screen.queryByText("还没有历史快照")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(screen.getByText("还没有历史快照")).toBeTruthy());
    expect(screen.queryByText(/版本表读取失败/)).toBeNull();
  });
});
