/** @vitest-environment jsdom */
import { useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TimelineBoard } from "./TimelineBoard";
import {
  emptyEventDraft,
  type NovelEventLink,
  type NovelTimelineEvent,
} from "./timelineScene";
import type { TimelineSnapshot } from "./timelineData";
import type {
  NovelChapterSummary,
  NovelCharacter,
  NovelWorldviewEntry,
} from "./types";

const api = vi.hoisted(() => ({
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
}));
vi.mock("./ipc", () => api);
const now = "2026-12-09T00:00:00Z";
const events: NovelTimelineEvent[] = Array.from(
  { length: 122 },
  (_, index) => ({
    ...emptyEventDraft(),
    id: `event-${index}`,
    projectId: "p1",
    title: `事件 ${index}`,
    createdAt: now,
    updatedAt: now,
  }),
);
const baseSnapshot: TimelineSnapshot = {
  timelineRevision: 1,
  events,
  eventLinks: [],
  presentations: [],
  relations: [],
};
const refErrors = {
  chapters: null,
  characters: null,
  worldviews: null,
  storyPlanning: null,
  scenePlanning: null,
};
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
function worldview(id: string, name: string): NovelWorldviewEntry {
  return {
    id,
    projectId: "p1",
    kind: "location",
    name,
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: now,
    updatedAt: now,
  };
}
function link(
  eventId: string,
  entityId: string,
  entityType: NovelEventLink["entityType"] = "character",
): NovelEventLink {
  return {
    id: `${eventId}-${entityId}`,
    projectId: "p1",
    eventId,
    entityType,
    entityId,
    role: "",
    note: "",
    createdAt: now,
  };
}
function Board({
  snapshot = baseSnapshot,
  selected = "event-0",
  navigationRequestId,
  chapters = [],
}: {
  snapshot?: TimelineSnapshot;
  selected?: string;
  navigationRequestId?: string;
  chapters?: NovelChapterSummary[];
}) {
  const [selectedId, setSelectedId] = useState(selected);
  return (
    <TimelineBoard
      projectId="p1"
      snapshot={snapshot}
      selectedId={navigationRequestId ? selected : selectedId}
      onSelect={setSelectedId}
      onCreate={vi.fn()}
      chapters={chapters}
      chapterVolumes={[
        { id: "v1", title: "第一卷", sortOrder: 0 },
        { id: "v2", title: "第二卷", sortOrder: 1 },
      ]}
      characters={[]}
      worldviews={[]}
      plotlines={[]}
      characterTruncated
      worldviewTruncated
      refErrors={refErrors}
      archived={false}
      navigationRequestId={navigationRequestId}
    />
  );
}
function eventIds() {
  return [
    ...document.querySelectorAll<HTMLElement>("[data-timeline-board-event-id]"),
  ].map((item) => item.dataset.timelineBoardEventId);
}
function search(value: string) {
  fireEvent.change(screen.getByLabelText("搜索时间线事件"), {
    target: { value },
  });
}
async function choose(label: string, option: string | RegExp) {
  fireEvent.click(screen.getByRole("combobox", { name: label }));
  fireEvent.click(await screen.findByRole("option", { name: option }));
}
beforeEach(() => {
  vi.resetAllMocks();
  api.novelCharacterList.mockResolvedValue({
    characters: [],
    total: 0,
    truncated: false,
  });
  api.novelWorldviewList.mockResolvedValue({
    entries: [],
    total: 0,
    truncated: false,
  });
});
afterEach(cleanup);

it("三视图限制为每页 50 个事件，翻页不会被旧选中项拉回", async () => {
  render(<Board />);
  expect(eventIds()).toHaveLength(50);
  fireEvent.click(screen.getByRole("button", { name: "下一页事件" }));
  expect(eventIds()[0]).toBe("event-50");
  fireEvent.click(screen.getByRole("tab", { name: "列表" }));
  expect(eventIds()).toHaveLength(50);
  expect(eventIds()[0]).toBe("event-50");
  fireEvent.click(screen.getByRole("tab", { name: "泳道" }));
  expect(eventIds()).toHaveLength(50);
  fireEvent.click(screen.getByRole("button", { name: "下一页事件" }));
  expect(eventIds()).toHaveLength(22);
});

it("无结果时保留搜索栏，可直接修改关键词恢复事件", async () => {
  render(<Board />);
  search("不存在的事件");
  await screen.findByText("没有匹配筛选条件的事件");
  expect(screen.getByLabelText("搜索时间线事件")).toBeTruthy();
  search("事件 121");
  await waitFor(() => expect(eventIds()).toEqual(["event-121"]));
});

it("按人物关联名和主地点名搜索，清空搜索后保留深页已选名称", async () => {
  const snapshot = {
    ...baseSnapshot,
    events: events.map((event) =>
      event.id === "event-121" ? { ...event, locationId: "deep-place" } : event,
    ),
    eventLinks: [link("event-121", "deep-person")],
  };
  api.novelCharacterList.mockImplementation(
    async (_project: string, query: string) => ({
      characters:
        query === "深页人物" ? [character("deep-person", "深页人物")] : [],
      total: 1,
      truncated: false,
    }),
  );
  api.novelWorldviewList.mockImplementation(
    async (_project: string, _kind: string, query: string) => ({
      entries:
        query === "远方港口" ? [worldview("deep-place", "远方港口")] : [],
      total: 1,
      truncated: false,
    }),
  );
  render(<Board snapshot={snapshot} />);
  search("深页人物");
  await waitFor(() => expect(eventIds()).toEqual(["event-121"]));
  await choose("按人物筛选", "深页人物");
  search("");
  expect(
    within(screen.getByRole("combobox", { name: "按人物筛选" })).getByText(
      "深页人物",
    ),
  ).toBeTruthy();
  expect(eventIds()).toEqual(["event-121"]);
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  search("远方港口");
  await waitFor(() => expect(eventIds()).toEqual(["event-121"]));
  await choose("按地点筛选", "远方港口");
  search("");
  expect(
    within(screen.getByRole("combobox", { name: "按地点筛选" })).getByText(
      "远方港口",
    ),
  ).toBeTruthy();
});

it("同关键词第 51 个匹配对象可继续检索，追加失败保留首批并可重试", async () => {
  const people = Array.from({ length: 51 }, (_, index) =>
    character(`person-${index}`, `共同名 ${index}`),
  );
  let failNext = true;
  api.novelCharacterList.mockImplementation(
    async (_project, _query, options) => {
      if (options.offset && failNext) {
        failNext = false;
        throw new Error("临时查询失败");
      }
      return {
        characters: people.slice(
          options.offset ?? 0,
          (options.offset ?? 0) + 50,
        ),
        total: 51,
        truncated: !options.offset,
      };
    },
  );
  render(
    <Board
      snapshot={{
        ...baseSnapshot,
        eventLinks: [link("event-121", "person-50")],
      }}
    />,
  );
  search("共同名");
  const more = await screen.findByRole("button", { name: /继续检索人物匹配/ });
  expect(eventIds()).toHaveLength(0);
  fireEvent.click(more);
  await screen.findByText(/人物或设定搜索失败/);
  expect(screen.getByRole("button", { name: /已检索 50/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: /继续检索人物匹配/ }));
  await waitFor(() => expect(eventIds()).toEqual(["event-121"]));
  expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "共同名", {
    limit: 50,
    offset: 50,
  });
});

it("章节筛选显示卷章名并保留旧关联缺失章节的定位候选", async () => {
  const chapters: NovelChapterSummary[] = ["v1", "v2"].map(
    (volumeId, index) => ({
      id: `chapter-${index}`,
      projectId: "p1",
      volumeId,
      title: "归来",
      wordCount: 0,
      sortOrder: 0,
      createdAt: now,
      updatedAt: now,
    }),
  );
  const presentations = ["chapter-0", "chapter-1", "old-chapter"].map(
    (chapterId, index) => ({
      id: `presentation-${index}`,
      projectId: "p1",
      chapterId,
      eventId: `event-${index}`,
      sceneId: null,
      presentationOrder: index,
      presentationMode: "flashback" as const,
      disclosureLevel: "full" as const,
      note: "",
      createdAt: now,
      updatedAt: now,
    }),
  );
  render(
    <Board chapters={chapters} snapshot={{ ...baseSnapshot, presentations }} />,
  );
  await choose("按呈现章节筛选", "第二卷 / 归来");
  expect(eventIds()).toEqual(["event-1"]);
  fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
  await choose("按呈现章节筛选", /章节 old-chap/);
  expect(eventIds()).toEqual(["event-2"]);
});

it("搜索选中后定位原事件恢复原页和键盘焦点，外部定位也可跳到后页", async () => {
  const view = render(<Board />);
  search("事件 121");
  fireEvent.click(await screen.findByRole("button", { name: /事件 121/ }));
  fireEvent.click(screen.getByRole("button", { name: "定位原事件" }));
  expect(
    (screen.getByLabelText("搜索时间线事件") as HTMLInputElement).value,
  ).toBe("");
  expect(eventIds()).toHaveLength(22);
  expect(
    (document.activeElement as HTMLElement).dataset.timelineBoardEventId,
  ).toBe("event-121");
  search("事件 0");
  view.rerender(<Board selected="event-75" navigationRequestId="external-1" />);
  await waitFor(() => expect(eventIds()[0]).toBe("event-50"));
});

it("关键词变更立即隔离旧结果，后页旧响应不得回写", async () => {
  let resolveOld: (value: unknown) => void = () => {};
  api.novelCharacterList.mockImplementation((_project, query, options) => {
    if (query === "旧词" && options.offset)
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    return Promise.resolve({
      characters: [character(query === "旧词" ? "old" : "new", query)],
      total: 2,
      truncated: query === "旧词",
    });
  });
  render(
    <Board
      snapshot={{
        ...baseSnapshot,
        eventLinks: [link("event-120", "old"), link("event-121", "new")],
      }}
    />,
  );
  search("旧词");
  fireEvent.click(
    await screen.findByRole("button", { name: /继续检索人物匹配/ }),
  );
  search("新词");
  expect(eventIds()).not.toContain("event-120");
  await waitFor(() => expect(eventIds()).toEqual(["event-121"]));
  await act(async () =>
    resolveOld({
      characters: [character("old", "旧词")],
      total: 2,
      truncated: false,
    }),
  );
  expect(eventIds()).toEqual(["event-121"]);
});
