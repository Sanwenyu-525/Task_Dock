/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ThreadHistory } from "./StoryThreadStatusRecords";
import type { NovelStoryThread, NovelStoryThreadStatusEntry } from "./arcsThreads";

const thread: NovelStoryThread = { id: "thread", projectId: "p1", threadKind: "foreshadow", title: "钥匙", description: "",
  status: "resolved", importance: 2, expectedPayoff: "", actualPayoff: "", createdAt: "", updatedAt: "" };
const history: NovelStoryThreadStatusEntry[] = Array.from({ length: 10 }, (_, i) => ({
  id: `history-${i}`, projectId: "p1", threadId: thread.id,
  fromStatus: "planted", toStatus: "resolved", reason: `人工记录 ${i}`,
  chapterId: i === 0 ? "first-chapter" : null, chapterTitle: i === 0 ? "第一章（已改名）" : "",
  sceneId: i === 0 ? "deleted-scene" : null, sceneTitle: "",
  timelineEventId: i === 0 ? "event" : null, timelineEventTitle: i === 0 ? "当年春天" : "",
  changedAt: `2026-12-${String(i+1).padStart(2,"0")}T09:15:00+08:00`,
}));
afterEach(cleanup);

it("可查看第八条之前的状态历史，原关联失效时保留ID，不伪造链接", () => {
  render(<ThreadHistory thread={thread} data={{ statusHistory: history }} />);
  const list = within(screen.getByRole("list", { name: "状态变更记录" }));
  expect(list.getAllByRole("listitem")).toHaveLength(8);
  expect(list.queryByText(/人工记录 0/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "查看更多历史（剩余 2 条）" }));
  expect(list.getAllByRole("listitem")).toHaveLength(10);
  expect(list.getByText(/人工记录 0/)).toBeTruthy();
  expect(list.getByText("章节：第一章（已改名）").title).toBe("first-chapter");
  expect(list.getByText("场景：原关联不可用 · deleted-scene")).toBeTruthy();
  expect(list.getByText("时间事件：当年春天")).toBeTruthy();
  expect(list.queryByRole("link")).toBeNull();
  expect(screen.queryByRole("button", { name: /查看更多历史/ })).toBeNull();
});

it("切换另一项目的同名ID时不会沿用上一项目的历史展开范围", () => {
  const { rerender } = render(<ThreadHistory thread={thread} data={{ statusHistory: history }} />);
  fireEvent.click(screen.getByRole("button", { name: /查看更多历史/ }));
  rerender(<ThreadHistory thread={{ ...thread, projectId: "p2" }}
    data={{ statusHistory: history.map(row => ({ ...row, projectId: "p2", reason: row.reason.replace("人工记录", "另一项目记录") })) }} />);
  const list = within(screen.getByRole("list", { name: "状态变更记录" }));
  expect(list.getAllByRole("listitem")).toHaveLength(8);
  expect(list.queryByText(/人工记录/)).toBeNull();
  expect(list.getByText(/另一项目记录 9/)).toBeTruthy();
});
