/**
 * @vitest-environment jsdom
 */
//! 小说「项目推进 / 项目总览」面板测试：真实派生口径、计划摘要只读、事项统计、
//! 空态 / 首载失败 / 后台刷新失败 / 局部降级 / 归档只读、切项目不残留。
//! 只 mock 本目录 IPC 包装层与既有桥接包装（事项 / 计划快照链路），不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelChapterList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
}));

const bridgeApi = vi.hoisted(() => ({
  workspaceItemList: vi.fn(),
  projectHubGetProject: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("../../../lib/bridge", () => bridgeApi);
// 日历的读取、设置和删除由专项测试覆盖；旧统计用例保持原有关注范围。
vi.mock("./writingActivityIpc", () => ({
  novelWritingActivityGet: vi.fn().mockRejectedValue(new Error("Command novel_writing_activity_get not found")),
  novelWritingActivitySettingsSave: vi.fn(),
  novelWritingActivityClear: vi.fn(),
}));

import { ProjectProgressPanel } from "./ProjectProgressPanel";

import {
  base, chapterA, chapterB, chapterC, statsWithGoal, itemDone, itemDoing,
  itemArchived, planFixture, emptyPlanFixture,
} from "./projectProgressTestFixtures";

function buttonByName(name: RegExp | string): HTMLButtonElement {
  return screen.getByRole("button", { name }) as HTMLButtonElement;
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelOverviewStats.mockResolvedValue(statsWithGoal);
  api.novelChapterList.mockResolvedValue({ chapters: [chapterA, chapterB, chapterC] });
  api.novelScenePlanningSnapshot.mockResolvedValue({
    scenes: [{ id: "s1" }, { id: "s2" }, { id: "s3" }, { id: "s4" }, { id: "s5" }],
    links: [],
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: { genre: ["体育", "青春"] },
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  bridgeApi.workspaceItemList.mockResolvedValue({ items: [itemDone, itemDoing, itemArchived] });
  bridgeApi.projectHubGetProject.mockResolvedValue(planFixture);
});

afterEach(() => cleanup());

describe("ProjectProgressPanel 真实派生口径", () => {
  it("设置了目标字数时，正文进度百分比来自真实除法", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const wordCard = screen.getByText("正文进度").closest(".ui-data-card") as HTMLElement;
    await waitFor(() => {
      expect(wordCard.textContent).toContain("完成 7%");
    });
    expect(wordCard.textContent).toContain("20,000 / 300,000 字");
  });

  it("未设置全书目标时不算正文完成率，也不出现假百分比", async () => {
    api.novelOverviewStats.mockResolvedValue({ ...statsWithGoal, targetWords: null });
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const wordCard = screen.getByText("正文进度").closest(".ui-data-card") as HTMLElement;
    expect(wordCard.textContent).not.toContain("%");
    expect(wordCard.textContent).toContain("未设置全书目标，暂不计算完成率");
  });

  it("章节完成按字数 > 0 统计，分母为章节总数", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.textContent).toContain("2 / 3 章");
    expect(chapterCard.textContent).toContain("完成 67%");
    expect(chapterCard.textContent).toContain("按章节字数 > 0 统计");
  });

  it("章节列表被截断时不把已返回章节当作全书完成率", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [chapterA, chapterC], truncated: true });
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    const chapterCard = await screen.findByTestId("progress-chapters");
    expect(await within(chapterCard).findByText("章节列表未完整返回，暂不统计全书章节完成率")).toBeTruthy();
    expect(chapterCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(chapterCard.textContent).not.toContain("2 / 2 章");
    expect(chapterCard.textContent).not.toContain("%");
    expect(within(chapterCard).queryByRole("progressbar")).toBeNull();
    expect(within(chapterCard).getByRole("button", { name: "查看正文" })).toBeTruthy();
    expect(await within(screen.getByTestId("progress-words")).findByText(/完成 7%/)).toBeTruthy();
  });

  it("场景总数来自场景规划快照，不编造分母与完成率", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.textContent).toContain("5 个");
    expect(sceneCard.textContent).toContain("来自场景规划快照");
    expect(sceneCard.textContent).not.toContain("/");
  });

  it("写作事项统计已完成 / 进行中事项，归档事项不计入分母", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const itemCard = screen.getByText("写作事项").closest(".ui-data-card") as HTMLElement;
    expect(itemCard.querySelector(".ui-data-card__value")?.textContent).toBe("1 / 2");
    expect(itemCard.textContent).toContain("不含已归档");
    fireEvent.click(within(itemCard).getByRole("button", { name: "查看事项" }));
    expect(base.switchModule).toHaveBeenCalledWith("items");
  });

  it("近 7 天更新按口径展示字数与章节数，不写本周新增或环比", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    expect(screen.getByText("近 7 天更新字数")).toBeTruthy();
    expect(screen.getByText("近 7 天更新章节")).toBeTruthy();
    expect(screen.getByText(/1,230 字/)).toBeTruthy();
    expect(screen.getByText(/2 章/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("本周新增");
    expect(document.body.textContent).not.toContain("+24%");
    expect(document.body.textContent).not.toContain("+18%");
  });
});

describe("ProjectProgressPanel 局部失败降级", () => {
  it("章节读取失败只降级章节卡，正文与场景仍展示并可局部重试", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节库忙"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const wordCard = screen.getByText("正文进度").closest(".ui-data-card") as HTMLElement;
    expect(wordCard.textContent).toContain("20,000 / 300,000 字");
    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.textContent).toContain("5 个");

    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(chapterCard.textContent).toContain("章节数据读取失败：章节库忙");

    api.novelChapterList.mockResolvedValue({ chapters: [chapterA, chapterB, chapterC] });
    fireEvent.click(within(chapterCard).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(chapterCard.textContent).toContain("2 / 3 章"));
    expect(chapterCard.textContent).not.toContain("章节数据读取失败");
  });

  it("场景读取失败只降级场景卡，章节与正文仍展示并可局部重试", async () => {
    api.novelScenePlanningSnapshot.mockRejectedValueOnce(new Error("场景库忙"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.textContent).toContain("2 / 3 章");

    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(sceneCard.textContent).toContain("场景数据读取失败：场景库忙");

    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [{ id: "s1" }, { id: "s2" }], links: [] });
    fireEvent.click(within(sceneCard).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(sceneCard.textContent).toContain("2 个"));
    expect(sceneCard.textContent).not.toContain("场景数据读取失败");
  });

  it("事项读取失败显示「—」而不是 0，可局部重试", async () => {
    bridgeApi.workspaceItemList.mockRejectedValueOnce(new Error("事项库忙"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const itemCard = screen.getByText("写作事项").closest(".ui-data-card") as HTMLElement;
    expect(itemCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(itemCard.textContent).toContain("事项数据读取失败：事项库忙");
    expect(itemCard.textContent).not.toContain("0 /");

    bridgeApi.workspaceItemList.mockResolvedValue({ items: [itemDone, itemDoing, itemArchived] });
    fireEvent.click(within(itemCard).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(itemCard.textContent).toContain("1 / 2"));
  });

  it("计划摘要读取失败只降级摘要面板，主统计仍展示并可局部重试", async () => {
    bridgeApi.projectHubGetProject.mockRejectedValueOnce(new Error("计划库忙"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const wordCard = screen.getByText("正文进度").closest(".ui-data-card") as HTMLElement;
    expect(wordCard.textContent).toContain("20,000 / 300,000 字");

    const planPanel = screen.getByTestId("progress-plan");
    expect(planPanel.textContent).toContain("计划摘要读取失败");
    expect(planPanel.textContent).toContain("计划库忙");

    bridgeApi.projectHubGetProject.mockResolvedValue(planFixture);
    fireEvent.click(within(planPanel).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(planPanel.textContent).toContain("构思阶段"));
  });

  it.each([
    ["快照为空", null, false],
    ["未填写企划", { brief: null, nodes: [], plotlines: [], nodePlotlines: [] }, true],
    ["未填写题材", { brief: { genre: [] }, nodes: [], plotlines: [], nodePlotlines: [] }, true],
    ["快照缺少企划字段", {}, false],
    ["题材类型错误", { brief: { genre: "体育" } }, false],
    ["IPC 拒绝", new Error("企划库忙"), false],
  ])("题材%s时区分未填写与失败，其他空辅助来源局部降级", async (_name, snapshot, isEmpty) => {
    api.novelChapterList.mockResolvedValue(null);
    api.novelScenePlanningSnapshot.mockResolvedValue(null);
    if (snapshot instanceof Error) api.novelStoryPlanningSnapshot.mockRejectedValue(snapshot);
    else api.novelStoryPlanningSnapshot.mockResolvedValue(snapshot);
    bridgeApi.workspaceItemList.mockResolvedValue(null);
    bridgeApi.projectHubGetProject.mockResolvedValue(null);

    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    // 主统计区域不被连带吞掉；不出现页面级首载错误横幅。
    expect((await screen.findAllByText(/20,000 \/ 300,000 字/)).length).toBeGreaterThan(0);
    expect(document.querySelector(".novel-load-error")).toBeNull();

    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.textContent).toContain("章节数据返回为空");
    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.textContent).toContain("场景数据返回为空");
    const itemCard = screen.getByText("写作事项").closest(".ui-data-card") as HTMLElement;
    expect(itemCard.textContent).toContain("事项数据返回为空");

    const planPanel = screen.getByTestId("progress-plan");
    expect(planPanel.textContent).toContain("计划快照返回为空");
    const genreRegion = document.querySelector(".novel-prog-hero-genre") as HTMLElement;
    if (isEmpty) {
      expect(genreRegion.textContent).toBe("题材暂未提供");
      expect(within(genreRegion).queryByRole("button", { name: "重试" })).toBeNull();
    } else {
      expect(genreRegion.textContent).toContain("题材读取失败");
      api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
      fireEvent.click(within(genreRegion).getByRole("button", { name: "重试" }));
      await waitFor(() => expect(genreRegion.textContent).toBe("题材暂未提供"));
    }
  });
});

describe("ProjectProgressPanel 计划摘要（只读）", () => {
  it("展示阶段 / 里程碑 / 功能 / 交付物真实汇总，并提供前往项目管理的真实导航", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const planPanel = screen.getByTestId("progress-plan");
    expect(planPanel.textContent).toContain("阶段 1 · 里程碑 1 · 功能 1/2 · 交付物 1/1");
    expect(planPanel.textContent).toContain("构思阶段");
    expect(planPanel.textContent).toContain("完成大纲");
    expect(planPanel.textContent).toContain("任务 1/3 · 功能 1/2");

    fireEvent.click(buttonByName("前往项目管理"));
    expect(base.switchModule).toHaveBeenCalledWith("projectManagement");
  });

  it("项目没有计划记录时展示无数据引导，不伪造阶段或里程碑", async () => {
    bridgeApi.projectHubGetProject.mockResolvedValue(emptyPlanFixture);
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const planPanel = screen.getByTestId("progress-plan");
    expect(planPanel.textContent).toContain("当前项目还没有阶段、里程碑或交付物记录");
    expect(planPanel.textContent).not.toContain("构思阶段");

    // 面板头部与无数据引导两处「前往项目管理」入口都走同一真实导航事务。
    const pmButtons = within(planPanel).getAllByRole("button", { name: "前往项目管理" });
    expect(pmButtons).toHaveLength(2);
    for (const pmButton of pmButtons) {
      fireEvent.click(pmButton);
    }
    expect(base.switchModule).toHaveBeenCalledWith("projectManagement");
  });
});

describe("ProjectProgressPanel 首载与后台刷新", () => {
  it.each([new Error("数据库不可用"), new Error("主库不可用"), null])("主数据首次读取失败（%s）时保留框架与辅助请求，可重试", async (result) => {
    if (result instanceof Error) api.novelOverviewStats.mockRejectedValue(result);
    else api.novelOverviewStats.mockResolvedValue(result);
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(result instanceof Error ? result.message : "项目统计返回为空")).toBeTruthy();
    // 辅助来源仍被请求；其失败被隔离在各自区域，不把整页打成白屏。
    expect(api.novelChapterList).toHaveBeenCalled();
    expect(api.novelScenePlanningSnapshot).toHaveBeenCalled();
    expect(api.novelStoryPlanningSnapshot).toHaveBeenCalled();
    expect(bridgeApi.workspaceItemList).toHaveBeenCalled();
    expect(bridgeApi.projectHubGetProject).toHaveBeenCalled();
    // 面板框架仍在，不是渲染期崩溃留下的空白页。
    expect(screen.getByText("项目推进")).toBeTruthy();
    api.novelOverviewStats.mockResolvedValue(statsWithGoal);
    fireEvent.click(buttonByName("重试"));
    await screen.findAllByText(/加时赛/);
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("后台刷新失败保留旧数据，以 stale-error 提示且不升级为 alert", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findAllByText(/加时赛/);

    api.novelOverviewStats.mockRejectedValueOnce(new Error("刷新又失败了"));
    fireEvent.click(buttonByName("刷新"));

    await waitFor(() => {
      expect(screen.getByTestId("progress-stale-error")).toBeTruthy();
    });
    // 旧统计保留在页面上：正文字数、章节完成数、场景数仍在 DOM。
    expect(screen.getAllByText(/20,000 \/ 300,000 字/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/2 \/ 3 章/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/5 个/).length).toBeGreaterThan(0);
    // stale-error 是 status 级提示，不是 alert。
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("progress-stale-error").textContent).toContain("正在显示上次数据");
  });

  it("后台刷新失败时分区卡保留上次数值，仅挂弱化提示与重试", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findAllByText(/加时赛/);

    // 刷新轮：主统计与各辅助来源一并拒绝，模拟一次后台刷新失败。
    api.novelOverviewStats.mockRejectedValueOnce(new Error("刷新又失败了"));
    api.novelChapterList.mockRejectedValue(new Error("章节刷新忙"));
    api.novelScenePlanningSnapshot.mockRejectedValue(new Error("场景刷新忙"));
    api.novelStoryPlanningSnapshot.mockRejectedValue(new Error("题材刷新忙"));
    bridgeApi.workspaceItemList.mockRejectedValue(new Error("事项刷新忙"));
    bridgeApi.projectHubGetProject.mockRejectedValue(new Error("计划刷新忙"));
    fireEvent.click(buttonByName("刷新"));

    await waitFor(() => {
      expect(screen.getByTestId("progress-stale-error")).toBeTruthy();
    });
    // 不升级为整页 alert。
    expect(screen.queryByRole("alert")).toBeNull();

    // 分区旧数值仍在 DOM，卡片值不是「—」。
    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.querySelector(".ui-data-card__value")?.textContent).toBe("2 / 3 章");
    expect(chapterCard.textContent).toContain("本次刷新失败，显示上次数据");
    expect(chapterCard.textContent).not.toContain("章节数据读取失败");

    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.querySelector(".ui-data-card__value")?.textContent).toBe("5 个");
    expect(sceneCard.textContent).toContain("本次刷新失败，显示上次数据");

    const itemCard = screen.getByText("写作事项").closest(".ui-data-card") as HTMLElement;
    expect(itemCard.querySelector(".ui-data-card__value")?.textContent).toBe("1 / 2");
    expect(itemCard.textContent).toContain("本次刷新失败，显示上次数据");

    // 主统计字数与计划摘要旧快照同样保留。
    expect(screen.getAllByText(/20,000 \/ 300,000 字/).length).toBeGreaterThan(0);
    const planPanel = screen.getByTestId("progress-plan");
    expect(planPanel.textContent).toContain("构思阶段");
    expect(planPanel.textContent).toContain("本次刷新失败，显示上次数据");
    // 分区重试入口仍可达。
    expect(within(chapterCard).getByRole("button", { name: "重试" })).toBeTruthy();
  });

  it("空项目只展示空态引导，不渲染 0 值卡片与未提供区块", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
    api.novelOverviewStats.mockResolvedValue({
      ...statsWithGoal,
      chapters: 0,
      words: 0,
      recentChapters: 0,
      recentWords: 0,
      lastChapter: null,
    });
    bridgeApi.workspaceItemList.mockResolvedValue({ items: [] });
    bridgeApi.projectHubGetProject.mockResolvedValue(emptyPlanFixture);
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有可汇总的项目进展")).toBeTruthy();
    expect(screen.queryByText("开学的风")).toBeNull();
    expect(screen.queryByTestId("progress-words")).toBeNull();
    expect(screen.queryByTestId("progress-chapters")).toBeNull();
    expect(screen.queryByTestId("progress-scenes")).toBeNull();
    expect(screen.queryByTestId("progress-items")).toBeNull();
    expect(screen.queryByTestId("progress-plan")).toBeNull();
    expect(screen.queryByText("写作统计")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "前往正文创建章节" }));
    expect(base.switchModule).toHaveBeenCalledWith("manuscript");
    fireEvent.click(screen.getByRole("button", { name: "去人物档案" }));
    expect(base.switchModule).toHaveBeenCalledWith("characters");
  });

  it("归档项目展示只读横幅，不出现可点击的写入口", async () => {
    render(<ProjectProgressPanel {...base} archived onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const statusTexts = screen.getAllByRole("status").map((node) => node.textContent ?? "");
    expect(statusTexts.some((text) => text.includes("只读"))).toBe(true);

    const enabledWriteActions = screen
      .getAllByRole("button")
      .filter((button) => !(button as HTMLButtonElement).disabled)
      .filter((button) => /新建|删除|接受|拒绝|编辑/.test(button.textContent ?? ""));
    expect(enabledWriteActions).toHaveLength(0);
  });
});

describe("ProjectProgressPanel 项目切换", () => {
  it("新项目读取失败时展示错误，不把旧项目统计留在新项目页", async () => {
    const view = render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findAllByText(/加时赛/);

    api.novelOverviewStats.mockRejectedValueOnce(new Error("新项目读取失败"));
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
    bridgeApi.workspaceItemList.mockResolvedValue({ items: [] });
    bridgeApi.projectHubGetProject.mockResolvedValue(emptyPlanFixture);
    view.rerender(
      <ProjectProgressPanel {...base} projectId="p2" archived={false} onNotice={vi.fn()} />,
    );

    expect(await screen.findByText(/新项目读取失败/)).toBeTruthy();
    expect(screen.queryByText(/20,000/)).toBeNull();
    expect(screen.queryByText(/加时赛/)).toBeNull();
  });

  it("正文不出现原型示例数字与示例日期", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const body = document.body.textContent ?? "";
    for (const banned of [
      "12,480",
      "48,210",
      "2,496",
      "2026-03-10",
      "132",
      "96",
      "+24%",
      "+18%",
    ]) {
      expect(body).not.toContain(banned);
    }
    expect(body).not.toMatch(/\b(68|71|64|73|75)%/);
  });
});
