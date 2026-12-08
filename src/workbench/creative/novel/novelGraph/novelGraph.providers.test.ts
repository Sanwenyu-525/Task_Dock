// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { novelChapterList, novelVolumeList, novelStoryPlanningSnapshot, novelTimelineSnapshot } from "../ipc";
import { novelScenePlanningSnapshot } from "../sceneIpc";
import { projectNarrativeProviders, type NarrativeSourceData } from "./novelGraph.providers";
import type { GraphNode } from "./novelGraph.project";
import { useNovelGraphSources } from "./useNovelGraphSources";

vi.mock("../ipc", () => ({
  novelChapterList: vi.fn(), novelVolumeList: vi.fn(), novelStoryPlanningSnapshot: vi.fn(), novelTimelineSnapshot: vi.fn(),
}));
vi.mock("../sceneIpc", () => ({ novelScenePlanningSnapshot: vi.fn() }));

const baseNode = (id: string, entityId: string, kind: GraphNode["kind"]): GraphNode => ({
  id, entityId, kind, label: entityId, sub: "", alias: "", tags: [], faction: "", status: "", description: "",
});
const scene = (
  projectId = "p",
  id = "s",
): NarrativeSourceData["scene"]["scenes"][number] => ({
  projectId, id, chapterId: "ch", title: "场景", summary: "", sortOrder: 1, sceneGoal: "", conflict: "",
  outcome: "", povCharacterId: "c", locationId: "l", storyTimeRef: "", targetWordCount: 0, emotionalStart: "",
  emotionalEnd: "", status: "planned", createdAt: "", updatedAt: "",
});
const event = (id: string): NarrativeSourceData["timeline"]["events"][number] => ({
  id, projectId: "p", title: id, summary: "", timeKind: "unknown", startValue: "", endValue: "",
  timePrecision: "unknown", calendarRef: "", relativeAnchorEventId: null, relativeOffset: "", locationId: "l",
  status: "planned", createdAt: "", updatedAt: "",
});
const scenes = (id: string) => ({ scenes: [scene(id, id)], links: [] });

describe("Narrative provider projection", () => {
  it("preserves source, direction, role and note; does not make phantom nodes or cross project", () => {
    const graph = projectNarrativeProviders("p", [baseNode("character:c", "c", "character"), baseNode("worldview:l", "l", "location")], {
      scene: {
        scenes: [scene(), scene("other", "foreign")],
        links: [
          { id: "same", projectId: "p", sceneId: "s", entityType: "character", entityId: "c", role: "旁观", note: "线索", createdAt: "" },
          { id: "dangling", projectId: "p", sceneId: "s", entityType: "outline_node", entityId: "missing", role: "", note: "", createdAt: "" },
          { id: "cross", projectId: "else", sceneId: "s", entityType: "character", entityId: "c", role: "", note: "", createdAt: "" },
        ],
      },
      timeline: {
        events: [event("e1"), event("e2")], eventLinks: [],
        relations: [{ id: "same", projectId: "p", fromEventId: "e2", toEventId: "e1", relationType: "after", hardConstraint: true, note: "", createdAt: "", updatedAt: "" }],
        presentations: [{ id: "p1", projectId: "p", eventId: "e1", sceneId: "s", chapterId: "ch", presentationOrder: 2, disclosureLevel: "hint", presentationMode: "flashback", note: "梦境回忆来源", createdAt: "", updatedAt: "" }],
      },
      chapter: { truncated: false, chapters: [{ id: "ch", projectId: "p", title: "第一章", volumeId: null, wordCount: 11, sortOrder: 1, createdAt: "", updatedAt: "" }] },
    });
    expect(graph.nodes.map(n => n.id)).toEqual(["scene:s", "timeline_event:e1", "timeline_event:e2", "chapter:ch"]);
    expect(graph.unresolved).toBe(1);
    expect(graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "scene:link:same", from: "scene:s", to: "character:c", label: "旁观", description: "线索", evidence: "NovelSceneLink:same" }),
      expect.objectContaining({ id: "timeline:relation:same", from: "timeline_event:e2", to: "timeline_event:e1", label: "晚于" }),
      expect.objectContaining({ from: "timeline_event:e1", to: "chapter:ch", label: "叙事呈现 · 回忆" }),
    ]));
    expect(graph.edges.some(e => e.id.includes("cross"))).toBe(false);
  });
});

describe("independent source requests", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(novelScenePlanningSnapshot).mockImplementation(async (id) => scenes(id));
    vi.mocked(novelChapterList).mockResolvedValue({ chapters: [], truncated: false });
    vi.mocked(novelVolumeList).mockResolvedValue({ volumes: [], truncated: false });
    vi.mocked(novelStoryPlanningSnapshot).mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
    vi.mocked(novelTimelineSnapshot).mockResolvedValue({ events: [], relations: [], eventLinks: [], presentations: [] });
  });
  it("does not query before opt-in, keeps successful siblings and retries one error", async () => {
    vi.mocked(novelTimelineSnapshot).mockRejectedValueOnce(new Error("独立来源失败"));
    const { result, rerender } = renderHook(({ enabled }) => useNovelGraphSources("p", enabled), { initialProps: { enabled: false } });
    expect(novelScenePlanningSnapshot).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.status.timeline.state).toBe("error"));
    expect(result.current.data.scene?.scenes[0]?.id).toBe("p");
    expect(result.current.status.story.state).toBe("ready");
    act(() => result.current.reload("timeline"));
    await waitFor(() => expect(result.current.status.timeline.state).toBe("ready"));
    expect(novelScenePlanningSnapshot).toHaveBeenCalledTimes(1);
  });
  it("hides prior project data and rejects a late reply after switching projects", async () => {
    let finish!: (s: NarrativeSourceData["scene"]) => void;
    const pending = new Promise<NarrativeSourceData["scene"]>((resolve) => { finish = resolve; });
    vi.mocked(novelScenePlanningSnapshot).mockReturnValueOnce(pending);
    const { result, rerender } = renderHook(({ id }) => useNovelGraphSources(id, true), { initialProps: { id: "old" } });
    rerender({ id: "new" });
    await waitFor(() => expect(result.current.data.scene?.scenes[0]?.id).toBe("new"));
    await act(async () => finish(scenes("old")));
    expect(result.current.data.scene?.scenes[0]?.id).toBe("new");
  });
});
