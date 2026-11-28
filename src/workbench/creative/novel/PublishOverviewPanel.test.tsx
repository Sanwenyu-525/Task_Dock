/**
 * @vitest-environment jsdom
 */
//! 小说「出版总览」面板测试：真实目录/字数、完成率仅在有目标时计算、
//! 未接入入口全部禁用、空态/失败重试/归档只读。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelVolumeList: vi.fn(),
  novelChapterList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelReviewSnapshot: vi.fn(),
  novelManuscriptRevisionList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { PublishOverviewPanel } from "./PublishOverviewPanel";

const base = {
  projectId: "p1",
  projectName: "最后一种打法",
  kind: "novel" as const,
  rootPath: null,
  rootExists: false,
  devProjectId: null,
  switchModule: vi.fn(),
};

const chapterA = {
  id: "ch-a",
  projectId: "p1",
  volumeId: "vol-1",
  title: "开学的风",
  wordCount: 12486,
  sortOrder: 0,
  createdAt: "2026-01-12T18:03:00+00:00",
  updatedAt: "2026-01-12T18:03:00+00:00",
};
const chapterB = {
  ...chapterA,
  id: "ch-b",
  title: "失利的代价",
  wordCount: 12301,
  sortOrder: 1,
};

const statsWithGoal = {
  volumes: 1,
  chapters: 2,
  words: 24787,
  characters: 0,
  locations: 0,
  worldviews: 0,
  recentChapters: 0,
  recentWords: 0,
  lastChapter: {
    chapterId: "ch-b",
    title: "失利的代价",
    volumeTitle: "重新集结",
    wordCount: 12301,
    updatedAt: "2026-01-26T19:20:00+00:00",
  },
  targetWords: 300000,
  targetUpdatedAt: "2026-01-01T00:00:00+00:00",
};

const revisions = [
  {
    id: "rev-2",
    projectId: "p1",
    chapterId: "ch-b",
    revisionNo: 2,
    wordCount: 12301,
    charCount: 12301,
    contentSha256: "b",
    source: "manual",
    note: "修订完整版",
    createdBy: "author",
    createdAt: "2026-01-26T19:20:00+00:00",
    matchesCurrent: true,
  },
  {
    id: "rev-1",
    projectId: "p1",
    chapterId: "ch-b",
    revisionNo: 1,
    wordCount: 12430,
    charCount: 12430,
    contentSha256: "a",
    source: "milestone",
    note: "首次完整稿",
    createdBy: "author",
    createdAt: "2026-01-12T18:03:00+00:00",
    matchesCurrent: false,
  },
];

function buttonByName(name: RegExp | string): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(statsWithGoal);
  api.novelVolumeList.mockResolvedValue({
    volumes: [{ id: "vol-1", projectId: "p1", title: "重新集结", sortOrder: 0 }],
  });
  api.novelChapterList.mockResolvedValue({ chapters: [chapterA, chapterB] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: { genre: ["体育竞技", "成长"] },
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelReviewSnapshot.mockResolvedValue({
    rounds: [{ id: "r1" }],
    issues: [],
    history: [],
    summary: { rounds: 1, activeRounds: 0, issues: 0, unresolved: 0, fixed: 0, high: 0, stale: 0 },
  });
  api.novelManuscriptRevisionList.mockResolvedValue({
    chapter: {
      id: "ch-b",
      title: "失利的代价",
      wordCount: 12301,
      charCount: 12301,
      contentSha256: "b",
      updatedAt: "2026-01-26T19:20:00+00:00",
      revisionCount: 2,
    },
    revisions,
  });
});

afterEach(() => cleanup());

describe("PublishOverviewPanel", () => {
  it("渲染真实卷章目录、章节字数与概要计数", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    expect(screen.getAllByText("失利的代价").length).toBeGreaterThan(0);
    expect(screen.getByText(/12,486 字/)).toBeTruthy();
    expect(screen.getByText(/12,301 字/)).toBeTruthy();
    // 概要行：卷数 / 章数 / 当前字数全部来自真实统计。
    expect(screen.getByText(/共 1 卷 · 2 章 · 24,787 字/)).toBeTruthy();
    // 题材来自企划 genre。
    expect(screen.getByText("体育竞技 / 成长")).toBeTruthy();
  });

  it("设置了目标字数时按真实字数计算完成率", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    // 24,787 / 300,000 ≈ 8.3%，四舍五入 8%；不出现原型示例的 42%。
    await waitFor(() => {
      const rate = document.querySelector(".novel-pub-rate");
      expect(rate?.textContent).toBe("8%");
    });
    expect(screen.getByText(/约 300,000 字/)).toBeTruthy();
  });

  it("未设置目标字数时不计算完成率，也不出现任何假百分比", async () => {
    api.novelOverviewStats.mockResolvedValue({
      ...statsWithGoal,
      targetWords: null,
    });
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    expect(screen.getAllByText("暂未提供").length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/\d+%/);
  });

  it("格式导出、批量导出、发布交付与版本入口全部禁用并标注未接入", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");

    expect(buttonByName(/批量导出/).disabled).toBe(true);
    expect(buttonByName(/导出选中格式/).disabled).toBe(true);
    expect(buttonByName(/新建卷 \/ 章节/).disabled).toBe(true);
    expect(buttonByName(/查看全部/).disabled).toBe(true);
    expect(buttonByName(/导出成品/).disabled).toBe(true);
    expect(buttonByName(/准备发布/).disabled).toBe(true);

    for (const name of ["电子书发布", "文档交付", "平台连载"]) {
      expect(buttonByName(new RegExp(name)).disabled).toBe(true);
    }

    const checkboxes = screen.getAllByRole("checkbox") as HTMLInputElement[];
    expect(checkboxes.length).toBe(4);
    for (const box of checkboxes) expect(box.disabled).toBe(true);

    // 未接入标注至少出现在禁用入口上。
    expect(screen.getAllByText("未接入").length).toBeGreaterThan(0);
  });

  it("空卷空章时展示目录空态，不假造章节", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelOverviewStats.mockResolvedValue({
      ...statsWithGoal,
      volumes: 0,
      chapters: 0,
      words: 0,
      lastChapter: null,
    });
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有章节")).toBeTruthy();
    expect(screen.queryByText(/12,301 字/)).toBeNull();
  });

  it("主数据读取失败时可见错误与重试，重试后重新加载", async () => {
    api.novelOverviewStats.mockRejectedValue(new Error("数据库不可用"));
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/数据库不可用/)).toBeTruthy();

    api.novelOverviewStats.mockResolvedValue(statsWithGoal);
    fireEvent.click(buttonByName("重试"));

    await screen.findByText("开学的风");
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("归档项目展示只读横幅，写入口保持禁用", async () => {
    render(<PublishOverviewPanel {...base} archived onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    expect(screen.getByRole("status").textContent).toContain("只读");
    expect(buttonByName(/导出选中格式/).disabled).toBe(true);
    expect(buttonByName(/导出成品/).disabled).toBe(true);
  });

  it("版本管理列表展示真实快照时间与字数，当前版本带标记", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    await screen.findByText("v2 · 修订完整版");
    expect(screen.getAllByText(/12,301 字/).length).toBeGreaterThan(0);
    expect(screen.getByText("当前")).toBeTruthy();
    expect(screen.getByText("v1 · 首次完整稿")).toBeTruthy();
    // 快照按选中章节读取。
    expect(api.novelManuscriptRevisionList).toHaveBeenCalledWith("p1", "ch-b");
  });

  it("无正文读取接口时预览区显示暂未提供正文预览，不写假段落", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    await screen.findByText("暂未提供正文预览");
    expect(document.body.textContent).not.toContain("林森坐在长椅的尽头");
  });

  it("审校轮次与版本快照真实派生准备进度", async () => {
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("开学的风");
    await waitFor(() => {
      // 目录编排 / 正文非空 / 版本快照 / 审校轮次 四项有真实依据。
      expect(screen.getAllByText("已完成").length).toBe(4);
    });
    expect(screen.getAllByText("未接入").length).toBeGreaterThan(0);
  });

  it("审校快照与版本列表为空时对应进度记为未完成，而非未接入", async () => {
    api.novelReviewSnapshot.mockResolvedValue({
      rounds: [],
      issues: [],
      history: [],
      summary: { rounds: 0, activeRounds: 0, issues: 0, unresolved: 0, fixed: 0, high: 0, stale: 0 },
    });
    api.novelManuscriptRevisionList.mockResolvedValue({
      chapter: {
        id: "ch-b",
        title: "失利的代价",
        wordCount: 12301,
        charCount: 12301,
        contentSha256: "b",
        updatedAt: "2026-01-26T19:20:00+00:00",
        revisionCount: 0,
      },
      revisions: [],
    });
    render(<PublishOverviewPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findByText("暂无版本快照");
    await waitFor(() => {
      expect(screen.getByText("已有审校轮次").nextElementSibling?.textContent).toBe("未完成");
      expect(screen.getByText("存在版本快照").nextElementSibling?.textContent).toBe("未完成");
    });
  });
});
