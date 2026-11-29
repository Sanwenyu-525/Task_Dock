/**
 * @vitest-environment jsdom
 */
//! 小说概览（第五轮）：按效果图重构后的结构、真实口径（字数/目标/卷章/最近编辑）、
//! 「下一步重点」数据来源、空书与错误降级，以及切项目时旧统计不得回写。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelProjectGoalSave: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { NovelOverviewSummary } from "./NovelOverviewSummary";
import type { NovelChapterSummary, NovelOverviewStats } from "./types";
import type { NovelStoryBrief } from "./storyPlanning";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function stats(input: Partial<NovelOverviewStats> = {}): NovelOverviewStats {
  return {
    volumes: 2,
    chapters: 12,
    words: 345_678,
    characters: 18,
    locations: 7,
    worldviews: 24,
    recentChapters: 3,
    recentWords: 12_000,
    lastChapter: {
      chapterId: "ch-12",
      title: "第十二章 山门之变",
      volumeTitle: "第二卷 深空迷航",
      wordCount: 4321,
      updatedAt: "2026-11-22T21:30:00+08:00",
    },
    targetWords: null,
    targetUpdatedAt: null,
    ...input,
  };
}

function chapters(): NovelChapterSummary[] {
  return [
    {
      id: "ch-12",
      projectId: "p1",
      volumeId: "v2",
      title: "第十二章 山门之变",
      wordCount: 4321,
      sortOrder: 12,
      createdAt: "2026-11-20T10:00:00+08:00",
      updatedAt: "2026-11-22T21:30:00+08:00",
    },
    {
      id: "ch-11",
      projectId: "p1",
      volumeId: "v2",
      title: "第十一章 夜谈",
      wordCount: 3890,
      sortOrder: 11,
      createdAt: "2026-11-18T10:00:00+08:00",
      updatedAt: "2026-11-21T20:00:00+08:00",
    },
    {
      id: "ch-02",
      projectId: "p1",
      volumeId: "v1",
      title: "第二章 入山",
      wordCount: 0,
      sortOrder: 2,
      createdAt: "2026-11-10T10:00:00+08:00",
      updatedAt: "2026-11-19T19:00:00+08:00",
    },
  ];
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

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(stats());
  api.novelProjectGoalSave.mockResolvedValue({ ok: true });
  api.novelChapterList.mockResolvedValue({ chapters: chapters() });
  api.novelVolumeList.mockResolvedValue({
    volumes: [
      { id: "v1", projectId: "p1", title: "第一卷 启航之章", sortOrder: 1 },
      { id: "v2", projectId: "p1", title: "第二卷 深空迷航", sortOrder: 2 },
    ],
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: brief(),
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelCharacterList.mockResolvedValue({
    characters: [
      {
        id: "c1",
        projectId: "p1",
        name: "林澈",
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
      },
    ],
  });
  api.novelWorldviewList.mockResolvedValue({
    entries: [
      {
        id: "w1",
        projectId: "p1",
        kind: "faction",
        name: "深空联盟",
        description: "",
        tags: [],
        sortOrder: 1,
        createdAt: "2026-11-10T10:00:00+08:00",
        updatedAt: "2026-11-24T09:00:00+08:00",
      },
    ],
    total: 1,
  });
  api.novelTimelineSnapshot.mockResolvedValue({
    events: [
      {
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
      },
    ],
    relations: [],
    presentations: [],
    eventLinks: [],
  });
});

afterEach(() => cleanup());

describe("NovelOverviewSummary（第五轮概览）", () => {
  it("展示书名 / 题材 / 全书指标 / 卷章结构与最近编辑", async () => {
    render(
      <NovelOverviewSummary projectId="p1" projectName="最后一种打法" archived={false} onOpenManuscript={vi.fn()} />,
    );

    expect(await screen.findByText("《最后一种打法》")).toBeTruthy();
    expect(await screen.findByText("关于一群少年在球场上追赶自我、面对现实、突破极限的成长故事。")).toBeTruthy();
    expect(screen.getByText("校园")).toBeTruthy();

    const summary = screen.getByLabelText("全书数据摘要");
    const statValue = (testId: string) =>
      (screen.getByTestId(testId).querySelector(".ui-data-card__value")?.textContent ?? "").replace(/\s+/g, "");
    expect(statValue("novel-stat-words")).toBe("345,678字");
    expect(statValue("novel-stat-chapters")).toBe("12章"); // 总章节
    expect(statValue("novel-stat-characters")).toBe("18人"); // 人物
    expect(statValue("novel-stat-worldviews")).toBe("24条"); // 世界观
    expect(statValue("novel-stat-volumes")).toBe("2卷");
    // 统计区统一使用 DataCard：五张卡都在同一个数据摘要区内。
    expect(within(summary).getAllByTestId(/^novel-stat-/)).toHaveLength(5);

    const structure = screen.getByLabelText("卷章结构");
    expect(within(structure).getByText("第一卷 启航之章")).toBeTruthy();
    expect(within(structure).getByText("第二卷 深空迷航")).toBeTruthy();
    expect(await within(structure).findByText("第十二章 山门之变")).toBeTruthy();

    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("人物：林澈")).toBeTruthy();
    expect(await within(activity).findByText("世界观：深空联盟")).toBeTruthy();
    expect(await within(activity).findByText("时间线：深空会议")).toBeTruthy();
    // 非章节行原型不显示右值；右值只留给章节字数。
    const personRow = within(activity).getByText("人物：林澈").closest("button");
    expect(personRow!.querySelector(".novel-ov-activity-right")?.textContent ?? "").toBe("");
  });

  it("继续写作把真实最近章节的 chapterId 交给外层", async () => {
    const open = vi.fn();
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={open} />);
    await screen.findByText("《未命名作品》");
    fireEvent.click(screen.getByRole("button", { name: /打开正文/ }));
    expect(open).toHaveBeenCalledWith("ch-12");
  });

  it("没有最近章节：开始写作不带章节 ID（由正文走默认选择）", async () => {
    api.novelOverviewStats.mockResolvedValue(stats({ lastChapter: null, chapters: 0 }));
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    const open = vi.fn();
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={open} />);
    fireEvent.click(await screen.findByRole("button", { name: /开始写作/ }));
    expect(open.mock.calls[0]).toEqual([]);
  });

  it("未设置目标不显示完成率，只提示未设置", async () => {
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    expect(screen.getByText("未设置目标，设置后才显示完成率")).toBeTruthy();
    expect(screen.queryByRole("progressbar", { name: "全书目标完成率" })).toBeNull();
    expect(screen.getByRole("button", { name: "设置目标" })).toBeTruthy();
  });

  it("设置目标后显示目标、完成率与进度条，保存后重新取数", async () => {
    api.novelOverviewStats
      .mockResolvedValueOnce(stats())
      .mockResolvedValueOnce(stats({ targetWords: 500_000, targetUpdatedAt: "2026-11-23T10:00:00+08:00" }));
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    fireEvent.click(screen.getByRole("button", { name: "设置目标" }));
    const input = screen.getByLabelText("全书目标字数") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "500000" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));

    await waitFor(() => expect(api.novelProjectGoalSave).toHaveBeenCalledWith("p1", 500000));
    // 345,678 / 500,000 ≈ 69.1%
    await waitFor(() => expect(screen.getAllByText("69.1%").length).toBeGreaterThan(0));
    expect(
      screen.getByRole("progressbar", { name: "全书目标完成率" }).getAttribute("aria-valuenow"),
    ).toBe("69");
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("非法目标字数在前端就被拦下，不发起写入", async () => {
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);
    fireEvent.click(screen.getByRole("button", { name: "设置目标" }));

    fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/目标字数/));
    expect(api.novelProjectGoalSave).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText("全书目标字数"), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("1 ~ 5000 万"));
    expect(api.novelProjectGoalSave).not.toHaveBeenCalled();
  });

  it("归档项目不提供目标编辑入口，快速操作全部禁用", async () => {
    render(<NovelOverviewSummary projectId="p1" archived onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);
    expect(screen.queryByRole("button", { name: "设置目标" })).toBeNull();
    expect(screen.getByText(/项目已归档，统计数据只读/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "前往正文创作" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "前往人物档案" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("快速操作使用「前往」语义并被壳层模块导航承接，不假装进入创建态", async () => {
    const openModule = vi.fn();
    render(
      <NovelOverviewSummary
        projectId="p1"
        archived={false}
        onOpenManuscript={vi.fn()}
        onOpenModule={openModule}
      />,
    );
    await screen.findByText(/345,678/);

    const targets = [
      ["前往正文创作", "manuscript"],
      ["前往人物档案", "characters"],
      ["前往世界观设定", "worldview"],
      ["前往时间线", "timeline"],
    ] as const;
    // 诚实文案：不再写「新建 X」误导用户以为已打开创建表单。
    for (const old of ["新建章节", "新建人物", "新建设定", "新建事件"]) {
      expect(screen.queryByRole("button", { name: old })).toBeNull();
    }
    for (const [label, moduleId] of targets) {
      fireEvent.click(screen.getByRole("button", { name: label }));
      expect(openModule).toHaveBeenCalledWith(moduleId);
    }
  });

  it("全新项目显示一个完整引导，统计显示真实 0 而不是伪造内容", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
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
    api.novelTimelineSnapshot.mockResolvedValue({
      events: [],
      relations: [],
      presentations: [],
      eventLinks: [],
    });
    api.novelOverviewStats.mockResolvedValue(
      stats({
        volumes: 0,
        chapters: 0,
        words: 0,
        characters: 0,
        locations: 0,
        worldviews: 0,
        recentChapters: 0,
        recentWords: 0,
        lastChapter: null,
      }),
    );
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);

    const onboarding = await screen.findByTestId("novel-overview-onboarding");
    expect(within(onboarding).getByText("从第一章开始，让这本书立起来")).toBeTruthy();
    expect(within(onboarding).getByRole("button", { name: /去写第一章/ })).toBeTruthy();
    expect(within(onboarding).getByRole("button", { name: /建立第一位人物/ })).toBeTruthy();
    // 只有一个完整引导：不再同时堆「还没有章节 / 卷章 / 资料变更」多块空态。
    expect(screen.queryByText("还没有章节")).toBeNull();
    expect(screen.queryByLabelText("卷章结构")).toBeNull();
    // 真实 0 照实显示。
    const statValue = screen.getByTestId("novel-stat-words").querySelector(".ui-data-card__value");
    expect((statValue?.textContent ?? "").replace(/\s+/g, "")).toBe("0字");
  });

  it("只有章节为空、其它资料已存在时保留分区空态，不误判为全新项目", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelOverviewStats.mockResolvedValue(
      stats({ volumes: 0, chapters: 0, words: 0, lastChapter: null }),
    );
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);

    expect(await screen.findByText("还没有章节")).toBeTruthy();
    const structure = screen.getByLabelText("卷章结构");
    expect(within(structure).getByText(/还没有卷章/)).toBeTruthy();
    expect(screen.queryByTestId("novel-overview-onboarding")).toBeNull();
  });

  it("章节明细失败时统计照常展示，只把卷章结构与最近编辑降级", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节表读取失败"));
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    await waitFor(() => expect(screen.getByText(/章节 \/ 分卷明细读取失败/)).toBeTruthy());
    // 最近编辑仍回退到 stats.lastChapter，不显示成空书。
    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("第十二章 山门之变")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("统计读取失败保留旧统计并给重试，不显示成 0", async () => {
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);
    await screen.findByText(/345,678/);

    api.novelOverviewStats.mockRejectedValueOnce(new Error("数据库忙"));
    fireEvent.click(screen.getByRole("button", { name: "刷新小说统计" }));

    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("数据库忙"));
    expect(screen.getAllByText(/345,678/).length).toBeGreaterThan(0);
  });

  it("写作事项存在时优先作为「下一步重点」，点击进入事项模块", async () => {
    const openModule = vi.fn();
    render(
      <NovelOverviewSummary
        projectId="p1"
        archived={false}
        items={[
          { id: "it1", title: "完成第 2 卷修订", stage: "第二卷", status: "doing" },
          { id: "it2", title: "补充主角弧光", status: "todo" },
          { id: "it3", title: "整理时间线事件", status: "done" },
        ]}
        onOpenManuscript={vi.fn()}
        onOpenModule={openModule}
      />,
    );

    expect(await screen.findByText("完成第 2 卷修订")).toBeTruthy();
    expect(screen.getByText("整理时间线事件")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开写作事项：完成第 2 卷修订" }));
    expect(openModule).toHaveBeenCalledWith("items");
  });

  it("没有写作事项时按真实数据生成下一步建议（不伪造任务）", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelVolumeList.mockResolvedValue({ volumes: [] });
    api.novelOverviewStats.mockResolvedValue(
      stats({ volumes: 0, chapters: 0, words: 0, lastChapter: null, targetWords: null, characters: 0, worldviews: 0 }),
    );
    render(<NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />);

    const focus = await screen.findByLabelText("下一步重点");
    expect(await within(focus).findByText("写下第一章正文")).toBeTruthy();
    expect(within(focus).getByText("设置全书目标字数")).toBeTruthy();
    expect(within(focus).getByText("建立第一位人物档案")).toBeTruthy();
  });

  it("切换项目时旧项目在途统计不得写回", async () => {
    const pendingP1 = deferred<NovelOverviewStats>();
    api.novelOverviewStats.mockReturnValueOnce(pendingP1.promise);
    const view = render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );

    api.novelOverviewStats.mockResolvedValueOnce(
      stats({ words: 1000, chapters: 1, lastChapter: null }),
    );
    view.rerender(
      <NovelOverviewSummary projectId="p2" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await waitFor(() => expect(screen.getAllByText(/1,000/).length).toBeGreaterThan(0));

    pendingP1.resolve(stats({ words: 345_678 }));
    await waitFor(() => expect(screen.queryByText(/345,678/)).toBeNull());
    expect(screen.getAllByText(/1,000/).length).toBeGreaterThan(0);
  });

  it("最近编辑按 updated 倒序取小批量人物 / 世界观候选（order=updated, limit=20）", async () => {
    render(
      <NovelOverviewSummary projectId="p1" projectName="最后一种打法" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findByText("《最后一种打法》");

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, {
        order: "updated",
        limit: 20,
      });
      expect(api.novelWorldviewList).toHaveBeenCalledWith("p1", null, null, {
        order: "updated",
        limit: 20,
      });
    });
  });

  it("晚创建但最近修改的人物 / 世界观条目能进入最近编辑（不被最早创建的前 200 条挡住）", async () => {
    api.novelCharacterList.mockResolvedValue({
      characters: [
        {
          id: "c-late",
          projectId: "p1",
          name: "沈星",
          aliases: "",
          intro: "后来加入的队员",
          appearance: "",
          background: "",
          motivation: "",
          faction: "",
          status: "active",
          notes: "",
          tags: [],
          sortOrder: 99,
          createdAt: "2026-11-26T09:00:00+08:00",
          updatedAt: "2026-11-27T22:40:00+08:00",
        },
      ],
      total: 1,
      limit: 20,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [
        {
          id: "w-late",
          projectId: "p1",
          kind: "location",
          name: "旧体育馆",
          description: "",
          tags: [],
          sortOrder: 99,
          createdAt: "2026-11-26T09:00:00+08:00",
          updatedAt: "2026-11-27T22:50:00+08:00",
        },
      ],
      total: 1,
      filteredTotal: 1,
      limit: 20,
      offset: 0,
      truncated: false,
      kindCounts: { total: 1, location: 1, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
    });

    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );

    const activity = screen.getByLabelText("最近编辑");
    expect(await within(activity).findByText("人物：沈星")).toBeTruthy();
    expect(await within(activity).findByText("世界观：旧体育馆")).toBeTruthy();
  });

  it("人物 / 世界观正常返回空不算读取失败，不显示部分缺失警告", async () => {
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

    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findByText(/345,678/);
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalled());

    expect(screen.queryByText(/部分资料未读取/)).toBeNull();
  });

  it("人物档案读取失败时标注部分缺失、不显示 0 条，章节记录仍正常", async () => {
    api.novelCharacterList.mockRejectedValueOnce(new Error("人物表读取失败"));
    render(
      <NovelOverviewSummary projectId="p1" archived={false} onOpenManuscript={vi.fn()} />,
    );
    await screen.findByText(/345,678/);

    const activity = screen.getByLabelText("最近编辑");
    // 章节快照记录不受人物源失败影响。
    expect(await within(activity).findByText("第十二章 山门之变")).toBeTruthy();
    await waitFor(() =>
      expect(within(activity).getByText(/部分资料未读取（人物档案）/)).toBeTruthy(),
    );
    // 失败不得被渲染成「0 条」之类的假总数。
    expect(within(activity).queryByText(/0 条/)).toBeNull();
  });
});
