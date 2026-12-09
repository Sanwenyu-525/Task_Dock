/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useTimelineData } from "./timelineData";
import type { NovelChapterSummary } from "./types";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelWorldviewList: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
}));
vi.mock("./ipc", () => api);
vi.mock("../../../hooks/useProjectOperationRefresh", () => ({
  useProjectOperationRefresh: vi.fn(),
}));
const now = "2026-12-09T00:00:00Z";
const chapters: NovelChapterSummary[] = Array.from(
  { length: 5002 },
  (_, index) => ({
    id: `chapter-${index}`,
    projectId: "p1",
    volumeId: "v1",
    title: `第 ${index + 1} 章`,
    sortOrder: index,
    wordCount: 0,
    createdAt: now,
    updatedAt: now,
  }),
);
const volumes = [{ id: "v1", projectId: "p1", title: "第一卷", sortOrder: 9 }];
const tokens = ["page-1", "page-2", "page-3", "page-4", "page-5"];
function page(offset: number) {
  return {
    chapters: chapters.slice(offset, offset + 1000),
    truncated: offset + 1000 < chapters.length,
    ...(offset === 0 ? { volumes, pageTokens: tokens } : {}),
  };
}
beforeEach(() => {
  vi.resetAllMocks();
  api.novelTimelineSnapshot.mockResolvedValue({
    timelineRevision: 1,
    events: [],
    eventLinks: [],
    relations: [],
    presentations: [],
  });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    nodes: [],
    plotlines: [],
  });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [] });
  api.novelChapterList.mockImplementation(async (_project, request) =>
    page(request.offset),
  );
});
afterEach(cleanup);

it("5002 章分六页读取完整摘要并保留真实卷序，后续页携带首页指纹", async () => {
  const { result } = renderHook(() => useTimelineData("p1"));
  await waitFor(() => expect(result.current.chapters).toHaveLength(5002));
  expect(result.current.chapterVolumes).toEqual(volumes);
  expect(api.novelChapterList).toHaveBeenCalledTimes(6);
  expect(api.novelChapterList).toHaveBeenNthCalledWith(1, "p1", {
    limit: 1000,
    offset: 0,
    directorySnapshot: true,
  });
  expect(api.novelChapterList).toHaveBeenLastCalledWith("p1", {
    limit: 1000,
    offset: 5000,
    expectedPageToken: "page-5",
  });
});

it("后续页读取失败保留上次完整目录，不暴露只有首批的半份结果", async () => {
  api.novelChapterList.mockResolvedValueOnce({
    chapters: chapters.slice(0, 1),
    volumes,
    truncated: false,
  });
  const { result } = renderHook(() => useTimelineData("p1"));
  await waitFor(() => expect(result.current.chapters).toHaveLength(1));
  api.novelChapterList.mockImplementation(async (_project, request) => {
    if (request.offset === 1000) throw new Error("目录指纹已变化");
    return page(request.offset);
  });
  await act(async () => result.current.reloadRefs());
  expect(result.current.chapters).toHaveLength(1);
  expect(result.current.chapterVolumes).toEqual(volumes);
  expect(result.current.refErrors.chapters).toContain("目录指纹已变化");
  expect(result.current.loaded).toBe(true);
  expect(result.current.loadError).toBeNull();
});

it("切换项目后停止旧目录后页读取并隔离旧卷章", async () => {
  let resolveOld: (value: ReturnType<typeof page>) => void = () => {};
  api.novelChapterList.mockImplementation((project, request) => {
    if (project === "p1" && request.offset === 0)
      return new Promise((resolve) => {
        resolveOld = resolve;
      });
    return Promise.resolve({
      chapters: [{ ...chapters[0], id: "new-chapter", projectId: project }],
      volumes: [],
      truncated: false,
    });
  });
  const { result, rerender } = renderHook(
    ({ project }) => useTimelineData(project),
    { initialProps: { project: "p1" } },
  );
  rerender({ project: "p2" });
  await waitFor(() =>
    expect(result.current.chapters[0]?.id).toBe("new-chapter"),
  );
  await act(async () => resolveOld(page(0)));
  expect(result.current.chapters[0].projectId).toBe("p2");
  expect(result.current.chapterVolumes).toEqual([]);
  expect(
    api.novelChapterList.mock.calls.filter(([project]) => project === "p1"),
  ).toHaveLength(1);
});
