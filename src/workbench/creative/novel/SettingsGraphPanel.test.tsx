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

    const typeGroup = screen.getByRole("group", { name: "设定类型筛选" });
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

  it("无数据时空态诚实展示，不画假节点", async () => {
    api.novelCharacterList.mockResolvedValue({ characters: [] });
    api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
    api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
    render(<SettingsGraphPanel {...props()} />);

    expect(await screen.findByText("当前筛选下没有可绘制的节点")).toBeTruthy();
    expect(screen.queryByRole("img", { name: /为中心的关系图/ })).toBeNull();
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
});
