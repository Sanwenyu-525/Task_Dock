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
import type { CreativeModuleProps } from "../types";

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
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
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
    expect(await screen.findByText("本章没有场景规划")).toBeTruthy();
    expect(screen.getByText(/可以直接写正文/)).toBeTruthy();
    expect(screen.getByText(/切换章节不会改写正文/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "场景所属章节" })).toBeTruthy();
  });

  it("新建场景进入计划字段，停止创建后回到列表", async () => {
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [scene], links: [] });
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
    api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [scene], links: [] });
    render(<ScenePlanningPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，场景规划只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "新建" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /删除场景 北门夜战/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "保存场景" }).hasAttribute("disabled")).toBe(true);
  });
});
