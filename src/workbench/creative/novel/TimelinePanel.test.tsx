/**
 * @vitest-environment jsdom
 */
//! 小说「故事时间线」候选来源回归：
//! 1) 250 个人物 / 地点不再受首屏 200 条限制，可经服务端关键词搜索命中并选中；
//! 2) 截断口径明确：total=250 而只返回 50 条时出现「已加载 50 / 共 250」；
//! 3) 快速输入的旧响应晚到不得覆盖新结果（输入代次保护）；
//! 4) 已选对象不在当前候选结果里时仍回显，不被静默清空。
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineEventDelete: vi.fn(),
  novelTimelineDeleteImpact: vi.fn(),
  novelTimelineEventLinksSet: vi.fn(),
  novelTimelineEventSave: vi.fn(),
  novelTimelineRelationDelete: vi.fn(),
  novelTimelineRelationSave: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelEventPresentationDelete: vi.fn(),
  novelEventPresentationSave: vi.fn(),
  novelWorldviewList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import { TimelinePanel } from "./TimelinePanel";
import type { NovelCharacter, NovelWorldviewEntry } from "./types";
import type { NovelTimelineEvent } from "./timelineScene";

const now = "2026-11-28T09:00:00+00:00";

function character(id: string, name: string): NovelCharacter {
  return {
    id,
    projectId: "p1",
    name,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function worldview(id: string, kind: NovelWorldviewEntry["kind"], name: string): NovelWorldviewEntry {
  return {
    id,
    projectId: "p1",
    kind,
    name,
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}

function filterByName<T extends { name: string }>(rows: T[], query?: string): T[] {
  const keyword = (query ?? "").trim().toLowerCase();
  if (!keyword) return rows;
  return rows.filter((row) => row.name.toLowerCase().includes(keyword));
}

function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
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

const manyCharacters: NovelCharacter[] = Array.from({ length: 250 }, (_, index) =>
  character(`c-${index + 1}`, `人物${String(index + 1).padStart(3, "0")}`),
);
const manyLocations: NovelWorldviewEntry[] = Array.from({ length: 250 }, (_, index) =>
  worldview(`loc-${index + 1}`, "location", `地点${String(index + 1).padStart(3, "0")}`),
);

beforeEach(() => {
  vi.clearAllMocks();
  api.novelTimelineEventDelete.mockResolvedValue({ ok: true });
  api.novelTimelineDeleteImpact.mockImplementation(async (projectId, group, id) => ({
    projectId, kind: group === "timeline-event" ? "novel.timeline_event" : group === "timeline-relation" ? "novel.timeline_relation" : "novel.event_presentation",
    target: { id, revision: 1 }, previewHash: "timeline-test-hash", blockedByAnchors: [],
    impact: { eventsDeleted: 1, relationsDeleted: 0, presentationsDeleted: 0, eventLinksRemoved: 0, arcNodesDetached: 0, relationStagesDetached: 0, threadHistoryDetached: 0, arcParentsTouched: 0, relationParentsTouched: 0, threadsTouched: 0, weakSceneLinksPreserved: 0, weakThreadLinksPreserved: 0, chaptersDeleted: 0 },
  }));
  api.novelTimelineSnapshot.mockResolvedValue({
    timelineRevision: 1,
    events: [
      {
        id: "ev-1",
        projectId: "p1",
        title: "入学与相识",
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
      },
    ],
    relations: [],
    eventLinks: [],
    presentations: [],
  });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [], total: 0, limit: 200, offset: 0, truncated: false });
  api.novelWorldviewList.mockResolvedValue({
    entries: [],
    total: 0,
    filteredTotal: 0,
    limit: 200,
    offset: 0,
    truncated: false,
    kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
});

afterEach(cleanup);

async function openLinksTab() {
  await screen.findAllByText("入学与相识");
  fireEvent.click(screen.getByRole("tab", { name: "参与方" }));
}

describe("TimelinePanel · 服务端候选搜索（250+ 数据）", () => {
  it("第 250 个人物可被关键词搜到并选中，请求带 query 与 limit", async () => {
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => ({
      characters: filterByName(manyCharacters, query),
      total: manyCharacters.length,
      limit: 50,
      offset: 0,
      truncated: true,
    }));
    render(<TimelinePanel {...props()} />);
    await openLinksTab();

    const search = await screen.findByLabelText("搜索参与人物");
    fireEvent.change(search, { target: { value: "人物250" } });

    const checkbox = await screen.findByRole("checkbox", { name: "人物250" });
    fireEvent.click(checkbox);

    await waitFor(() => {
      const chips = document.querySelectorAll(".novel-cand-chip-name");
      expect(Array.from(chips).some((node) => node.textContent === "人物250")).toBe(true);
    });
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });
  });

  it("250 个地点里靠后的条目可搜到，请求带 kind、query 且不带 kindCounts", async () => {
    api.novelWorldviewList.mockImplementation(
      async (_projectId: string, _kind: string | undefined, query?: string) => ({
        entries: filterByName(manyLocations, query),
        total: manyLocations.length,
        filteredTotal: manyLocations.length,
        limit: 50,
        offset: 0,
        truncated: true,
        kindCounts: { total: 0, location: 0, faction: 0, item: 0, ability: 0, event: 0, custom: 0 },
      }),
    );
    render(<TimelinePanel {...props()} />);
    await openLinksTab();

    const search = await screen.findByLabelText("搜索关联设定");
    fireEvent.change(search, { target: { value: "地点250" } });

    const checkbox = await screen.findByRole("checkbox", { name: /地点250（地点）/ });
    fireEvent.click(checkbox);

    await waitFor(() => {
      const chips = document.querySelectorAll(".novel-cand-chip-name");
      expect(Array.from(chips).some((node) => /地点250（地点）/.test(node.textContent ?? ""))).toBe(true);
    });
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", null, "地点250", {
      limit: 50,
      includeKindCounts: false,
    });
  });

  it("截断提示：total=250 而返回 50 条时显示「已加载 50 / 共 250」", async () => {
    api.novelCharacterList.mockResolvedValue({
      characters: manyCharacters.slice(0, 50),
      total: 250,
      limit: 50,
      offset: 0,
      truncated: true,
    });
    render(<TimelinePanel {...props()} />);
    await openLinksTab();

    const search = await screen.findByLabelText("搜索参与人物");
    fireEvent.change(search, { target: { value: "人物" } });

    await screen.findByText(/已加载 50 \/ 共 250/);
  });

  it("竞态保护：先发的旧响应晚到，不覆盖新结果", async () => {
    let resolveFirst: (value: unknown) => void = () => undefined;
    const firstPromise = new Promise((resolve) => {
      resolveFirst = resolve;
    });
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
      if (query === "旧") return firstPromise;
      if (query === "新") {
        return {
          characters: [character("c-new", "新结果人物")],
          total: 1,
          limit: 50,
          offset: 0,
          truncated: false,
        };
      }
      return { characters: [], total: 0, limit: 200, offset: 0, truncated: false };
    });

    render(<TimelinePanel {...props()} />);
    await openLinksTab();

    const search = await screen.findByLabelText("搜索参与人物");
    fireEvent.change(search, { target: { value: "旧" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));
    fireEvent.change(search, { target: { value: "新" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    // 旧请求此刻才返回：代次已过期，不得写入界面。
    resolveFirst({ characters: [character("c-old", "旧结果人物")], total: 1, limit: 50, offset: 0, truncated: false });
    await waitFor(() => expect(screen.queryByText("旧结果人物")).toBeNull());

    await screen.findByText("新结果人物");
  });

  it("已选人物不在当前搜索结果里时仍以标签回显，不被清空", async () => {
    // 首屏基础列表为空；事件已关联一位人物，详情载入后该人物必须以已选标签回显。
    api.novelTimelineSnapshot.mockResolvedValue({
      timelineRevision: 1,
      events: [
        {
          id: "ev-1",
          projectId: "p1",
          title: "入学与相识",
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
        },
      ],
      relations: [],
      eventLinks: [
        {
          id: "ln-1",
          projectId: "p1",
          eventId: "ev-1",
          entityType: "character",
          entityId: "char-hidden",
          role: "",
          note: "",
          createdAt: now,
        },
      ],
      presentations: [],
    });
    render(<TimelinePanel {...props()} />);
    await openLinksTab();

    // 基础缓存解析不到名称时以「类型 + ID 短码」回显（05 §3.2 已选关联保留），
    // 选择本身不得被静默清空。
    await screen.findByText("人物（ID char-hid）");
  });
});

function timelineEvent(overrides: Partial<NovelTimelineEvent>): NovelTimelineEvent {
  return {
    id: "ev-1",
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

function seedTwoEvents() {
  api.novelTimelineSnapshot.mockResolvedValue({
    timelineRevision: 1,
    events: [
      timelineEvent({
        id: "ev-1",
        title: "入学与相识",
        timeKind: "absolute",
        startValue: "高三开学初",
        timePrecision: "day",
      }),
      timelineEvent({
        id: "ev-2",
        title: "赛后余波",
        timeKind: "relative",
        relativeAnchorEventId: "ev-1",
        relativeOffset: "三天后",
        timePrecision: "day",
        status: "confirmed",
      }),
    ],
    relations: [],
    eventLinks: [],
    presentations: [],
  });
}

describe("TimelinePanel · 三视图、归档只读与写操作失败反馈", () => {
  it("三视图页签切换各自改变内容结构：时间轴 / 泳道 / 列表", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");
    expect(screen.getByRole("tablist", { name: "时间线视图" }).getAttribute("data-tab-appearance")).toBe("segmented");

    expect(screen.getByRole("tab", { name: "时间轴" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "泳道" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "列表" })).toBeTruthy();
    expect(document.querySelector(".novel-tlx-axis")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "泳道" }));
    await screen.findByText("赛后余波");
    expect(document.querySelector(".novel-timeline-lanes")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    expect(document.querySelector(".novel-timeline-table")).toBeTruthy();
  });

  it("列表视图相对事件回显锚点标题，不出现锚点缺失或虚构日期", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    await screen.findByText(/三天后 · 相对「入学与相识」/);
    expect(screen.queryByText("锚点缺失")).toBeNull();
  });

  it("筛选无结果在三视图下都显示统一无结果空态，不降级成空列表", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    fireEvent.change(screen.getByLabelText("搜索时间线事件"), {
      target: { value: "不存在的关键词" },
    });
    await screen.findByText("没有匹配筛选条件的事件");

    fireEvent.click(screen.getByRole("tab", { name: "泳道" }));
    expect(screen.getByText("没有匹配筛选条件的事件")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "列表" }));
    expect(screen.getByText("没有匹配筛选条件的事件")).toBeTruthy();
  });

  it("归档态：新建、保存、删除入口禁用并保留只读提示", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} archived={true} />);
    await screen.findAllByText("入学与相识");

    expect(screen.getByRole("button", { name: /新建事件/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /保存字段/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "删除时间线事件" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByText(/项目已归档，时间线与场景规划只读/)).toBeTruthy();
  });

  it("保存失败：页内错误提示 + onNotice 报错，草稿输入保留不丢", async () => {
    seedTwoEvents();
    api.novelTimelineEventSave.mockRejectedValue(new Error("写入被拒绝"));
    const onNotice = vi.fn();
    render(<TimelinePanel {...props({ onNotice })} />);
    await screen.findAllByText("入学与相识");

    const titleInput = document.getElementById("timeline-event-title") as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: "改名后的事件" } });
    fireEvent.click(screen.getByRole("button", { name: /保存字段/ }));

    await screen.findByRole("alert");
    expect(onNotice).toHaveBeenCalledWith("error", expect.stringContaining("写入被拒绝"));
    expect(titleInput.value).toBe("改名后的事件");
  });

  it("删除确认：取消不调用删除接口；确认后按真实事件 ID 调用删除", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" }));
    await screen.findByText("删除时间线事件？");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(api.novelTimelineEventDelete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" }));
    await screen.findByText("删除时间线事件？");
    fireEvent.click(screen.getByRole("button", { name: "删除事件" }));
    await waitFor(() => {
      expect(api.novelTimelineEventDelete).toHaveBeenCalledWith("p1", "ev-1", 1, "timeline-test-hash");
    });
  });

  it("删除失败：事件保留在列表，显示错误并通过 onNotice 上报", async () => {
    seedTwoEvents();
    api.novelTimelineEventDelete.mockRejectedValue(new Error("仍有事件以它为锚点"));
    const onNotice = vi.fn();
    render(<TimelinePanel {...props({ onNotice })} />);
    await screen.findAllByText("入学与相识");

    fireEvent.click(screen.getByRole("button", { name: "删除时间线事件" }));
    await screen.findByText("删除时间线事件？");
    fireEvent.click(screen.getByRole("button", { name: "删除事件" }));

    await screen.findByRole("alert");
    expect(onNotice).toHaveBeenCalledWith(
      "error",
      expect.stringContaining("仍有事件以它为锚点"),
    );
    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
  });

  it("列表行可聚焦，按 Enter 选中事件并打开详情", async () => {
    seedTwoEvents();
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("tab", { name: "列表" }));

    const row = document.querySelector(".novel-timeline-table tbody tr") as HTMLTableRowElement;
    expect(row).toBeTruthy();
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });

    await screen.findByRole("heading", { name: "入学与相识" });
  });
});
