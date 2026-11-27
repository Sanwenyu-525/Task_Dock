/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 4「修订与审校」轮次编辑入口回归：
//! 1) 选中已有轮次后必须能进入编辑，并携带原轮次 ID 保存；
//! 2) 「新建轮次」必须清空选中项，保存时不能覆盖旧轮次。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
  novelReviewIssueDelete: vi.fn(),
  novelReviewIssueSave: vi.fn(),
  novelReviewRoundDelete: vi.fn(),
  novelReviewRoundSave: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import { ReviewPanel } from "./ReviewPanel";
import type { NovelReviewRound } from "./revisionsReview";

const round: NovelReviewRound = {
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
  api.novelReviewSnapshot.mockResolvedValue({
    rounds: [round],
    issues: [],
    history: [],
    summary: {
      rounds: 1,
      activeRounds: 1,
      issues: 0,
      unresolved: 0,
      fixed: 0,
      high: 0,
      stale: 0,
    },
  });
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
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelReviewRoundSave.mockImplementation(async (_projectId, draft, id) => ({
    ...round,
    ...draft,
    id: id ?? "round-new",
    roundNo: id ? round.roundNo : 2,
  }));
  api.novelManuscriptRevisionList.mockResolvedValue({ revisions: [] });
});

afterEach(cleanup);

describe("ReviewPanel round editing", () => {
  it("从编辑入口进入并携带原轮次 ID 保存", async () => {
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
    fireEvent.click(await screen.findByRole("button", { name: "编辑轮次" }));
    expect(await screen.findByRole("heading", { name: "编辑轮次" })).toBeTruthy();

    fireEvent.change(document.querySelector("#review-round-name")!, {
      target: { value: "第一章连续性（修订）" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存轮次" }));

    await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledTimes(1));
    const [, draft, id] = api.novelReviewRoundSave.mock.calls[0];
    expect(id).toBe("round-1");
    expect(draft.name).toBe("第一章连续性（修订）");
  });

  it("新建轮次不携带选中轮次 ID，避免覆盖旧轮次", async () => {
    render(<ReviewPanel {...props()} />);
    await screen.findByRole("button", { name: "审校轮次 第一章连续性（验收）" });
    fireEvent.click(screen.getByRole("button", { name: "新建轮次" }));
    expect(await screen.findByRole("heading", { name: "新建审校轮次" })).toBeTruthy();

    fireEvent.change(document.querySelector("#review-round-name")!, {
      target: { value: "第二章语言" },
    });
    fireEvent.click(screen.getByRole("button", { name: "创建轮次" }));

    await waitFor(() => expect(api.novelReviewRoundSave).toHaveBeenCalledTimes(1));
    const [, draft, id] = api.novelReviewRoundSave.mock.calls[0];
    expect(id).toBeNull();
    expect(draft.name).toBe("第二章语言");
  });
});
