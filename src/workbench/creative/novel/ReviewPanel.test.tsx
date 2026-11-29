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
import type { NovelReviewIssue, NovelReviewRound } from "./revisionsReview";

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


function issue(overrides: Partial<NovelReviewIssue> = {}): NovelReviewIssue {
  return {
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

function snapshotOf(rounds: NovelReviewRound[], issues: NovelReviewIssue[]) {
  return {
    rounds,
    issues,
    history: [],
    summary: {
      rounds: rounds.length,
      activeRounds: rounds.filter((item) => item.status === "active").length,
      issues: issues.length,
      unresolved: issues.filter((item) => item.status !== "fixed").length,
      fixed: issues.filter((item) => item.status === "fixed").length,
      high: issues.filter((item) => item.severity === "high").length,
      stale: 0,
    },
  };
}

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

describe("ReviewPanel states and layering", () => {
  it("无轮次时给面板级空态与唯一创建入口", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([], []));
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("还没有审校轮次")).toBeTruthy();
    // 标题栏不再重复渲染同名主操作，空态是唯一创建入口。
    expect(screen.getAllByRole("button", { name: "新建轮次" })).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "新建轮次" }));
    expect(await screen.findByRole("heading", { name: "新建审校轮次" })).toBeTruthy();
  });

  it("轮次存在但无问题：本轮暂无问题 + 登记问题入口", async () => {
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("本轮暂无问题")).toBeTruthy();
    expect(screen.getByRole("button", { name: "记录问题" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "登记问题" }));
    expect(await screen.findByRole("heading", { name: "记录审校问题" })).toBeTruthy();
  });

  it("筛选无结果与「本轮无问题」分开呈现，可清除筛选", async () => {
    api.novelReviewSnapshot.mockResolvedValue(
      snapshotOf([{ ...round, issueCount: 1, fixedCount: 1 }], [
        issue({ id: "f-fixed", status: "fixed" }),
      ]),
    );
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("当前筛选没有问题")).toBeTruthy();
    expect(screen.queryByText("本轮暂无问题")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "显示全部" }));
    expect(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" })).toBeTruthy();
  });

  it("辅助卷列表失败只降级选择器，轮次与问题照常显示", async () => {
    api.novelVolumeList.mockRejectedValueOnce(new Error("卷表读取失败"));
    render(<ReviewPanel {...props()} />);

    expect(await screen.findByText("辅助选择器已降级")).toBeTruthy();
    expect(screen.getByText(/卷表读取失败/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "审校轮次 第一章连续性（验收）" })).toBeTruthy();
  });

  it("点击问题先看详情，编辑必须显式进入", async () => {
    api.novelReviewSnapshot.mockResolvedValue(snapshotOf([{ ...round, issueCount: 1 }], [issue()]));
    render(<ReviewPanel {...props()} />);

    fireEvent.click(await screen.findByRole("button", { name: "审校问题 灯的颜色不一致" }));
    expect(await screen.findByText("前文暖黄，后文冷白")).toBeTruthy();
    expect(screen.getByText("第二段")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "编辑问题" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "编辑问题" }));
    expect(await screen.findByRole("heading", { name: "编辑问题" })).toBeTruthy();
  });
});
