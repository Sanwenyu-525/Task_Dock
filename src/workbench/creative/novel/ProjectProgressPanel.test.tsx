/**
 * @vitest-environment jsdom
 */
//! 小说「项目推进 / 项目总览」面板测试：真实派生口径、未接入入口禁用、
//! 空态 / 失败重试 / 归档只读、正文不含原型示例数字。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM；按项目约定用 `.disabled` 断言。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelOverviewStats: vi.fn(),
  novelChapterList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ProjectProgressPanel } from "./ProjectProgressPanel";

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
  wordCount: 12000,
  sortOrder: 0,
  createdAt: "2026-01-12T18:03:00+00:00",
  updatedAt: "2026-01-12T18:03:00+00:00",
};
const chapterB = {
  ...chapterA,
  id: "ch-b",
  title: "空写的章节",
  wordCount: 0,
  sortOrder: 1,
};
const chapterC = {
  ...chapterA,
  id: "ch-c",
  title: "加时赛",
  wordCount: 8000,
  sortOrder: 2,
};

const statsWithGoal = {
  volumes: 1,
  chapters: 3,
  words: 20000,
  characters: 0,
  locations: 0,
  worldviews: 0,
  recentChapters: 2,
  recentWords: 1230,
  lastChapter: {
    chapterId: "ch-c",
    title: "加时赛",
    volumeTitle: "重新集结",
    wordCount: 8000,
    updatedAt: "2026-01-26T19:20:00+00:00",
  },
  targetWords: 300000,
  targetUpdatedAt: "2026-01-01T00:00:00+00:00",
};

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
});

afterEach(() => cleanup());

describe("ProjectProgressPanel", () => {
  it("设置了目标字数时，正文进度百分比来自真实除法", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    // 20,000 / 300,000 ≈ 6.7%，四舍五入 7%；不出现原型示例的 71%。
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
    expect(screen.getByText("未设置全书目标")).toBeTruthy();
  });

  it("章节完成按字数 > 0 统计，分母为章节总数", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    // 3 章中 2 章有正文 → 2 / 3；2/3 ≈ 67%。
    expect(chapterCard.textContent).toContain("2 / 3 章");
    expect(chapterCard.textContent).toContain("完成 67%");
    expect(chapterCard.textContent).toContain("按章节字数 > 0 统计");
  });

  it("章节读取失败只降级章节卡，正文与场景仍展示并可局部重试", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节库忙"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    // 主统计与场景不受章节失败影响。
    const wordCard = screen.getByText("正文进度").closest(".ui-data-card") as HTMLElement;
    expect(wordCard.textContent).toContain("20,000 / 300,000 字");
    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.textContent).toContain("5 个");

    const chapterCard = screen.getByText("章节完成").closest(".ui-data-card") as HTMLElement;
    expect(chapterCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(chapterCard.textContent).toContain("章节数据读取失败：章节库忙");
    // 局部失败不升级成整页错误。
    expect(screen.queryByRole("alert")).toBeNull();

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
    expect(screen.queryByRole("alert")).toBeNull();

    api.novelScenePlanningSnapshot.mockResolvedValue({
      scenes: [{ id: "s1" }, { id: "s2" }],
      links: [],
    });
    fireEvent.click(within(sceneCard).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(sceneCard.textContent).toContain("2 个"));
    expect(sceneCard.textContent).not.toContain("场景数据读取失败");
  });

  it("四项指标统一为 DataCard，任务完成缺失显示「—」而不是 0", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    expect(document.querySelectorAll(".ui-data-card")).toHaveLength(4);
    const taskCard = screen.getByText("任务完成").closest(".ui-data-card") as HTMLElement;
    expect(taskCard.querySelector(".ui-data-card__value")?.textContent).toBe("—");
    expect(taskCard.textContent).toContain("尚未接入");
    expect(taskCard.textContent).not.toContain("0 /");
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

  it("未接入区块显式标注未接入，且没有可点击的启用按钮", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);

    expect(buttonByName(/新建任务/).disabled).toBe(true);
    expect(buttonByName(/更多/).disabled).toBe(true);
    expect(buttonByName(/新建里程碑/).disabled).toBe(true);
    expect(buttonByName(/查看详情/).disabled).toBe(true);
    expect(buttonByName(/全部记录/).disabled).toBe(true);

    expect(screen.getAllByText("未接入").length).toBeGreaterThan(0);

    // 待接入卡片内不得存在启用状态的按钮。
    const enabledButtons = screen
      .getAllByRole("button")
      .filter((button) => !(button as HTMLButtonElement).disabled);
    expect(enabledButtons).toHaveLength(0);
  });

  it("场景总数来自场景规划快照，不编造分母与完成率", async () => {
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    const sceneCard = screen.getByText("场景总数").closest(".ui-data-card") as HTMLElement;
    expect(sceneCard.textContent).toContain("5 个");
    expect(sceneCard.textContent).toContain("来自场景规划快照");
    expect(sceneCard.textContent).not.toContain("/");
  });

  it("空项目只展示空态，不渲染 0 值卡片与未接入区块", async () => {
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
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByText("还没有可汇总的项目进展")).toBeTruthy();
    expect(screen.queryByText("开学的风")).toBeNull();
    // 空项目不再同时铺一整套 0 数据卡与「未接入」块。
    expect(screen.queryByTestId("progress-words")).toBeNull();
    expect(screen.queryByTestId("progress-chapters")).toBeNull();
    expect(screen.queryByTestId("progress-scenes")).toBeNull();
    expect(screen.queryByTestId("progress-tasks")).toBeNull();
    expect(screen.queryByText("项目阶段")).toBeNull();
    expect(screen.queryByText("创作计划（甘特视图）")).toBeNull();
    expect(screen.queryByText("写作统计")).toBeNull();
    // 页头操作与空态以外不出现「未接入」块（页头按钮自身仍标注未接入）。
    expect(screen.queryByRole("article", { name: "里程碑" })).toBeNull();

    // 只有一个完整引导：主操作去正文，次操作去人物档案。
    fireEvent.click(screen.getByRole("button", { name: "前往正文创建章节" }));
    expect(base.switchModule).toHaveBeenCalledWith("manuscript");
    fireEvent.click(screen.getByRole("button", { name: "去人物档案" }));
    expect(base.switchModule).toHaveBeenCalledWith("characters");
  });

  it("主数据读取失败时可见错误与重试，重试后重新加载", async () => {
    api.novelOverviewStats.mockRejectedValue(new Error("数据库不可用"));
    render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByText(/数据库不可用/)).toBeTruthy();

    api.novelOverviewStats.mockResolvedValue(statsWithGoal);
    fireEvent.click(buttonByName("重试"));

    await screen.findAllByText(/加时赛/);
    expect(api.novelOverviewStats).toHaveBeenCalledTimes(2);
  });

  it("归档项目展示只读横幅，写入口保持禁用", async () => {
    render(<ProjectProgressPanel {...base} archived onNotice={vi.fn()} />);

    await screen.findAllByText(/加时赛/);
    // 未接入小卡也是 role=status，取只读横幅需按文案区分。
    const statusTexts = screen.getAllByRole("status").map((node) => node.textContent ?? "");
    expect(statusTexts.some((text) => text.includes("只读"))).toBe(true);
    expect(buttonByName(/新建任务/).disabled).toBe(true);
    expect(buttonByName(/新建里程碑/).disabled).toBe(true);
    expect(buttonByName(/查看详情/).disabled).toBe(true);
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
    // 原型示例百分比 68 / 71 / 64 / 73 / 75 不得作为派生结果出现。
    expect(body).not.toMatch(/\b(68|71|64|73|75)%/);
  });
});

// ── 切项目不残留旧项目统计（P2）────────────────────────────────────────
describe("ProjectProgressPanel 项目切换", () => {
  it("新项目读取失败时展示错误，不把旧项目统计留在新项目页", async () => {
    const view = render(<ProjectProgressPanel {...base} archived={false} onNotice={vi.fn()} />);
    await screen.findAllByText(/加时赛/);

    api.novelOverviewStats.mockRejectedValueOnce(new Error("新项目读取失败"));
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
    view.rerender(
      <ProjectProgressPanel {...base} projectId="p2" archived={false} onNotice={vi.fn()} />,
    );

    expect(await screen.findByText(/新项目读取失败/)).toBeTruthy();
    expect(screen.queryByText(/20,000/)).toBeNull();
    expect(screen.queryByText(/加时赛/)).toBeNull();
    expect(screen.queryByRole("article", { name: "正文进度" })).toBeNull();
  });
});
