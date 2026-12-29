// 首页全局搜索的纯查询：任务 / 笔记 / 速记 同口径匹配，按更新时间倒序，空查询不返回结果。
import { describe, expect, it } from "vitest";

import type { Capture, Note, Task } from "../../domain/types";
import { HOME_SEARCH_LIMIT, searchHomeContent } from "../homeSearch";

function task(overrides: Partial<Task>): Task {
  return {
    id: "t1",
    title: "交房租",
    description: "",
    status: "pending",
    priority: 0,
    category: null,
    tags: [],
    dueAt: null,
    remindAt: null,
    advanceMinutes: null,
    recurrenceRule: null,
    createdAt: 1000,
    updatedAt: 3000,
    completedAt: null,
    rev: 1,
    serverRev: 0,
    ...overrides,
  };
}

function note(overrides: Partial<Note>): Note {
  return {
    id: "n1",
    title: "周末计划",
    body: "记得交房租前核对账单",
    pinned: false,
    favorited: false,
    createdAt: 1000,
    updatedAt: 2000,
    rev: 1,
    serverRev: 0,
    ...overrides,
  };
}

function capture(overrides: Partial<Capture>): Capture {
  return {
    id: "c1",
    clientId: "client-1",
    content: "交房租 转账记录",
    kind: "text",
    createdAt: 1500,
    rev: 1,
    serverRev: 0,
    ...overrides,
  };
}

describe("searchHomeContent", () => {
  it("空查询与纯空白查询不返回结果（由页面展示引导文案）", () => {
    const tasks = [task({})];
    expect(searchHomeContent(tasks, [note({})], [capture({})], "")).toEqual([]);
    expect(searchHomeContent(tasks, [note({})], [capture({})], "   ")).toEqual([]);
  });

  it("任务按标题/描述/分类/标签命中，笔记与速记按正文命中，统一按更新时间倒序", () => {
    const tasks = [task({ id: "t1", title: "交房租", updatedAt: 3000 })];
    const notes = [note({ id: "n1", title: "周末计划", body: "交房租前核对账单", updatedAt: 2000 })];
    const captures = [capture({ id: "c1", content: "交房租 转账记录", createdAt: 1500 })];

    const hits = searchHomeContent(tasks, notes, captures, "交房租");

    expect(hits.map((hit) => `${hit.kind}:${hit.id}`)).toEqual(["task:t1", "note:n1", "capture:c1"]);
    expect(hits[0]).toMatchObject({ title: "交房租", snippet: "" });
    expect(hits[1]).toMatchObject({ title: "周末计划", snippet: "交房租前核对账单" });
    expect(hits[2]).toMatchObject({ title: "交房租 转账记录", snippet: "交房租 转账记录" });
  });

  it("大小写不敏感，且任务分类/标签也能命中", () => {
    const tasks = [task({ id: "t1", title: "Weekly", description: "", tags: ["Rent"] })];
    const hits = searchHomeContent(tasks, [], [], "rent");
    expect(hits).toHaveLength(1);
    expect(hits[0].kind).toBe("task");
  });

  it("数据源未读取（null）时按空处理，不抛错", () => {
    expect(searchHomeContent([], null, null, "交房租")).toEqual([]);
  });

  it("结果数量有上限，按时间保留最近的", () => {
    const captures = Array.from({ length: HOME_SEARCH_LIMIT + 5 }, (_, index) =>
      capture({ id: `c${index}`, content: `关键词 ${index}`, createdAt: index }),
    );
    const hits = searchHomeContent([], [], captures, "关键词");
    expect(hits).toHaveLength(HOME_SEARCH_LIMIT);
    expect(hits[0].id).toBe(`c${HOME_SEARCH_LIMIT + 4}`);
  });
});