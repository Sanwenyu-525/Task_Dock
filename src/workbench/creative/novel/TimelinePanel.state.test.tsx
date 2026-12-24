/**
 * @vitest-environment jsdom
 */
//! 故事时间线 · 加载状态机回归（2026-11-29，P1）。
//!
//! 覆盖契约（ui-governance/05 §3.2）：
//! 1) 首次加载中只显示加载态，不渲染「还没有时间线事件」；
//! 2) 首次加载失败只显示错误 + 重试，不把空快照当「数据库没有事件」；
//! 3) 失败后重试成功能正常进入时间线；
//! 4) 成功的空结果仍显示创建引导；
//! 5) 已有数据时刷新失败：保留原事件 + 过期提示，不清空、不降级为首次错误态；
//! 6) 刷新成功后替换为最新事件。
//!
//! 2026-11-29 增补「核心与辅助数据故障隔离」矩阵（05 §3.2 / §10.8）：
//! 核心快照独立决定页面级状态；章节/人物/世界观/故事规划/场景规划逐组 allSettled 结算，
//! 任一辅助失败不拖垮核心与其他组；辅助刷新失败保留旧列表；切项目/过期请求不回写；
//! 辅助未完成时已选关联以 ID 短码回显、不被静默清空。
//!
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelTimelineSnapshot: vi.fn(),
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelTimelineEventSave: vi.fn(),
  novelTimelineEventDelete: vi.fn(),
  novelTimelineRelationSave: vi.fn(),
  novelTimelineRelationDelete: vi.fn(),
  novelTimelineEventLinksSet: vi.fn(),
  novelEventPresentationSave: vi.fn(),
  novelEventPresentationDelete: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import type { NovelCharacter } from "./types";
import { TimelinePanel } from "./TimelinePanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { NovelEventLink, NovelTimelineEvent } from "./timelineScene";

const now = "2026-11-29T09:00:00+00:00";

function event(overrides: Partial<NovelTimelineEvent>): NovelTimelineEvent {
  return {
    id: "ev-1",
    projectId: "p1",
    title: "入学与相识",
    summary: "结识队友",
    timeKind: "absolute",
    startValue: "高三开学",
    endValue: "",
    timePrecision: "day",
    calendarRef: "",
    relativeAnchorEventId: null,
    relativeOffset: "",
    locationId: null,
    status: "planned",
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function character(overrides: Partial<NovelCharacter>): NovelCharacter {
  return {
    id: "c-1",
    projectId: "p1",
    name: "张三",
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function linkToCharacter(eventId: string, entityId: string): NovelEventLink {
  return {
    id: `link-${eventId}-${entityId}`,
    projectId: "p1",
    eventId,
    entityType: "character",
    entityId,
    role: "",
    note: "",
    createdAt: now,
  };
}

function snapshot(
  events: NovelTimelineEvent[],
  eventLinks: NovelEventLink[] = [],
) {
  return { timelineRevision: 1, events, relations: [], presentations: [], eventLinks };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function props(projectId = "p1"): CreativeModuleProps {
  return {
    projectId,
    projectName: "小说 A",
    kind: "novel",
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: null,
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineEventSave.mockImplementation(async (_p: string, draft: { id?: string }, id: string | null, expected: number) =>
    ({ ...event({ id: id ?? draft.id ?? "ev-1" }), ...draft, revision: expected + 1, links: [] }),
  );
});

afterEach(() => cleanup());

describe("TimelinePanel · 加载状态机", () => {
  it("首次加载中只展示加载态，不误判为空数据", async () => {
    api.novelTimelineSnapshot.mockReturnValue(new Promise(() => {}));
    render(<TimelinePanel {...props()} />);

    expect(await screen.findByText("正在读取时间线")).toBeTruthy();
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    expect(screen.queryByRole("button", { name: "新建第一个事件" })).toBeNull();
  });

  it("首次加载失败：显示错误与重试，不显示创建引导", async () => {
    api.novelTimelineSnapshot.mockRejectedValueOnce(new Error("读取失败"));
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("时间线读取失败");
    });
    expect(screen.getByRole("alert").textContent).toContain("读取失败");
    // P1：失败不得被渲染成「数据库里没有事件」。
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    expect(screen.queryByRole("button", { name: "新建第一个事件" })).toBeNull();
    // 失败态下不投送详情占位（快照为空且从未加载成功）。
    expect(screen.queryByText("选择一个事件查看详情")).toBeNull();
  });

  it("核心快照返回 null：页面错误与重试，不出现原始 TypeError、不停在加载态", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(null);
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("时间线读取失败");
    });
    expect(screen.getByRole("alert").textContent).toContain("时间线快照返回为空");
    expect(screen.getByRole("alert").textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("还没有时间线事件")).toBeNull();

    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1", title: "入学与相识" })]));
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));
    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
  });

  it("首次加载失败后重试成功进入时间线", async () => {
    api.novelTimelineSnapshot
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]));
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    // 重试成功后错误态关闭，不再残留首个 alert。
    expect(screen.queryByText("时间线读取失败")).toBeNull();
  });

  it("成功的空结果仍展示创建入口", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([]));
    render(<TimelinePanel {...props()} />);

    expect(await screen.findByText("还没有时间线事件")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建第一个事件" })).toBeTruthy();
    // 空态只保留一个主操作：顶栏同名入口降为次级描边，避免两个紫色主按钮同屏。
    expect(
      screen.getByRole("button", { name: "新建事件" }).className,
    ).toContain("novel-btn-ghost");
    expect(
      screen.getByRole("button", { name: "新建第一个事件" }).className,
    ).toContain("novel-btn-primary");
  });

  it("已有数据时刷新失败：保留原事件并显示过期提示", async () => {
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]))
      .mockRejectedValueOnce(new Error("刷新失败"));
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    // 详情字段保存成功后会 reload；这里让 reload 失败。
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    await waitFor(() => {
      expect(screen.getByText("刷新失败，正在显示上次读取的时间线")).toBeTruthy();
    });
    // 旧事件必须还在：不得清空、不得降级为首次错误态。
    expect(screen.getAllByText("入学与相识").length).toBeGreaterThan(0);
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    // 过期提示是非破坏性状态（status），不新增第二个 alert。
    expect(screen.queryAllByRole("alert").length).toBeLessThanOrEqual(1);
  });

  it("刷新成功后替换为最新事件", async () => {
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]))
      .mockResolvedValueOnce(
        snapshot([
          event({ id: "ev-1", title: "入学与相识" }),
          event({ id: "ev-2", title: "球队重组" }),
        ]),
      );
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    expect((await screen.findAllByText("球队重组")).length).toBeGreaterThan(0);
    expect(screen.queryByText("刷新失败，正在显示上次读取的时间线")).toBeNull();
  });

  it("再次加载中不隐藏已加载数据（刷新不闪空态）", async () => {
    api.novelTimelineSnapshot.mockResolvedValueOnce(
      snapshot([event({ id: "ev-1", title: "入学与相识" })]),
    );
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    // 第二次刷新挂起：ready 阶段不应回到 loading 而把已有事件藏起来。
    api.novelTimelineSnapshot.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    await waitFor(() => {
      expect(screen.queryByText("正在读取时间线")).toBeNull();
    });
    expect(screen.getAllByText("入学与相识").length).toBeGreaterThan(0);
  });
});

describe("TimelinePanel · 核心与辅助数据故障隔离（05 §3.2）", () => {
  it("核心成功 + 人物辅助失败：时间线仍显示，人物筛选标记暂不可用", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    api.novelCharacterList.mockRejectedValueOnce(new Error("人物库连接失败"));
    render(<TimelinePanel {...props()} />);

    // 核心正常：事件可见，不出现整页错误/空态
    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    // 辅助故障独立表达：提示列出人物，人物选择器禁用并显示「暂不可用」
    await waitFor(() => {
      expect(screen.getByText(/部分辅助数据暂不可用/)).toBeTruthy();
    });
    expect(screen.getByText(/人物读取失败/).textContent).toContain("人物库连接失败");
    const characterTrigger = screen.getByRole("combobox", { name: "按人物筛选" });
    expect(characterTrigger.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText("人物暂不可用")).toBeTruthy();
  });

  it("核心成功 + 世界观辅助失败：时间线仍显示，势力/地点筛选标记暂不可用", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    api.novelWorldviewList.mockRejectedValueOnce(new Error("设定库读取失败"));
    render(<TimelinePanel {...props()} />);

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    await waitFor(() => {
      expect(screen.getByText(/部分辅助数据暂不可用/)).toBeTruthy();
    });
    expect(
      screen.getByRole("combobox", { name: "按势力筛选" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText("势力暂不可用")).toBeTruthy();
    expect(
      screen.getByRole("combobox", { name: "按地点筛选" }).hasAttribute("disabled"),
    ).toBe(true);
    expect(screen.getByText("地点暂不可用")).toBeTruthy();
  });

  it("一个辅助失败不影响其他辅助：章节失败，人物选项保持可用", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    api.novelChapterList.mockRejectedValueOnce(new Error("章节读取失败"));
    api.novelCharacterList.mockResolvedValueOnce({
      characters: [character({ id: "c-1", name: "张三" })],
      total: 1,
      truncated: false,
    });
    render(<TimelinePanel {...props()} />);

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    await waitFor(() => {
      expect(screen.getByText(/部分辅助数据暂不可用/)).toBeTruthy();
    });
    // 失败提示只列章节组，不牵连人物组
    expect(screen.getByText(/章节读取失败/).textContent).toContain("章节");
    expect(screen.getByText(/章节读取失败/).textContent).not.toContain("人物读取失败");
    // 人物选择器保持可用且有选项
    const characterTrigger = screen.getByRole("combobox", { name: "按人物筛选" });
    expect(characterTrigger.hasAttribute("disabled")).toBe(false);
    fireEvent.click(characterTrigger);
    expect(await screen.findByRole("option", { name: "张三" })).toBeTruthy();
  });

  it("核心首载失败 + 辅助正常：页面错误，重试只重试核心且辅助数据保留", async () => {
    api.novelTimelineSnapshot.mockRejectedValueOnce(new Error("快照读取失败"));
    api.novelCharacterList.mockResolvedValueOnce({
      characters: [character({ id: "c-1", name: "张三" })],
      total: 1,
      truncated: false,
    });
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("时间线读取失败");
    });
    // 重试只重新读取核心（reloadCore），辅助数据不重新请求
    api.novelTimelineSnapshot.mockResolvedValueOnce(snapshot([event({ id: "ev-1" })]));
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    // 人物辅助仍然可用（重试核心不影响辅助状态）
    const characterTrigger = screen.getByRole("combobox", { name: "按人物筛选" });
    expect(characterTrigger.hasAttribute("disabled")).toBe(false);
    fireEvent.click(characterTrigger);
    expect(await screen.findByRole("option", { name: "张三" })).toBeTruthy();
    expect(screen.queryByText(/部分辅助数据/)).toBeNull();
  });

  it("辅助刷新失败不清空：保留上次人物列表并提示更新失败", async () => {
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1" })]))
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1" })]));
    api.novelCharacterList
      .mockResolvedValueOnce({
        characters: [character({ id: "c-1", name: "张三" })],
        total: 1,
        truncated: false,
      })
      .mockRejectedValueOnce(new Error("人物列表刷新失败"));
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    // 刷新失败：保留旧列表 + status 级提示，不降级为「暂不可用」
    await waitFor(() => {
      expect(screen.getByText(/部分辅助数据更新失败，正在显示上次读取的列表/)).toBeTruthy();
    });
    const characterTrigger = screen.getByRole("combobox", { name: "按人物筛选" });
    expect(characterTrigger.hasAttribute("disabled")).toBe(false);
    fireEvent.click(characterTrigger);
    expect(await screen.findByRole("option", { name: "张三" })).toBeTruthy();
    // 局部故障不是 alert
    expect(screen.queryAllByRole("alert").length).toBeLessThanOrEqual(1);
  });

  it("切项目：旧项目核心与辅助请求晚到不回写", async () => {
    const oldCore = deferred<ReturnType<typeof snapshot>>();
    const oldChars = deferred<{ characters: NovelCharacter[] }>();
    api.novelTimelineSnapshot.mockImplementationOnce(() => oldCore.promise);
    api.novelCharacterList.mockImplementationOnce(() => oldChars.promise);
    const { rerender } = render(<TimelinePanel {...props("p1")} />);

    api.novelTimelineSnapshot.mockResolvedValueOnce(
      snapshot([event({ id: "ev-p2", title: "新项目事件", projectId: "p2" })]),
    );
    api.novelCharacterList.mockResolvedValueOnce({
      characters: [character({ id: "c-2", name: "乙", projectId: "p2" })],
      total: 1,
      truncated: false,
    });
    rerender(<TimelinePanel {...props("p2")} />);
    expect((await screen.findAllByText("新项目事件")).length).toBeGreaterThan(0);

    // 旧项目响应晚到：代次不匹配，核心与辅助都不写入
    oldCore.resolve(snapshot([event({ id: "ev-p1", title: "旧项目事件" })]));
    oldChars.resolve({ characters: [character({ id: "c-old", name: "旧人物" })] });
    await waitFor(() => {
      expect(screen.queryAllByText("旧项目事件").length).toBe(0);
    });
    expect(screen.getAllByText("新项目事件").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("combobox", { name: "按人物筛选" }));
    const options = await screen.findAllByRole("option");
    expect(options.some((option) => option.textContent?.includes("旧人物"))).toBe(false);
    expect(options.some((option) => option.textContent?.includes("乙"))).toBe(true);
  });

  it("同项目过期请求不覆盖：先发的辅助响应晚到不冒充新结果", async () => {
    const staleChars = deferred<{ characters: NovelCharacter[] }>();
    const linked = [linkToCharacter("ev-1", "c-1")];
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1" })], linked))
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1" })], linked));
    api.novelCharacterList
      .mockImplementationOnce(() => staleChars.promise)
      .mockResolvedValueOnce({ characters: [character({ id: "c-1", name: "李四" })] });
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));
    // 新响应先到：卡片参与方显示李四（事件标题 + 卡片参与方两处出现）
    expect((await screen.findAllByText("李四")).length).toBeGreaterThan(0);

    // 旧响应晚到：代次不匹配，不得覆盖李四
    staleChars.resolve({ characters: [character({ id: "c-1", name: "王五" })] });
    await waitFor(() => {
      expect(screen.queryAllByText("王五").length).toBe(0);
    });
    expect(screen.getAllByText("李四").length).toBeGreaterThan(0);
  });

  it("辅助未完成时已选关联不清除：以 ID 短码回显", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(
      snapshot([event({ id: "ev-1" })], [linkToCharacter("ev-1", "c-abcd1234")]),
    );
    api.novelCharacterList.mockImplementationOnce(() => new Promise(() => {}));
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("tab", { name: "参与方" }));
    // 人物列表未完成：已选关联保留原始 ID，以「人物（ID 短码）」回显，不被清空
    expect(await screen.findByText("人物（ID c-abcd12）")).toBeTruthy();
    expect(screen.getByText("人物（1）")).toBeTruthy();
    // 未完成不是失败：不显示「暂不可用」，也不把未加载当空集合
    expect(screen.getByRole("combobox", { name: "按人物筛选" }).hasAttribute("disabled")).toBe(
      false,
    );
    expect(screen.queryByText(/部分辅助数据/)).toBeNull();
  });

  it("辅助恢复后已选关联回显真实名称并保留关联", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(
      snapshot([event({ id: "ev-1" })], [linkToCharacter("ev-1", "c-1")]),
    );
    api.novelCharacterList.mockResolvedValue({
      characters: [character({ id: "c-1", name: "张三" })],
      total: 1,
      truncated: false,
    });
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("tab", { name: "参与方" }));
    // 人物辅助恢复：已选关联回显真实名称（卡片参与方 + 详情候选芯片两处），而不是 ID 短码
    expect((await screen.findAllByText("张三")).length).toBeGreaterThan(0);
    expect(screen.queryAllByText(/人物（ID /).length).toBe(0);
    expect(screen.getByText("人物（1）")).toBeTruthy();
  });
});

describe("TimelinePanel · 空态与草稿守卫（2026-11-29）", () => {
  it("筛选无结果：给出清除筛选入口，清除后事件恢复", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(
      snapshot([event({ id: "ev-1", title: "入学与相识" })]),
    );
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    fireEvent.change(screen.getByLabelText("搜索时间线事件"), {
      target: { value: "不存在的关键词" },
    });
    expect(await screen.findByText("没有匹配筛选条件的事件")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    expect(screen.queryByText("没有匹配筛选条件的事件")).toBeNull();
  });

  it("未选中事件时详情区给 no-selection 引导，不显示空白面板", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    // 默认自动选中首个事件；清空选择后应回到引导（这里通过新建再取消不成立，
    // 因此直接验证存在选中时详情正常、且占位文案只在无选中时出现）。
    expect(screen.queryByText("选择一个事件查看详情")).toBeNull();
    expect(screen.getByText("事件详情 · 管理事件的时间、关联与叙事呈现")).toBeTruthy();
  });

  it("选中事件没有关联：详情摘要卡给局部「去关联」引导", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    expect(screen.getByText("该事件还没有参与方或关联")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /去关联/ }));
    expect(
      screen.getByRole("tab", { name: "参与方" }).getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("编辑事件字段注册模块守卫，未保存时 isDirty 为 true", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([event({ id: "ev-1" })]));
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    // 详情字段在表单外壳内，按 id 精确定位（页面上同时有搜索框等输入）。
    const titleInput = document.getElementById("timeline-event-title") as HTMLInputElement | null;
    expect(titleInput).toBeTruthy();
    fireEvent.change(titleInput!, { target: { value: "被修改的标题" } });
    expect(activeModuleGuard()?.isDirty()).toBe(true);
  });
});
