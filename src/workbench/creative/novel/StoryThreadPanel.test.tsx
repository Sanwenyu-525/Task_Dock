/**
 * @vitest-environment jsdom
 */
//! 线索面板人物关联候选回归：服务端搜索 + 单页上限 + 竞态代次 + 已选回显。

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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
import { activeModuleGuard } from "../../../lib/moduleGuard";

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
  revision: 1,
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

describe("StoryThreadPanel · 核心/辅助分层与回收呈现（2026-11-29）", () => {
  it("核心快照失败：显示错误与重试，不渲染空态", async () => {
    api.novelStoryThreadSnapshot.mockRejectedValueOnce(new Error("读取失败"));
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("伏笔与线索读取失败")).toBeTruthy();
    expect(screen.queryByText("还没有伏笔与线索")).toBeNull();
    expect(screen.getByRole("button", { name: "重试加载" })).toBeTruthy();
  });

  it("核心成功 + 章节辅助失败：条目仍可编辑，章节选择器降级为暂不可用", async () => {
    api.novelChapterList.mockRejectedValueOnce(new Error("章节读取失败"));
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(screen.getByText(/部分辅助数据暂不可用/)).toBeTruthy();
    expect(screen.getAllByText(/章节候选读取失败，暂不可用/).length).toBeGreaterThan(0);
    // 核心数据不受影响：保存条目入口可用。
    expect(screen.getByRole("button", { name: "保存条目" }).hasAttribute("disabled")).toBe(false);
  });

  it("条目为空：EmptyState 大空态 + 新建入口", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [],
      links: [],
      statusHistory: [],
      warnings: [],
    });
    render(<StoryThreadPanel {...props()} />);

    expect(await screen.findByText("还没有伏笔与线索")).toBeTruthy();
    expect(screen.getByRole("button", { name: /新建第一条/ })).toBeTruthy();
  });

  it("筛选无结果：列表给 no-results + 清除筛选，详情给 no-selection", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("combobox", { name: "线索类型筛选" }));
    fireEvent.click(screen.getByRole("option", { name: "线索" }));

    expect(await screen.findByText("没有匹配筛选条件的条目")).toBeTruthy();
    expect(screen.getByText("选择一个条目查看详情")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(await screen.findByRole("heading", { name: "铜钥匙" })).toBeTruthy();
  });

  it("失效关联：标记目标已不存在，并可移除后保存", async () => {
    api.novelStoryThreadSnapshot.mockResolvedValue({
      threads: [thread],
      links: [
        {
          ...echoLink,
          id: "link-bad",
          role: "setup",
          targetType: "chapter",
          targetId: "ch-gone",
          targetName: "已删除章节",
          invalid: true,
        },
      ],
      statusHistory: [],
      warnings: [],
    });
    api.novelStoryThreadLinksSet.mockResolvedValue([]);
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    expect(await screen.findByText("1 条关联的目标已不存在")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "移除失效关联" }));
    fireEvent.click(screen.getByRole("button", { name: "保存关联" }));
    await waitFor(() =>
      expect(api.novelStoryThreadLinksSet).toHaveBeenCalledWith("p1", "thread-1", [], 1),
    );
  });

  it("回收状态摘要：状态、重要度与预计/实际回收位置清晰呈现", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    const payoff = screen.getByRole("region", { name: "回收状态" });
    expect(within(payoff).getByText("已回收")).toBeTruthy();
    expect(within(payoff).getByText(/重要度 3 级/)).toBeTruthy();
    expect(within(payoff).getByText(/第三章开锁/)).toBeTruthy();
    expect(within(payoff).getByText(/未关联章节或场景/)).toBeTruthy();
    // 状态历史区块始终可见；无记录时解释何时追加。
    const history = screen.getByRole("region", { name: "线索状态历史" });
    expect(within(history).getByText(/尚无状态变更记录/)).toBeTruthy();
  });

  it("刷新失败保留条目与状态历史，并显示过期提示", async () => {
    api.novelStoryThreadSnapshot
      .mockResolvedValueOnce({
        threads: [thread],
        links: [echoLink],
        statusHistory: [],
        warnings: [],
      })
      .mockRejectedValueOnce(new Error("刷新失败"));
    api.novelStoryThreadSave.mockResolvedValue(thread);
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.click(screen.getByRole("button", { name: "保存条目" }));
    expect(await screen.findByText("刷新失败，正在显示上次读取的条目")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "铜钥匙" })).toBeTruthy();
    expect(screen.queryByText("伏笔与线索读取失败")).toBeNull();
  });

  it("编辑条目字段注册模块守卫，未保存时 isDirty 为 true", async () => {
    render(<StoryThreadPanel {...props()} />);
    await screen.findByRole("heading", { name: "铜钥匙" });

    fireEvent.change(document.getElementById("thread-title")!, {
      target: { value: "被修改的标题" },
    });
    expect(activeModuleGuard()?.isDirty()).toBe(true);
  });
});
