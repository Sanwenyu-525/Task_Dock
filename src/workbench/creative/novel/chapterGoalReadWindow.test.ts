import { afterEach, beforeEach, expect, it } from "vitest";
import type { AgentOperation } from "../../../lib/bridge";
import { useAgentOperationsStore } from "../../../store/useAgentOperationsStore";
import { openChapterGoalReadWindow, type ChapterGoalReadWindow } from "./chapterGoalReadWindow";

const windows: ChapterGoalReadWindow[] = [];
const op = (id: string, patch: Partial<AgentOperation> = {}) => ({ id, projectId: "p1", resourceId: "c1",
  resourceKind: "novel.chapter_goal", status: "committed", ...patch } as AgentOperation);
const publish = (...recent: AgentOperation[]) => useAgentOperationsStore.setState({ recent });
const open = () => { const window = openChapterGoalReadWindow("p1", "c1"); windows.push(window); return window; };
beforeEach(() => publish());
afterEach(() => { windows.forEach(window => window.close()); windows.length = 0; publish(); });

it("没有期间提交或只有已读历史时，不要求补读", () => {
  publish(op("old")); const window = open();
  expect(window.takeChanged()).toBe(false);
  publish(op("old")); window.close(); expect(window.takeChanged()).toBe(false);
});

it("仅接收同项目本章新提交的目标操作，未知章节的项目目标事件也可补读", () => {
  const window = open();
  publish(op("other-project", { projectId: "p2" }), op("other-chapter", { resourceId: "c2" }),
    op("other-kind", { resourceKind: "novel.chapter" }), op("running", { status: "running" }));
  expect(window.takeChanged()).toBe(false);
  publish(op("running")); expect(window.takeChanged()).toBe(true);
  publish(op("project-goal", { resourceId: undefined })); expect(window.takeChanged()).toBe(true);
});

it("目标提交被最近操作窗口挤出后仍保留一次补读，不重复消费", () => {
  const window = open(); publish(op("target"));
  publish(...Array.from({ length: 20 }, (_, i) => op(`other-${i}`, { projectId: "p2" })));
  window.close(); expect(window.takeChanged()).toBe(true); expect(window.takeChanged()).toBe(false);
});

it("章节切换或读取失败关闭窗口后，旧订阅不能再标记变化", () => {
  const window = open(); window.close(); window.close();
  publish(op("late")); expect(window.takeChanged()).toBe(false);
});
