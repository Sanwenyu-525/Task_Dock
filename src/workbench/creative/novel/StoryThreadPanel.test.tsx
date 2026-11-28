/**
 * @vitest-environment jsdom
 */
//! 线索面板人物关联候选回归：服务端搜索 + 单页上限 + 竞态代次 + 已选回显。

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  novelChapterList: vi.fn(),
  novelCharacterList: vi.fn(),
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
import type { NovelCharacter } from "./types";
import { StoryThreadPanel } from "./StoryThreadPanel";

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

const echoLink = {
  id: "link-1",
  projectId: "p1",
  threadId: "thread-1",
  role: "related" as const,
  targetType: "character" as const,
  targetId: "char-echo",
  targetName: "陆青",
  invalid: false,
  note: "",
  createdAt: "2026-11-27T09:00:00+00:00",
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
  api.novelStoryThreadSnapshot.mockResolvedValue({
    threads: [thread],
    links: [echoLink],
    statusHistory: [],
    warnings: [],
  });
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

function echoCheckbox(): HTMLInputElement {
  const label = screen.getByText("陆青").closest("label");
  expect(label).toBeTruthy();
  const input = label?.querySelector("input");
  expect(input).toBeTruthy();
  return input as HTMLInputElement;
}

describe("StoryThreadPanel · 人物关联候选服务端搜索", () => {
  it("首屏只取一页人物候选，标注已加载 N / 共 M 与截断提示，已选人物回显勾选", async () => {
    render(<StoryThreadPanel {...props()} />);
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();

    await screen.findByText(/已加载 50 \/ 共 250/);
    await screen.findByText(/仅显示匹配前 50 条，请继续输入关键词/);
    expect(api.novelCharacterList).toHaveBeenCalledWith("p1", undefined, { limit: 50 });
    expect(echoCheckbox().checked).toBe(true);
  });

  it("250 人物中靠后者可被服务端搜索命中，请求带 query 与 limit", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "人物250" },
    });
    expect(await screen.findByText("人物250")).toBeTruthy();
    expect(api.novelCharacterList).toHaveBeenLastCalledWith("p1", "人物250", { limit: 50 });
  });

  it("已选人物不在当前候选结果中仍按 targetName 回显且保持勾选", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "人物250" },
    });
    await screen.findByText("人物250");
    expect(echoCheckbox().checked).toBe(true);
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

    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "旧关键词" },
    });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText("搜索关联人物"), {
      target: { value: "新关键词" },
    });
    await waitFor(() => expect(api.novelCharacterList).toHaveBeenCalledTimes(2));

    oldQuery.resolve({ characters: [oldCharacter], total: 1 });
    expect(screen.queryByText("旧关键词人物")).toBeNull();
    expect(await screen.findByText("新关键词人物")).toBeTruthy();
  });

  it("归档态保存关联入口保持禁用", async () => {
    render(<StoryThreadPanel {...props({ archived: true })} />);
    expect(await screen.findByText(/项目已归档，伏笔与线索只读/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "保存关联" }).hasAttribute("disabled")).toBe(true);
  });
});
