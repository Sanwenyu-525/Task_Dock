/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 2「场景规划」回归测试：
//! 1) 无场景章节必须明确「可以直接写正文」；
//! 2) 章节切换派生数据依赖稳定，不得因 useSceneData 每次返回新对象而进入
//!    「effect 写 draft/links → 重新 render → memo 失效」的更新死循环。
//! 3) 新建场景进入计划字段，归档态写入口禁用。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
  novelSceneDelete: vi.fn(),
  novelSceneLinksSet: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelSceneReorder: vi.fn(),
  novelSceneSave: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
  novelVolumeList: vi.fn(),
  novelWorldviewList: vi.fn(),
}));

vi.mock("./ipc", () => api);

import { ScenePlanningPanel } from "./ScenePlanningPanel";
import { activeModuleGuard } from "../../../lib/moduleGuard";
import type { CreativeModuleProps } from "../types";
import type { NovelCharacter, NovelWorldviewEntry } from "./types";

const chapter = {
  id: "ch1",
  projectId: "p1",
  volumeId: null,
  title: "B 第一章",
  wordCount: 92,
  sortOrder: 0,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

const scene = {
  id: "s1",
  projectId: "p1",
  chapterId: "ch1",
  title: "北门夜战",
  summary: "",
  sortOrder: 0,
  sceneGoal: "",
  conflict: "",
  outcome: "",
  povCharacterId: null,
  locationId: null,
  storyTimeRef: "第一年冬",
  targetWordCount: 1500,
  emotionalStart: "",
  emotionalEnd: "",
  status: "planned" as const,
  createdAt: "2026-11-26T09:00:00+00:00",
  updatedAt: "2026-11-26T09:00:00+00:00",
};

function props(overrides: Partial<CreativeModuleProps> = {}): CreativeModuleProps {
  return {
    projectId: "p1",
    projectName: "小说 A",
    kind: "novel" as const,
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
  api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [], links: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [chapter] });
  api.novelCharacterList.mockResolvedValue({ characters: [] });
  api.novelWorldviewList.mockResolvedValue({ entries: [], total: 0 });
  api.novelStoryPlanningSnapshot.mockResolvedValue({ brief: null, nodes: [], plotlines: [], nodePlotlines: [] });
  api.novelTimelineSnapshot.mockResolvedValue({ events: [], relations: [], eventLinks: [], presentations: [] });
  api.novelVolumeList.mockResolvedValue({ volumes: [] });
});

afterEach(cleanup);

describe("ScenePlanningPanel", () => {
  it("零场景章节仍可直接写正文，且派生 effect 不死循环", async () => {
    render(<ScenePlanningPanel {...props()} />);
    const empty = await screen.findByTestId("scene-empty");
    expect(screen.getByText("还没有任何场景")).toBeTruthy();
    expect(empty.className).toContain("is-lg");
    expect(screen.getByText(/可以直接写正文/)).toBeTruthy();
    expect(screen.getByText(/切换章节不会改写正文/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "场景所属章节" })).toBeTruthy();
  });

  it("没有章节：EmptyState size=lg，主操作跳转正文创建章节", async () => {
    api.novelChapterList.mockResolvedValue({ chapters: [] });
    const base = props();
    render(<ScenePlanningPanel {...base} />);

    const empty = await screen.findByTestId("scene-no-chapters");
    expect(empty.className).toContain("is-lg");
    expect(screen.getByText("还没有章节可规划")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "前往正文创建章节" }));
    expect(base.switchModule).toHaveBeenCalledWith("manuscript");
  });

  it("筛选无结果：回显关键词并可清除搜索", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    fireEvent.change(screen.getByLabelText("搜索章节或场景"), { target: { value: "不存在的关键词" } });
    expect(await screen.findByText(/没有匹配「不存在的关键词」/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.queryByText(/没有匹配「不存在的关键词」/)).toBeNull();
    await screen.findAllByText("北门夜战");
  });

  it("辅助数据失败只降级对应选择器，场景详情仍可用", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    api.novelCharacterList.mockRejectedValue(new Error("人物读取失败"));
    render(<ScenePlanningPanel {...props()} />);

    // 核心快照与场景编辑不受人物组失败影响。
    await screen.findByRole("heading", { name: "北门夜战" });
    expect(screen.getByRole("button", { name: "保存场景" })).toBeTruthy();
    expect(screen.getByText("人物选择暂不可用")).toBeTruthy();
    expect(screen.getByText(/部分辅助数据/)).toBeTruthy();
    expect(screen.getByText(/人物读取失败/)).toBeTruthy();
  });

  it("编辑场景字段后注册未保存守卫，卸载即注销", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    const { unmount } = render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    expect(activeModuleGuard()?.isDirty()).toBe(false);

    fireEvent.change(screen.getByLabelText(/场景标题/), { target: { value: "北门夜战（改）" } });
    await waitFor(() => expect(activeModuleGuard()?.isDirty()).toBe(true));

    unmount();
    expect(activeModuleGuard()).toBeNull();
  });

  it("新建场景进入计划字段，停止创建后回到列表", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "北门夜战" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(await screen.findByText("新建场景")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "未命名场景" })).toBeTruthy();
    expect(screen.getByLabelText(/场景标题/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "关联" })).toBeTruthy();
    // 切换回列表选中已有场景不应再次重建 draft 循环
    fireEvent.click(screen.getByRole("button", { name: "场景 北门夜战" }));
    await waitFor(() => expect(screen.getByText("场景详情")).toBeTruthy());
  });

  it("归档态的新建、删除与保存入口全部禁用", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，场景规划只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /删除场景 北门夜战/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "保存场景" }).hasAttribute("disabled")).toBe(true);
  });
});

/* ── 服务端候选搜索（250+ 数据）─────────────────────────────────────── */

const fixtureTime = "2026-11-28T09:00:00+00:00";

function makeCharacter(id: string, name: string): NovelCharacter {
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
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  };
}

function makeLocation(id: string, name: string): NovelWorldviewEntry {
  return {
    id,
    projectId: "p1",
    kind: "location",
    name,
    description: "",
    tags: [],
    sortOrder: 0,
    createdAt: fixtureTime,
    updatedAt: fixtureTime,
  };
}

const manyCharacters = Array.from({ length: 250 }, (_, index) =>
  makeCharacter(`c-${index + 1}`, `人物${String(index + 1).padStart(3, "0")}`),
);
const manyLocations = Array.from({ length: 250 }, (_, index) =>
  makeLocation(`loc-${index + 1}`, `地点${String(index + 1).padStart(3, "0")}`),
);

function filterByName<T extends { name: string }>(rows: T[], query?: string): T[] {
  const keyword = (query ?? "").trim().toLowerCase();
  if (!keyword) return rows;
  return rows.filter((row) => row.name.toLowerCase().includes(keyword));
}

describe("ScenePlanningPanel · 服务端候选搜索（250+ 数据）", () => {
  beforeEach(() => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [scene], links: [] });
  });

  it("第 250 个 POV 人物可被关键词搜到并选中，请求带 query 与 limit", async () => {
    api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => ({
      characters: filterByName(manyCharacters, query),
      total: manyCharacters.length,
      limit: 50,
      offset: 0,
      truncated: true,
    }));
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    const search = await screen.findByLabelText("搜索场景 POV 人物");
    fireEvent.change(search, { target: { value: "人物250" } });

    const radio = await screen.findByRole("radio", { name: "人物250" });
    fireEvent.click(radio);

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
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    const search = await screen.findByLabelText("搜索场景地点");
    fireEvent.change(search, { target: { value: "地点250" } });

    const radio = await screen.findByRole("radio", { name: /地点250（地点）/ });
    fireEvent.click(radio);

    await waitFor(() => {
      const chips = document.querySelectorAll(".novel-cand-chip-name");
      expect(Array.from(chips).some((node) => node.textContent === "地点250")).toBe(true);
    });
    expect(api.novelWorldviewList).toHaveBeenLastCalledWith("p1", "location", "地点250", {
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
    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    const search = await screen.findByLabelText("搜索场景 POV 人物");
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
          characters: [makeCharacter("c-new", "新结果人物")],
          total: 1,
          limit: 50,
          offset: 0,
          truncated: false,
        };
      }
      return { characters: [], total: 0, limit: 200, offset: 0, truncated: false };
    });

    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    const search = await screen.findByLabelText("搜索场景 POV 人物");
    fireEvent.change(search, { target: { value: "旧" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));
    fireEvent.change(search, { target: { value: "新" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    resolveFirst({
      characters: [makeCharacter("c-old", "旧结果人物")],
      total: 1,
      limit: 50,
      offset: 0,
      truncated: false,
    });
    await waitFor(() => expect(screen.queryByText("旧结果人物")).toBeNull());

    await screen.findByText("新结果人物");
  });

  it("已选 POV / 地点不在当前基础列表里时仍回显，不被静默清空", async () => {
    const hiddenScene = { ...scene, id: "s-hidden", povCharacterId: "char-hidden", locationId: "loc-hidden" };
    api.novelScenePlanningSnapshot.mockResolvedValue({ sceneRevision: 1, scenes: [hiddenScene], links: [] });

    render(<ScenePlanningPanel {...props()} />);
    await screen.findAllByText("北门夜战");

    // 基础缓存解析不到名称时降级为「已选对象」，选择本身不得被静默清空。
    await waitFor(() => {
      const echoes = screen.getAllByText("已选对象");
      expect(echoes.length).toBe(2);
    });
  });
});
