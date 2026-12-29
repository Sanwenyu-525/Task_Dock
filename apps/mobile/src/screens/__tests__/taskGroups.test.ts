// 分组行位置：首/末行决定分组卡圆角；折叠只移除任务行，分组头与计数保留。
import { describe, expect, it } from "vitest";

import type { Priority, Task } from "../../domain/types";
import { buildTaskSections, flattenSections, pendingTaskGroupTitle } from "../taskGroups";

const NOW = new Date(2026, 10, 14, 10, 30, 0).getTime();
const START = new Date(2026, 10, 14, 0, 0, 0).getTime();

function task(overrides: Partial<Task> & { id: string }): Task {
  return {
    title: overrides.id,
    description: "",
    status: "pending",
    priority: 1 as Priority,
    category: null,
    tags: [],
    dueAt: null,
    remindAt: null,
    advanceMinutes: null,
    recurrenceRule: null,
    createdAt: NOW - 1000,
    updatedAt: NOW - 1000,
    completedAt: null,
    rev: 0,
    serverRev: 0,
    ...overrides,
  };
}

describe("flattenSections", () => {
  const tasks = [
    task({ id: "today-a", dueAt: START + 9 * 3_600_000, priority: 3 }),
    task({ id: "today-b", dueAt: START + 8 * 3_600_000, priority: 2 }),
    task({ id: "undated", priority: 1 }),
    task({ id: "done", status: "completed" }),
  ];

  it("首行 first、末行 last、单行 only", () => {
    const rows = flattenSections(buildTaskSections(tasks, NOW));
    const positions = rows
      .filter((row) => row.type === "task")
      .map((row) => (row.type === "task" ? `${row.task.id}:${row.position}` : ""));
    expect(positions).toEqual([
      "today-a:first",
      "today-b:last",
      "undated:only",
      "done:only",
    ]);
  });

  it("折叠后不产生任务行，但分组头仍在", () => {
    const rows = flattenSections(buildTaskSections(tasks, NOW), new Set(["today"]));
    expect(rows[0]).toMatchObject({ type: "section" });
    expect(rows.some((row) => row.type === "task" && row.task.id.startsWith("today"))).toBe(false);
    expect(rows.filter((row) => row.type === "task")).toHaveLength(2);
  });
});

describe("pendingTaskGroupTitle", () => {
  const HOUR = 3_600_000;

  it("没有截止时间的新任务落在「无日期」分组", () => {
    expect(pendingTaskGroupTitle(null, NOW)).toBe("无日期");
  });

  it("今天到期与已逾期都归入「今天」分组", () => {
    expect(pendingTaskGroupTitle(START + 12 * HOUR, NOW)).toBe("今天");
    expect(pendingTaskGroupTitle(START - HOUR, NOW)).toBe("今天");
  });

  it("本周内到期归入「本周」，更晚归入「以后」", () => {
    // NOW 是周六：本周截止到下周一 00:00（START + 2 天）
    expect(pendingTaskGroupTitle(START + 24 * HOUR + 9 * HOUR, NOW)).toBe("本周");
    expect(pendingTaskGroupTitle(START + 3 * 24 * HOUR, NOW)).toBe("以后");
  });
});
