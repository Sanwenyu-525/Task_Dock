/**
 * @vitest-environment jsdom
 */
//! 规则/能力详情视图（2026-11-27）：字段回显、refs 出场口径、无字段区块降级、
//! 同类条目排除自身、归档只读、空描述/空标签态。直接手写 props 渲染视图，
//! 不经过 WorldviewPanel；RefSection 依赖的 IPC 全部 mock 为空结果。

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(() => Promise.resolve({ chapters: [] })),
  novelVolumeList: vi.fn(() => Promise.resolve({ volumes: [] })),
  novelEntityRefList: vi.fn(() => Promise.resolve({ refs: [] })),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefUpdate: vi.fn(),
  novelEntityRefDelete: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { AbilityDetailView } from "./AbilityDetailView";
import type { SettingDetailProps } from "./settingDetailProps";
import type {
  NovelCharacter,
  NovelCharacterRelation,
  NovelEntityRef,
  NovelWorldviewEntry,
} from "./types";

const NOW = "2026-11-27T09:00:00+00:00";

function makeRef(
  id: string,
  chapterId: string,
  chapterTitle: string,
  sortOrder: number,
  over: Partial<NovelEntityRef> = {},
): NovelEntityRef {
  return {
    projectId: "p1",
    entityType: "worldview",
    entityId: "w1",
    entityName: "篮球决策模型",
    entityKind: "ability",
    volumeTitle: "正篇",
    appearanceType: "",
    note: "",
    createdAt: NOW,
    volumeId: "v1",
    volumeSortOrder: 0,
    chapterSortOrder: 0,
    chapterCreatedAt: NOW,
    volumeCreatedAt: NOW,
    chapterExists: true,
    ...over,
    id,
    chapterId,
    chapterTitle,
    sortOrder,
  };
}

function makeEntry(over: Partial<NovelWorldviewEntry>): NovelWorldviewEntry {
  return {
    id: "w1",
    projectId: "p1",
    kind: "ability",
    name: "篮球决策模型",
    description: "主角在篮球实践中逐步建立的决策与战术分析体系。",
    tags: ["篮球", "决策"],
    sortOrder: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const EMPTY_CHARACTERS: NovelCharacter[] = [];
const EMPTY_RELATIONS: NovelCharacterRelation[] = [];

function makeProps(over: Partial<SettingDetailProps> = {}): SettingDetailProps {
  return {
    entry: makeEntry({}),
    entries: [
      makeEntry({}),
      makeEntry({ id: "w2", name: "球员能力体系" }),
      makeEntry({ id: "w3", name: "局势预测" }),
      makeEntry({ id: "w4", kind: "location", name: "市体育馆" }),
    ],
    characters: EMPTY_CHARACTERS,
    charactersLoaded: true,
    relations: EMPTY_RELATIONS,
    relationsLoaded: true,
    refs: [],
    onRefsChange: vi.fn(),
    projectId: "p1",
    archived: false,
    onNotice: vi.fn(),
    onEdit: vi.fn(),
    ...over,
  };
}

function fieldValue(container: HTMLElement, label: string): string | null {
  const dts = [...container.querySelectorAll(".novel-ability-field dt")];
  const dt = dts.find((node) => node.textContent?.trim() === label);
  const dd = dt?.parentElement?.querySelector("dd");
  return dd?.textContent?.trim() ?? null;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AbilityDetailView 字段回显", () => {
  it("回显名称、描述、标签与类型徽章", () => {
    render(<AbilityDetailView {...makeProps()} />);

    expect(screen.getAllByText("篮球决策模型").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("主角在篮球实践中逐步建立的决策与战术分析体系。").length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("篮球")).toBeTruthy();
    expect(screen.getByText("决策")).toBeTruthy();
    expect(screen.getByText("能力与规则体系")).toBeTruthy();
  });
});

describe("refs 出场口径", () => {
  it("同一章多条引用只算一章，首次出现取次序最早一章", () => {
    const refs = [
      makeRef("r1", "c1", "新的思路", 0, { chapterSortOrder: 0, note: "首次建立" }),
      makeRef("r2", "c1", "新的思路", 1, { chapterSortOrder: 0 }),
      makeRef("r3", "c2", "战术试验", 2, { chapterSortOrder: 1 }),
    ];
    const { container } = render(<AbilityDetailView {...makeProps({ refs })} />);

    const rows = container.querySelectorAll(".novel-ability-chapter-list li");
    expect(rows).toHaveLength(2);
    expect(screen.getByText("共 2 章")).toBeTruthy();
    expect(fieldValue(container, "首次出现")).toBe("正篇 / 新的思路");
  });

  it("refs 为空时首次出现与出场记录写「暂未提供」，不显示 0 章", () => {
    const { container } = render(<AbilityDetailView {...makeProps({ refs: [] })} />);

    expect(fieldValue(container, "首次出现")).toBe("暂未提供");
    expect(screen.getByText("暂未提供出场与应用记录")).toBeTruthy();
    // 本视图出场记录卡片在无 refs 时不渲染章数；RefSection 自身的计数属共享组件行为。
    expect(container.querySelector(".novel-ability-chapter-list")).toBeNull();
  });
});

describe("无字段区块诚实降级", () => {
  it("体系类型/所属领域/适用范围/当前阶段占位，不出现臆造 Lv 分级与达成状态", () => {
    const { container } = render(<AbilityDetailView {...makeProps()} />);

    expect(fieldValue(container, "体系类型")).toBe("暂未提供");
    expect(fieldValue(container, "所属领域")).toBe("暂未提供");
    expect(fieldValue(container, "适用范围")).toBe("暂未提供");
    expect(fieldValue(container, "当前阶段")).toBe("暂未提供");

    expect(container.textContent).not.toMatch(/Lv\.?\s*\d/);
    expect(container.textContent).not.toContain("已达成");
    expect(container.textContent).not.toContain("未解锁");
  });

  it("关联关系四格与限制代价全部占位，不编造计数", () => {
    render(<AbilityDetailView {...makeProps()} />);

    expect(screen.getByText("关联人物")).toBeTruthy();
    expect(screen.getByText("关联规则")).toBeTruthy();
    expect(screen.getByText("关联组织")).toBeTruthy();
    expect(screen.getByText("关联事件")).toBeTruthy();
    expect(screen.getByText("暂未提供限制与代价记录")).toBeTruthy();
    expect(screen.queryByText(/\(\d+\)/)).toBeNull();
  });

  it("人物档案未加载时人物格降级「暂未提供」，不显示 0", () => {
    render(<AbilityDetailView {...makeProps({ charactersLoaded: false })} />);

    expect(screen.getByText("暂未提供（人物档案未加载）")).toBeTruthy();
    expect(screen.queryByText(/0 人|0 条/)).toBeNull();
  });
});

describe("同类条目", () => {
  it("只罗列同 kind 且排除自身，不混入其它类型", () => {
    const { container } = render(<AbilityDetailView {...makeProps()} />);

    expect(screen.getByText("球员能力体系")).toBeTruthy();
    expect(screen.getByText("局势预测")).toBeTruthy();
    expect(screen.queryByText("市体育馆")).toBeNull();
    // 同类条目列表内不含自身（头部与正式名称中的名称不属于该列表）。
    const siblingList = container.querySelector(".novel-ability-sibling-list");
    expect(siblingList?.textContent).not.toContain("篮球决策模型");
    expect(screen.getByText("仅同类罗列，未建立体系结构")).toBeTruthy();
  });
});

describe("同类条目范围口径（P2-4）", () => {
  it("entriesTotal 205 + truncated：显示已加载 N / 共 205（还有未加载同类条目）", () => {
    render(
      <AbilityDetailView
        {...makeProps({ entriesTotal: 205, entriesTruncated: true })}
      />,
    );

    expect(screen.getByText(/已加载 2 \/ 共 205（还有未加载同类条目）/)).toBeTruthy();
  });

  it("entriesTotal 缺失：不显示全量分母，不出现 0 条", () => {
    render(<AbilityDetailView {...makeProps()} />);

    expect(screen.getByText("仅同类罗列，未建立体系结构")).toBeTruthy();
    expect(screen.queryByText(/共 0|0 条/)).toBeNull();
  });
});

describe("归档只读", () => {
  it("归档时编辑按钮禁用且不触发 onEdit，说明只读状态", () => {
    const onEdit = vi.fn();
    render(<AbilityDetailView {...makeProps({ archived: true, onEdit })} />);

    const editButton = screen.getByRole("button", { name: "编辑规则/能力条目" });
    expect(editButton.hasAttribute("disabled")).toBe(true);
    fireEvent.click(editButton);
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText("项目已归档，当前为只读状态")).toBeTruthy();
  });

  it("非归档时点击编辑触发 onEdit", () => {
    const onEdit = vi.fn();
    render(<AbilityDetailView {...makeProps({ onEdit })} />);

    const editButton = screen.getByRole("button", { name: "编辑规则/能力条目" });
    fireEvent.click(editButton);
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

describe("空态", () => {
  it("空描述与空标签分别占位", () => {
    render(
      <AbilityDetailView
        {...makeProps({
          entry: makeEntry({ description: "", tags: [] }),
        })}
      />,
    );

    expect(screen.getByText("暂未提供简介")).toBeTruthy();
    expect(screen.getByText("暂未设置标签")).toBeTruthy();
  });
});

describe("AbilityDetailView · 全书顺序口径（P1-A 根因修复）", () => {
  it("refs 数组倒序时仍按章节顺序取首次出现", () => {
    const refs = [
      makeRef("r3", "c2", "战术试验", 2, { chapterSortOrder: 2 }),
      makeRef("r1", "c1", "新的思路", 0, { chapterSortOrder: 1 }),
    ];
    const { container } = render(<AbilityDetailView {...makeProps({ refs })} />);

    expect(fieldValue(container, "首次出现")).toBe("正篇 / 新的思路");
  });

  it("章节已删/悬空时首次出现写暂未提供，不猜位置且不崩溃", () => {
    const refs = [
      makeRef("r1", "c1", "新的思路", 0, { chapterSortOrder: 1, chapterExists: true }),
      makeRef("r2", "c2", "战术试验", 2, { chapterSortOrder: 2, chapterExists: false }),
    ];
    const { container } = render(<AbilityDetailView {...makeProps({ refs })} />);

    expect(fieldValue(container, "首次出现")).toBe("暂未提供");
  });
});
