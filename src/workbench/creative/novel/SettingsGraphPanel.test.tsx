/**
 * @vitest-environment jsdom
 */
//! 设定关系总览面板：真实计数、faction 精确匹配、人物关系标签、未接入项禁用、
//! 三视图切换、空态、失败重试、路径诚实文案、详情统计不臆造。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelEntityRefList: vi.fn(),
}));

vi.mock("./ipc", () => api);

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

beforeEach(() => {
  vi.clearAllMocks();
  api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS });
  api.novelWorldviewList.mockResolvedValue({ entries: ENTRIES, total: ENTRIES.length });
  api.novelCharacterRelationList.mockResolvedValue({ relations: RELATIONS });
  api.novelEntityRefList.mockResolvedValue(defaultRefs());
});

afterEach(cleanup);

describe("SettingsGraphPanel", () => {
  it("真实计数：人物数与各 kind 条目数出现在筛选器与概览卡", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    await screen.findByRole("heading", { name: "林森" });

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
    await screen.findByRole("heading", { name: "林森" });

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    expect(within(table).getByText("好友")).toBeTruthy();
    expect(within(table).getAllByText("陈默").length).toBeGreaterThan(0);
  });

  it("未接入的导航项与关系类型禁用且不可点击，不触发 switchModule", async () => {
    const switchModule = vi.fn();
    render(<SettingsGraphPanel {...props({ switchModule })} />);
    await screen.findByRole("heading", { name: "林森" });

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

  it("三视图切换真实可用：层级图选节点 → 详情展示；列表图成行；关系图回到 SVG", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });
    fireEvent.click(within(tree).getByRole("button", { name: /陈默/ }));
    expect(await screen.findByRole("heading", { name: "陈默" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByRole("table")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "关系图" }));
    expect(await screen.findByRole("img", { name: /为中心的关系图/ })).toBeTruthy();
  });

  it("无任何人物与关系：页面级空态给出人物/世界观入口，不画假节点", async () => {
    const switchModule = vi.fn();
    api.novelCharacterList.mockResolvedValue({ characters: [] });
    api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    render(<SettingsGraphPanel {...props({ switchModule })} />);

    expect(await screen.findByText("还没有人物与关系")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /为中心的关系图/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "打开人物档案" }));
    expect(switchModule).toHaveBeenCalledWith("characters");
    fireEvent.click(screen.getByRole("button", { name: "打开世界观资料" }));
    expect(switchModule).toHaveBeenCalledWith("worldview");
  });

  it("有数据但筛选无结果：no-results 空态提供清除筛选入口，恢复后画布回来", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    const typeGroup = screen.getByRole("group", { name: "范围筛选" });
    for (const checkbox of within(typeGroup).getAllByRole("checkbox")) {
      fireEvent.click(checkbox);
    }

    expect(await screen.findByText("当前筛选下没有可绘制的节点")).toBeTruthy();
    expect(screen.queryByText("还没有人物与关系")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(await screen.findByRole("img", { name: /为中心的关系图/ })).toBeTruthy();
  });

  it("画布是主视觉：路径分析位于右侧详情节，中栏不再堆放底部卡片", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    expect(await screen.findByRole("heading", { name: "林森" })).toBeTruthy();
  });

  it("孤立节点没有两跳内可达路径时显示诚实文案", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    fireEvent.click(screen.getByRole("tab", { name: "层级图" }));
    const tree = await screen.findByRole("group", { name: "层级图" });
    fireEvent.click(within(tree).getByRole("button", { name: /苏晚晴/ }));

    expect(await screen.findByText("暂未提供可核对路径。")).toBeTruthy();
  });

  it("详情只展示可核对统计，地点/物品/规则/事件不出现臆造计数", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    expect(screen.getByText(/共 1 章：第一章 开场/)).toBeTruthy();

    // 主要关联列出真实邻接边
    const related = screen.getByRole("region", { name: "主要关联（部分）" });
    expect(within(related).getByText("江城篮球队")).toBeTruthy();
    expect(within(related).getByText("陈默")).toBeTruthy();
  });

  it("归档项目显示只读说明，详情只读可查看", async () => {
    render(<SettingsGraphPanel {...props({ archived: true })} />);
    await screen.findByText(/项目已归档；本面板为只读视图/);
    expect(await screen.findByRole("heading", { name: "林森" })).toBeTruthy();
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
    api.novelCharacterRelationList.mockResolvedValue({ relations: chainRelations });

    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    api.novelCharacterRelationList.mockResolvedValue({ relations: RELATIONS });

    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });

    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    // 未过滤：经组织形成 2 跳路径
    const pathCard = screen.getByRole("region", { name: "关联路径" });
    expect(within(pathCard).getByText("（2 跳）")).toBeTruthy();

    // 取消勾选「组织/势力」：成员边两端不可见，边应被剔除
    const typeGroup = screen.getByRole("group", { name: "范围筛选" });
    fireEvent.click(within(typeGroup).getByRole("checkbox", { name: /组织\/势力/ }));

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByText("暂无可核对的关系边")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "关系图" }));
    expect(await screen.findByText("暂未提供可核对路径。")).toBeTruthy();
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
    await screen.findByRole("heading", { name: "林森" });

    const banner = screen.getByRole("status");
    expect(banner.textContent).toMatch(/当前为已加载子图/);
    expect(banner.textContent).toMatch(/人物 4 \/ 共 10/);
    expect(banner.textContent).toMatch(/设定 6 \/ 共 20/);
    expect(banner.textContent).toMatch(/路径与计数不代表全量/);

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
    await screen.findByRole("heading", { name: "林森" });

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
    await screen.findByRole("heading", { name: "林森" });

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
    api.novelCharacterRelationList.mockResolvedValue({ relations: RELATIONS });

    const { rerender } = render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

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
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await screen.findByText("还没有人物与关系");

    p1MoreChars.resolve({
      characters: [character({ id: "c9", name: "旧分页残留" })],
      total: 10,
      truncated: false,
    });
    p1MoreEntries.resolve({ entries: [], total: 20, filteredTotal: 20, truncated: false, kindCounts: EMPTY_COUNTS });

    await waitFor(() => {
      expect(screen.queryByText("旧分页残留")).toBeNull();
    });
    expect(screen.getByText("还没有人物与关系")).toBeTruthy();
  });

  it("加载更多失败：已加载节点/边与图谱仍可查看，出现局部错误与重试入口", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS, total: 10, truncated: true });
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    api.novelCharacterList.mockRejectedValueOnce(new Error("分页 IPC 拒绝：数据库不可用"));
    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("分页 IPC 拒绝：数据库不可用");

    // 已加载内容与辐射图未被清空，图谱可继续查看。
    expect(screen.getByRole("heading", { name: "林森" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /为中心的关系图/ })).toBeTruthy();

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
    await screen.findByRole("heading", { name: "林森" });

    fireEvent.click(screen.getByRole("button", { name: "加载更多子图" }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: "加载中…" })).toHaveProperty("disabled", true);
    });

    // 切项目触发首屏重载；新项目首屏完成后按钮必须可点。
    api.novelCharacterList.mockResolvedValue({ characters: CHARACTERS, total: 10, truncated: true });
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await screen.findByRole("heading", { name: "林森" });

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
      characters: [character({ id: "c-new", name: "新项目人物" })],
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
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    rerender(<SettingsGraphPanel {...props({ projectId: "p2" })} />);
    await screen.findByRole("heading", { name: "新项目人物" });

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
    await screen.findByRole("heading", { name: "林森" });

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

  it("截断说明标注人物关系仍为全量快照的已知风险，不冒充分页口径", async () => {
    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });
    expect(
      screen.getByText(/人物关系当前为全量快照、不分页，图谱关系边受其影响/),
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
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });

    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    expect(
      screen.getByText(/设定中存在 2 个同名势力『江城篮球队』，所属关系无法唯一确定，已跳过/),
    ).toBeTruthy();

    // 没有任何可核对边：列表为空态，且不经过误挂势力形成路径。
    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    expect(await screen.findByText("暂无可核对的关系边")).toBeTruthy();
    expect(screen.getByText("暂未提供可核对路径。")).toBeTruthy();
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
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });

    render(<SettingsGraphPanel {...props()} />);
    await screen.findByRole("heading", { name: "林森" });

    fireEvent.click(screen.getByRole("tab", { name: "列表图" }));
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    // 表头 1 行 + 1 条成员边
    expect(rows).toHaveLength(2);
    expect(within(table).getAllByText("所属/成员")).toHaveLength(1);
  });
});
