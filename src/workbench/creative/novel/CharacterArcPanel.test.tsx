/**
 * @vitest-environment jsdom
 */
//! 弧光面板人物候选回归：服务端搜索 + 单页上限 + 竞态代次 + 已选回显。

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
  novelTimelineSnapshot: vi.fn(),
}));

vi.mock("./ipc", () => api);

import type { CreativeModuleProps } from "../types";
import type { NovelCharacter } from "./types";
import { CharacterArcPanel } from "./CharacterArcPanel";

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeCharacter(index: number, name?: string): NovelCharacter {
  return {
    id: `char-${index}`,
    projectId: "p1",
    name: name ?? `人物${index}`,
    aliases: "",
    intro: "",
    appearance: "",
    background: "",
    motivation: "",
    faction: "",
    status: "active",
    notes: "",
    tags: [],
    sortOrder: index,
    createdAt: "2026-11-27T09:00:00+00:00",
    updatedAt: "2026-11-27T09:00:00+00:00",
  };
}

const manyCharacters = Array.from({ length: 250 }, (_, i) => makeCharacter(i + 1));

const arc = {
  id: "arc-1",
  projectId: "p1",
  characterId: "char-echo",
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

function filterCharacters(query?: string): NovelCharacter[] {
  const q = (query ?? "").trim();
  return manyCharacters.filter((item) => !q || item.name.includes(q));
}

beforeEach(() => {
  vi.clearAllMocks();
  api.novelCharacterList.mockImplementation(async (_projectId: string, query?: string) => {
    const rows = filterCharacters(query);
    const page = rows.slice(0, 50);
    return {
      characters: page,
      total: rows.length,
      limit: 50,
      offset: 0,
      truncated: rows.length > 50,
    };
  });
  api.novelCharacterRelationList.mockResolvedValue({ relations: [] });
  api.novelCharacterArcSnapshot.mockResolvedValue({ arcs: [arc], nodes: [], relationStages: [] });
  api.novelChapterList.mockResolvedValue({ chapters: [] });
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
});

afterEach(cleanup);

describe("CharacterArcPanel · 人物候选服务端搜索", () => {
  it("初始只按弧光快照回显已挂人物，不预拉全量目录", async () => {
    render(<CharacterArcPanel {...props()} />);
    expect(await screen.findByRole("button", { name: "选择人物「沈砚」" })).toBeTruthy();
    expect(api.novelCharacterList).not.toHaveBeenCalled();
  });

  it("250 人物中靠后者可被服务端搜索命中，请求带 query 与 limit，达到单页上限给出截断提示", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "人物250" } });
    const last = await screen.findByRole("button", { name: "选择人物「人物250」" });
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });

    fireEvent.click(last);

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "人物" } });
    await screen.findByText(/仅显示匹配前 50 条，请继续输入关键词/);
    await screen.findByText(/已加载 50 \/ 共 250/);
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物", { limit: 50 });
  });

  it("已选人物不在当前候选结果中仍按快照姓名回显，不被搜索过滤清空", async () => {
    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), {
      target: { value: "不存在的关键词" },
    });
    await screen.findByText("没有匹配的人物。");
    expect(screen.getByRole("button", { name: "选择人物「沈砚」" })).toBeTruthy();
  });

  it("搜索竞态：先返回的旧关键词响应不得覆盖最新关键词结果", async () => {
    const oldQuery = deferred<{ characters: NovelCharacter[]; total: number }>();
    const oldCharacter = makeCharacter(999, "旧关键词人物");
    const newCharacter = makeCharacter(998, "新关键词人物");
    api.novelCharacterList
      .mockReturnValueOnce(oldQuery.promise)
      .mockResolvedValue({
        characters: [newCharacter],
        total: 1,
        limit: 50,
        offset: 0,
        truncated: false,
      });

    render(<CharacterArcPanel {...props()} />);
    await screen.findByRole("button", { name: "选择人物「沈砚」" });

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "旧关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("搜索人物"), { target: { value: "新关键词" } });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    oldQuery.resolve({ characters: [oldCharacter], total: 1 });
    expect(screen.queryByRole("button", { name: "选择人物「旧关键词人物」" })).toBeNull();
    expect(await screen.findByRole("button", { name: "选择人物「新关键词人物」" })).toBeTruthy();
  });

  it("归档态新建弧光入口保持禁用", async () => {
    render(<CharacterArcPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，人物弧光与关系阶段只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建弧光/ }).hasAttribute("disabled")).toBe(true);
  });
});
