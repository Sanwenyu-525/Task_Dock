/**
 * @vitest-environment jsdom
 */
//! 小说概览：真实 IPC 口径、独立加载通道、空书判断、完成度边界、归档只读语义与交互。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

function chapterFixtures(): NovelChapterSummary[] {
  return Array.from({ length: 12 }, (_, index) => {
    const order = index + 1;
    const volumeId = order <= 6 ? "v1" : "v2";
    return {
      id: order === 12 ? "ch-12" : `ch-${String(order).padStart(2, "0")}`,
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
    genre: ["校园", "篮球", "成长"],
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
    intro: "球队后卫",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: 1,
    createdAt: "2026-11-10T10:00:00+08:00",
    updatedAt: "2026-11-23T21:18:00+08:00",
  };
}

function worldviewFixture(name = "深空联盟", kind = "faction") {
  return {
    id: `w-${name}`,
    projectId: "p1",
    kind,
    name,
    description: "",
    tags: [],
    sortOrder: 1,
    createdAt: "2026-11-10T10:00:00+08:00",
    updatedAt: "2026-11-24T09:00:00+08:00",
  };
}

function eventFixture() {
  return {
    id: "e1",
    projectId: "p1",
    title: "深空会议",
    summary: "",
    timeKind: "point",
    startValue: "",
    endValue: "",
    timePrecision: "day",
    calendarRef: "",
    relativeAnchorEventId: null,
    relativeOffset: "",
    locationId: null,
    status: "planned",
    createdAt: "2026-11-10T10:00:00+08:00",
    updatedAt: "2026-11-25T18:00:00+08:00",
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
  api.novelTimelineRecentEvents.mockResolvedValue([eventFixture()]);
});

afterEach(() => cleanup());

describe("NovelOverviewSummary：真实展示与目标", () => {
  it("展示书名 / 题材 / 全书指标 / 卷章结构与最近编辑，封面不重复长书名", async () => {
    const longName = "最后一种打法与我们在球场上追赶的漫长夏天";
    render(
      <NovelOverviewSummary
        {...baseProps}
        projectName={longName}
        onOpenManuscript={vi.fn()}
      />,
    );

    expect(await screen.findByText(`《${longName}》`)).toBeTruthy();
    expect(await screen.findByText("关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。")).toBeTruthy();
    expect(screen.getByText("校园")).toBeTruthy();
    const hero = screen.getByLabelText("书籍概览");
    expect(within(hero).queryByText(longName)).toBeNull();

    const summary = screen.getByLabelText("全书数据摘要");
    const statValue = (testId: string) =>
      (screen.getByTestId(testId).querySelector(".ui-data-card__value")?.textContent ?? "").replace(/\s+/g, "");
    expect(statValue("novel-stat-words")).toBe("345,678字");
    expect(statValue("novel-stat-chapters")).toBe("12章");
    expect(statValue("novel-stat-characters")).toBe("18人");
    expect(statValue("novel-stat-worldviews")).toBe("24条");
    expect(statValue("novel-stat-volumes")).toBe("2卷");
    expect(within(summary).getAllByTestId(/^novel-stat-/)).toHaveLength(5);

    const structure = screen.getByLabelText("卷章结构");
    expect(within(structure).getByText("第一卷 启航之章")).toBeTruthy();
    expect(within(structure).getByText("第二卷 深空迷航")).toBeTruthy();
    expect(await within(structure).findByText("第十二章 山门之变")).toBeTruthy();

    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("人物：林澈")).toBeTruthy();
    expect(await within(activity).findByText("世界观：深空联盟")).toBeTruthy();
    expect(await within(activity).findByText("时间线：深空会议")).toBeTruthy();
    const personRow = within(activity).getByText("人物：林澈").closest("button");
    expect(personRow!.querySelector(".novel-ov-activity-right")?.textContent ?? "").toBe("");
  });

  it("继续写作把真实最近章节的 chapterId 交给外层", async () => {
    const open = vi.fn();
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={open} />);
    await screen.findByText(/345,678/);
    fireEvent.click(screen.getByRole("button", { name: /打开正文/ }));
    expect(open).toHaveBeenCalledWith("ch-12");
  });

  it("没有最近章节：开始写作不带章节 ID（由正文走默认选择）", async () => {
    api.novelOverviewStats.mockResolvedValue(zeroStats());
    api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, limit: 20, offset: 0, truncated: false });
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
    api.novelStoryPlanningSummary.mockResolvedValue({ brief: null, outlineNodes: 0, plotlines: 0 });
    const open = vi.fn();
    render(<NovelOverviewSummary {...baseProps} archived={false} onOpenManuscript={open} />);
    fireEvent.click(await screen.findByRole("button", { name: /去写第一章/ }));
    expect(open.mock.calls[0]).toEqual([]);
  });

  it("未设置目标不显示完成率，只提示未设置", async () => {
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    expect(screen.getByText("未设置目标，设置后才显示完成率")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "全书目标完成率" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置目标" })).toBeTruthy();
  });

  it("设置目标后显示目标、完成率与进度条，文字 / 比例 / ARIA 使用同一原始值", async () => {
    api.novelOverviewStats
      .mockResolvedValueOnce(overviewStatsFixture())
      .mockResolvedValueOnce(overviewStatsFixture({ targetWords: 500_000, targetUpdatedAt: "2026-11-23T10:00:00+08:00" }));
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    fireEvent.click(screen.getByRole("button", { name: "设置目标" }));
    fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "500000" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(api.novelProjectGoalSave).toHaveBeenCalledWith("p1", 500000, 0));
    await waitFor(() => expect(screen.getAllByText("69.1%").length).toBeGreaterThan(0));
    const bar = screen.getByRole("progressbar", { name: "全书目标完成率" });
    expect(Number(bar.getAttribute("aria-valuenow"))).toBeCloseTo(69.1356, 3);
    expect(bar.getAttribute("aria-valuetext")).toBe("69.1%");
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("全书字数进度和分卷有正文比例有各自的可见口径", async () => {
    const chapters = chapterFixtures();
    const written = [{ ...chapters[0], wordCount: 500 }, { ...chapters[6], wordCount: 500 }];
    api.novelOverviewStats.mockResolvedValue(overviewStatsFixture({
      chapters: written.length, volumes: 2, words: 1000, targetWords: 200000,
    }));
    api.novelChapterList.mockResolvedValue({ chapters: written, truncated: false });
    api.novelChapterRecentList.mockResolvedValue({ chapters: written, truncated: false });
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);

    expect(await screen.findByText("全书字数目标")).toBeTruthy();
    expect(screen.getByText("分卷：有正文的章节 / 已建章节")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "全书目标完成率" }).getAttribute("aria-valuetext")).toBe("0.5%");
    const volumes = screen.getAllByRole("progressbar", { name: /卷.*章节完成度/ });
    expect(volumes.map((bar) => bar.getAttribute("aria-valuetext"))).toEqual(["100%", "100%"]);
  });

  it("没有章节时章节完成度是 null，不画假 0%，也不冒充目标完成率", async () => {
    api.novelOverviewStats.mockResolvedValue(zeroStats());
    api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);

    await screen.findByText("还没有章节，章节完成度暂不可计算。", {}, { timeout: 3000 }).catch(() => null);
    expect(screen.queryByRole("progressbar", { name: "章节完成度" })).toBeNull();
    expect(screen.queryByRole("progressbar", { name: "全书目标完成率" })).toBeNull();
    expect(screen.getByText("未设置目标，设置后才显示完成率")).toBeTruthy();
  });

  it("章节列表超过 5000 条防御上限：标记范围且不计算全量完成度", async () => {
    api.novelOverviewStats.mockResolvedValue(overviewStatsFixture({ chapters: 6000 }));
    api.novelChapterList.mockResolvedValue({ chapters: chapterFixtures(), truncated: true });
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);

    await screen.findByTestId("novel-chapters-truncated");
    expect(screen.getByTestId("novel-chapters-truncated").textContent).toContain("5000");
    expect(screen.queryByRole("progressbar", { name: "章节完成度" })).toBeNull();
    expect(screen.queryByRole("progressbar", { name: "全书目标完成率" })).toBeNull();
  });

  it("分卷列表与统计数量不一致：不判断为空，提示数量冲突", async () => {
    api.novelOverviewStats.mockResolvedValue(zeroStats({ volumes: 2, chapters: 2, words: 100 }));
    api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, limit: 20, offset: 0, truncated: false });
    api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0, filteredTotal: 0, limit: 20, offset: 0, truncated: false, kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 } });
    api.novelTimelineRecentEvents.mockResolvedValue([]);
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);

    expect(await screen.findByText(/统计有 2 卷，当前分卷列表为 0 卷/)).toBeTruthy();
    expect(screen.queryByText("还没有卷章")).toBeNull();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });
});

describe("NovelOverviewSummary：空项目 / 各数据源状态", () => {
  function setupEmptyExcept(except: { characters?: boolean; worldviews?: boolean; brief?: boolean; events?: boolean; items?: boolean }) {
    api.novelOverviewStats.mockResolvedValue(
      zeroStats({
        characters: except.characters ? 1 : 0,
        worldviews: except.worldviews ? 1 : 0,
      }),
    );
    api.novelChapterList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelCharacterList.mockResolvedValue({
      characters: except.characters ? [characterFixture()] : [],
      total: except.characters ? 1 : 0,
      limit: 20,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: except.worldviews ? [worldviewFixture("旧体育馆", "location")] : [],
      total: except.worldviews ? 1 : 0,
      filteredTotal: except.worldviews ? 1 : 0,
      limit: 20,
      offset: 0,
      truncated: false,
      kindCounts: { total: except.worldviews ? 1 : 0, location: except.worldviews ? 1 : 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
    });
    api.novelStoryPlanningSummary.mockResolvedValue({
      brief: except.brief ? brief() : null,
      outlineNodes: 0,
      plotlines: 0,
    });
    api.novelTimelineRecentEvents.mockResolvedValue(except.events ? [eventFixture()] : []);
    return except.items
      ? [{ id: "it1", title: "完成第 2 卷修订", stage: "第二卷", status: "doing" }]
      : [];
  }

  it("完全空项目：所有必要来源成功且为空才进入完整引导，主操作首屏", async () => {
    const items = setupEmptyExcept({});
    const open = vi.fn();
    render(
      <NovelOverviewSummary
        {...baseProps}
        items={items}
        itemsStatus="ready"
        onOpenManuscript={open}
      />,
    );

    const onboarding = await screen.findByTestId("novel-overview-onboarding");
    expect(within(onboarding).getByText("从第一章开始，让这本书立起来")).toBeTruthy();
    expect(within(onboarding).getByRole("button", { name: /去写第一章/ })).toBeTruthy();
    expect(within(onboarding).getByRole("button", { name: /建立第一位人物/ })).toBeTruthy();
    expect(screen.queryByText("还没有章节")).toBeNull();
    expect(screen.queryByLabelText("卷章结构")).toBeNull();
    expect(screen.getByTestId("novel-stat-words").querySelector(".ui-data-card__value")?.textContent).toContain("0");
  });

  it("只有写作事项：不进入完整引导，下一步重点优先展示事项", async () => {
    const items = setupEmptyExcept({ items: true });
    render(
      <NovelOverviewSummary {...baseProps} items={items} itemsStatus="ready" onOpenManuscript={vi.fn()} />,
    );

    expect(await screen.findByText("完成第 2 卷修订")).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
    expect(screen.getByLabelText("下一步重点")).toBeTruthy();
  });

  it("只有故事企划：不进入完整引导，保留企划方向", async () => {
    const items = setupEmptyExcept({ brief: true });
    render(<NovelOverviewSummary {...baseProps} items={items} itemsStatus="ready" onOpenManuscript={vi.fn()} />);

    expect(await screen.findByText("关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。")).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });

  it("只有人物资料 / 只有世界观：都不算全新项目", async () => {
    let items = setupEmptyExcept({ characters: true });
    const view = render(<NovelOverviewSummary {...baseProps} items={items} itemsStatus="ready" onOpenManuscript={vi.fn()} />);
    expect(await screen.findByText("人物：林澈")).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
    view.unmount();

    items = setupEmptyExcept({ worldviews: true });
    render(<NovelOverviewSummary {...baseProps} items={items} itemsStatus="ready" onOpenManuscript={vi.fn()} />);
    expect(await screen.findByText("世界观：旧体育馆")).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });

  it("写作事项读取失败：不进入引导，不显示暂无事项，给出准确局部错误", async () => {
    setupEmptyExcept({});
    render(
      <NovelOverviewSummary
        {...baseProps}
        items={[]}
        itemsStatus="error"
        itemsError="事项表读取失败"
        onReloadItems={vi.fn()}
        onOpenManuscript={vi.fn()}
      />,
    );

    const focus = await screen.findByLabelText("下一步重点");
    expect(within(focus).getByText(/写作事项读取失败：事项表读取失败/)).toBeTruthy();
    expect(within(focus).queryByText(/暂无事项/)).toBeNull();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
    expect(within(focus).getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("事项尚未读完时显示读取中，不假定为空", async () => {
    setupEmptyExcept({});
    render(<NovelOverviewSummary {...baseProps} items={[]} itemsStatus="loading" onOpenManuscript={vi.fn()} />);
    const focus = await screen.findByLabelText("下一步重点");
    expect(within(focus).getByText(/正在读取写作事项/)).toBeTruthy();
    expect(within(focus).queryByText(/暂无事项/)).toBeNull();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });
});

describe("NovelOverviewSummary：错误态、归档与交互", () => {
  it("章节明细失败时统计照常展示，卷章结构就近报错，最近章节仍可展示", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    const structure = screen.getByLabelText("卷章结构");
    expect(within(structure).getAllByText(/章节明细读取失败/).length).toBeGreaterThan(0);
    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("第十二章 山门之变")).toBeTruthy();
  });

  it("章节列表返回 null：章节明细就近失败并给原因，保留最近章节，不冒充空列表", async () => {
    api.novelChapterList.mockResolvedValue(null);
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    const structure = screen.getByLabelText("卷章结构");
    const chapterError = within(structure).getByRole("alert");
    expect(chapterError.textContent).toContain("章节明细读取失败");
    expect(chapterError.textContent).toContain("章节列表返回为空");
    expect(chapterError.textContent).not.toContain("Cannot read properties");
    expect(within(structure).queryByText("还没有章节")).toBeNull();
    expect(within(chapterError).getByRole("button", { name: "重试" })).toBeTruthy();

    // 最近章节来自独立通道，仍保留；统计卡数量仍取统计通道，不用空列表冒充 0
    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("第十二章 山门之变")).toBeTruthy();
    expect(screen.getByTestId("novel-stat-chapters").querySelector(".ui-data-card__value")?.textContent).toBe("12章");
  });

  it("人物列表返回 null：人物源失败不冒充空态；其它 aux 保留，空馈时进入失败提示并标原因", async () => {
    // 场景 A：人物源 null，章节 / 世界观 / 时间线已成功——成功条目保留，人物条目不出现，不显示「还没有资料变更」
    api.novelCharacterList.mockResolvedValue(null);
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    let activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("世界观：深空联盟")).toBeTruthy();
    expect(await within(activity).findByText("时间线：深空会议")).toBeTruthy();
    expect(within(activity).queryByText("人物：林澈")).toBeNull();
    expect(within(activity).queryByText("还没有资料变更")).toBeNull();
    // 统计卡人物数仍取统计通道，不用空列表冒充 0
    expect(screen.getByTestId("novel-stat-characters").querySelector(".ui-data-card__value")?.textContent).toBe("18人");
    cleanup();

    // 场景 B：其余馈源也为空，人物源失败进入活动区失败提示；企划与统计仍保留
    api.novelChapterRecentList.mockResolvedValue({ chapters: [], truncated: false });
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
    await screen.findByText(/345,678/);

    activity = screen.getByLabelText("最近编辑");
    const activityError = await within(activity).findByRole("alert");
    expect(activityError.textContent).toContain("最近编辑读取失败");
    expect(activityError.textContent).toContain("人物档案");
    expect(activityError.textContent).not.toContain("Cannot read properties");
    expect(within(activity).queryByText("还没有资料变更")).toBeNull();
    // 故事企划来自独立通道，仍保留
    expect(screen.getByText("关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。")).toBeTruthy();
  });

  it("全部统计读取失败：统计卡显示 —，继续创作/进度/下一步重点都不再显示加载文案", async () => {
    api.novelOverviewStats.mockRejectedValue(new Error("数据库忙"));
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);

    expect(await screen.findByText(/小说统计读取失败/)).toBeTruthy();
    expect(screen.getByTestId("novel-stat-words").querySelector(".ui-data-card__value")?.textContent).toContain("—");
    expect(screen.queryByText(/正在读取创作进度/)).toBeNull();
    expect(screen.queryByText(/正在汇总全书数据/)).toBeNull();
    expect(screen.queryByText(/正在读取最近章节/)).toBeNull();
    expect(screen.getByText(/创作进度读取失败/)).toBeTruthy();
    expect(screen.getByText(/全书统计读取失败，暂时无法生成下一步建议/)).toBeTruthy();
  });

  it("统计失败但事项成功：事项仍可查看，下一步重点同时给出局部错误", async () => {
    api.novelOverviewStats.mockRejectedValue(new Error("数据库忙"));
    render(
      <NovelOverviewSummary
        {...baseProps}
        items={[{ id: "it1", title: "完成第 2 卷修订", stage: "第二卷", status: "doing" }]}
        onOpenManuscript={vi.fn()}
      />,
    );

    expect(await screen.findByText(/全书统计读取失败，以下事项仍可查看/)).toBeTruthy();
    expect(screen.getByText("完成第 2 卷修订")).toBeTruthy();
    expect(screen.queryByText(/正在读取写作事项/)).toBeNull();
  });

  it("统计刷新失败保留旧统计并给重试，不显示成 0", async () => {
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    api.novelOverviewStats.mockRejectedValueOnce(new Error("数据库忙"));
    fireEvent.click(screen.getByRole("button", { name: "刷新小说统计" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("数据库忙"));
    expect(screen.getAllByText(/345,678/).length).toBeGreaterThan(0);
  });

  it("归档项目只出现查看型建议，不提供目标 / 建人物 / 写第一章等写入动作", async () => {
    render(<NovelOverviewSummary {...baseProps} archived onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    const focus = screen.getByLabelText("下一步重点");
    expect(within(focus).getByText(/查看最近章节/)).toBeTruthy();
    expect(within(focus).getByText("查看故事企划")).toBeTruthy();
    expect(within(focus).getByText("查看人物档案")).toBeTruthy();
    expect(within(focus).getByText("查看世界观资料")).toBeTruthy();
    for (const forbidden of [/写下第一章/, /设置全书目标/, /建立第一位人物/, /补充世界观/]) {
      expect(within(focus).queryByText(forbidden)).toBeNull();
    }
    expect(screen.queryByRole("button", { name: "设置目标" })).toBeNull();
    expect(screen.getByText(/项目已归档，统计数据只读/)).toBeTruthy();
  });

  it("归档项目的写作事项仍以查看语义进入事项模块", async () => {
    const openModule = vi.fn();
    render(
      <NovelOverviewSummary
        {...baseProps}
        archived
        items={[{ id: "it1", title: "完成第 2 卷修订", stage: "第二卷", status: "doing" }]}
        onOpenModule={openModule}
        onOpenManuscript={vi.fn()}
      />,
    );
    await screen.findByText("完成第 2 卷修订");
    const itemButton = screen.getByRole("button", { name: "查看写作事项：完成第 2 卷修订" });
    expect(itemButton.getAttribute("data-tip")).toContain("仅查看写作事项");
    fireEvent.click(itemButton);
    expect(openModule).toHaveBeenCalledWith("items");
  });

  it("快速操作使用「前往」模块语义，归档项目改为「查看」且仍可只读导航", async () => {
    const openModule = vi.fn();
    const view = render(
      <NovelOverviewSummary {...baseProps} onOpenModule={openModule} onOpenManuscript={vi.fn()} />,
    );
    await screen.findByText(/345,678/);
    for (const [label, moduleId] of [
      ["前往正文创作", "manuscript"],
      ["前往人物档案", "characters"],
      ["前往世界观设定", "worldview"],
      ["前往时间线", "timeline"],
    ] as const) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(openModule).toHaveBeenCalledWith(moduleId);
    }
    view.unmount();

    const archivedModule = vi.fn();
    render(<NovelOverviewSummary {...baseProps} archived onOpenModule={archivedModule} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);
    fireEvent.click(
      within(screen.getByLabelText("快速操作")).getByRole("button", { name: "查看正文" }),
    );
    expect(archivedModule).toHaveBeenCalledWith("manuscript");
  });

  it("最近编辑按钮是「展开更多 / 收起」，不冒充查看全部记录", async () => {
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    const activity = screen.getByLabelText("最近编辑");
    const activityList = within(activity).getByRole("list", { name: "最近编辑列表" });
    expect(activityList.tabIndex).toBe(0);
    expect(within(activityList).getAllByRole("listitem")).toHaveLength(4);
    expect(within(activity).queryByText("查看全部")).toBeNull();
    const expand = within(activity).getByRole("button", { name: /展开更多/ });
    expect(expand.closest("header")).toBeTruthy();
    expect(expand.getAttribute("aria-controls")).toBe(activityList.id);
    expect(expand.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(expand);
    expect(within(activity).getByRole("button", { name: /收起/ })).toBe(expand);
    expect(expand.getAttribute("aria-expanded")).toBe("true");
    expect(within(activityList).getAllByRole("listitem").length).toBeGreaterThan(4);
  });

  it("卷章列表展开与收起独立于卷展开状态，长列表有收起入口", async () => {
    const many = chapterFixtures().slice(0, 8).map((chapter) => ({ ...chapter, volumeId: "v1" }));
    api.novelOverviewStats.mockResolvedValue(overviewStatsFixture({ volumes: 1, chapters: 8 }));
    api.novelChapterList.mockResolvedValue({ chapters: many, truncated: false });
    api.novelChapterRecentList.mockResolvedValue({ chapters: many.slice(-2), truncated: false });
    api.novelVolumeList.mockResolvedValue({ volumes: [{ id: "v1", projectId: "p1", title: "第一卷 启航之章", sortOrder: 1 }] });
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={vi.fn()} />);
    const structure = await screen.findByLabelText("卷章结构");
    const volumeButton = await within(structure).findByRole("button", { name: /第一卷 启航之章/ });
    await waitFor(() => expect(volumeButton.getAttribute("aria-expanded")).toBe("true"));
    const structureList = within(structure).getByRole("list", { name: "卷章列表" });
    expect(structureList.tabIndex).toBe(0);
    expect(structureList.contains(volumeButton)).toBe(true);
    expect(within(structure).getByRole("button", { name: "管理卷章" }).closest("header")).toBeTruthy();

    fireEvent.click(within(structure).getByRole("button", { name: /展开其余 2 章/ }));
    expect(within(structure).getByRole("button", { name: "收起章节列表" })).toBeTruthy();
    fireEvent.click(within(structure).getByRole("button", { name: "收起章节列表" }));
    expect(within(structure).queryByRole("button", { name: "收起章节列表" })).toBeNull();

    // 卷本身仍展开；章节列表的展开/收起不改变卷状态。
    expect(volumeButton.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(volumeButton);
    expect(volumeButton.getAttribute("aria-expanded")).toBe("false");
  });

  it("最近编辑中的章节精确跳转，人物 / 世界观仅诚实切换模块", async () => {
    const openChapter = vi.fn();
    const openModule = vi.fn();
    render(<NovelOverviewSummary {...baseProps} onOpenManuscript={openChapter} onOpenModule={openModule} />);
    const activity = await screen.findByLabelText("最近编辑");

    const chapterButton = within(activity).getByRole("button", { name: /打开章节：第十二章 山门之变/ });
    fireEvent.click(chapterButton);
    expect(openChapter).toHaveBeenCalledWith("ch-12");

    const personButton = within(activity).getByRole("button", { name: /打开人物档案，不定位具体条目/ });
    expect(personButton.getAttribute("data-tip")).toContain("仅切换模块，不定位具体条目");
    fireEvent.click(personButton);
    expect(openModule).toHaveBeenCalledWith("characters");
  });
});
