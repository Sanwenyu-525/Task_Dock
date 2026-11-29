/**
 * @vitest-environment jsdom
 */
//! 故事时间线 · 加载状态机回归（2026-11-29，P1）。
//!
//! 覆盖契约（ui-governance/05 §3.2）：
//! 1) 首次加载中只显示加载态，不渲染「还没有时间线事件」；
//! 2) 首次加载失败只显示错误 + 重试，不把空快照当「数据库没有事件」；
//! 3) 失败后重试成功能正常进入时间线；
//! 4) 成功的空结果仍显示创建引导；
//! 5) 已有数据时刷新失败：保留原事件 + 过期提示，不清空、不降级为首次错误态；
//! 6) 刷新成功后替换为最新事件。
//!
//! 只 mock 本目录 IPC 包装层，不 mock React/DOM。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import type { NovelTimelineEvent } from "./timelineScene";

const now = "2026-11-29T09:00:00+00:00";

function event(overrides: Partial<NovelTimelineEvent>): NovelTimelineEvent {
  return {
    id: "ev-1",
    projectId: "p1",
    title: "入学与相识",
    summary: "结识队友",
    timeKind: "absolute",
    startValue: "高三开学",
    endValue: "",
    timePrecision: "day",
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

function snapshot(events: NovelTimelineEvent[]) {
  return { events, relations: [], presentations: [], eventLinks: [] };
}

function props(): CreativeModuleProps {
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
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: null,
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineEventSave.mockImplementation(async (_p: string, draft: { id?: string }) =>
    event({ id: draft.id ?? "ev-1" }),
  );
});

afterEach(() => cleanup());

describe("TimelinePanel · 加载状态机", () => {
  it("首次加载中只展示加载态，不误判为空数据", async () => {
    api.novelTimelineSnapshot.mockReturnValue(new Promise(() => {}));
    render(<TimelinePanel {...props()} />);

    expect(await screen.findByText("正在读取时间线")).toBeTruthy();
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    expect(screen.queryByRole("button", { name: "新建第一个事件" })).toBeNull();
  });

  it("首次加载失败：显示错误与重试，不显示创建引导", async () => {
    api.novelTimelineSnapshot.mockRejectedValueOnce(new Error("读取失败"));
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("alert").textContent).toContain("时间线读取失败");
    });
    expect(screen.getByRole("alert").textContent).toContain("读取失败");
    // P1：失败不得被渲染成「数据库里没有事件」。
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    expect(screen.queryByRole("button", { name: "新建第一个事件" })).toBeNull();
    // 失败态下不投送详情占位（快照为空且从未加载成功）。
    expect(screen.queryByText("从左侧选择一个事件查看详情。")).toBeNull();
  });

  it("首次加载失败后重试成功进入时间线", async () => {
    api.novelTimelineSnapshot
      .mockRejectedValueOnce(new Error("读取失败"))
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]));
    render(<TimelinePanel {...props()} />);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "重试加载" }));

    expect((await screen.findAllByText("入学与相识")).length).toBeGreaterThan(0);
    // 重试成功后错误态关闭，不再残留首个 alert。
    expect(screen.queryByText("时间线读取失败")).toBeNull();
  });

  it("成功的空结果仍展示创建入口", async () => {
    api.novelTimelineSnapshot.mockResolvedValue(snapshot([]));
    render(<TimelinePanel {...props()} />);

    expect(await screen.findByText("还没有时间线事件")).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建第一个事件" })).toBeTruthy();
  });

  it("已有数据时刷新失败：保留原事件并显示过期提示", async () => {
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]))
      .mockRejectedValueOnce(new Error("刷新失败"));
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    // 详情字段保存成功后会 reload；这里让 reload 失败。
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    await waitFor(() => {
      expect(screen.getByText("刷新失败，正在显示上次读取的时间线")).toBeTruthy();
    });
    // 旧事件必须还在：不得清空、不得降级为首次错误态。
    expect(screen.getAllByText("入学与相识").length).toBeGreaterThan(0);
    expect(screen.queryByText("时间线读取失败")).toBeNull();
    expect(screen.queryByText("还没有时间线事件")).toBeNull();
    // 过期提示是非破坏性状态（status），不新增第二个 alert。
    expect(screen.queryAllByRole("alert").length).toBeLessThanOrEqual(1);
  });

  it("刷新成功后替换为最新事件", async () => {
    api.novelTimelineSnapshot
      .mockResolvedValueOnce(snapshot([event({ id: "ev-1", title: "入学与相识" })]))
      .mockResolvedValueOnce(
        snapshot([
          event({ id: "ev-1", title: "入学与相识" }),
          event({ id: "ev-2", title: "球队重组" }),
        ]),
      );
    render(<TimelinePanel {...props()} />);

    await screen.findAllByText("入学与相识");
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    expect((await screen.findAllByText("球队重组")).length).toBeGreaterThan(0);
    expect(screen.queryByText("刷新失败，正在显示上次读取的时间线")).toBeNull();
  });

  it("再次加载中不隐藏已加载数据（刷新不闪空态）", async () => {
    api.novelTimelineSnapshot.mockResolvedValueOnce(
      snapshot([event({ id: "ev-1", title: "入学与相识" })]),
    );
    render(<TimelinePanel {...props()} />);
    await screen.findAllByText("入学与相识");

    // 第二次刷新挂起：ready 阶段不应回到 loading 而把已有事件藏起来。
    api.novelTimelineSnapshot.mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "保存字段" }));

    await waitFor(() => {
      expect(screen.queryByText("正在读取时间线")).toBeNull();
    });
    expect(screen.getAllByText("入学与相识").length).toBeGreaterThan(0);
  });
});
