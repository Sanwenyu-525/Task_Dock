/**
 * @vitest-environment jsdom
 */
//! 故事时间线 · 时间轴视图回归：
//! 1) 事件按真实关联（剧情线 / 人物 / 未关联）分组铺卡，图例来自真实 timeKind；
//! 2) 标题 / 摘要 / 时间标签搜索保持有效，不伪造日期刻度或阶段名；
//! 3) 归档态新建入口禁用。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { TimelinePanel } from "./TimelinePanel";
import type {
  NovelCharacter,
  NovelChapterSummary,
  NovelWorldviewEntry,
} from "./types";
import type { NovelPlotline } from "./storyPlanning";
import type {
  NovelEventLink,
  NovelEventPresentation,
  NovelTimelineEvent,
  NovelTimelineRelation,
} from "./timelineScene";

const now = "2026-11-27T09:00:00+00:00";

function event(overrides: Partial<NovelTimelineEvent>): NovelTimelineEvent {
  return {
    id: "ev-x",
    projectId: "p1",
    title: "事件",
    summary: "",
    timeKind: "unknown",
    startValue: "",
    endValue: "",
    timePrecision: "unknown",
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

const events: NovelTimelineEvent[] = [
  event({
    id: "ev-1",
    title: "入学与相识",
    summary: "结识队友",
    timeKind: "absolute",
    startValue: "高三·开学初",
    timePrecision: "day",
  }),
  event({
    id: "ev-2",
    title: "球队重组",
    timeKind: "interval",
    startValue: "高三上学期",
    endValue: "第 3–6 章",
    timePrecision: "month",
    status: "confirmed",
  }),
  event({
    id: "ev-3",
    title: "赛后余波",
    timeKind: "relative",
    relativeAnchorEventId: "ev-1",
    relativeOffset: "三天后",
    timePrecision: "day",
    status: "disputed",
  }),
  event({ id: "ev-4", title: "未知传闻", timeKind: "unknown", status: "cancelled" }),
];

const links: NovelEventLink[] = [
  { id: "ln-1", projectId: "p1", eventId: "ev-1", entityType: "character", entityId: "char-1", role: "", note: "", createdAt: now },
  { id: "ln-2", projectId: "p1", eventId: "ev-2", entityType: "plotline", entityId: "plot-1", role: "", note: "", createdAt: now },
  { id: "ln-3", projectId: "p1", eventId: "ev-2", entityType: "worldview", entityId: "fac-1", role: "", note: "", createdAt: now },
  { id: "ln-4", projectId: "p1", eventId: "ev-2", entityType: "worldview", entityId: "loc-1", role: "", note: "", createdAt: now },
];

const relations: NovelTimelineRelation[] = [
  {
    id: "rel-1",
    projectId: "p1",
    fromEventId: "ev-2",
    toEventId: "ev-1",
    relationType: "before",
    hardConstraint: false,
    note: "",
    createdAt: now,
    updatedAt: now,
  },
];

const presentations: NovelEventPresentation[] = [
  {
    id: "pr-1",
    projectId: "p1",
    eventId: "ev-2",
    chapterId: "ch-1",
    sceneId: null,
    presentationOrder: 0,
    presentationMode: "present",
    disclosureLevel: "full",
    note: "",
    createdAt: now,
    updatedAt: now,
  },
];

const chapters: NovelChapterSummary[] = [
  { id: "ch-1", projectId: "p1", volumeId: null, title: "第 3 章 · 失利的代价", wordCount: 92, sortOrder: 0, createdAt: now, updatedAt: now },
];

const characters: NovelCharacter[] = [
  { id: "char-1", projectId: "p1", name: "林森", aliases: "", intro: "", appearance: "", background: "", motivation: "", faction: "", status: "active", notes: "", tags: [], sortOrder: 0, createdAt: now, updatedAt: now },
];

const worldviews: NovelWorldviewEntry[] = [
  { id: "fac-1", projectId: "p1", kind: "faction", name: "球队", description: "", tags: [], sortOrder: 0, createdAt: now, updatedAt: now },
  { id: "loc-1", projectId: "p1", kind: "location", name: "江城一中", description: "", tags: [], sortOrder: 0, createdAt: now, updatedAt: now },
];

const plotlines: NovelPlotline[] = [
  { id: "plot-1", projectId: "p1", name: "球队成长", kind: "main", coreQuestion: "", summary: "", status: "active", sortOrder: 0, createdAt: now, updatedAt: now },
];

function baseProps(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel",
    archived: false,
    rootPath: null,
    rootExists: false,
    devProjectId: null,
    onNotice: vi.fn(),
    switchModule: vi.fn(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelTimelineSnapshot.mockResolvedValue({ events, relations, eventLinks: links, presentations });
  api.novelChapterList.mockResolvedValue({ chapters });
  api.novelCharacterList.mockResolvedValue({ characters });
  api.novelWorldviewList.mockResolvedValue({ entries: worldviews, total: worldviews.length });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines, nodePlotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
});

afterEach(() => cleanup());

describe("故事时间线 · 时间轴视图", () => {
  it("按真实关联分组铺卡，图例来自时间类型，不渲染虚构阶段名", async () => {
    render(<TimelinePanel {...baseProps()} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    // 剧情线 / 人物 / 未关联三条真实分组（摘要轨同名回显，按存在性断言）
    expect(screen.getAllByText("球队成长").length).toBeGreaterThan(0);
    expect(screen.getAllByText("林森").length).toBeGreaterThan(0);
    expect(screen.getByText("未关联剧情线 / 人物")).toBeTruthy();

    // 图例只对应四种真实 timeKind（详情表单回显同名标签，故按存在性断言）
    expect(screen.getAllByText("绝对时间").length).toBeGreaterThan(0);
    expect(screen.getAllByText("时间区间").length).toBeGreaterThan(0);
    expect(screen.getAllByText("相对时间").length).toBeGreaterThan(0);
    expect(screen.getAllByText("时间未知").length).toBeGreaterThan(0);

    // 原型里的虚构阶段/赛季名本地无数据源，不允许出现在界面
    expect(screen.queryByText("高中入学前")).toBeNull();
    expect(screen.queryByText("决赛阶段")).toBeNull();
  });

  it("事件卡片分层：时间与标题为主，摘要与参与方为辅助", async () => {
    render(<TimelinePanel {...baseProps()} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    const card = screen.getAllByRole("button", { name: /入学与相识/ })[0];
    // 标题 + 时间必在卡内；摘要为次级文本，不被折叠掉。
    expect(within(card).getByText("入学与相识")).toBeTruthy();
    expect(within(card).getByText("结识队友")).toBeTruthy();
    // 参与方名字来自真实 eventLinks → characters / plotlines / worldviews，不猜大纲节点。
    const linked = screen.getAllByRole("button", { name: /球队重组/ })[0];
    expect(within(linked).getByText("球队成长")).toBeTruthy();
    expect(within(linked).getByText("球队")).toBeTruthy();
    expect(within(linked).getByText("江城一中")).toBeTruthy();
  });

  it("按标题关键词搜索时，命中卡片外的其余卡片隐藏", async () => {
    render(<TimelinePanel {...baseProps()} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    const search = screen.getByLabelText("搜索时间线事件");
    fireEvent.change(search, { target: { value: "重组" } });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /入学与相识/ })).toBeNull();
    });
    expect(screen.getByRole("button", { name: /球队重组/ })).toBeTruthy();
  });

  it("归档态新建事件入口禁用并保留只读提示", async () => {
    render(<TimelinePanel {...baseProps() } archived={true} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    const createButton = screen.getByRole("button", { name: /新建事件/ });
    expect(createButton.hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/项目已归档，时间线与场景规划只读/)).toBeTruthy();
  });
});

describe("故事时间线 · 事件详情视图", () => {
  it("基础信息/时间信息分区与参与方、时间关系、出场记录摘要均来自真实数据", async () => {
    render(<TimelinePanel {...baseProps()} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");

    // 详情页签对齐原型：事件详情 / 时间关系 / 参与方 / 叙事呈现
    expect(screen.getByRole("tab", { name: "事件详情" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "时间关系" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "参与方" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "叙事呈现" })).toBeTruthy();

    // 基础信息 / 时间信息两个真实分区
    expect(screen.getByText("基础信息")).toBeTruthy();
    expect(screen.getByText("时间信息")).toBeTruthy();

    // 参与方摘要：人物 1 名（林森），来自事件关联（泳道标签同名，按存在性断言）
    expect(screen.getAllByText("林森").length).toBeGreaterThan(0);
    // 时间关系摘要：ev-2 早于 ev-1，对 ev-1 是前置事件
    expect(screen.getByText("前置事件")).toBeTruthy();

    // 切换到「球队重组」后，出场记录显示真实章节与呈现方式
    fireEvent.click(screen.getByRole("button", { name: /球队重组/ }));
    const appearances = within(screen.getByRole("region", { name: "出场记录摘要" }));
    expect(await appearances.findByText("未分卷 / 第 3 章 · 失利的代价")).toBeTruthy();
  });

  it("摘要轨「管理」跳转到对应编辑页签", async () => {
    render(<TimelinePanel {...baseProps()} archived={false} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    const manageButtons = screen.getAllByRole("button", { name: /管理/ });
    // 参与方卡片的管理入口 → 关联编辑页签
    fireEvent.click(manageButtons[1]);
    expect(await screen.findByRole("button", { name: /保存关联/ })).toBeTruthy();
  });

  it("归档态保存字段按钮禁用", async () => {
    render(<TimelinePanel {...baseProps() } archived={true} onNotice={vi.fn()} />);

    await screen.findAllByText("入学与相识");
    const saveButton = screen.getByRole("button", { name: /保存字段/ });
    expect(saveButton.hasAttribute("disabled")).toBe(true);
  });
});
