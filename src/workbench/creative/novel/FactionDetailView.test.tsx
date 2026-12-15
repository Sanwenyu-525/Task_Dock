/**
 * @vitest-environment jsdom
 */
//! 势力/组织详情视图测试：真实字段回显、成员精确匹配派生、未加载/无命中降级、
//! 不可派生区块占位、归档只读、空描述/空标签态、关联章节计数。
//! 直接渲染 FactionDetailView 并手写 props，不经过 WorldviewPanel。

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefDelete: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { FactionDetailView } from "./FactionDetailView";
import type { SettingDetailProps } from "./settingDetailProps";
import type {
  NovelCharacter,
  NovelEntityRef,
  NovelWorldviewEntry,
} from "./types";

function makeEntry(overrides: Partial<NovelWorldviewEntry> = {}): NovelWorldviewEntry {
  return {
    id: "w1",
    projectId: "p1",
    kind: "faction",
    name: "江城篮球队",
    description: "一支校园篮球队，目标是赢下市级联赛冠军。",
    tags: ["热血", "篮球"],
    sortOrder: 0,
    createdAt: "2026-11-16T09:00:00+00:00",
    updatedAt: "2026-11-16T09:00:00+00:00",
    ...overrides,
  };
}

function makeCharacter(
  id: string,
  name: string,
  faction: string,
  aliases = "",
): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases,
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction,
    factionEntryId: faction.trim() === "江城篮球队" ? "w1" : null,
    status: "unknown",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: "2026-11-16T09:00:00+00:00",
    updatedAt: "2026-11-16T09:00:00+00:00",
  };
}

function makeRef(id: string, chapterId: string, chapterTitle: string): NovelEntityRef {
  return {
    id,
    projectId: "p1",
    entityType: "worldview",
    entityId: "w1",
    entityName: "江城篮球队",
    entityKind: "faction",
    chapterId,
    chapterTitle,
    volumeTitle: "",
    appearanceType: "",
    sortOrder: 0,
    note: "",
    createdAt: "2026-11-16T09:00:00+00:00",
  };
}

function makeProps(overrides: Partial<SettingDetailProps> = {}): SettingDetailProps {
  return {
    entry: makeEntry(),
    entries: [],
    characters: [],
    charactersLoaded: true,
    charactersTotal: overrides.characters?.filter((row) => row.projectId === (overrides.entry?.projectId ?? "p1")
      && row.factionEntryId === (overrides.entry?.id ?? "w1")).length ?? 0,
    relations: [],
    relationsLoaded: true,
    refs: [],
    onRefsChange: vi.fn(),
    projectId: "p1",
    archived: false,
    onNotice: vi.fn(),
    onEdit: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
  api.novelEntityRefList.mockResolvedValue({ refs: [] });
});

afterEach(() => cleanup());

describe("FactionDetailView · 真实字段回显", () => {
  it("回显名称、描述与标签", () => {
    render(<FactionDetailView {...makeProps()} />);

    expect(screen.getAllByText("江城篮球队").length).toBeGreaterThanOrEqual(2);
    expect(
      screen.getAllByText("一支校园篮球队，目标是赢下市级联赛冠军。").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("热血")).toBeTruthy();
    expect(screen.getByText("篮球")).toBeTruthy();
    // 类型标签来自 kind，不编造「校队/主要势力」徽章。
    expect(screen.getAllByText("国家/组织/势力").length).toBeGreaterThanOrEqual(1);
  });

  it("空描述显示「暂未提供简介」，空标签显示「暂未设置标签」", () => {
    render(
      <FactionDetailView
        {...makeProps({ entry: makeEntry({ description: "", tags: [] }) })}
      />,
    );

    expect(screen.getAllByText("暂未提供简介").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("暂未设置标签")).toBeTruthy();
  });
});

describe("FactionDetailView · 成员稳定关联", () => {
  it("同名、改名和仅文本不会覆盖已明确的稳定关联；外项目人物不混入", () => {
    render(<FactionDetailView {...makeProps({ entry: makeEntry({ name: "改名后的球队" }), characters: [
      { ...makeCharacter("c1", "已绑定成员", "旧身份文字"), factionEntryId: "w1" },
      { ...makeCharacter("c2", "同名其他队成员", "改名后的球队"), factionEntryId: "w2" },
      { ...makeCharacter("c3", "仅文字人物", "改名后的球队"), factionEntryId: null },
      { ...makeCharacter("c4", "外项目人物", ""), projectId: "p2", factionEntryId: "w1" },
    ], charactersTotal: 1 })} />);
    expect(screen.getByText("已绑定成员")).toBeTruthy();
    expect(screen.queryByText("同名其他队成员")).toBeNull();
    expect(screen.queryByText("仅文字人物")).toBeNull();
    expect(screen.queryByText("外项目人物")).toBeNull();
    expect(screen.getByText(/核心成员：1 人/)).toBeTruthy();
  });

  it("旧版缺字段只能显示已加载文字匹配，不使用服务端总数冒充关联全量", () => {
    const legacy = { ...makeCharacter("c1", "旧版文字成员", "江城篮球队"), factionEntryId: undefined };
    render(<FactionDetailView {...makeProps({ characters: [legacy], charactersTotal: 1000 })} />);
    expect(screen.getByText("旧版文字成员")).toBeTruthy();
    expect(screen.getByText(/核心成员：已加载范围内 1 人（旧版文字匹配，未确认关联）/)).toBeTruthy();
    expect(screen.getByText(/以上仅为已加载范围内的文字匹配/)).toBeTruthy();
    expect(screen.queryByText(/1000 人/)).toBeNull();
  });

  it("只有 factionEntryId 命中的人物进入成员区，非命中人物不展示", () => {
    const members = [
      makeCharacter("c1", "林激", "江城篮球队"),
      makeCharacter("c2", "周屿", "江城篮球队", "小前锋"),
    ];
    const outsiders = [
      makeCharacter("c3", "陈默", "星火训练营"),
      makeCharacter("c4", "许晶", "别的队伍"),
    ];
    render(
      <FactionDetailView
        {...makeProps({ characters: [...members, ...outsiders] })}
      />,
    );

    expect(screen.getByText("林激")).toBeTruthy();
    expect(screen.getByText("周屿")).toBeTruthy();
    expect(screen.getByText("小前锋")).toBeTruthy();
    expect(screen.queryByText("陈默")).toBeNull();
    expect(screen.queryByText("许晶")).toBeNull();
  });

  it("只有一个命中时成员计数为 1 人，相关人物计数同步", () => {
    render(
      <FactionDetailView
        {...makeProps({ characters: [makeCharacter("c1", "林激", "江城篮球队")] })}
      />,
    );

    expect(screen.getByText(/核心成员：1 人/)).toBeTruthy();
    const peopleRow = screen
      .getByText("相关人物")
      .closest(".novel-faction-count-row");
    expect(peopleRow).toBeTruthy();
    expect(within(peopleRow as HTMLElement).getByText("1 人")).toBeTruthy();
  });

  it("加载完成但无命中：显示暂无成员记录，计数 0 人", () => {
    render(
      <FactionDetailView
        {...makeProps({ characters: [makeCharacter("c3", "陈默", "星火训练营")] })}
      />,
    );

    expect(screen.getByText(/暂无成员记录/)).toBeTruthy();
    expect(screen.getByText(/核心成员：0 人/)).toBeTruthy();
  });

  it("charactersTruncated 时显示「已加载 N / 共 M（还有未加载成员）」，不把当前页当全部", () => {
    render(
      <FactionDetailView
        {...makeProps({
          characters: [makeCharacter("c1", "林激", "江城篮球队")],
          charactersTotal: 5,
          charactersTruncated: true,
        })}
      />,
    );

    const counted = screen.getAllByText(/已加载 1 \/ 共 5 人（还有未加载成员）/);
    expect(counted.length).toBeGreaterThanOrEqual(1);
  });

  it("total 大于已加载但未截断：显示共 M 人（已加载 N）", () => {
    render(
      <FactionDetailView
        {...makeProps({
          characters: [makeCharacter("c1", "林激", "江城篮球队")],
          charactersTotal: 3,
          charactersTruncated: false,
        })}
      />,
    );

    const counted = screen.getAllByText(/3 人（已加载 1）/);
    expect(counted.length).toBeGreaterThanOrEqual(1);
  });

  it("人物档案未加载：成员区与相关人物均标注暂未提供，绝不显示 0 人", () => {
    render(
      <FactionDetailView
        {...makeProps({
          characters: [makeCharacter("c1", "林激", "江城篮球队")],
          charactersLoaded: false,
        })}
      />,
    );

    expect(
      screen.getByText("人物档案未加载/读取失败，成员暂未提供"),
    ).toBeTruthy();
    expect(screen.queryByText(/0 人/)).toBeNull();
    const peopleRow = screen
      .getByText("相关人物")
      .closest(".novel-faction-count-row");
    expect(peopleRow).toBeTruthy();
    expect(within(peopleRow as HTMLElement).getByText("暂未提供")).toBeTruthy();
  });
});

describe("FactionDetailView · 不可派生区块占位", () => {
  it("基础信息/核心特征/近期动态/关系图/其它关联计数均写暂未提供，不造数据", () => {
    render(<FactionDetailView {...makeProps()} />);

    // 基础信息字段行标签在位，无字段取值占位。
    for (const label of ["简称", "所属机构", "成立时间", "重要性", "当前状态"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
    expect(screen.getAllByText("暂未提供").length).toBeGreaterThanOrEqual(5);
    expect(screen.getByText("暂未提供核心特征")).toBeTruthy();
    expect(screen.getByText("暂未提供近期动态记录")).toBeTruthy();
    expect(
      screen.getByText("暂未提供组织关系数据（本地未接入势力间关系字段）"),
    ).toBeTruthy();

    // 右栏其它关联计数无字段，占位而非编造数字。
    for (const label of ["相关地点", "相关事件", "相关规则", "相关物品 / 资源"]) {
      const row = screen.getByText(label).closest(".novel-faction-count-row");
      expect(row).toBeTruthy();
      expect(within(row as HTMLElement).getByText("暂未提供")).toBeTruthy();
    }

    // 不渲染假关系节点、假星级、假日期或假组织架构。
    expect(screen.queryByText("城市联赛联盟")).toBeNull();
    expect(screen.queryByText("飞跃体育科技")).toBeNull();
  });

  it("关联章节计数按章节去重，来自真实 refs", () => {
    const refs = [
      makeRef("r1", "ch1", "第一章"),
      makeRef("r2", "ch1", "第一章"),
      makeRef("r3", "ch2", "第二章"),
    ];
    render(<FactionDetailView {...makeProps({ refs })} />);

    const chapterLabel = screen
      .getAllByText("关联章节")
      .find((el) => el.classList.contains("novel-faction-count-label"));
    const chapterRow = chapterLabel?.closest(".novel-faction-count-row");
    expect(chapterRow).toBeTruthy();
    expect(within(chapterRow as HTMLElement).getByText("2 章")).toBeTruthy();
  });
});

describe("FactionDetailView · 归档只读", () => {
  it("归档项目：编辑按钮禁用并说明只读原因，点编辑不触发回调", () => {
    const onEdit = vi.fn();
    render(<FactionDetailView {...makeProps({ archived: true, onEdit })} />);

    const editButton = screen.getByRole("button", { name: "编辑势力/组织条目" });
    expect((editButton as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/项目已归档/)).toBeTruthy();

    editButton.click();
    expect(onEdit).not.toHaveBeenCalled();
  });

  it("非归档：点编辑回调 onEdit 交回面板切表单", () => {
    const onEdit = vi.fn();
    render(<FactionDetailView {...makeProps({ onEdit })} />);

    screen.getByRole("button", { name: "编辑势力/组织条目" }).click();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});
