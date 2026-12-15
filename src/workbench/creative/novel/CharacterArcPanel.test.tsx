/**
 * @vitest-environment jsdom
 */
//! 弧光面板人物候选回归：服务端搜索 + 单页上限 + 竞态代次 + 已选回显。

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterArcNodeDelete: vi.fn(),
  novelCharacterArcNodeSave: vi.fn(),
  novelCharacterArcSave: vi.fn(),
  novelCharacterArcSnapshot: vi.fn(),
  novelCharacterList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelRelationStageDelete: vi.fn(),
  novelRelationStageSave: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import type { NovelCharacter } from "./types";
import { CharacterArcPanel } from "./CharacterArcPanel";
import { arc, relation, stage } from "./arcCliFixtures";
import { activeModuleGuard, dirtyModuleGuard } from "../../../lib/moduleGuard";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeCharacter(index: number, name?: string): NovelCharacter {
  return {
    id: `char-${index}`,
    projectId: "p1",
    name: name ?? `人物${index}`,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: index,
    createdAt: "2026-11-27T09:00:00+00:00",
    updatedAt: "2026-11-27T09:00:00+00:00",
  };
}

const manyCharacters = Array.from({ length: 250 }, (_, i) => makeCharacter(i + 1));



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

function filterCharacters(query?: string): NovelCharacter[] {
  const q = (query ?? "").trim();
  return manyCharacters.filter((item) => !q || item.name.includes(q));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
    const rows = filterCharacters(query);
    const page = rows.slice(0, 50);
    return {
      characters: page,
      total: rows.length,
      limit: 50,
      offset: 0,
      truncated: rows.length > 50,
    };
  });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [], volumes: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: null,
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelTimelineSnapshot.mockResolvedValue({
    events: [],
    relations: [],
    eventLinks: [],
    presentations: [],
  });
});

afterEach(cleanup);

describe("CharacterArcPanel · 人物候选服务端搜索", () => {
  it("初始只按弧光快照回显已挂人物，不预拉全量目录", async () => {
    render(<CharacterArcPanel {...props()} />);
    expect(await screen.findByRole("button", { name: "选择人物「沈砚」" })).toBeTruthy();
    expect(api.novelCharacterList).not.toHaveBeenCalled();
  });

  it("250 人物中靠后者可被服务端搜索命中，请求带 query 与 limit，达到单页上限给出截断提示", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "人物250" } });
    const last = await screen.findByRole("button", { name: "选择人物「人物250」" });
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });

    fireEvent.click(last);

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "人物" } });
    await screen.findByText(/仅显示匹配前 50 条，请继续输入关键词/);
    await screen.findByText(/已加载 50 \/ 共 250/);
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物", { limit: 50 });
  });

  it("已选人物不在当前候选结果中仍按快照姓名回显，不被搜索过滤清空", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), {
      target: { value: "不存在的关键词" },
    });
    await screen.findByText("没有匹配的人物。");
    expect(screen.getByRole("button", { name: "选择人物「沈砚」" })).toBeTruthy();
  });

  it("搜索竞态：先返回的旧关键词响应不得覆盖最新关键词结果", async () => {
    const oldQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const oldCharacter = makeCharacter(999, "旧关键词人物");
    const newCharacter = makeCharacter(998, "新关键词人物");
    api.novelCharacterList
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValue({
        characters: [newCharacter],
        total: 1,
        limit: 50,
        offset: 0,
        truncated: false,
      });

    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "旧关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "新关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    oldQuery.resolve({ characters: [oldCharacter], total: 1 });
    expect(screen.queryByRole("button", { name: "选择人物「旧关键词人物」" })).toBeNull();
    expect(await screen.findByRole("button", { name: "选择人物「新关键词人物」" })).toBeTruthy();
  });

  it.each(["在途", "已返回"])("改关键词时，%s的旧候选不在防抖和新请求加载期间出现", async (oldStatus) => {
    const oldQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const nextQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const oldResult = { characters: [makeCharacter(999, "旧关键词人物")], total: 1 };
    api.novelCharacterList.mockReturnValueOnce(oldQuery.promise).mockReturnValueOnce(nextQuery.promise);
    render(<CharacterArcPanel {...props()} />);

    const input = await screen.findByLabelText("搜索人物");
    const echo = await screen.findByRole("button", { name: "选择人物「沈砚」" });
    fireEvent.click(echo);
    fireEvent.change(input, { target: { value: "旧关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));
    if (oldStatus === "已返回") {
      await act(async () => oldQuery.resolve(oldResult));
      expect(screen.getByRole("button", { name: "选择人物「旧关键词人物」" })).toBeTruthy();
    }

    fireEvent.change(input, { target: { value: "新关键词" } });
    expect(screen.queryByRole("button", { name: "选择人物「旧关键词人物」" })).toBeNull();
    if (oldStatus === "在途") await act(async () => oldQuery.resolve(oldResult));
    expect(screen.queryByRole("button", { name: "选择人物「旧关键词人物」" })).toBeNull();

    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("button", { name: "选择人物「旧关键词人物」" })).toBeNull();
    expect(screen.getByRole("button", { name: "选择人物「沈砚」" }).classList.contains("is-selected")).toBe(true);
    await act(async () => nextQuery.resolve({ characters: [makeCharacter(998, "新关键词人物")], total: 1 }));
    expect(screen.getByRole("button", { name: "选择人物「新关键词人物」" })).toBeTruthy();
  });

  it("归档态新建弧光入口保持禁用", async () => {
    render(<CharacterArcPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，人物弧光与关系阶段只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建弧光/ }).hasAttribute("disabled")).toBe(true);
  });
});

const arcNode = {
  id: "node-1",
  projectId: "p1",
  arcId: "arc-1",
  title: "城门下的抉择",
  nodeKind: "crisis" as const,
  description: "仇人与全城只能救一个。",
  chapterId: "ch-1",
  sceneId: null,
  timelineEventId: null,
  outlineNodeId: null,
  chapterTitle: "第一章 夜雨",
  sceneTitle: "",
  timelineEventTitle: "",
  outlineNodeTitle: "",
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

describe("CharacterArcPanel · 成长轨迹与局部降级", () => {
  it("轨迹为主体：成长阶段、关键事件、状态变化与关联章节都来自真实弧光数据", async () => {
    api.novelCharacterArcSnapshot.mockResolvedValue({
      arcs: [arc],
      nodes: [arcNode],
      relationStages: [],
    });
    render(<CharacterArcPanel {...props()} />);

    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "成长阶段" })).toBeTruthy();
    expect(screen.getByText("血债必须血偿")).toBeTruthy();
    expect(screen.getByText("放下私仇守城")).toBeTruthy();
    expect(screen.getByText("状态变化：进行中")).toBeTruthy();
    expect(screen.getByRole("list", { name: "弧光关键事件时间线" })).toBeTruthy();
    expect(screen.getByText("城门下的抉择")).toBeTruthy();
    expect(screen.getByText("章节 · 第一章 夜雨")).toBeTruthy();
    expect(screen.getByText("1 个节点 · 关联 1 章")).toBeTruthy();
  });

  it("辅助数据失败只降级对应选择器：章节读取失败时弧光轨迹照常展示", async () => {
    api.novelChapterList.mockRejectedValue(new Error("章节 IPC 失败"));
    api.novelCharacterArcSnapshot.mockResolvedValue({
      arcs: [arc],
      nodes: [arcNode],
      relationStages: [],
    });
    render(<CharacterArcPanel {...props()} />);

    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
    // 轨迹节点自带后端标题，不依赖章节列表。
    expect(screen.getByText("章节 · 第一章 夜雨")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /新增节点/ }));
    const chapterSelect = await screen.findByRole("combobox", { name: "节点关联章节" });
    expect(chapterSelect.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/章节 列表读取失败，对应选择器暂时只能回显已保存项。/)).toBeTruthy();
    // 其他选择器不被章节失败拖累。
    expect(
      screen.getByRole("combobox", { name: "节点关联场景" }).hasAttribute("disabled"),
    ).toBe(false);
  });

  it("核心弧光快照失败展示错误与重试，不渲染空态或创建引导", async () => {
    api.novelCharacterArcSnapshot.mockRejectedValue(new Error("弧光快照 IPC 失败"));
    render(<CharacterArcPanel {...props()} />);

    expect(await screen.findByText("人物弧光读取失败")).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("弧光快照 IPC 失败");
    expect(screen.queryByText("还没有人物弧光")).toBeNull();
    expect(screen.queryByRole("button", { name: /新建弧光/ })).toBeNull();

    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
  });

  it("核心弧光快照返回 null：页面错误与重试，不出现原始 TypeError、不停在加载态", async () => {
    api.novelCharacterArcSnapshot.mockResolvedValue(null);
    render(<CharacterArcPanel {...props()} />);

    expect(await screen.findByText("人物弧光读取失败")).toBeTruthy();
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("弧光快照返回为空");
    expect(alert.textContent).not.toContain("Cannot read properties");
    expect(screen.queryByText("还没有人物弧光")).toBeNull();

    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
  });

  it("无任何弧光且未选人物：页面级空态给出人物模块入口，不假装可以新建", async () => {
    const switchModule = vi.fn();
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [], nodes: [], relationStages: [] });
    render(<CharacterArcPanel {...props({ switchModule })} />);

    const title = await screen.findByText("还没有人物弧光");
    expect(title.closest(".empty-state")?.className).toContain("is-lg");
    expect(screen.queryByText("新建弧光", { selector: ".empty-action .novel-btn-primary" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "打开人物档案" }));
    expect(switchModule).toHaveBeenCalledWith("characters");
  });

  it("选中人物没有弧光：给出该人物专属的新建弧光入口", async () => {
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [], nodes: [], relationStages: [] });
    render(<CharacterArcPanel {...props()} />);

    fireEvent.change(await screen.findByLabelText("搜索人物"), {
      target: { value: "人物1" },
    });
    fireEvent.click(await screen.findByRole("button", { name: "选择人物「人物1」" }));

    expect(await screen.findByText("「人物1」还没有人物弧光")).toBeTruthy();
    const createButtons = screen.getAllByRole("button", { name: "新建弧光" });
    expect(createButtons.some((button) => !button.hasAttribute("disabled"))).toBe(true);
  });

  it("关系数据失败时「关系阶段」页签局部降级为 stale-error，不冒充「还没有关系」", async () => {
    api.novelCharacterRelationList.mockRejectedValue(new Error("关系 IPC 失败"));
    render(<CharacterArcPanel {...props()} />);

    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));

    expect(await screen.findByText("人物关系读取失败")).toBeTruthy();
    expect(screen.getByText(/关系 IPC 失败/)).toBeTruthy();
    expect(screen.queryByText("还没有人物关系")).toBeNull();
  });

  it.each(["弧光设定", "节点"])("切换人物或弧光时保留未保存的%s，主动取消后仍能切换", async (draftKind) => {
    const nextArc = { ...arc, id: "arc-2", title: "另一条弧光", sortOrder: arc.sortOrder + 1 };
    const otherPersonArc = { ...arc, id: "arc-3", characterId: "other-char", characterName: "另一人物", title: "另一人物的弧光" };
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc, nextArc, otherPersonArc], nodes: [], relationStages: [] });
    const p = props();
    render(<CharacterArcPanel {...p} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });

    fireEvent.click(screen.getByRole("button", { name: draftKind === "节点" ? "新增节点" : "编辑设定" }));
    const draftLabel = draftKind === "节点" ? /节点标题/ : /弧光名称/;
    const draftInput = await screen.findByLabelText(draftLabel);
    fireEvent.change(draftInput, { target: { value: "尚未保存的作者草稿" } });

    fireEvent.click(screen.getByRole("button", { name: "选择人物「另一人物」" }));
    expect(screen.getByLabelText(draftLabel)).toHaveProperty("value", "尚未保存的作者草稿");
    fireEvent.click(screen.getByRole("button", { name: "弧光 另一条弧光" }));
    expect(screen.getByLabelText(draftLabel)).toHaveProperty("value", "尚未保存的作者草稿");
    expect(p.onNotice).toHaveBeenCalledTimes(2);
    expect(p.onNotice).toHaveBeenLastCalledWith("info", "请先保存或放弃当前草稿，再切换人物或弧光。");

    fireEvent.click(screen.getByRole("button", { name: draftKind === "节点" ? "收起" : "取消" }));
    fireEvent.click(screen.getByRole("button", { name: "弧光 另一条弧光" }));
    expect(await screen.findByRole("heading", { name: "另一条弧光" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "选择人物「另一人物」" }));
    expect(await screen.findByRole("heading", { name: "另一人物的弧光" })).toBeTruthy();
  });

  it("编辑表单注册模块守卫：草稿变化即 dirty，discard 恢复基线", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });

    expect(dirtyModuleGuard()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "编辑设定" }));

    const input = await screen.findByLabelText(/弧光名称/);
    fireEvent.change(input, { target: { value: "修改后的标题" } });
    expect(dirtyModuleGuard()).not.toBeNull();
    expect(activeModuleGuard()?.label()).toBe("编辑人物弧光");

    act(() => {
      activeModuleGuard()?.discard();
    });
    expect(dirtyModuleGuard()).toBeNull();
    expect(screen.getByRole("heading", { name: "从复仇到守城" })).toBeTruthy();

    // 重新进入编辑，草稿已回到基线而不是用户改到一半的标题。
    fireEvent.click(screen.getByRole("button", { name: "编辑设定" }));
    await waitFor(() => {
      expect(screen.getByLabelText(/弧光名称/)).toHaveProperty("value", "从复仇到守城");
    });
  });
});

describe("CharacterArcPanel · 骨架契约与状态矩阵", () => {
  const nextArc = { ...arc, id: "arc-p2", projectId: "p2", title: "新项目弧光", characterName: "旁人" };

  beforeEach(() => {
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
  });

  it("首次加载中：可见加载状态，不先渲染空列表或空态引导", async () => {
    const pending = deferred<{ arcs: typeof arc[]; nodes: []; relationStages: [] }>();
    api.novelCharacterArcSnapshot.mockReturnValueOnce(pending.promise);
    render(<CharacterArcPanel {...props()} />);

    await screen.findByText("正在加载人物弧光…");
    expect(screen.queryByText("还没有人物弧光")).toBeNull();
    expect(screen.queryByRole("button", { name: /新建弧光/ })).toBeNull();

    pending.resolve({ arcs: [arc], nodes: [], relationStages: [] });
    await screen.findByRole("heading", { name: "从复仇到守城" });
  });

  it("两个子视图通过 SectionTabs 切换，tab 与 tabpanel 的 ID/aria 关联正确", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });

    const arcTab = screen.getByRole("tab", { name: "人物弧光" });
    const stageTab = screen.getByRole("tab", { name: "关系阶段" });
    expect(arcTab.getAttribute("aria-controls")).toBe("arc-panel-arcs");
    expect(stageTab.getAttribute("aria-controls")).toBe("arc-panel-stages");

    const arcPanel = screen.getByRole("tabpanel", { name: "人物弧光" });
    expect(arcPanel.id).toBe("arc-panel-arcs");
    expect(arcPanel.getAttribute("aria-labelledby")).toBe("arc-tab-arcs");
    expect(arcPanel.hidden).toBe(false);

    fireEvent.click(stageTab);
    const stagePanel = await screen.findByRole("tabpanel", { name: "关系阶段" });
    expect(stagePanel.id).toBe("arc-panel-stages");
    expect(stagePanel.getAttribute("aria-labelledby")).toBe("arc-tab-stages");
    expect(document.getElementById("arc-panel-arcs")?.hidden).toBe(true);
  });

  it("弧光保存失败：页内错误可见、onNotice 上报 error，已填草稿不被清空", async () => {
    const onNotice = vi.fn();
    api.novelCharacterArcSave.mockRejectedValue(new Error("保存冲突"));
    render(<CharacterArcPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });

    fireEvent.click(screen.getByRole("button", { name: "编辑设定" }));
    const input = await screen.findByLabelText(/弧光名称/);
    fireEvent.change(input, { target: { value: "待保留的草稿标题" } });
    fireEvent.click(screen.getByRole("button", { name: "保存弧光" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("保存冲突");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("保存弧光失败"));
    expect(screen.getByDisplayValue("待保留的草稿标题")).toBeTruthy();
  });

  it("关系阶段：无人物关系时展示前置空态，不出现阶段列表或保存入口", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });
    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));

    await screen.findByText("还没有人物关系");
    expect(screen.queryByRole("button", { name: "保存阶段" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新增阶段" })).toBeNull();
  });

  it("关系阶段：有关系但无阶段时展示局部 no-data 空态，不退回创建引导", async () => {
    api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });
    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));

    await screen.findByText("还没有阶段");
    expect(screen.getByRole("button", { name: "新增阶段" })).toBeTruthy();
  });

  it("关系阶段保存失败：页内错误 + onNotice error，草稿保留；不虚构亲密度或分数", async () => {
    const onNotice = vi.fn();
    api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [stage] });
    api.novelRelationStageSave.mockRejectedValue(new Error("阶段冲突"));
    render(<CharacterArcPanel {...props({ onNotice })} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });
    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));

    const labelInput = await screen.findByDisplayValue(stage.label);
    fireEvent.change(labelInput, { target: { value: "待保留的阶段草稿" } });
    fireEvent.click(screen.getByRole("button", { name: "保存阶段" }));

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("阶段冲突");
    });
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("保存关系阶段失败"));
    expect(screen.getByDisplayValue("待保留的阶段草稿")).toBeTruthy();

    for (const fabricated of ["亲密度", "好感度", "情感指数", "成长百分比"]) {
      expect(screen.queryByText(fabricated)).toBeNull();
    }
  });

  it("切换项目后旧项目弧光不闪现，新项目数据正常落位", async () => {
    api.novelCharacterArcSnapshot.mockImplementation(async (projectId: string) => ({
      arcs: [projectId === "p1" ? arc : nextArc],
      nodes: [],
      relationStages: [],
    }));
    const { rerender } = render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("heading", { name: "从复仇到守城" });

    rerender(<CharacterArcPanel {...props({ projectId: "p2" })} />);
    await screen.findByRole("heading", { name: "新项目弧光" });
    expect(screen.queryByRole("heading", { name: "从复仇到守城" })).toBeNull();
  });

  it("归档项目：关系阶段的新增与保存写入口全部置灰", async () => {
    api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
    api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [stage] });
    render(<CharacterArcPanel {...props({ archived: true })} />);
    await screen.findByText(/项目已归档，人物弧光与关系阶段只读/);
    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));

    await screen.findByDisplayValue(stage.label);
    expect(screen.getByRole("button", { name: "新增阶段" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "保存阶段" }).hasAttribute("disabled")).toBe(true);
  });
});
