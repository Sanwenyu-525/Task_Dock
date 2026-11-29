/**
 * @vitest-environment jsdom
 */
//! 物品/道具详情视图测试：直接渲染 ItemDetailView 并手写 props（不经过 WorldviewPanel）。
//!
//! 覆盖：名称/描述/标签回显；首次出现与出场记录来自 refs 的口径（同章多条只算一章）；
//! refs 为空时「暂未提供」而非 0 章；不可派生区块占位；archived 编辑禁用；
//! 空描述/空标签空态；共享 RefSection 渲染不炸并回灌 onRefsChange。

import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelEntityRefList: vi.fn(),
  novelEntityRefAdd: vi.fn(),
  novelEntityRefDelete: vi.fn(),
  novelChapterList: vi.fn(),
  novelVolumeList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ItemDetailView } from "./ItemDetailView";
import type { SettingDetailProps } from "./settingDetailProps";
import type { NovelEntityRef, NovelWorldviewEntry } from "./types";

const entry: NovelWorldviewEntry = {
  id: "w-item-1",
  projectId: "p1",
  kind: "item",
  name: "战术笔记本",
  description: "记录战术思路与比赛分析的笔记本。",
  tags: ["战术", "成长"],
  sortOrder: 0,
  createdAt: "",
  updatedAt: "",
};

let refSeq = 0;
function makeRef(overrides: Partial<NovelEntityRef> = {}): NovelEntityRef {
  refSeq += 1;
  return {
    id: `ref-${refSeq}`,
    projectId: "p1",
    entityType: "worldview",
    entityId: entry.id,
    entityName: entry.name,
    entityKind: "item",
    chapterId: "ch1",
    chapterTitle: "新环境",
    volumeTitle: "",
    appearanceType: "",
    sortOrder: 0,
    note: "",
    createdAt: "",
    volumeId: null,
    volumeSortOrder: null,
    chapterSortOrder: 0,
    chapterCreatedAt: "",
    volumeCreatedAt: null,
    chapterExists: true,
    ...overrides,
  };
}

/** 读取「首次出现」字段行的取值。 */
function firstValue(container: HTMLElement): string | null {
  const dt = [...container.querySelectorAll(".novel-entity-field dt")].find(
    (node) => node.textContent?.trim() === "首次出现",
  );
  const dd = dt?.parentElement?.querySelector("dd");
  return dd?.textContent?.trim() ?? null;
}

function baseProps(overrides: Partial<SettingDetailProps> = {}): SettingDetailProps {
  return {
    entry,
    entries: [],
    characters: [],
    charactersLoaded: true,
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
  api.novelEntityRefList.mockResolvedValue({ refs: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
});

afterEach(() => cleanup());

describe("ItemDetailView", () => {
  it("回显名称、描述与标签；点编辑触发 onEdit", () => {
    const onEdit = vi.fn();
    render(<ItemDetailView {...baseProps({ onEdit })} />);

    expect(screen.getAllByText("战术笔记本").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText("记录战术思路与比赛分析的笔记本。").length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("战术")).toBeTruthy();
    expect(screen.getByText("成长")).toBeTruthy();
    // 类型来自 entry.kind 中文标签。
    expect(screen.getAllByText("物品道具").length).toBeGreaterThanOrEqual(1);

    screen.getByRole("button", { name: "编辑物品条目" }).click();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("首次出现取 refs 中最早一条；出场记录按章去重，同章多条只算一章", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "新环境", chapterSortOrder: 0, sortOrder: 0, note: "初次登场" }),
      makeRef({ chapterId: "ch1", chapterTitle: "新环境", chapterSortOrder: 0, sortOrder: 1, note: "训练记录" }),
      makeRef({ chapterId: "ch2", chapterTitle: "战术雏形", chapterSortOrder: 1, sortOrder: 2, note: "团队雏形" }),
    ];
    render(<ItemDetailView {...baseProps({ refs })} />);

    // 基础信息「首次出现」与出场记录行都会出现最早章节标签。
    expect(screen.getAllByText("未分卷 / 新环境").length).toBeGreaterThanOrEqual(1);
    // 同章两条引用只算一章：共 2 章，不出现第 3 章计数。
    expect(screen.getByText("共 2 章")).toBeTruthy();
    expect(screen.getByText("未分卷 / 战术雏形")).toBeTruthy();
    // 引用备注回显。
    expect(screen.getByText("初次登场")).toBeTruthy();
    expect(screen.getByText("团队雏形")).toBeTruthy();
  });

  it("refs 为空时首次出现与出场记录写「暂未提供」，不显示 0 章", () => {
    render(<ItemDetailView {...baseProps()} />);

    expect(screen.queryByText(/共 \d+ 章/)).toBeNull();
    expect(screen.queryByText("共 0 章")).toBeNull();
    expect(screen.getByText("暂未提供出场记录")).toBeTruthy();
    // 首次出现行同样占位，不猜章节。
    const firstDd = screen
      .getAllByText("暂未提供")
      .find((node) => node.tagName === "DD");
    expect(firstDd).toBeTruthy();
  });

  it("不可派生区块全部占位：无假星级、假图集、假关联计数", () => {
    render(<ItemDetailView {...baseProps()} />);

    for (const label of [
      "别名",
      "当前状态",
      "重要程度",
      "核心意义",
      "外观与细节",
      "持有与流转",
      "状态变化",
      "相关人物",
      "相关事件",
      "相关地点",
      "相关规则/能力",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }

    // 不渲染星级字符、不放假照片色块。
    expect(screen.queryByText(/★|☆/)).toBeNull();
    expect(screen.getByText("暂未提供图集（本地无图片资源）")).toBeTruthy();
    expect(screen.getByText("暂未提供（本地暂无持有者与流转时间线记录）")).toBeTruthy();
    expect(screen.getByText("暂未提供（本地暂无状态变更记录）")).toBeTruthy();
  });

  it("归档项目：编辑按钮禁用、不触发 onEdit，并给出只读原因", () => {
    const onEdit = vi.fn();
    render(<ItemDetailView {...baseProps({ archived: true, onEdit })} />);

    const button = screen.getByRole("button", {
      name: "编辑物品条目",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    button.click();
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText(/项目已归档，当前为只读状态/)).toBeTruthy();
  });

  it("空描述、空标签走空态占位", () => {
    const emptyEntry: NovelWorldviewEntry = { ...entry, description: "", tags: [] };
    render(<ItemDetailView {...baseProps({ entry: emptyEntry })} />);

    expect(screen.getByText("暂未提供简介")).toBeTruthy();
    expect(screen.getByText("暂未设置标签")).toBeTruthy();
    expect(screen.getByText("来历")).toBeTruthy();
    expect(screen.getByText("归属")).toBeTruthy();
  });

  it("共享 RefSection 正常挂载：按 worldview 条目拉取引用并回灌 onRefsChange", async () => {
    const onRefsChange = vi.fn();
    render(<ItemDetailView {...baseProps({ onRefsChange })} />);

    await screen.findByRole("heading", { name: "关联章节" });
    await waitFor(() => {
      expect(api.novelEntityRefList).toHaveBeenCalledWith("p1", "worldview", entry.id);
    });
    await waitFor(() => {
      expect(onRefsChange).toHaveBeenCalledWith([]);
    });
  });
});

describe("ItemDetailView · 全书顺序口径（P1-A 根因修复）", () => {
  function chapterRows(container: HTMLElement): string[] {
    return [...container.querySelectorAll(".novel-entity-chapter-list li")].map((li) =>
      li.textContent?.trim() ?? "",
    );
  }

  it("跨章 sortOrder 倒挂：第 1 章资料序 8、第 2 章资料序 2，首次出现仍是第 1 章", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 8 }),
      makeRef({ chapterId: "ch2", chapterTitle: "第二章", chapterSortOrder: 2, sortOrder: 2 }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    expect(firstValue(container)).toBe("未分卷 / 第一章");
    expect(chapterRows(container)[0]).toContain("第一章");
  });

  it("跨卷：卷 A 第 3 章排在卷 B 第 1 章之前（按卷序而非章内序号）", () => {
    const refs = [
      makeRef({
        chapterId: "cB1",
        chapterTitle: "B卷第一章",
        volumeId: "vb",
        volumeTitle: "卷B",
        volumeSortOrder: 1,
        chapterSortOrder: 1,
      }),
      makeRef({
        chapterId: "cA3",
        chapterTitle: "A卷第三章",
        volumeId: "va",
        volumeTitle: "卷A",
        volumeSortOrder: 0,
        chapterSortOrder: 3,
      }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    expect(firstValue(container)).toBe("卷A / A卷第三章");
    expect(chapterRows(container)[0]).toContain("A卷第三章");
  });

  it("未分卷章节排在所有卷之后", () => {
    const refs = [
      makeRef({
        chapterId: "cu",
        chapterTitle: "未分卷章",
        volumeId: null,
        volumeSortOrder: null,
        chapterSortOrder: 0,
      }),
      makeRef({
        chapterId: "cv",
        chapterTitle: "卷内章",
        volumeId: "va",
        volumeTitle: "卷A",
        volumeSortOrder: 0,
        chapterSortOrder: 1,
      }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    const rows = chapterRows(container);
    expect(rows[0]).toContain("卷内章");
    expect(rows[1]).toContain("未分卷章");
  });

  it("同章三条引用只算一章，出场记录只出现一次", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 0 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 1 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 2 }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    expect(screen.getByText("共 1 章")).toBeTruthy();
    expect(chapterRows(container)).toHaveLength(1);
  });

  it("refs 数组顺序与章节顺序完全相反，结果仍按章节顺序排列", () => {
    const refs = [
      makeRef({ chapterId: "ch2", chapterTitle: "第二章", chapterSortOrder: 2, sortOrder: 0 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 0 }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    expect(firstValue(container)).toBe("未分卷 / 第一章");
    const rows = chapterRows(container);
    expect(rows[0]).toContain("第一章");
    expect(rows[1]).toContain("第二章");
  });

  it("章节已删/悬空（chapterExists=false）：首次出现返回暂未提供，不猜位置且不崩溃", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, chapterExists: true }),
      makeRef({ chapterId: "ch2", chapterTitle: "第二章", chapterSortOrder: 2, chapterExists: false }),
    ];
    const { container } = render(<ItemDetailView {...baseProps({ refs })} />);

    expect(firstValue(container)).toBe("暂未提供");
    // 出场记录仍列出可核对的章节标题，不渲染首尾区间。
    expect(chapterRows(container).length).toBeGreaterThan(0);
  });
});
