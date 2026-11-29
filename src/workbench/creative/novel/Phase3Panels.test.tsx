/**
 * @vitest-environment jsdom
 */
//! 小说 Phase 3 面板回归：
//! 1) 弧光/关系阶段切换不会因派生数组每次重建而进入更新循环；
//! 2) 伏笔已回收但缺实际回收位置时显示提醒，且不自动修改状态；
//! 3) 归档态所有写入口禁用。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterArcDelete: vi.fn(),
  novelCharacterArcNodeDelete: vi.fn(),
  novelCharacterArcNodeSave: vi.fn(),
  novelCharacterArcSave: vi.fn(),
  novelCharacterArcSnapshot: vi.fn(),
  novelCharacterList: vi.fn(),
  novelCharacterRelationList: vi.fn(),
  novelRelationStageDelete: vi.fn(),
  novelRelationStageSave: vi.fn(),
  novelScenePlanningSnapshot: vi.fn(),
  novelStoryPlanningSnapshot: vi.fn(),
  novelStoryThreadDelete: vi.fn(),
  novelStoryThreadLinksSet: vi.fn(),
  novelStoryThreadSave: vi.fn(),
  novelStoryThreadSnapshot: vi.fn(),
  novelTimelineSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import { CharacterArcPanel } from "./CharacterArcPanel";
import { StoryThreadPanel } from "./StoryThreadPanel";

const character = {
  id: "char-1",
  projectId: "p1",
  name: "沈砚",
  aliases: "",
  intro: "",
  appearance: "",
  background: "",
  motivation: "",
  faction: "",
  status: "active" as const,
  notes: "",
  tags: [],
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const arc = {
  id: "arc-1",
  projectId: "p1",
  characterId: "char-1",
  characterName: "沈砚",
  title: "从复仇到守城",
  premise: "只想杀仇人",
  initialBelief: "血债必须血偿",
  initialGoal: "找到仇人",
  innerFlaw: "把所有人当工具",
  keyChallenge: "仇人与全城只能救一个",
  finalState: "放下私仇守城",
  status: "in_progress" as const,
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const arcNode = {
  id: "node-1",
  projectId: "p1",
  arcId: "arc-1",
  title: "第一次放走仇人",
  nodeKind: "choice" as const,
  description: "",
  chapterId: "ch1",
  sceneId: null,
  timelineEventId: null,
  outlineNodeId: null,
  chapterTitle: "B 第一章",
  sceneTitle: "",
  timelineEventTitle: "",
  outlineNodeTitle: "",
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const relation = {
  id: "rel-1",
  projectId: "p1",
  fromCharacterId: "char-1",
  toCharacterId: "char-2",
  relationType: "enemy" as const,
  description: "",
  fromName: "沈砚",
  toName: "陆青",
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const stage = {
  id: "stage-1",
  projectId: "p1",
  relationId: "rel-1",
  fromName: "沈砚",
  toName: "陆青",
  label: "死敌",
  relationType: "enemy" as const,
  changeReason: "城门一战",
  chapterId: "ch1",
  sceneId: null,
  startEventId: null,
  endEventId: null,
  chapterTitle: "B 第一章",
  sceneTitle: "",
  startEventTitle: "",
  endEventTitle: "",
  effectiveFrom: "第一年冬",
  effectiveTo: "",
  isCurrent: true,
  sortOrder: 0,
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
};

const thread = {
  id: "thread-1",
  projectId: "p1",
  threadKind: "foreshadow" as const,
  title: "铜钥匙",
  description: "第一章埋下的铜钥匙",
  status: "resolved" as const,
  importance: 3,
  expectedPayoff: "第三章开锁",
  actualPayoff: "",
  createdAt: "2026-11-27T09:00:00+00:00",
  updatedAt: "2026-11-27T09:00:00+00:00",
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
  api.novelChapterList.mockResolvedValue({
    chapters: [
      {
        id: "ch1",
        projectId: "p1",
        volumeId: null,
        title: "B 第一章",
        wordCount: 92,
        sortOrder: 0,
        createdAt: "2026-11-27T09:00:00+00:00",
        updatedAt: "2026-11-27T09:00:00+00:00",
      },
    ],
  });
  api.novelCharacterList.mockResolvedValue({ characters: [character] });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [relation] });
  api.novelCharacterArcSnapshot.mockResolvedValue({
    arcs: [arc],
    nodes: [arcNode],
    relationStages: [stage],
  });
  api.novelScenePlanningSnapshot.mockResolvedValue({ scenes: [], links: [] });
  api.novelStoryPlanningSnapshot.mockResolvedValue({
    brief: null,
    nodes: [],
    plotlines: [],
    nodePlotlines: [],
  });
  api.novelTimelineSnapshot.mockResolvedValue({
    events: [],
    relations: [],
    eventLinks: [],
    presentations: [],
  });
  api.novelStoryThreadSnapshot.mockResolvedValue({
    threads: [thread],
    links: [],
    statusHistory: [],
    warnings: [
      {
        threadId: "thread-1",
        kind: "resolved_without_actual",
        message: "状态为已回收，但没有实际回收位置",
        linkId: null,
      },
    ],
  });
});

afterEach(cleanup);

describe("CharacterArcPanel", () => {
  it("加载弧光与节点，切换关系阶段后派生数据稳定不死循环", async () => {
    render(<CharacterArcPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "从复仇到守城" })).toBeTruthy();
    expect(screen.getByText("第一次放走仇人")).toBeTruthy();
    // 2026-11-29 改版：默认是只读「成长轨迹」视图，变化轨迹表单只在「编辑设定」后出现。
    expect(screen.getByText("起点 · 初始信念")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "关键事件" })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "关系阶段" }));
    expect(await screen.findByText("死敌")).toBeTruthy();
    expect(screen.getByText("沈砚 → 陆青")).toBeTruthy();

    await waitFor(() => expect(api.novelCharacterArcSnapshot).toHaveBeenCalledTimes(1));
  });

  it("归档态禁用新建、删除与保存", async () => {
    render(<CharacterArcPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，人物弧光与关系阶段只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建弧光/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /删除弧光 从复仇到守城/ }).hasAttribute("disabled")).toBe(
      true,
    );
    // 只读视图没有「保存弧光」；归档态连进入编辑/新增节点也必须禁用。
    expect(screen.getByRole("button", { name: "编辑设定" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /新增节点/ }).hasAttribute("disabled")).toBe(true);
  });
});

describe("StoryThreadPanel", () => {
  it("自动选中首条，显示已回收缺实际位置提醒且状态仍是已回收", async () => {
    render(<StoryThreadPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(screen.getByText("已回收但没有实际位置")).toBeTruthy();
    expect(screen.getByText(/状态为已回收，但没有实际回收位置/)).toBeTruthy();
    // 状态控件显示后端状态，界面没有因提醒自行改成其它状态
    expect(screen.getAllByText("已回收").length).toBeGreaterThan(0);
    await waitFor(() => expect(api.novelStoryThreadSnapshot).toHaveBeenCalledTimes(1));
  });

  it("归档态禁用新建、删除与保存关联", async () => {
    render(<StoryThreadPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，伏笔与线索只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建/ }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /删除线索条目 铜钥匙/ }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "保存关联" }).hasAttribute("disabled")).toBe(true);
  });

  it("新建状态进入未命名条目且不覆盖已有对象", async () => {
    render(<StoryThreadPanel {...props()} />);
    fireEvent.click(await screen.findByRole("button", { name: /新建/ }));
    expect(await screen.findByRole("heading", { name: "未命名条目" })).toBeTruthy();
    expect(screen.getAllByText("铜钥匙").length).toBeGreaterThan(0);
  });
});
