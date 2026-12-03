/**
 * @vitest-environment jsdom
 */
//! 小说概览本轮质量收口边界：独立结算、指标解耦、统计空响应、事项失败建议、
//! 归档空项目、轻量查询与竞态。四个既有测试文件保持 147 个基线用例不变。

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hookHarness = vi.hoisted(() => ({
  refresh: null as null | (() => void),
}));

vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: (
    _projectId: string,
    _kinds: readonly string[],
    refresh: () => void,
  ) => {
    hookHarness.refresh = refresh;
  },
}));

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelProjectGoalSave: vi.fn(),
  novelChapterList: vi.fn(),
  novelChapterRecentList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelStoryPlanningSummary: vi.fn(),
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelTimelineRecentEvents: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { NovelOverviewSummary } from "./NovelOverviewSummary";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import type { NovelStoryBrief } from "./storyPlanning";
import { overviewStatsFixture } from "./novelOverviewFixtures";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function chapterFixtures(prefix = "ch"): NovelChapterSummary[] {
  return Array.from({ length: 12 }, (_, index) => {
    const order = index + 1;
    const volumeId = order <= 6 ? "v1" : "v2";
    return {
      id: order === 12 ? `${prefix}-12` : `${prefix}-${String(order).padStart(2, "0")}`,
      projectId: "p1",
      volumeId,
      title: order === 12 ? "第十二章 山门之变" : `第${order}章 章节标题`,
      wordCount: order === 2 || order === 5 ? 0 : 1000 + order,
      sortOrder: order,
      createdAt: "2026-11-01T10:00:00+08:00",
      updatedAt: `2026-11-${String(9 + order).padStart(2, "0")}T20:00:00+08:00`,
    };
  });
}

function brief(): NovelStoryBrief {
  return {
    projectId: "p1",
    title: "最后一种打法",
    genre: ["校园", "篮球"],
    audience: "青年读者",
    premise: "一群少年在球场上追赶最后的夏天。",
    logline: "关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。",
    theme: "成长与选择",
    synopsis: "",
    tone: "热血",
    povStrategy: "第三人称（限定）",
    tense: "过去时",
    plannedDeadline: "2026-03-31",
    constraints: [],
    status: "active",
    createdAt: "2026-11-01T10:00:00+08:00",
    updatedAt: "2026-11-20T10:00:00+08:00",
  };
}

function characterFixture(name = "林澈") {
  return {
    id: `c-${name}`,
    projectId: "p1",
    name,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active" as const,
    notes: "",
    tags: [],
    sortOrder: 1,
    createdAt: "2026-11-10T10:00:00+08:00",
    updatedAt: "2026-11-23T21:18:00+08:00",
  };
}

function worldviewFixture(name = "深空联盟") {
  return {
    id: `w-${name}`,
    projectId: "p1",
    kind: "faction" as const,
    name,
    description: "",
    tags: [],
    sortOrder: 1,
    createdAt: "2026-11-10T10:00:00+08:00",
    updatedAt: "2026-11-24T09:00:00+08:00",
  };
}

function zeroStats(overrides: Partial<NovelOverviewStats> = {}) {
  return overviewStatsFixture({
    volumes: 0,
    chapters: 0,
    words: 0,
    characters: 0,
    locations: 0,
    worldviews: 0,
    recentChapters: 0,
    recentWords: 0,
    lastChapter: null,
    targetWords: null,
    ...overrides,
  });
}

const baseProps = {
  projectId: "p1",
  archived: false,
  itemsStatus: "ready" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(overviewStatsFixture());
  api.novelProjectGoalSave.mockResolvedValue({ ok: true });
  api.novelChapterList.mockResolvedValue({ chapters: chapterFixtures(), truncated: false });
  api.novelChapterRecentList.mockResolvedValue({
    chapters: chapterFixtures().slice(-3).reverse(),
    truncated: false,
  });
  api.novelVolumeList.mockResolvedValue({
    volumes: [
      { id: "v1", projectId: "p1", title: "第一卷 启航之章", sortOrder: 1 },
      { id: "v2", projectId: "p1", title: "第二卷 深空迷航", sortOrder: 2 },
    ],
  });
  api.novelStoryPlanningSummary.mockResolvedValue({
    brief: brief(),
    outlineNodes: 0,
    plotlines: 0,
  });
  api.novelCharacterList.mockResolvedValue({
    characters: [characterFixture()],
    total: 1,
    limit: 20,
    offset: 0,
    truncated: false,
  });
  api.novelWorldviewList.mockResolvedValue({
    entries: [worldviewFixture()],
    total: 1,
    filteredTotal: 1,
    limit: 20,
    offset: 0,
    truncated: false,
    kindCounts: { total: 1, location: 0, faction: 1, item: 0, ability: 0, event: 0, custom: 0 },
  });
  api.novelTimelineRecentEvents.mockResolvedValue([]);
});

afterEach(() => cleanup());

function emptySources() {
  api.novelOverviewStats.mockResolvedValue(zeroStats());
  api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
  api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
  api.novelCharacterList.mockResolvedValue({
    characters: [],
    total: 0,
    limit: 20,
    offset: 0,
    truncated: false,
  });
  api.novelWorldviewList.mockResolvedValue({
    entries: [],
    total: 0,
    filteredTotal: 0,
    limit: 20,
    offset: 0,
    truncated: false,
    kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
  });
  api.novelTimelineRecentEvents.mockResolvedValue([]);
}

describe("NovelOverviewSummary：本轮边界", () => {
  it("统计 null / undefined 明确失败；刷新 null 保留旧统计；重试恢复", async () => {
    api.novelOverviewStats.mockResolvedValue(null as unknown as NovelOverviewStats);
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    expect((await screen.findAllByText(/统计接口返回为空/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/正在汇总全书数据/)).toBeNull();
    expect(
      screen.getByTestId("novel-stat-words").querySelector(".ui-data-card__value")?.textContent,
    ).toContain("—");
    cleanup();

    api.novelOverviewStats.mockResolvedValue(undefined as unknown as NovelOverviewStats);
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    expect((await screen.findAllByText(/统计接口返回为空/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(/正在读取创作进度/)).toBeNull();
    cleanup();

    api.novelOverviewStats.mockResolvedValue(overviewStatsFixture());
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    api.novelOverviewStats.mockResolvedValueOnce(null as unknown as NovelOverviewStats);
    fireEvent.click(screen.getByRole("button", { name: "刷新小说统计" }));
    const banner = (await screen.findAllByText(/统计接口返回为空/))
      .map((element) => element.closest(".novel-ov-error"))
      .find(Boolean) as HTMLElement | undefined;
    expect(banner).toBeTruthy();
    expect(screen.getAllByText(/345,678/).length).toBeGreaterThan(0);

    api.novelOverviewStats.mockResolvedValue(overviewStatsFixture({ words: 999_999 }));
    fireEvent.click(within(banner!).getByRole("button", { name: "重试" }));
    await screen.findByText(/999,999/);
  });

  it("章节先回、分卷慢时，章节完成度与近 7 天节奏先可用；分卷随后回填", async () => {
    const volumes = deferred<{ volumes: Array<{ id: string; projectId: string; title: string; sortOrder: number }> }>();
    api.novelVolumeList.mockReturnValue(volumes.promise);

    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    const structure = screen.getByLabelText("卷章结构");
    const volumeButton = await screen.findByRole("button", { name: /未分卷/ });
    if (volumeButton.getAttribute("aria-expanded") !== "true") fireEvent.click(volumeButton);
    await within(structure).findByText("第1章 章节标题");
    expect(screen.getAllByText("83.3%").length).toBeGreaterThan(0);
    expect(screen.getByText("近 7 天保存")).toBeTruthy();

    await act(async () => {
      volumes.resolve({
        volumes: [
          { id: "v1", projectId: "p1", title: "第一卷 启航之章", sortOrder: 1 },
          { id: "v2", projectId: "p1", title: "第二卷 深空迷航", sortOrder: 2 },
        ],
      });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.getAllByText("第一卷 启航之章").length).toBeGreaterThan(0),
    );
  });

  it("人物先回、世界观与时间线仍慢时，人物条目与故事企划立即可见", async () => {
    const worldviews = deferred<{
      entries: ReturnType<typeof worldviewFixture>[];
      total: number;
      filteredTotal: number;
      limit: number;
      offset: number;
      truncated: boolean;
      kindCounts: Record<string, number>;
    }>();
    const timeline = deferred<never[]>();
    api.novelWorldviewList.mockReturnValue(worldviews.promise);
    api.novelTimelineRecentEvents.mockReturnValue(timeline.promise);

    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    expect(await screen.findByText("人物：林澈")).toBeTruthy();
    expect(
      screen.getByText("关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。"),
    ).toBeTruthy();
    expect(screen.queryByText("世界观：深空联盟")).toBeNull();

    await act(async () => {
      worldviews.resolve({
        entries: [worldviewFixture()],
        total: 1,
        filteredTotal: 1,
        limit: 20,
        offset: 0,
        truncated: false,
        kindCounts: { total: 1, location: 0, faction: 1, item: 0, ability: 0, event: 0, custom: 0 },
      });
      await Promise.resolve();
    });
    await screen.findByText("世界观：深空联盟");
  });

  it("分卷失败不影响章节完成度与近 7 天节奏，也不伪造卷完成度", async () => {
    api.novelVolumeList.mockRejectedValueOnce(new Error("分卷数据库忙"));

    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);
    await screen.findByText(/分卷明细读取失败/);

    const chapterBar = screen.getByRole("progressbar", { name: "章节完成度" });
    expect(chapterBar.getAttribute("aria-valuetext")).toBe("83.3%");
    expect(screen.getByText("近 7 天保存")).toBeTruthy();

    const looseRow = screen
      .getByText("未分卷 / 分卷未知", { selector: ".novel-ov-vp-title" })
      .closest(".novel-ov-vp-row");
    expect(looseRow?.querySelector(".novel-ov-vp-percent")?.textContent).toBe("—");
    expect(
      screen.queryByRole("progressbar", { name: "未分卷 / 分卷未知章节完成度" }),
    ).toBeNull();
  });

  it("全新项目判断不等待最近章节：最近编辑仍在读取时也进入完整引导", async () => {
    emptySources();
    api.novelChapterRecentList.mockReturnValue(new Promise(() => {}));

    render(<NovelOverviewSummary {...baseProps} items={[]} onOpenManuscript={vi.fn()} />);
    const onboarding = await screen.findByTestId("novel-overview-onboarding");
    expect(within(onboarding).getByText("从第一章开始，让这本书立起来")).toBeTruthy();
    expect(within(onboarding).getByRole("button", { name: /去写第一章/ })).toBeTruthy();
  });

  it("归档空项目只给只读说明，不复用创建型新手引导", async () => {
    emptySources();

    render(
      <NovelOverviewSummary
        {...baseProps}
        archived
        items={[]}
        onOpenManuscript={vi.fn()}
        onOpenModule={vi.fn()}
      />,
    );

    const guide = await screen.findByTestId("novel-overview-archived-empty");
    expect(within(guide).getByText("项目已归档")).toBeTruthy();
    expect(
      within(guide).getByText(/当前没有可浏览的创作资料/),
    ).toBeTruthy();
    expect(within(guide).getByRole("button", { name: "查看正文" })).toBeTruthy();
    expect(within(guide).getByRole("button", { name: "查看人物档案" })).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
    for (const forbidden of [/从第一章开始/, /去写第一章/, /建立第一位人物/, /设置目标/]) {
      expect(screen.queryByText(forbidden)).toBeNull();
    }
  });

  it("归档项目创作资料为空但仍有写作事项：仍进只读引导，不展示事项操作", async () => {
    emptySources();

    render(
      <NovelOverviewSummary
        {...baseProps}
        archived
        items={[{ id: "it1", title: "整理旧稿批注", stage: "归档", status: "todo" }]}
        itemsStatus="ready"
        onOpenManuscript={vi.fn()}
        onOpenModule={vi.fn()}
      />,
    );

    const guide = await screen.findByTestId("novel-overview-archived-empty");
    expect(within(guide).getByText("项目已归档")).toBeTruthy();
    expect(screen.queryByText("整理旧稿批注")).toBeNull();
    expect(screen.queryByLabelText("下一步重点")).toBeNull();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });

  it("写作事项失败但统计已成功：保留失败提示，并展示基于真实书稿的建议", async () => {
    const openManuscript = vi.fn();
    const reload = vi.fn();
    render(
      <NovelOverviewSummary
        {...baseProps}
        items={[]}
        itemsStatus="error"
        itemsError="事项表损坏"
        onReloadItems={reload}
        onOpenManuscript={openManuscript}
      />,
    );

    const focus = await screen.findByLabelText("下一步重点");
    const alert = await within(focus).findByRole("alert");
    expect(alert.textContent).toContain("写作事项读取失败：事项表损坏");
    expect(within(alert).getByRole("button", { name: "重试" })).toBeTruthy();
    expect(within(focus).queryByText(/暂无待办/)).toBeNull();

    const suggestion = await within(focus).findByRole("button", {
      name: "补全「第2章 章节标题」正文",
    });
    fireEvent.click(suggestion);
    expect(openManuscript).toHaveBeenCalledWith("ch-02");
  });

  it("概览的世界观查询明确关闭分类计数", async () => {
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText("世界观：深空联盟");
    expect(api.novelWorldviewList).toHaveBeenCalledWith(
      "p1",
      null,
      null,
      expect.objectContaining({
        order: "updated",
        limit: 20,
        includeKindCounts: false,
      }),
    );
  });

  it("项目切换后旧章节响应不写回新项目", async () => {
    const oldChapters = deferred<{ chapters: NovelChapterSummary[]; truncated: boolean }>();
    const statsA = overviewStatsFixture({
      volumes: 0,
      chapters: 1,
      words: 1_000,
      characters: 0,
      worldviews: 0,
      lastChapter: null,
    });
    const statsB = overviewStatsFixture({
      volumes: 0,
      chapters: 1,
      words: 2_000,
      characters: 0,
      worldviews: 0,
      lastChapter: null,
    });
    const chapterB: NovelChapterSummary = {
      id: "p2-ch",
      projectId: "p2",
      volumeId: null,
      title: "P2 第一章",
      wordCount: 2000,
      sortOrder: 1,
      createdAt: "2026-11-01T10:00:00+08:00",
      updatedAt: "2026-11-30T10:00:00+08:00",
    };
    api.novelOverviewStats.mockImplementation(async (projectId: string) =>
      projectId === "p1" ? statsA : statsB,
    );
    api.novelChapterList.mockImplementation((projectId: string) =>
      projectId === "p1"
        ? oldChapters.promise
        : Promise.resolve({ chapters: [chapterB], truncated: false }),
    );
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
    api.novelCharacterList.mockResolvedValue({
      characters: [],
      total: 0,
      limit: 20,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      limit: 20,
      offset: 0,
      truncated: false,
      kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
    });
    api.novelTimelineRecentEvents.mockResolvedValue([]);

    const view = render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/1,000/);
    view.rerender(
      <NovelOverviewSummary {...baseProps} projectId="p2" onOpenManuscript={vi.fn()} />,
    );
    await screen.findByText("P2 第一章");

    await act(async () => {
      oldChapters.resolve({
        chapters: [{ ...chapterB, id: "p1-old", projectId: "p1", title: "P1 旧章节" }],
        truncated: false,
      });
      await Promise.resolve();
    });

    expect(screen.queryByText("P1 旧章节")).toBeNull();
    expect(screen.getByText("P2 第一章")).toBeTruthy();
  });

  it("同项目连续刷新时，先发的旧章节响应不覆盖后发的新结果", async () => {
    const first = deferred<{ chapters: NovelChapterSummary[]; truncated: boolean }>();
    const newChapter: NovelChapterSummary = {
      id: "new-ch",
      projectId: "p1",
      volumeId: null,
      title: "新版章节",
      wordCount: 3000,
      sortOrder: 1,
      createdAt: "2026-11-01T10:00:00+08:00",
      updatedAt: "2026-11-30T10:00:00+08:00",
    };
    api.novelOverviewStats.mockResolvedValue(
      overviewStatsFixture({
        volumes: 0,
        chapters: 1,
        words: 3_000,
        characters: 0,
        worldviews: 0,
        lastChapter: null,
      }),
    );
    api.novelChapterList
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({ chapters: [newChapter], truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
    api.novelCharacterList.mockResolvedValue({
      characters: [],
      total: 0,
      limit: 20,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      limit: 20,
      offset: 0,
      truncated: false,
      kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
    });
    api.novelTimelineRecentEvents.mockResolvedValue([]);

    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findAllByText(/正在读取章节与分卷/);
    act(() => hookHarness.refresh?.());
    const volumeButton = await screen.findByRole("button", { name: /未分卷/ });
    if (volumeButton.getAttribute("aria-expanded") !== "true") fireEvent.click(volumeButton);
    await screen.findByText("新版章节");

    await act(async () => {
      first.resolve({
        chapters: [{ ...newChapter, id: "old-ch", title: "旧版章节" }],
        truncated: false,
      });
      await Promise.resolve();
    });

    expect(screen.queryByText("旧版章节")).toBeNull();
    expect(screen.getByText("新版章节")).toBeTruthy();
    await waitFor(() => expect(api.novelChapterList).toHaveBeenCalledTimes(2));
  });
});
