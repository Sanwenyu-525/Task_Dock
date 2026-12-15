/**
 * @vitest-environment jsdom
 */
//! 设定关系总览面板：真实计数、faction 精确匹配、人物关系标签、未接入项禁用、
//! 三视图切换、空态、失败重试、路径诚实文案、详情统计不臆造。

import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);
vi.mock("./sceneIpc", () => ({ novelScenePlanningSnapshot: api.novelScenePlanningSnapshot }));

import type { CreativeModuleProps } from "../types";
import { SettingsGraphPanel } from "./SettingsGraphPanel";
import type {
  NovelCharacter,
  NovelCharacterRelation,
  NovelWorldviewEntry,
} from "./types";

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

const STAMP = "2026-11-27T09:00:00+08:00";

function character(over: Partial<NovelCharacter> = {}): NovelCharacter {
  return {
    id: "c1",
    projectId: "p1",
    name: "林森",
    aliases: "小林",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "江城篮球队",
    status: "active",
    notes: "",
    tags: ["主角"],
    sortOrder: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function entry(over: Partial<NovelWorldviewEntry> = {}): NovelWorldviewEntry {
  return {
    id: "w1",
    projectId: "p1",
    kind: "faction",
    name: "江城篮球队",
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

function relation(over: Partial<NovelCharacterRelation> = {}): NovelCharacterRelation {
  return {
    id: "r1",
    projectId: "p1",
    fromCharacterId: "c1",
    toCharacterId: "c2",
    relationType: "friend",
    description: "",
    fromName: "林森",
    toName: "陈默",
    createdAt: STAMP,
    updatedAt: STAMP,
    ...over,
  };
}

const CHARACTERS = [
  character({ id: "c1", name: "林森", faction: "江城篮球队" }),
  character({ id: "c2", name: "陈默", faction: " 江城篮球队 ", aliases: "" }),
  character({ id: "c3", name: "苏晚晴", faction: "别的篮球队", tags: [] }),
  character({ id: "c4", name: "高宇", faction: "江城篮球队长", tags: [] }),
];

const ENTRIES = [
  entry({ id: "w1", kind: "faction", name: "江城篮球队" }),
  entry({ id: "w2", kind: "location", name: "江城一中" }),
  entry({ id: "w3", kind: "item", name: "战术笔记本" }),
  entry({ id: "w4", kind: "ability", name: "篮球决策模型" }),
  entry({ id: "w5", kind: "event", name: "篮球队重组" }),
  entry({ id: "w6", kind: "custom", name: "自定义条目" }),
];

const RELATIONS = [relation({})];

/** 可控 Promise：精确控制 resolve/reject 时机，不依赖随机延时，用于造竞态。 */
function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type CharacterListResult = {
  characters: NovelCharacter[];
  total?: number;
  limit?: number;
  offset?: number;
  truncated?: boolean;
};

type WorldviewListResult = {
  entries: NovelWorldviewEntry[];
  total?: number;
  filteredTotal?: number;
  limit?: number;
  offset?: number;
  truncated?: boolean;
  kindCounts?: Record<string, number>;
};

const EMPTY_COUNTS = {
  total: 0,
  location: 0,
  faction: 0,
  item: 0,
  ability: 0,
  event: 0,
  custom: 0,
};

function defaultRefs() {
  return {
    refs: [
      {
        id: "ref1",
        projectId: "p1",
        entityType: "character",
        entityId: "c1",
        entityName: "林森",
        entityKind: "",
        chapterId: "ch1",
        chapterTitle: "第一章 开场",
        volumeTitle: "",
        appearanceType: "on_stage" as const,
        sortOrder: 0,
        note: "",
        createdAt: STAMP,
      },
    ],
  };
}

const relationPage = (relations: NovelCharacterRelation[], total = relations.length, offset = 0, hasMore = false) => ({
  relations, total, offset, limit: 50, hasMore,
});
const NETWORK = "已加载子图的全局关系网络";
async function selectFixtureNode(name = "林森") {
  const network = await screen.findByRole("group", { name: NETWORK });
  fireEvent.click(within(network).getByRole("button", { name: new RegExp("^\\S+ " + name) }));
  return within(screen.getByTestId("graph-detail")).findByRole("heading", { name });
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS });
  api.novelWorldviewList.mockResolvedValue({ entries: ENTRIES, total: ENTRIES.length });
  api.novelCharacterRelationList.mockResolvedValue(relationPage(RELATIONS));
  api.novelEntityRefList.mockResolvedValue(defaultRefs());
  api.novelChapterList.mockResolvedValue({chapters: [], truncated: false});
  api.novelVolumeList.mockResolvedValue({volumes: [], truncated: false});
  api.novelStoryPlanningSnapshot.mockResolvedValue({nodes: [], plotlines: [], nodePlotlines: []});
  api.novelTimelineSnapshot.mockResolvedValue({events: [], relations: [], presentations: [], eventLinks: []});
  api.novelScenePlanningSnapshot.mockResolvedValue({scenes: [], links: []});
});

afterEach(cleanup);

describe("SettingsGraphPanel", () => {
  it("图谱视图页签支持方向键环绕、Home/End 和双向面板关联", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const tabs = within(await screen.findByRole("tablist", { name: "图谱视图切换" })).getAllByRole("tab");
    const assertSelected = (index: number) => {
      const tab = tabs[index];
      expect(document.activeElement).toBe(tab);
      expect(tabs.map((item) => item.tabIndex)).toEqual(tabs.map((_, i) => i === index ? 0 : -1));
      expect(tabs.map((item) => item.getAttribute("aria-selected"))).toEqual(tabs.map((_, i) => String(i === index)));
      expect(screen.getByRole("tabpanel", { name: tab.textContent!.trim() }).id).toBe(tab.getAttribute("aria-controls"));
      for (const item of tabs) {
        const panel = document.getElementById(item.getAttribute("aria-controls")!);
        expect(panel?.getAttribute("aria-labelledby")).toBe(item.id);
        expect(panel?.hidden).toBe(item !== tab);
      }
    };
    tabs[0].focus();
    assertSelected(0);
    for (const [key, index] of [["ArrowLeft", 2], ["ArrowRight", 0], ["End", 2], ["Home", 0], ["ArrowRight", 1]] as const) {
      fireEvent.keyDown(document.activeElement!, { key });
      assertSelected(index);
    }
  });

  it("初始全局子图不自动选中，也不会自动读取节点章节；关系可以从画布打开详情", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const network = await screen.findByRole("group", { name: NETWORK });
    expect(network.querySelectorAll(".novel-global-node")).toHaveLength(10);
    expect(screen.getByText("从图谱中选择一个节点")).toBeTruthy();
    expect(api.novelEntityRefList).not.toHaveBeenCalled();
    const edge = within(network).getByRole("button", { name: "林森 → 好友 → 陈默" });
    fireEvent.keyDown(edge, { key: "Enter" });
    const inspector = screen.getByTestId("graph-detail");
    expect(within(inspector).getByText("来源：人物关系（登记）")).toBeTruthy();
    expect(within(inspector).getByText("林森 → 陈默")).toBeTruthy();
  });

  it("关系分页错误独立保留已加载数据，重试沿用同一 offset", async () => {
    api.novelCharacterRelationList
      .mockResolvedValueOnce(relationPage(RELATIONS, 2, 0, true))
      .mockRejectedValueOnce(new Error("页失败"))
      .mockResolvedValueOnce(relationPage([{ ...RELATIONS[0], id: "page-2" }], 2, 1));
    render(<SettingsGraphPanel {...props()} />);
    const network = await screen.findByRole("group", { name: NETWORK });
    const more = await screen.findByRole("button", { name: "加载更多人物关系" });
    fireEvent.click(more);
    expect(await screen.findByText(/人物关系读取失败：页失败/)).toBeTruthy();
    expect(within(network).getAllByRole("button", { name: "林森 → 好友 → 陈默" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "重试人物关系" }));
    await waitFor(() => {
      expect(within(network).getAllByRole("button", { name: "林森 → 好友 → 陈默" })).toHaveLength(2);
      expect(api.novelCharacterRelationList.mock.calls).toEqual([
        ["p1", null, { limit: 50, offset: 0 }],
        ["p1", null, { limit: 50, offset: 1 }],
        ["p1", null, { limit: 50, offset: 1 }],
      ]);
    });
  });

  it("项目切换丢弃旧关系分页响应，保持新项目的服务端口径", async () => {
    const pending = deferred<ReturnType<typeof relationPage>>();
    api.novelCharacterRelationList
      .mockResolvedValueOnce(relationPage(RELATIONS, 2, 0, true))
      .mockImplementationOnce(() => pending.promise)
      .mockResolvedValueOnce(relationPage([], 0));
    const { rerender } = render(<SettingsGraphPanel {...props()} />);
    fireEvent.click(await screen.findByRole("button", { name: "加载更多人物关系" }));
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS.map(row => ({ ...row, projectId: "p2" })) });
    api.novelWorldviewList.mockResolvedValue({ entries: ENTRIES.map(row => ({ ...row, projectId: "p2" })), total: ENTRIES.length });
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    expect(await screen.findByText(/人物关系已加载 0 \/ 共 0/)).toBeTruthy();
    pending.resolve(relationPage([{ ...RELATIONS[0], id: "old-project-page" }], 2, 1));
    const network = await screen.findByRole("group", { name: NETWORK });
    await waitFor(() => expect(within(network).queryByRole("button", { name: "林森 → 好友 → 陈默" })).toBeNull());
    expect(screen.getByText(/人物关系已加载 0 \/ 共 0/)).toBeTruthy();
  });


  it("叙事来源默认不读取，启用后局部失败不丢已读场景边，重试只读取失败来源", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [
      {id: "scene1", projectId: "p1", title: "场景：校门外", status: "planned", povCharacterId: "c1", summary: "说明"},
    ], links: [] });
    api.novelTimelineSnapshot.mockRejectedValueOnce(new Error("时间线读取拒绝"));
    const switchModule = vi.fn();
    render(<SettingsGraphPanel {...props({ switchModule })} />);
    const network = await screen.findByRole("group", { name: NETWORK });
    expect(api.novelScenePlanningSnapshot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "加载叙事来源" }));
    expect(await screen.findByText(/故事时间线：读取失败/)).toBeTruthy();
    fireEvent.click(within(network).getByRole("button", { name: "场景：校门外 → 视角人物 → 林森" }));
    const detail = screen.getByTestId("graph-detail");
    expect(within(detail).getByText("scene.povCharacterId:scene1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试故事时间线" }));
    expect(await screen.findByText("故事时间线：已读取")).toBeTruthy();
    expect(api.novelScenePlanningSnapshot).toHaveBeenCalledTimes(1);
    fireEvent.click(within(network).getByRole("button", { name: /^场景 场景：校门外/ }));
    expect(api.novelEntityRefList).not.toHaveBeenCalled();
    fireEvent.click(within(detail).getByRole("button", { name: "打开对应模块" }));
    expect(switchModule).toHaveBeenCalledWith("scenePlanning");
    expect(within(detail).getByText(/不会自动定位/)).toBeTruthy();
  });

  it("路径默认遵守方向，反向探索仅在明确切换后标记显示", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode("陈默");
    const filters = screen.getByRole("group", { name: "关系类型筛选" });
    fireEvent.click(within(filters).getByRole("checkbox", {name: "所属/成员"}));
    expect(await screen.findByText("当前可见子图中暂未找到两跳内可达路径")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /允许反向探索/ }));
    const path = screen.getByRole("region", { name: "关联路径" });
    expect(within(path).getByText("好友（反向）")).toBeTruthy();
  });

  it("真实计数：人物数与各 kind 条目数出现在筛选器与概览卡", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const typeGroup = screen.getByRole("group", { name: "范围筛选" });
    expect(within(typeGroup).getByText("人物")).toBeTruthy();
    expect(within(typeGroup).getByText("4")).toBeTruthy();
    expect(within(typeGroup).getByText("组织/势力")).toBeTruthy();
    expect(within(typeGroup).getAllByText("1")).toHaveLength(6); // 组织/地点/事件/物品/能力/自定义各 1
    expect(within(typeGroup).getByText("地点")).toBeTruthy();
    expect(within(typeGroup).getByText("事件")).toBeTruthy();
    expect(within(typeGroup).getByText("物品")).toBeTruthy();
    expect(within(typeGroup).getByText("规则/能力")).toBeTruthy();
    expect(within(typeGroup).getByText("自定义")).toBeTruthy();

    const overview = screen.getByRole("region", { name: "关系网络概览" });
    const cards = within(overview).getAllByRole("button");
    expect(cards).toHaveLength(6);
    expect(within(overview).getByText("人物")).toBeTruthy();
    expect(within(overview).getByText("组织")).toBeTruthy();
    expect(within(overview).getByText("地点")).toBeTruthy();
    expect(within(overview).getByText("物品")).toBeTruthy();
    expect(within(overview).getByText("规则/能力")).toBeTruthy();
    expect(within(overview).getByText("事件")).toBeTruthy();
  });

  it("所属/成员边只在 faction 名称 trim 后精确匹配时生成，包含但不等同不生成", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    // 表头 1 行 + 2 条成员边 + 1 条人物关系边
    expect(rows).toHaveLength(4);

    const membershipLabels = within(table).getAllByText("所属/成员");
    expect(membershipLabels).toHaveLength(2);

    // 苏晚晴（别的篮球队）与高宇（江城篮球队长）都没有匹配的势力条目，不出现为源/目标
    expect(within(table).queryByText("苏晚晴")).toBeNull();
    expect(within(table).queryByText("高宇")).toBeNull();
    expect(within(table).getAllByText("陈默")).toHaveLength(2);
    expect(within(table).getAllByText("江城篮球队")).toHaveLength(2);
  });

  it("人物关系边标签使用 RELATION_TYPE_LABELS（friend → 好友）", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("好友")).toBeTruthy();
    expect(within(table).getAllByText("陈默").length).toBeGreaterThan(0);
  });

  it("未接入的导航项与关系类型禁用且不可点击，不触发 switchModule", async () => {
    const switchModule = vi.fn();
    render(<SettingsGraphPanel {...props({ switchModule })} />);
    await selectFixtureNode();

    const pendingNav = [
      "关联检索",
      "设定矩阵",
      "影响分析",
      "一致性检查",
      "关系报表",
    ];
    for (const label of pendingNav) {
      const button = screen.getByRole("button", { name: new RegExp(label) });
      expect(button).toHaveProperty("disabled", true);
      fireEvent.click(button);
    }
    expect(switchModule).not.toHaveBeenCalled();

    const edgeGroup = screen.getByRole("group", { name: "关系类型筛选" });
    for (const label of ["持有/使用", "因果/影响", "约束/适用", "发生于/活动地点", "其他"]) {
      const checkbox = within(edgeGroup).getByRole("checkbox", { name: new RegExp(label) });
      expect(checkbox).toHaveProperty("disabled", true);
    }

    // 可用的两类关系筛选保持可勾选
    expect(within(edgeGroup).getByRole("checkbox", { name: "所属/成员" })).not.toHaveProperty(
      "disabled",
      true,
    );
    expect(within(edgeGroup).getByRole("checkbox", { name: "人物关系" })).not.toHaveProperty(
      "disabled",
      true,
    );
  });

  it("三视图切换真实可用：层级图选节点 → 详情展示；列表图成行；关系图回到全局视口", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();
    const views = screen.getByRole("tablist", { name: "图谱视图切换" });
    expect(views.getAttribute("data-tab-appearance")).toBe("segmented");
    expect(views.classList.contains("ui-horizontal-tabs")).toBe(false);

    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });
    fireEvent.click(within(tree).getByRole("button", { name: /陈默/ }));
    expect(await screen.findByRole("heading", { name: "陈默" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByRole("table")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "关系图" }));
    expect(await screen.findByRole("group", { name: NETWORK })).toBeTruthy();
  });

  it("无任何人物与关系：页面级空态给出人物/世界观入口，不画假节点", async () => {
    const switchModule = vi.fn();
    api.novelCharacterList.mockResolvedValue({ characters: [] });
    api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));
    render(<SettingsGraphPanel {...props({ switchModule })} />);

    expect(await screen.findByText("还没有人物与设定条目")).toBeTruthy();
    expect(screen.queryByRole("group", { name: NETWORK })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "打开人物档案" }));
    expect(switchModule).toHaveBeenCalledWith("characters");
    fireEvent.click(screen.getByRole("button", { name: "打开世界观资料" }));
    expect(switchModule).toHaveBeenCalledWith("worldview");
  });

  it("有数据但筛选无结果：no-results 空态提供清除筛选入口，恢复后画布回来", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const typeGroup = screen.getByRole("group", { name: "范围筛选" });
    for (const checkbox of within(typeGroup).getAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }

    expect(await screen.findByText("当前筛选或检索下没有可绘制的节点")).toBeTruthy();
    expect(screen.queryByText("还没有人物与设定条目")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(await screen.findByRole("group", { name: NETWORK })).toBeTruthy();
  });

  it("画布是主视觉：路径分析位于右侧详情节，中栏不再堆放底部卡片", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const detail = screen.getByTestId("graph-detail");
    expect(within(detail).getByRole("region", { name: "关联路径" })).toBeTruthy();
    expect(within(detail).getByRole("region", { name: "关联统计" })).toBeTruthy();

    const filters = screen.getByTestId("graph-filters");
    expect(within(filters).getByRole("region", { name: "关系网络概览" })).toBeTruthy();
    expect(document.querySelector(".novel-graph-bottom")).toBeNull();
  });

  it("读取失败展示错误与重试入口，重试成功后渲染内容", async () => {
    api.novelCharacterList.mockRejectedValue(new Error("IPC 拒绝：数据库不可用"));
    render(<SettingsGraphPanel {...props()} />);

    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.getByRole("alert")).toBeTruthy();

    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS });
    fireEvent.click(retry);
    expect(await selectFixtureNode()).toBeTruthy();
  });

  it("主请求返回 null：页面级错误与重试，不画空节点也不解引用空值", async () => {
    api.novelCharacterList.mockResolvedValue(null);
    api.novelWorldviewList.mockResolvedValue(null);
    render(<SettingsGraphPanel {...props()} />);

    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.getByRole("alert").textContent).toContain("关系图谱数据返回为空");

    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS });
    api.novelWorldviewList.mockResolvedValue({ entries: ENTRIES, total: ENTRIES.length });
    api.novelCharacterRelationList.mockResolvedValue(relationPage(RELATIONS));
    fireEvent.click(retry);
    expect(await selectFixtureNode()).toBeTruthy();
  });

  it("孤立节点没有两跳内可达路径时显示诚实文案", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });
    fireEvent.click(within(tree).getByRole("button", { name: /苏晚晴/ }));

    expect(await screen.findByText("当前可见子图中暂未找到两跳内可达路径")).toBeTruthy();
  });

  it("详情只展示可核对统计，地点/物品/规则/事件不出现臆造计数", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    // 关系数 2：1 条所属/成员 + 1 条人物关系
    const stats = screen.getByRole("region", { name: "关联统计" });
    expect(within(stats).getByText("关系数")).toBeTruthy();
    expect(within(stats).getByText("2")).toBeTruthy();
    expect(within(stats).getByText("所属组织/成员")).toBeTruthy();
    expect(within(stats).getByText("人物关系")).toBeTruthy();
    expect(within(stats).getAllByText("1")).toHaveLength(2); // 所属组织/成员 1、人物关系 1

    // 不可核对维度明确写暂未提供，且不出现对应计数卡
    expect(within(stats).getByText(/关联地点、物品、规则\/能力、事件：暂未提供可核对数据/)).toBeTruthy();
    expect(within(stats).queryByText("关联地点")).toBeNull();
    expect(within(stats).queryByText("关联物品")).toBeNull();
    expect(within(stats).queryByText("关联规则/能力")).toBeNull();
    expect(within(stats).queryByText("关联事件")).toBeNull();

    // 章节引用走真实 IPC：人物 entityType=character，展示章节标题
    await waitFor(() => {
      expect(api.novelEntityRefList).toHaveBeenCalledWith("p1", "character", "c1");
    });
    expect(screen.getByText("第一章 开场")).toBeTruthy();

    // 主要关联列出真实邻接边
    const related = screen.getByRole("region", { name: "主要关联（部分）" });
    expect(within(related).getByText("江城篮球队")).toBeTruthy();
    expect(within(related).getByText("陈默")).toBeTruthy();
  });

  it("归档项目显示只读说明，详情只读可查看", async () => {
    render(<SettingsGraphPanel {...props({ archived: true })} />);
    await screen.findByText(/项目已归档；本面板为只读视图/);
    expect(await selectFixtureNode()).toBeTruthy();
  });

  // ── A. 真 BFS：≤2 跳，优先 2 跳 ──────────────────────────────────────

  it("2 跳链路：A—B—C 且 A 与 C 无直连时，返回 2 跳路径并标注「2 跳」", async () => {
    const chainCharacters = [
      character({ id: "c1", name: "林森", faction: "" }),
      character({ id: "c2", name: "陈默", faction: "" }),
      character({ id: "c3", name: "苏晚晴", faction: "" }),
    ];
    const chainRelations = [
      relation({ id: "r1", fromCharacterId: "c1", toCharacterId: "c2" }),
      relation({
        id: "r2",
        fromCharacterId: "c2",
        toCharacterId: "c3",
        fromName: "陈默",
        toName: "苏晚晴",
      }),
    ];
    api.novelCharacterList.mockResolvedValue({
      characters: chainCharacters,
      total: 3,
      limit: 200,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      limit: 200,
      offset: 0,
      truncated: false,
      kindCounts: {
        total: 0,
        location: 0,
        faction: 0,
        item: 0,
        ability: 0,
        event: 0,
        custom: 0,
      },
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage(chainRelations));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const pathCard = screen.getByRole("region", { name: "关联路径" });
    expect(within(pathCard).getByText("（2 跳）")).toBeTruthy();
    expect(within(pathCard).getAllByText("林森").length).toBeGreaterThan(0);
    expect(within(pathCard).getAllByText("陈默").length).toBeGreaterThan(0);
    expect(within(pathCard).getAllByText("苏晚晴").length).toBeGreaterThan(0);
    expect(within(pathCard).getAllByText(/基于当前可见子图/).length).toBeGreaterThan(0);
  });

  it("1 跳兜底：只有直连时返回 1 跳路径并标注「1 跳」", async () => {
    const directCharacters = [
      character({ id: "c1", name: "林森", faction: "" }),
      character({ id: "c2", name: "陈默", faction: "" }),
    ];
    api.novelCharacterList.mockResolvedValue({
      characters: directCharacters,
      total: 2,
      limit: 200,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      limit: 200,
      offset: 0,
      truncated: false,
      kindCounts: {
        total: 0,
        location: 0,
        faction: 0,
        item: 0,
        ability: 0,
        event: 0,
        custom: 0,
      },
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage(RELATIONS));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const pathCard = screen.getByRole("region", { name: "关联路径" });
    expect(within(pathCard).getByText("（1 跳）")).toBeTruthy();
    expect(within(pathCard).queryByText("（2 跳）")).toBeNull();
  });

  // ── D. 过滤一致性：边不指向被过滤节点，路径改为不可达 ─────────────────

  it("过滤掉中间节点后，边不残留，路径改为不可达而非硬算", async () => {
    const sharedFaction = [
      character({ id: "c1", name: "林森", faction: "江城篮球队" }),
      character({ id: "c2", name: "陈默", faction: "江城篮球队" }),
    ];
    const sharedEntry = [entry({ id: "w1", kind: "faction", name: "江城篮球队" })];
    api.novelCharacterList.mockResolvedValue({
      characters: sharedFaction,
      total: 2,
      limit: 200,
      offset: 0,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: sharedEntry,
      total: 1,
      filteredTotal: 1,
      limit: 200,
      offset: 0,
      truncated: false,
      kindCounts: {
        total: 1,
        location: 0,
        faction: 1,
        item: 0,
        ability: 0,
        event: 0,
        custom: 0,
      },
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("checkbox", { name: /允许反向探索/ }));
    // 无向探索：经组织形成 2 跳路径
    const pathCard = screen.getByRole("region", { name: "关联路径" });
    expect(within(pathCard).getByText("（2 跳）")).toBeTruthy();

    // 取消勾选「组织/势力」：成员边两端不可见，边应被剔除
    const typeGroup = screen.getByRole("group", { name: "范围筛选" });
    fireEvent.click(within(typeGroup).getByRole("checkbox", { name: /组织\/势力/ }));

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByText("暂无可核对的关系边")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "关系图" }));
    expect(await screen.findByText("当前可见子图中暂未找到两跳内可达路径")).toBeTruthy();
  });

  // ── C. 分页加载与截断口径 ────────────────────────────────────────────

  it("截断时展示已加载/后端 total 口径与「不代表全量」说明，并提供加载更多", async () => {
    api.novelCharacterList.mockResolvedValue({
      characters: CHARACTERS,
      total: 10,
      limit: 200,
      offset: 0,
      truncated: true,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: ENTRIES,
      total: 20,
      filteredTotal: 20,
      limit: 200,
      offset: 0,
      truncated: true,
      kindCounts: {
        total: 20,
        location: 1,
        faction: 1,
        item: 1,
        ability: 1,
        event: 1,
        custom: 1,
      },
    });

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    const banner = document.querySelector(".novel-graph-subgraph");
    expect(banner?.textContent).toMatch(/当前为已加载子图/);
    expect(banner?.textContent).toMatch(/人物 4 \/ 共 10/);
    expect(banner?.textContent).toMatch(/设定 6 \/ 共 20/);
    expect(banner?.textContent).toMatch(/路径与计数不代表全量/);

    const overview = screen.getByRole("region", { name: "关系网络概览" });
    expect(within(overview).getByText(/已加载节点 10 \/ 后端共 30/)).toBeTruthy();

    const loadMore = screen.getByRole("button", { name: "加载更多子图" });
    expect(loadMore).toBeTruthy();

    api.novelCharacterList.mockResolvedValue({
      characters: [],
      total: 10,
      limit: 200,
      offset: 4,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 20,
      filteredTotal: 20,
      limit: 200,
      offset: 6,
      truncated: false,
      kindCounts: {
        total: 20,
        location: 1,
        faction: 1,
        item: 1,
        ability: 1,
        event: 1,
        custom: 1,
      },
    });
    fireEvent.click(loadMore);

    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, {
        limit: 200,
        offset: 4,
      });
      expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", null, null, {
        limit: 200,
        offset: 6,
      });
    });
  });

  // ── D. 跳转：仅切模块，不假装定位 ────────────────────────────────────

  it("人物节点跳转 characters 模块、设定节点跳转 worldview 模块，并提示不自动定位", async () => {
    const switchModule = vi.fn();
    render(<SettingsGraphPanel {...props({ switchModule })} />);
    await selectFixtureNode();

    expect(screen.getByText(/仅切换到对应模块，不会自动定位到该条目/)).toBeTruthy();

    const jumpCharacter = screen.getByRole("button", { name: "打开人物档案" });
    fireEvent.click(jumpCharacter);
    expect(switchModule).toHaveBeenCalledWith("characters");

    // 切到设定条目（地点）
    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });
    fireEvent.click(within(tree).getByRole("button", { name: /江城一中/ }));
    expect(await screen.findByRole("heading", { name: "江城一中" })).toBeTruthy();

    const jumpEntry = screen.getByRole("button", { name: "打开设定条目" });
    fireEvent.click(jumpEntry);
    expect(switchModule).toHaveBeenCalledWith("worldview");
  });

  // ── B. 假边排除：不同 kind 且无 faction 精确匹配的条目之间不产生边 ────

  it("地点/物品/能力/事件/自定义条目之间不产生假边，列表只含可核对边", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    // 表头 1 行 + 2 条成员边 + 1 条人物关系边；地点/物品等条目之间无边
    expect(rows).toHaveLength(4);

    // 非 faction 条目名称不出现在边的源/目标单元格
    expect(within(table).queryByText("江城一中")).toBeNull();
    expect(within(table).queryByText("战术笔记本")).toBeNull();
    expect(within(table).queryByText("篮球决策模型")).toBeNull();
    expect(within(table).queryByText("篮球队重组")).toBeNull();
    expect(within(table).queryByText("自定义条目")).toBeNull();
  });

  // ── P2-1. 分页代次：在途丢弃、失败隔离、按钮复位、切项目不回写、id 去重 ──

  it("分页在途时切换项目：旧分页响应被代次校验丢弃，不追加到新项目", async () => {
    const p1MoreChars = deferred<CharacterListResult>();
    const p1MoreEntries = deferred<WorldviewListResult>();
    api.novelCharacterList
      .mockResolvedValueOnce({ characters: CHARACTERS, total: 10, truncated: true })
      .mockImplementation(() => p1MoreChars.promise);
    api.novelWorldviewList
      .mockResolvedValueOnce({
        entries: ENTRIES,
        total: 20,
        filteredTotal: 20,
        truncated: true,
        kindCounts: EMPTY_COUNTS,
      })
      .mockImplementation(() => p1MoreEntries.promise);
    api.novelCharacterRelationList.mockResolvedValue(relationPage(RELATIONS));

    const { rerender } = render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, {
        limit: 200,
        offset: 4,
      });
    });

    // 切换到 p2：首屏清空并重新加载；旧分页在途响应必须丢弃。
    api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, truncated: false });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await screen.findByText("还没有人物与设定条目");

    p1MoreChars.resolve({
      characters: [character({ id: "c9", name: "旧分页残留" })],
      total: 10,
      truncated: false,
    });
    p1MoreEntries.resolve({ entries: [], total: 20, filteredTotal: 20, truncated: false, kindCounts: EMPTY_COUNTS });

    await waitFor(() => {
      expect(screen.queryByText("旧分页残留")).toBeNull();
    });
    expect(screen.getByText("还没有人物与设定条目")).toBeTruthy();
  });

  it("加载更多失败：已加载节点/边与图谱仍可查看，出现局部错误与重试入口", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS, total: 10, truncated: true });
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    api.novelCharacterList.mockRejectedValueOnce(new Error("分页 IPC 拒绝：数据库不可用"));
    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("分页 IPC 拒绝：数据库不可用");

    // 已加载内容与辐射图未被清空，图谱可继续查看。
    expect(screen.getByRole("heading", { name: "林森" })).toBeTruthy();
    expect(screen.getByRole("group", { name: NETWORK })).toBeTruthy();

    const retry = screen.getByRole("button", { name: "加载更多失败，重试" });
    api.novelCharacterList.mockResolvedValue({ characters: [], total: 10, truncated: false });
    fireEvent.click(retry);

    await waitFor(() => {
      expect(screen.queryByRole("alert")).toBeNull();
    });
  });

  it("首屏重载/切项目后分页按钮恢复可用，旧在途 finally 不锁死按钮", async () => {
    const p1More = deferred<CharacterListResult>();
    api.novelCharacterList
      .mockResolvedValueOnce({ characters: CHARACTERS, total: 10, truncated: true })
      .mockImplementation(() => p1More.promise);
    api.novelWorldviewList.mockResolvedValue({
      entries: ENTRIES,
      total: 20,
      filteredTotal: 20,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });

    const { rerender } = render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "加载中…" })).toHaveProperty("disabled", true);
    });

    // 切项目触发首屏重载；新项目首屏完成后按钮必须可点。
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS.map(row => ({ ...row, projectId: "p2" })), total: 10, truncated: true });
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await selectFixtureNode();

    const button = screen.getByRole("button", { name: "加载更多子图" });
    expect(button).not.toHaveProperty("disabled", true);

    // 旧分页响应迟到（被丢弃）后，按钮仍保持可用。
    p1More.resolve({ characters: [], total: 10, truncated: false });
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "加载更多子图" })).not.toHaveProperty("disabled", true);
    });
  });

  it("切换项目后旧项目首屏响应不写回新项目", async () => {
    const p1Chars = deferred<CharacterListResult>();
    api.novelCharacterList.mockImplementationOnce(() => p1Chars.promise);
    const { rerender } = render(<SettingsGraphPanel {...props()} />);
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenCalledWith("p1", null, { limit: 200, offset: 0 });
    });

    api.novelCharacterList.mockResolvedValueOnce({
      characters: [character({ id: "c-new", name: "新项目人物", projectId: "p2" })],
      total: 1,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await selectFixtureNode("新项目人物");

    p1Chars.resolve({
      characters: [character({ id: "c-old", name: "旧项目人物" })],
      total: 1,
      truncated: false,
    });
    await waitFor(() => {
      expect(screen.queryByText("旧项目人物")).toBeNull();
    });
    expect(screen.getByRole("heading", { name: "新项目人物" })).toBeTruthy();
  });

  it("追加分页时同 id 节点/边不重复入图（按 id 去重）", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS, total: 11, truncated: true });
    api.novelWorldviewList.mockResolvedValue({
      entries: ENTRIES,
      total: 6,
      filteredTotal: 6,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    // 第二页带回重复 id（c1、w1）与一个新人物 c9（无所属，不产生新成员边）。
    api.novelCharacterList.mockResolvedValue({
      characters: [
        character({ id: "c1", name: "林森" }),
        character({ id: "c9", name: "追加新人", faction: "" }),
      ],
      total: 11,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [entry({ id: "w1", name: "江城篮球队" })],
      total: 6,
      filteredTotal: 6,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });
    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));
    await waitFor(() => {
      expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", null, {
        limit: 200,
        offset: 4,
      });
    });

    const overview = screen.getByRole("region", { name: "关系网络概览" });
    // 初始 10 节点（4 人物 + 6 条目），去重后仅追加 c9 → 11；边仍为 2 成员 + 1 关系 = 3。
    expect(within(overview).getByText(/已加载节点 11/)).toBeTruthy();
    expect(within(overview).getByText(/已加载边 3/)).toBeTruthy();
  });

  it("分页说明分别列明人物关系当前加载数量和服务端总量", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();
    expect(
      screen.getByText(/人物关系已加载 1 \/ 共 1/),
    ).toBeTruthy();
  });

  // ── P2-2. 同名势力歧义：多个同名跳过成员边并提示；唯一名称正常挂边 ──────

  it("两个同名势力：不生成所属边并展示歧义提示，人物之间不误连 2 跳路径", async () => {
    const dupCharacters = [
      character({ id: "c1", name: "林森", faction: "江城篮球队" }),
      character({ id: "c2", name: "陈默", faction: "江城篮球队", aliases: "" }),
    ];
    const dupEntries = [
      entry({ id: "w1", kind: "faction", name: "江城篮球队" }),
      entry({ id: "w7", kind: "faction", name: "江城篮球队" }),
    ];
    api.novelCharacterList.mockResolvedValue({ characters: dupCharacters, total: 2, truncated: false });
    api.novelWorldviewList.mockResolvedValue({
      entries: dupEntries,
      total: 2,
      filteredTotal: 2,
      truncated: false,
      kindCounts: { ...EMPTY_COUNTS, faction: 2 },
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    expect(
      screen.getByText(/设定中存在 2 个同名势力『江城篮球队』，旧版文字所属关系无法唯一确定，已跳过/),
    ).toBeTruthy();

    // 没有任何可核对边：列表为空态，且不经过误挂势力形成路径。
    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByText("暂无可核对的关系边")).toBeTruthy();
    expect(screen.getByText("当前可见子图中暂未找到两跳内可达路径")).toBeTruthy();
  });

  it("势力名称唯一匹配：所属/成员边正常生成", async () => {
    const singleCharacters = [character({ id: "c1", name: "林森", faction: "江城篮球队" })];
    const singleEntries = [entry({ id: "w1", kind: "faction", name: "江城篮球队" })];
    api.novelCharacterList.mockResolvedValue({ characters: singleCharacters, total: 1, truncated: false });
    api.novelWorldviewList.mockResolvedValue({
      entries: singleEntries,
      total: 1,
      filteredTotal: 1,
      truncated: false,
      kindCounts: { ...EMPTY_COUNTS, faction: 1 },
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    // 表头 1 行 + 1 条成员边
    expect(rows).toHaveLength(2);
    expect(within(table).getAllByText("所属/成员")).toHaveLength(1);
  });

  // ── 后台刷新：refreshing 保留旧数据；stale-error 保留旧数据并给重试 ──

  it("后台刷新中：旧图谱保留，出现 refreshing 轻提示，不出现 alert", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    api.novelCharacterList.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    await waitFor(() => {
      expect(screen.getByText("正在更新关系图谱…")).toBeTruthy();
    });
    // 旧数据未被清空
    expect(screen.getByRole("heading", { name: "林森" })).toBeTruthy();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("刷新失败：保留旧图谱，展示 stale-error 提示与重试，不降级为空态", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    api.novelCharacterList.mockRejectedValueOnce(new Error("刷新时数据库不可用"));
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));

    await waitFor(() => {
      expect(screen.getByText("更新失败，正在显示上次读取的图谱")).toBeTruthy();
    });
    expect(screen.getByText("刷新时数据库不可用")).toBeTruthy();
    // 旧图谱与旧详情仍在 DOM：中心节点 + 邻接节点都未被清空
    expect(screen.getByRole("heading", { name: "林森" })).toBeTruthy();
    const group = await screen.findByRole("group", { name: NETWORK });
    expect(within(group).getByRole("button", { name: /^人物 陈默/ })).toBeTruthy();
    // 未退化成整页首载错误态，也不是空图/空列表
    expect(screen.queryByText("关系图谱读取失败")).toBeNull();
    expect(screen.queryByText("还没有人物与设定条目")).toBeNull();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);

    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS });
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await selectFixtureNode();
  });

  // ── 局部辅助数据失败：章节关联单独报错并可重试，不伪装成暂无关联 ──

  it("章节关联读取失败：局部错误提示 + 重试，不显示为暂无关联章节", async () => {
    api.novelEntityRefList.mockRejectedValueOnce(new Error("引用接口拒绝"));
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    await waitFor(() => {
      expect(screen.getByText("章节关联读取失败")).toBeTruthy();
    });
    expect(screen.getByText("引用接口拒绝")).toBeTruthy();
    expect(screen.queryByText("暂无关联章节")).toBeNull();

    api.novelEntityRefList.mockResolvedValue(defaultRefs());
  api.novelChapterList.mockResolvedValue({chapters: [], truncated: false});
  api.novelStoryPlanningSnapshot.mockResolvedValue({nodes: [], plotlines: [], nodePlotlines: []});
  api.novelTimelineSnapshot.mockResolvedValue({events: [], relations: [], presentations: [], eventLinks: []});
  api.novelScenePlanningSnapshot.mockResolvedValue({scenes: [], links: []});
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => {
      expect(screen.getByText("第一章 开场")).toBeTruthy();
    });
  });

  // ── 无障碍：SVG 为可交互组，节点可键盘选择，方向键在邻接间移动 ──

  it("图谱外层是交互 group 而非静态 img；节点可访问名包含类型与名称", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const group = await screen.findByRole("group", { name: NETWORK });
    expect(group.querySelector("svg.novel-global-edges")).not.toBeNull();

    const neighbor = within(group).getByRole("button", { name: /^人物 陈默/ });
    expect(neighbor.getAttribute("aria-label")).toContain("人物");
    const factionNode = within(group).getByRole("button", { name: /^国家\/组织\/势力 江城篮球队/ });
    expect(factionNode.getAttribute("aria-label")).toContain("组织/势力");
  });

  it("节点 Enter/Space 选择与鼠标一致；方向键在邻接节点间移动", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const group = await screen.findByRole("group", { name: NETWORK });

    const neighbor = within(group).getByRole("button", { name: /^人物 陈默/ });
    fireEvent.keyDown(neighbor, { key: "Enter" });
    const detail = screen.getByTestId("graph-detail");
    expect(await within(detail).findByRole("heading", { name: "陈默" })).toBeTruthy();

    // 中心节点变为陈默；方向键应把选中移动到它的下一个邻接节点
    const center = within(group).getByRole("button", { name: /^人物 陈默/ });
    fireEvent.keyDown(center, { key: "ArrowRight" });
    await waitFor(() => {
      const heading = detail.querySelector(".novel-graph-detail-head h3");
      expect(["江城篮球队", "林森"]).toContain(heading?.textContent);
    });
  });

  // ── 检索与空态区分 ──

  it("关键词检索按名称/别名/标签收窄实体，清空后恢复", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });

    fireEvent.change(screen.getByLabelText(/检索实体名称/), {
      target: { value: "苏晚晴" },
    });
    await waitFor(() => {
      expect(within(tree).queryByText("林森")).toBeNull();
      expect(within(tree).getByText("苏晚晴")).toBeTruthy();
    });

    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    await waitFor(() => {
      expect(within(tree).getByText("林森")).toBeTruthy();
    });
  });

  it("有节点但没有真实关系边：关系图给出独立无关系边提示，不冒充空项目", async () => {
    const soloCharacters = [character({ id: "c1", name: "林森", faction: "" })];
    api.novelCharacterList.mockResolvedValue({
      characters: soloCharacters,
      total: 1,
      truncated: false,
    });
    api.novelWorldviewList.mockResolvedValue({
      entries: [],
      total: 0,
      filteredTotal: 0,
      truncated: false,
      kindCounts: EMPTY_COUNTS,
    });
    api.novelCharacterRelationList.mockResolvedValue(relationPage([]));

    render(<SettingsGraphPanel {...props()} />);
    await selectFixtureNode();

    expect(await screen.findByText("当前子图中还没有可核对的关系边")).toBeTruthy();
    // 不是页面级「还没有人物与设定条目」空态
    expect(screen.queryByText("还没有人物与设定条目")).toBeNull();
  });

  it("页头通栏位于三栏之前：根容器首个元素子节点，不被网格排到侧栏/主区/详情之后", async () => {
    render(<SettingsGraphPanel {...props()} />);
    const header = await screen.findByTestId("settings-graph-header");
    const root = document.querySelector(".novel-graph-shell");
    const side = screen.getByTestId("graph-filters");

    // 页头是根容器的首个元素子节点
    expect(root?.firstElementChild).toBe(header);
    // DOM 顺序上页头先于三栏网格项（筛选侧栏），避免被自动放置到三栏之后的隐式行
    expect(header.compareDocumentPosition(side) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("CSS 契约：页头显式落到 header 区域/首行，不与三栏同行", () => {
    const css = readFileSync(
      "src/workbench/creative/novel/settingsGraph.css",
      "utf8",
    );

    // ① 页头规则显式分配 grid-area: header（或显式 grid-row: 1）；
    //    只加 grid-column 而无行/区域分配，网格自动放置仍会把它排到三栏之后。
    const headerRule = css.match(/\.ui-page-header\s*{[^}]*}/)?.[0] ?? "";
    expect(/grid-area:\s*header/.test(headerRule) || /grid-row:\s*1\b/.test(headerRule)).toBe(true);

    // ② 主区模板至少含一个 header 行
    expect(/grid-template-areas\s*:[\s\S]*?"header/.test(css)).toBe(true);

    // ③ 三栏自成一行，且与页头行是不同的模板行（base 两行区域同时存在）
    expect(css).toContain('"header header header"');
    expect(css).toContain('"side main detail"');

    // 窄档单列区域同样给页头分配独立行，避免窄档错位
    const narrowBlock = css.split("@container ui-page (max-width: 760px)")[1] ?? "";
    expect(narrowBlock).toContain('"header"');
    expect(narrowBlock).not.toContain('"header main side detail"');
  });
});
