/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CreativeModuleProps } from "../types";
import { TimelinePanel } from "./TimelinePanel";
import { emptyEventDraft, type NovelEventLink, type NovelTimelineEvent } from "./timelineScene";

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

const now = "2026-11-29T09:00:00+00:00";
const props: CreativeModuleProps = {
  projectId: "p1", projectName: "小说 A", kind: "novel", archived: false,
  rootPath: null, rootExists: false, devProjectId: null, onNotice: vi.fn(), switchModule: vi.fn(),
};
const event: NovelTimelineEvent = {
  ...emptyEventDraft(), id: "ev-direct", projectId: "p1", title: "主地点事件", locationId: "loc-1", createdAt: now, updatedAt: now,
};
const link: NovelEventLink = {
  id: "link-worldview", projectId: "p1", eventId: "ev-linked", entityType: "worldview", entityId: "loc-1", role: "", note: "", createdAt: now,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.novelChapterList.mockResolvedValue({ chapters: [] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({
    entries: ["钟楼", "港口"].map((name, index) => ({
      id: `loc-${index + 1}`, projectId: "p1", kind: "location", name,
      description: "", tags: [], sortOrder: index, createdAt: now, updatedAt: now,
    })),
    total: 2,
  });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelTimelineSnapshot.mockResolvedValue({
    timelineRevision: 1, relations: [], presentations: [],
    events: [event,
      { ...event, id: "ev-linked", title: "地点关联事件", locationId: "loc-2" },
      { ...event, id: "ev-other", title: "无关事件", locationId: "loc-2" },
    ],
    eventLinks: [link, { ...link, id: "link-character", eventId: "ev-other", entityType: "character" }],
  });
});
afterEach(cleanup);

it.each([false, true])("地点筛选匹配发生地点与世界观关联，排除无关事件（归档=%s）", async (archived) => {
  render(<TimelinePanel {...props} archived={archived} />);
  await screen.findAllByText("主地点事件");
  fireEvent.click(screen.getByRole("combobox", { name: "按地点筛选" }));
  fireEvent.click(await screen.findByRole("option", { name: "钟楼" }));

  const board = within(screen.getByRole("region", { name: "时间线事件列表" }));
  expect(board.getByText("主地点事件")).toBeTruthy();
  expect(board.getByText("地点关联事件")).toBeTruthy();
  expect(board.queryByText("无关事件")).toBeNull();
  expect(api.novelTimelineEventSave).not.toHaveBeenCalled();
});
