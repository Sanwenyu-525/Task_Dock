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
    ...overrides,
  };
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
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", sortOrder: 0, note: "事件开端" }),
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", sortOrder: 1, note: "补充记录" }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", sortOrder: 2, note: "阵容磨合" }),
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

  it("refs 为空时出场记录与发生时间写「暂未提供」，不显示 0 章", () => {
    render(<EventDetailView {...baseProps()} />);

    expect(screen.queryByText(/共 \d+ 章/)).toBeNull();
    expect(screen.queryByText("共 0 章")).toBeNull();
    expect(screen.getByText("暂未提供出场记录")).toBeTruthy();

    // 基础信息「发生时间」行同样占位，不猜章节。
    const timeDd = screen
      .getAllByText("暂未提供")
      .find((node) => node.tagName === "DD");
    expect(timeDd).toBeTruthy();
  });

  it("章节次序可判定时取首尾区间；次序并列时只列章节标题，不猜区间", () => {
    // 次序互不相同：可判定首尾。
    const orderedRefs = [
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", sortOrder: 0 }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", sortOrder: 2 }),
    ];
    const { unmount } = render(<EventDetailView {...baseProps({ refs: orderedRefs })} />);
    expect(
      screen.getAllByText("未分卷 / 失利的代价 ~ 未分卷 / 新的队伍").length,
    ).toBeGreaterThanOrEqual(1);
    unmount();

    // 次序并列：无法判定首尾，只列出章节标题，不出现区间符号。
    const tiedRefs = [
      makeRef({ chapterId: "ch1", chapterTitle: "失利的代价", sortOrder: 0 }),
      makeRef({ chapterId: "ch2", chapterTitle: "新的队伍", sortOrder: 0 }),
    ];
    render(<EventDetailView {...baseProps({ refs: tiedRefs })} />);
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
    expect(screen.getByText("暂未提供事件概述")).toBeTruthy();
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
