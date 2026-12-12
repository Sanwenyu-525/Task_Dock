/** @vitest-environment jsdom */
import { StrictMode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useProjectManuscriptIssueReturn } from "./useRevisionChapterNavigation";

const key = "taskdock.novel.manuscript.reviewReturn";
const resumeKey = "taskdock.novel.manuscript.resume:book";
const source = {
  projectId: "book", chapterId: "chapter",
  target: { moduleId: "review", issueId: "issue-a", evidenceLocation: {
    projectId: "book", chapterId: "chapter", contentHash: "old-hash", start: 10, end: 15,
  } },
} as const;

function resume(chapterId = "chapter") {
  localStorage.setItem(resumeKey, JSON.stringify({ chapterId, start: 1, end: 2, direction: "forward", scrollTop: 0 }));
}

function open(projectId: string | null = "book", active = true) {
  return renderHook(props => useProjectManuscriptIssueReturn(props.projectId, props.active),
    { initialProps: { projectId, active }, wrapper: StrictMode });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem(resumeKey);
  sessionStorage.removeItem(key);
});

it("旧模块保存晚到时只清理它捕获的来源，不清空同章新请求", () => {
  const { result } = open();
  act(() => result.current[1](source));
  const finishEarlierSave = result.current[2];
  const latest = { ...source, target: { moduleId: "review" as const, issueId: "issue-b" } };
  act(() => result.current[1](latest));
  act(() => finishEarlierSave());
  expect(result.current[0]).toBe(latest);
  act(() => result.current[2]());
  expect(result.current[0]).toBeNull();
});

it("同窗重载只恢复返回入口，证据哈希和选区不进入会话记录，切书后不复活", () => {
  resume();
  const view = open();
  act(() => view.result.current[1](source));
  expect(sessionStorage.getItem(key)).toBeNull();
  window.dispatchEvent(new Event("pagehide"));
  view.unmount();
  expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({ projectId: "book", chapterId: "chapter", issueId: "issue-a" });

  const reloaded = open(null);
  reloaded.rerender({ projectId: "book", active: true });
  expect(reloaded.result.current[0]).toEqual({
    projectId: "book", chapterId: "chapter", target: { moduleId: "review", issueId: "issue-a" },
  });
  expect(sessionStorage.getItem(key)).toBeNull();
  expect(JSON.parse(localStorage.getItem(resumeKey)!)).toMatchObject({ start: 1, end: 2 });
  reloaded.rerender({ projectId: "other", active: true });
  reloaded.rerender({ projectId: "book", active: true });
  expect(reloaded.result.current[0]).toBeNull();
});

it("已换章、不在正文或从其他模块进入时不保存审校入口", () => {
  const view = open();
  act(() => view.result.current[1](source));
  resume("another");
  window.dispatchEvent(new Event("pagehide"));
  expect(sessionStorage.getItem(key)).toBeNull();
  resume();
  view.rerender({ projectId: "book", active: false });
  window.dispatchEvent(new Event("pagehide"));
  expect(sessionStorage.getItem(key)).toBeNull();
  view.rerender({ projectId: "book", active: true });
  act(() => view.result.current[1]({ ...source, target: { moduleId: "continuity", findingId: "finding" } }));
  window.dispatchEvent(new Event("pagehide"));
  expect(sessionStorage.getItem(key)).toBeNull();
});

it.each(["invalid", "null", ...[
  { projectId: "other", chapterId: "chapter", issueId: "issue-a" },
  { projectId: "book", chapterId: "other", issueId: "issue-a" },
  { projectId: "book", chapterId: "chapter", issueId: " " },
].map(item => JSON.stringify(item))])("损坏或不属于停笔章的记录被消费并丢弃 %#", value => {
  resume();
  sessionStorage.setItem(key, value);
  expect(open().result.current[0]).toBeNull();
  expect(sessionStorage.getItem(key)).toBeNull();
});

it("会话存储不可用不影响当次审校往返", () => {
  resume();
  vi.spyOn(window, "sessionStorage", "get").mockImplementation(() => { throw new Error("disabled"); });
  const view = open();
  act(() => view.result.current[1](source));
  window.dispatchEvent(new Event("pagehide"));
  expect(view.result.current[0]).toBe(source);
});
