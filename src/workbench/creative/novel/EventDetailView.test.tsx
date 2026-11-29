/**
 * @vitest-environment jsdom
 */
//! 历史事件详情视图测试：直接渲染 EventDetailView 并手写 props（不经过 WorldviewPanel）。
//!
//! 覆盖：名称/描述/标签/类型徽章回显；出场记录来自 refs 的口径（同章多条只算一章）；
//! refs 为空时「暂未提供」而非 0 章；章节区间可判定取首尾、次序并列时只列标题；
//! 不可派生区块占位；archived 编辑禁用；空描述/空标签空态；共享 RefSection 回灌。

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

import { EventDetailView } from "./EventDetailView";
import type { SettingDetailProps } from "./settingDetailProps";
import type { NovelEntityRef, NovelWorldviewEntry } from "./types";

const entry: NovelWorldviewEntry = {
  id: "w-event-1",
  projectId: "p1",
  kind: "event",
  name: "篮球队重组",
  description: "上一季失利后，核心成员发起重组计划，招募新成员并调整训练方式。",
  tags: ["团队成长", "组织变动"],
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
    entityKind: "event",
    chapterId: "ch1",
    chapterTitle: "失利的代价",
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

/** 读取基础信息字段行的取值。 */
function fieldValue(container: HTMLElement, label: string): string | null {
  const dt = [...container.querySelectorAll(".novel-entity-field dt")].find(
    (node) => node.textContent?.trim() === label,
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

describe("EventDetailView", () => {
  it("回显名称、描述、标签与类型徽章；点编辑触发 onEdit", () => {
    const onEdit = vi.fn();
    render(<EventDetailView {...baseProps({ onEdit })} />);

    expect(screen.getAllByText("篮球队重组").length).toBeGreaterThanOrEqual(1);
    expect(
      screen.getAllByText("上一季失利后，核心成员发起重组计划，招募新成员并调整训练方式。")
        .length,
    ).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("团队成长")).toBeTruthy();
    expect(screen.getByText("组织变动")).toBeTruthy();
    // 类型徽章来自 entry.kind 中文标签。
    expect(screen.getByText("历史事件")).toBeTruthy();

    screen.getByRole("button", { name: "编辑事件条目" }).click();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("出场记录按章去重，同章多条只算一章；章节行与备注回显", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", chapterSortOrder: 0, sortOrder: 0, note: "事件开端" }),
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", chapterSortOrder: 0, sortOrder: 1, note: "补充记录" }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", chapterSortOrder: 1, sortOrder: 2, note: "阵容磨合" }),
    ];
    render(<EventDetailView {...baseProps({ refs })} />);

    // 同章两条引用只算一章：共 2 章。
    expect(screen.getByText("共 2 章")).toBeTruthy();
    expect(screen.queryByText("共 3 章")).toBeNull();
    expect(screen.getByText("未分卷 / 失利的代价")).toBeTruthy();
    expect(screen.getByText("未分卷 / 新的队伍")).toBeTruthy();
    // 组内保留第一条非空备注。
    expect(screen.getByText("事件开端")).toBeTruthy();
    expect(screen.getByText("阵容磨合")).toBeTruthy();
  });

  it("refs 为空时出场记录与章节呈现范围写「暂未提供」，不显示 0 章", () => {
    const { container } = render(<EventDetailView {...baseProps()} />);

    expect(screen.queryByText(/共 \d+ 章/)).toBeNull();
    expect(screen.queryByText("共 0 章")).toBeNull();
    expect(screen.getByText("暂未提供出场记录")).toBeTruthy();

    // 章节呈现范围与故事发生时间两行都占位，不猜章节、不互相冒充。
    expect(fieldValue(container, "章节呈现范围")).toBe("暂未提供");
    expect(fieldValue(container, "故事发生时间")).toBe("暂未提供");
  });

  it("章节次序可判定时取首尾区间；章节失效/缺章序时只列章节标题，不猜区间", () => {
    // 章序齐全：可判定首尾区间。
    const orderedRefs = [
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", chapterSortOrder: 1, sortOrder: 0 }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", chapterSortOrder: 2, sortOrder: 2 }),
    ];
    const { container, unmount } = render(
      <EventDetailView {...baseProps({ refs: orderedRefs })} />,
    );
    expect(
      screen.getAllByText("未分卷 / 失利的代价 ~ 未分卷 / 新的队伍").length,
    ).toBeGreaterThanOrEqual(1);
    // 双语义：章节呈现范围有值，故事发生时间仍独立占位「暂未提供」。
    expect(fieldValue(container, "章节呈现范围")).toBe(
      "未分卷 / 失利的代价 ~ 未分卷 / 新的队伍",
    );
    expect(fieldValue(container, "故事发生时间")).toBe("暂未提供");
    unmount();

    // 章节已删/悬空：顺序不可判定，只列出章节标题，不出现区间符号。
    const invalidRefs = [
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", chapterSortOrder: 1, chapterExists: true }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", chapterSortOrder: 2, chapterExists: false }),
    ];
    render(<EventDetailView {...baseProps({ refs: invalidRefs })} />);
    expect(screen.queryByText(/~/)).toBeNull();
    expect(
      screen.getByText("未分卷 / 失利的代价、未分卷 / 新的队伍"),
    ).toBeTruthy();
  });

  it("不可派生区块全部占位：无假类型、假时长、假地点、假状态、假星级、假意点、假时间线、假关联图、假影响", () => {
    render(<EventDetailView {...baseProps()} />);

    for (const label of [
      "事件类型",
      "持续时间",
      "发生地点",
      "当前状态",
      "重要程度",
      "核心意点",
      "事件时间线（经过）",
      "事件关联图",
      "正面影响",
      "负面影响",
      "长期影响",
    ]) {
      expect(screen.getByText(label)).toBeTruthy();
    }

    // 不渲染星级字符。
    expect(screen.queryByText(/★|☆/)).toBeNull();
    expect(screen.getByText("暂未提供核心意点（本地未维护该字段）")).toBeTruthy();
    expect(
      screen.getByText(/暂未提供事件经过阶段/),
    ).toBeTruthy();
    expect(screen.getByText(/本地未保存事件关联表/)).toBeTruthy();
  });

  it("归档项目：编辑按钮禁用、不触发 onEdit，并给出只读原因", () => {
    const onEdit = vi.fn();
    render(<EventDetailView {...baseProps({ archived: true, onEdit })} />);

    const button = screen.getByRole("button", {
      name: "编辑事件条目",
    }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    button.click();
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText(/项目已归档，当前为只读状态/)).toBeTruthy();
  });

  it("空描述、空标签走空态占位", () => {
    const emptyEntry: NovelWorldviewEntry = { ...entry, description: "", tags: [] };
    render(<EventDetailView {...baseProps({ entry: emptyEntry })} />);

    expect(screen.getByText("暂未提供简介")).toBeTruthy();
    expect(screen.getByText("暂未设置标签")).toBeTruthy();
    expect(screen.getByText("暂未提供核心意点（本地未维护该字段）")).toBeTruthy();
  });

  it("共享 RefSection 正常挂载：按 worldview 条目拉取引用并回灌 onRefsChange", async () => {
    const onRefsChange = vi.fn();
    render(<EventDetailView {...baseProps({ onRefsChange })} />);

    await screen.findByRole("heading", { name: "关联章节" });
    await waitFor(() => {
      expect(api.novelEntityRefList).toHaveBeenCalledWith("p1", "worldview", entry.id);
    });
    await waitFor(() => {
      expect(onRefsChange).toHaveBeenCalledWith([]);
    });
  });
});

describe("EventDetailView · 全书顺序口径（P1-A 根因修复）", () => {
  function chapterRows(container: HTMLElement): string[] {
    return [...container.querySelectorAll(".novel-entity-chapter-list li")].map((li) =>
      li.textContent?.trim() ?? "",
    );
  }

  it("跨章 sortOrder 倒挂：第 1 章资料序 8、第 2 章资料序 2，区间首尾仍是第 1 章", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 8 }),
      makeRef({ chapterId: "ch2", chapterTitle: "第二章", chapterSortOrder: 2, sortOrder: 2 }),
    ];
    const { container } = render(<EventDetailView {...baseProps({ refs })} />);

    expect(fieldValue(container, "章节呈现范围")).toBe("未分卷 / 第一章 ~ 未分卷 / 第二章");
  });

  it("跨卷：卷 A 第 3 章排在卷 B 第 1 章之前", () => {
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
    const { container } = render(<EventDetailView {...baseProps({ refs })} />);

    expect(fieldValue(container, "章节呈现范围")).toBe("卷A / A卷第三章 ~ 卷B / B卷第一章");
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
    const { container } = render(<EventDetailView {...baseProps({ refs })} />);

    const rows = chapterRows(container);
    expect(rows[0]).toContain("卷内章");
    expect(rows[1]).toContain("未分卷章");
  });

  it("同章三条引用只算一章，区间只出现一次", () => {
    const refs = [
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 0 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 1 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 2 }),
    ];
    render(<EventDetailView {...baseProps({ refs })} />);

    expect(screen.getByText("共 1 章")).toBeTruthy();
    expect(screen.queryByText(/~/)).toBeNull();
  });

  it("refs 数组倒序时，区间与出场记录仍按章节顺序排列", () => {
    const refs = [
      makeRef({ chapterId: "ch2", chapterTitle: "第二章", chapterSortOrder: 2, sortOrder: 0 }),
      makeRef({ chapterId: "ch1", chapterTitle: "第一章", chapterSortOrder: 1, sortOrder: 0 }),
    ];
    const { container } = render(<EventDetailView {...baseProps({ refs })} />);

    expect(fieldValue(container, "章节呈现范围")).toBe("未分卷 / 第一章 ~ 未分卷 / 第二章");
    const rows = chapterRows(container);
    expect(rows[0]).toContain("第一章");
    expect(rows[1]).toContain("第二章");
  });
});
